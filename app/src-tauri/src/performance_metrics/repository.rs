use super::types::*;
use rusqlite::{params, Connection, ErrorCode, OptionalExtension, Transaction};
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

const DB_FILE: &str = "performance.sqlite3";
const LATEST_DB_SCHEMA_VERSION: u32 = 9;
pub(super) const MAX_COMPLETED_RUNS: usize = 200;
const MAX_RESOURCE_SAMPLES: usize = 600;
const BUSY_TIMEOUT: Duration = Duration::from_millis(25);
const PRAGMAS: crate::sqlite_support::PragmaOptions = crate::sqlite_support::PragmaOptions {
    journal_mode: "WAL",
    synchronous: "NORMAL",
    foreign_keys: true,
    secure_delete: None,
    busy_timeout: BUSY_TIMEOUT,
};
const RETRY_BACKOFFS: [Duration; 2] = [Duration::from_millis(5), Duration::from_millis(15)];
const MAX_OPERATION_ATTEMPTS: u8 = 3;

pub(crate) type StoreResult<T> = Result<T, PerformanceStoreError>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PerformanceStoreError {
    pub(crate) operation: PerformanceStoreOperationV1,
    pub(crate) class: PerformanceStoreErrorClassV1,
    pub(crate) attempts: u8,
}

impl PerformanceStoreError {
    fn new(operation: PerformanceStoreOperationV1, class: PerformanceStoreErrorClassV1) -> Self {
        Self {
            operation,
            class,
            attempts: 1,
        }
    }

    fn for_operation(mut self, operation: PerformanceStoreOperationV1) -> Self {
        self.operation = operation;
        self
    }

    pub(crate) fn retry_exhausted(&self) -> bool {
        self.class == PerformanceStoreErrorClassV1::BusyLocked
            && self.attempts >= MAX_OPERATION_ATTEMPTS
    }
}

impl fmt::Display for PerformanceStoreError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let message = match self.class {
            PerformanceStoreErrorClassV1::BusyLocked => {
                "The local diagnostics database is busy. Dictation was not affected."
            }
            PerformanceStoreErrorClassV1::StorageFull => {
                "The local diagnostics storage is full. Free disk space, then retry."
            }
            PerformanceStoreErrorClassV1::ReadOnly => {
                "The local diagnostics storage is read-only. Check its permissions, then retry."
            }
            PerformanceStoreErrorClassV1::Io => {
                "The local diagnostics storage could not be accessed. Retry after checking local storage."
            }
            PerformanceStoreErrorClassV1::CorruptIntegrity => {
                "The local diagnostics database failed its integrity check."
            }
            PerformanceStoreErrorClassV1::SchemaMigration => {
                "The local diagnostics database schema is not supported by this Murmur build."
            }
            PerformanceStoreErrorClassV1::InvalidRecord => {
                "The local diagnostics database contains an invalid record."
            }
            PerformanceStoreErrorClassV1::Unavailable => {
                "The local diagnostics store is unavailable."
            }
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for PerformanceStoreError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum InitializationOutcome {
    Ready,
    Reinitialized { at_ms: i64 },
}

#[derive(Debug, Clone)]
pub(crate) struct PerformanceRepository {
    root: PathBuf,
    db_path: PathBuf,
    // Persistent connection shared by run lifecycle & read operations so
    // dictation stages do not pay per-call Connection::open + 4 PRAGMAs + WAL close.
    conn: Arc<Mutex<Option<Connection>>>,
    // The 1 Hz resource stream reuses its own connection (tested independently).
    resource_writer: Arc<Mutex<Option<Connection>>>,
}

impl PerformanceRepository {
    fn new(root: PathBuf) -> Self {
        Self {
            db_path: root.join(DB_FILE),
            root,
            conn: Arc::default(),
            resource_writer: Arc::default(),
        }
    }

    pub(crate) fn initialize(root: PathBuf) -> StoreResult<(Self, InitializationOutcome)> {
        fs::create_dir_all(&root).map_err(storage_error)?;
        let repository = Self::new(root);
        let existed = repository.db_path.exists();
        match repository.initialize_database() {
            Ok(()) => Ok((repository, InitializationOutcome::Ready)),
            Err(error)
                if existed && error.class == PerformanceStoreErrorClassV1::CorruptIntegrity =>
            {
                repository.quarantine_database()?;
                repository.initialize_database()?;
                Ok((
                    repository,
                    InitializationOutcome::Reinitialized { at_ms: now_ms() },
                ))
            }
            Err(error) => Err(error),
        }
    }

    /// Reopen and validate an existing store without ever quarantining it.
    /// This is the safe first step of user-requested recovery.
    pub(crate) fn reopen(root: PathBuf) -> StoreResult<(Self, InitializationOutcome)> {
        fs::create_dir_all(&root).map_err(storage_error)?;
        let repository = Self::new(root);
        repository.initialize_database()?;
        Ok((repository, InitializationOutcome::Ready))
    }

    fn initialize_database(&self) -> StoreResult<()> {
        (|| {
            let mut connection = self.open()?;
            migrate(&mut connection)?;
            quick_check(&connection)?;
            validate_records(&connection)?;
            self.recover_stale_runs(&mut connection)?;
            *self
                .conn
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(connection);
            Ok(())
        })()
        .map_err(|error: PerformanceStoreError| {
            error.for_operation(PerformanceStoreOperationV1::Initialize)
        })
    }

    fn open(&self) -> StoreResult<Connection> {
        let connection = Connection::open(&self.db_path).map_err(db_error)?;
        crate::sqlite_support::configure_connection(&connection, &PRAGMAS).map_err(db_error)?;
        // Cap the diagnostics DB page cache to 512 KiB per connection instead of
        // SQLite's 2 MiB default — tables hold at most 200 runs + 600 samples.
        let _ = connection.pragma_update(None, "cache_size", -512);
        Ok(connection)
    }

    pub(crate) fn shrink_memory(&self) {
        if let Some(connection) = self
            .conn
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .as_ref()
        {
            let _ =
                connection.execute_batch("PRAGMA wal_checkpoint(PASSIVE); PRAGMA shrink_memory;");
        }
        if let Some(connection) = self
            .resource_writer
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .as_ref()
        {
            let _ = connection.execute_batch("PRAGMA shrink_memory;");
        }
    }

    fn with_connection<T>(
        &self,
        f: impl FnOnce(&mut Connection) -> StoreResult<T>,
    ) -> StoreResult<T> {
        let mut guard = self
            .conn
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let connection = match &mut *guard {
            Some(connection) => connection,
            empty => empty.insert(self.open()?),
        };
        let result = f(connection);
        if result.is_err() {
            // Drop cached connection on error so retries or store recovery open fresh.
            *guard = None;
        }
        result
    }

    pub(crate) fn reinitialize(root: PathBuf) -> StoreResult<(Self, InitializationOutcome)> {
        let repository = Self::new(root);
        if !repository.db_path.exists() {
            repository.initialize_database()?;
            return Ok((repository, InitializationOutcome::Ready));
        }
        match repository.initialize_database() {
            Ok(()) => return Ok((repository, InitializationOutcome::Ready)),
            Err(error)
                if matches!(
                    error.class,
                    PerformanceStoreErrorClassV1::CorruptIntegrity
                        | PerformanceStoreErrorClassV1::InvalidRecord
                ) => {}
            Err(error) => return Err(error),
        }
        // Reinitialization is permitted only after this fresh validation proves
        // physical corruption or an undecodable supported-version record.
        repository.quarantine_database()?;
        repository.initialize_database()?;
        Ok((
            repository,
            InitializationOutcome::Reinitialized { at_ms: now_ms() },
        ))
    }

    fn quarantine_database(&self) -> StoreResult<()> {
        let quarantine = self.root.join("quarantine");
        fs::create_dir_all(&quarantine).map_err(storage_error)?;
        let stamp = now_ms();
        for (index, source) in [
            self.db_path.clone(),
            sqlite_sidecar_path(&self.db_path, "-wal"),
            sqlite_sidecar_path(&self.db_path, "-shm"),
        ]
        .into_iter()
        .enumerate()
        {
            if !source.exists() {
                continue;
            }
            let suffix = match index {
                0 => "sqlite3",
                1 => "sqlite3-wal",
                _ => "sqlite3-shm",
            };
            let destination = unique_quarantine_path(&quarantine, stamp, suffix);
            fs::rename(source, destination).map_err(storage_error)?;
        }
        *self
            .conn
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
        *self
            .resource_writer
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn begin(
        &self,
        kind: PerformanceRunKindV1,
        correlation: RunCorrelationV1,
        runtimes: Vec<RuntimeIdentityV1>,
        input: ContentFreeInputSummaryV1,
    ) -> StoreResult<ActiveRunV1> {
        self.begin_at(kind, correlation, runtimes, input, now_ms(), None)
    }

    pub(crate) fn begin_at(
        &self,
        kind: PerformanceRunKindV1,
        correlation: RunCorrelationV1,
        runtimes: Vec<RuntimeIdentityV1>,
        input: ContentFreeInputSummaryV1,
        started_at_ms: i64,
        production: Option<super::production::ProductionRunV1>,
    ) -> StoreResult<ActiveRunV1> {
        retry_operation(PerformanceStoreOperationV1::Begin, || {
            self.begin_once(
                kind,
                correlation.clone(),
                runtimes.clone(),
                input.clone(),
                started_at_ms,
                production.clone(),
            )
        })
    }

    fn begin_once(
        &self,
        kind: PerformanceRunKindV1,
        correlation: RunCorrelationV1,
        runtimes: Vec<RuntimeIdentityV1>,
        input: ContentFreeInputSummaryV1,
        started_at_ms: i64,
        production: Option<super::production::ProductionRunV1>,
    ) -> StoreResult<ActiveRunV1> {
        self.with_connection(|connection| {
            let transaction = connection.transaction().map_err(db_error)?;
            let run_id: String = transaction
                .query_row("SELECT lower(hex(randomblob(16)))", [], |row| row.get(0))
                .map_err(db_error)?;
            let clear_epoch = clear_epoch_tx(&transaction)?;
            let active = ActiveRunV1 {
                run_id,
                kind,
                started_at_ms,
                app_version: env!("CARGO_PKG_VERSION").to_string(),
                correlation,
                current_stage: initial_stage(kind),
                runtimes,
                stages: Vec::new(),
                input,
                clear_epoch,
                query_process: None,
                delivery_timing: None,
                production,
            };
            insert_active(&transaction, &active)?;
            transaction.commit().map_err(db_error)?;
            Ok(active)
        })
    }

    pub(crate) fn update_active(
        &self,
        correlation: &RunCorrelationV1,
        update: impl FnOnce(&mut ActiveRunV1) + Clone,
    ) -> StoreResult<bool> {
        retry_operation(PerformanceStoreOperationV1::Update, || {
            self.update_active_once(correlation, update.clone())
        })
    }

    fn update_active_once(
        &self,
        correlation: &RunCorrelationV1,
        update: impl FnOnce(&mut ActiveRunV1),
    ) -> StoreResult<bool> {
        self.with_connection(|connection| {
            let transaction = connection.transaction().map_err(db_error)?;
            let Some(mut active) = active_by_correlation_tx(&transaction, correlation)? else {
                return Ok(false);
            };
            update(&mut active);
            let payload = serde_json::to_string(&active).map_err(|_| invalid_record())?;
            let changed = transaction
                .execute(
                    "UPDATE active_runs SET payload_json = ?, current_stage = ?
                     WHERE run_id = ?",
                    params![payload, stage_name(active.current_stage), active.run_id],
                )
                .map_err(db_error)?;
            transaction.commit().map_err(db_error)?;
            Ok(changed == 1)
        })
    }

    /// Amend only teardown evidence on the exact delivered run. A transaction
    /// preserves its terminal outcome, delivery timings and retention order;
    /// UPDATE-only semantics cannot resurrect a cleared or pruned row.
    pub(crate) fn update_completed_capture(
        &self,
        run_id: &str,
        recording_id: u64,
        capture: &super::production::ProductionCaptureV1,
    ) -> StoreResult<bool> {
        retry_operation(PerformanceStoreOperationV1::Update, || {
            self.with_connection(|connection| {
                let transaction = connection.transaction().map_err(db_error)?;
                let row = transaction
                    .query_row(
                        "SELECT payload_json FROM completed_runs
                         WHERE run_id = ? AND record_version = ?
                         AND correlation_kind = 'dictation' AND correlation_id = ?",
                        params![
                            run_id,
                            PERFORMANCE_RUN_SCHEMA_VERSION,
                            to_i64(recording_id)?
                        ],
                        |row| row.get::<_, String>(0),
                    )
                    .optional()
                    .map_err(db_error)?;
                let Some(payload) = row else {
                    return Ok(false);
                };
                let mut run: PerformanceRunV1 =
                    serde_json::from_str(&payload).map_err(|_| invalid_record())?;
                if run.run_id != run_id
                    || run.correlation != (RunCorrelationV1::Dictation { recording_id })
                {
                    return Err(invalid_record());
                }
                let Some(production) = run.production.as_mut() else {
                    return Ok(false);
                };
                if let Some(elapsed) = capture.stop_to_worker_exit_ms {
                    production.capture.stop_to_worker_exit_ms = Some(elapsed);
                }
                if let Some(violation) = capture.worker_invariant_violation {
                    production.capture.worker_invariant_violation = Some(
                        production
                            .capture
                            .worker_invariant_violation
                            .unwrap_or(false)
                            || violation,
                    );
                }
                if capture.failure_kind
                    == Some(crate::audio::AudioFailureKind::TerminationUnconfirmed)
                {
                    production.capture.failure_kind = capture.failure_kind;
                }
                let payload = serde_json::to_string(&run).map_err(|_| invalid_record())?;
                let changed = transaction
                    .execute(
                        "UPDATE completed_runs SET payload_json = ? WHERE run_id = ?",
                        params![payload, run_id],
                    )
                    .map_err(db_error)?;
                transaction.commit().map_err(db_error)?;
                Ok(changed == 1)
            })
        })
    }

    #[cfg(test)]
    pub(crate) fn complete(
        &self,
        correlation: &RunCorrelationV1,
        outcome: RunOutcomeV1,
        stages: Vec<StageTimingV1>,
        input: Option<ContentFreeInputSummaryV1>,
        runtimes: Option<Vec<RuntimeIdentityV1>>,
    ) -> StoreResult<Option<PerformanceRunV1>> {
        self.complete_with_delivery(correlation, outcome, stages, input, runtimes, None)
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn complete_with_delivery(
        &self,
        correlation: &RunCorrelationV1,
        outcome: RunOutcomeV1,
        stages: Vec<StageTimingV1>,
        input: Option<ContentFreeInputSummaryV1>,
        runtimes: Option<Vec<RuntimeIdentityV1>>,
        delivery: Option<super::delivery::DeliveryTimingV1>,
    ) -> StoreResult<Option<PerformanceRunV1>> {
        retry_operation(PerformanceStoreOperationV1::Complete, || {
            self.complete_once(
                correlation,
                outcome.clone(),
                stages.clone(),
                input.clone(),
                runtimes.clone(),
                delivery.clone(),
            )
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn complete_once(
        &self,
        correlation: &RunCorrelationV1,
        outcome: RunOutcomeV1,
        stages: Vec<StageTimingV1>,
        input: Option<ContentFreeInputSummaryV1>,
        runtimes: Option<Vec<RuntimeIdentityV1>>,
        delivery: Option<super::delivery::DeliveryTimingV1>,
    ) -> StoreResult<Option<PerformanceRunV1>> {
        self.with_connection(|connection| {
            Self::complete_on_connection(
                connection,
                correlation,
                outcome,
                stages,
                input,
                runtimes,
                delivery,
            )
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn complete_on_connection(
        connection: &mut Connection,
        correlation: &RunCorrelationV1,
        outcome: RunOutcomeV1,
        stages: Vec<StageTimingV1>,
        input: Option<ContentFreeInputSummaryV1>,
        runtimes: Option<Vec<RuntimeIdentityV1>>,
        delivery: Option<super::delivery::DeliveryTimingV1>,
    ) -> StoreResult<Option<PerformanceRunV1>> {
        let transaction = connection.transaction().map_err(db_error)?;
        let Some(mut active) = active_by_correlation_tx(&transaction, correlation)? else {
            return Ok(None);
        };
        if active.clear_epoch != clear_epoch_tx(&transaction)? {
            transaction
                .execute("DELETE FROM active_runs WHERE run_id = ?", [&active.run_id])
                .map_err(db_error)?;
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        }

        if let Some(delivery) = delivery {
            active.delivery_timing = Some(delivery);
        }
        merge_stages(&mut active.stages, stages);
        active.stages = canonical_stages(active.stages);
        if let Some(input) = input {
            active.input = input;
        }
        if let Some(runtimes) = runtimes {
            if active.runtimes.is_empty()
                || active
                    .runtimes
                    .iter()
                    .all(|runtime| runtime.warm_state == ModelWarmStateV1::Unknown)
            {
                active.runtimes = runtimes;
            }
        }
        let finished_at_ms = now_ms().max(active.started_at_ms);
        let resources = resource_summary_tx(
            &transaction,
            active.kind,
            active.started_at_ms,
            finished_at_ms,
        )?;
        let run = PerformanceRunV1 {
            schema_version: PERFORMANCE_RUN_SCHEMA_VERSION,
            run_id: active.run_id.clone(),
            kind: active.kind,
            started_at_ms: active.started_at_ms,
            finished_at_ms,
            app_version: active.app_version,
            correlation: active.correlation,
            outcome,
            runtimes: active.runtimes,
            stages: active.stages,
            input: active.input,
            resources,
            follow_ups: Vec::new(),
            query_process: active.query_process,
            production: active.production,
            delivery_timing: active.delivery_timing,
        };
        let payload = serde_json::to_string(&run).map_err(|_| invalid_record())?;
        let (correlation_kind, correlation_id) = run.correlation.storage_parts();
        transaction
            .execute(
                "INSERT OR IGNORE INTO completed_runs(
                    run_id, record_version, kind, correlation_kind, correlation_id,
                    started_at_ms, finished_at_ms, outcome_code, payload_json
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                params![
                    run.run_id,
                    PERFORMANCE_RUN_SCHEMA_VERSION,
                    run.kind.as_str(),
                    correlation_kind,
                    to_i64(correlation_id)?,
                    run.started_at_ms,
                    run.finished_at_ms,
                    run.outcome.code(),
                    payload
                ],
            )
            .map_err(db_error)?;
        transaction
            .execute("DELETE FROM active_runs WHERE run_id = ?", [&run.run_id])
            .map_err(db_error)?;
        prune_completed_tx(&transaction)?;
        transaction.commit().map_err(db_error)?;
        Ok(Some(run))
    }

    pub(crate) fn insert_resource_sample(&self, sample: &ResourceSampleV1) -> StoreResult<()> {
        let mut writer = self
            .resource_writer
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let connection = match &mut *writer {
            Some(connection) => connection,
            empty => empty.insert(self.open()?),
        };
        let result = Self::write_resource_sample(connection, sample);
        if result.is_err() {
            // Drop this connection before a retry or a store recovery.
            *writer = None;
        }
        result
    }

    fn write_resource_sample(
        connection: &mut Connection,
        sample: &ResourceSampleV1,
    ) -> StoreResult<()> {
        let transaction = connection.transaction().map_err(db_error)?;
        let payload = serde_json::to_string(sample).map_err(|_| invalid_record())?;
        transaction
            .execute(
                "INSERT INTO resource_samples(record_version, observed_at_ms, payload_json)
                 VALUES (?, ?, ?)",
                params![
                    RESOURCE_SAMPLE_SCHEMA_VERSION,
                    sample.observed_at_ms,
                    payload
                ],
            )
            .map_err(db_error)?;
        prune_resource_samples_tx(&transaction)?;
        transaction.commit().map_err(db_error)?;
        Ok(())
    }

    pub(crate) fn list(&self, limit: u32) -> StoreResult<Vec<PerformanceRunV1>> {
        self.with_connection(|connection| {
            let limit = limit.clamp(1, MAX_COMPLETED_RUNS as u32);
            let mut statement = connection
                .prepare(
                    "SELECT record_version, payload_json FROM completed_runs
                     ORDER BY finished_at_ms DESC, run_id DESC LIMIT ?",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map([limit], |row| {
                    Ok((row.get::<_, u32>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(db_error)?;
            let mut runs = Vec::new();
            for row in rows {
                let (version, payload) = row.map_err(db_error)?;
                if version != PERFORMANCE_RUN_SCHEMA_VERSION {
                    continue;
                }
                runs.push(serde_json::from_str(&payload).map_err(|_| invalid_record())?);
            }
            Ok(runs)
        })
    }

    pub(crate) fn get(&self, run_id: &str) -> StoreResult<Option<PerformanceRunV1>> {
        if !valid_run_id(run_id) {
            return Err(PerformanceStoreError::new(
                PerformanceStoreOperationV1::Read,
                PerformanceStoreErrorClassV1::InvalidRecord,
            ));
        }
        self.with_connection(|connection| {
            let row = connection
                .query_row(
                    "SELECT record_version, payload_json FROM completed_runs WHERE run_id = ?",
                    [run_id],
                    |row| Ok((row.get::<_, u32>(0)?, row.get::<_, String>(1)?)),
                )
                .optional()
                .map_err(db_error)?;
            match row {
                None => Ok(None),
                Some((version, _)) if version != PERFORMANCE_RUN_SCHEMA_VERSION => {
                    Err(PerformanceStoreError::new(
                        PerformanceStoreOperationV1::Read,
                        PerformanceStoreErrorClassV1::SchemaMigration,
                    ))
                }
                Some((_, payload)) => serde_json::from_str(&payload)
                    .map(Some)
                    .map_err(|_| invalid_record()),
            }
        })
    }

    pub(crate) fn resource_window(&self) -> StoreResult<Vec<ResourceSampleV1>> {
        self.with_connection(|connection| resource_samples_tx(connection, i64::MIN, i64::MAX))
    }

    pub(crate) fn clear(&self) -> StoreResult<()> {
        self.with_connection(|connection| {
            let transaction = connection.transaction().map_err(db_error)?;
            let next_epoch = clear_epoch_tx(&transaction)?.saturating_add(1);
            transaction
                .execute(
                    "UPDATE performance_meta SET value = ? WHERE key = 'clear_epoch'",
                    [to_i64(next_epoch)?],
                )
                .map_err(db_error)?;
            transaction
                .execute("DELETE FROM active_runs", [])
                .map_err(db_error)?;
            transaction
                .execute("DELETE FROM completed_runs", [])
                .map_err(db_error)?;
            transaction
                .execute("DELETE FROM resource_samples", [])
                .map_err(db_error)?;
            transaction.commit().map_err(db_error)
        })
    }

    #[cfg(test)]
    pub(crate) fn counts(&self) -> StoreResult<(u64, u64, u64)> {
        self.with_connection(|connection| {
            let active = count(connection, "active_runs")?;
            let completed = count(connection, "completed_runs")?;
            let samples = count(connection, "resource_samples")?;
            Ok((active, completed, samples))
        })
    }

    #[cfg(test)]
    pub(crate) fn test_connection(&self) -> StoreResult<Connection> {
        self.open()
    }

    fn recover_stale_runs(&self, connection: &mut Connection) -> StoreResult<()> {
        let correlations = {
            let mut statement = connection
                .prepare("SELECT payload_json FROM active_runs")
                .map_err(db_error)?;
            let rows = statement
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(db_error)?
                .filter_map(|row| row.ok())
                .filter_map(|json| serde_json::from_str::<ActiveRunV1>(&json).ok())
                .map(|run| (run.correlation, run.current_stage, run.input, run.runtimes))
                .collect::<Vec<_>>();
            rows
        };
        for (correlation, stage, input, runtimes) in correlations {
            let _ = Self::complete_on_connection(
                connection,
                &correlation,
                RunOutcomeV1::Interrupted {
                    stage,
                    error_code: StableRunErrorV1::InterruptedByRestart,
                },
                Vec::new(),
                Some(input),
                Some(runtimes),
                None,
            )?;
        }
        Ok(())
    }
}

fn migrate(connection: &mut Connection) -> StoreResult<()> {
    let current: u32 = crate::sqlite_support::schema_version(connection).map_err(db_error)?;
    if current > LATEST_DB_SCHEMA_VERSION {
        return Err(PerformanceStoreError::new(
            PerformanceStoreOperationV1::Initialize,
            PerformanceStoreErrorClassV1::SchemaMigration,
        ));
    }
    if current == 0 {
        let transaction = connection.transaction().map_err(db_error)?;
        transaction
            .execute_batch(
                r#"
                CREATE TABLE performance_meta (
                    key TEXT PRIMARY KEY NOT NULL,
                    value INTEGER NOT NULL
                );
                INSERT INTO performance_meta(key, value) VALUES ('clear_epoch', 0);

                CREATE TABLE active_runs (
                    run_id TEXT PRIMARY KEY NOT NULL,
                    kind TEXT NOT NULL,
                    correlation_kind TEXT NOT NULL,
                    correlation_id INTEGER NOT NULL,
                    started_at_ms INTEGER NOT NULL,
                    current_stage TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    UNIQUE(correlation_kind, correlation_id)
                );

                CREATE TABLE completed_runs (
                    run_id TEXT PRIMARY KEY NOT NULL,
                    record_version INTEGER NOT NULL,
                    kind TEXT NOT NULL,
                    correlation_kind TEXT NOT NULL,
                    correlation_id INTEGER NOT NULL,
                    started_at_ms INTEGER NOT NULL,
                    finished_at_ms INTEGER NOT NULL,
                    outcome_code TEXT NOT NULL,
                    payload_json TEXT NOT NULL
                );
                CREATE INDEX completed_runs_finished
                    ON completed_runs(finished_at_ms DESC, run_id DESC);

                CREATE TABLE resource_samples (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    record_version INTEGER NOT NULL,
                    observed_at_ms INTEGER NOT NULL,
                    payload_json TEXT NOT NULL
                );
                CREATE INDEX resource_samples_observed
                    ON resource_samples(observed_at_ms, id);
                "#,
            )
            .map_err(db_error)?;
        transaction
            .pragma_update(None, "user_version", LATEST_DB_SCHEMA_VERSION)
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
    } else if current < LATEST_DB_SCHEMA_VERSION {
        let transaction = connection.transaction().map_err(db_error)?;
        if current < 4 {
            // V2 adds Voice Query process summaries, V3 adds release stages,
            // and V4 (#919) adds homophoneContext. These additive V1 JSON
            // changes preserve existing rows and the relational shape.
            transaction
                .pragma_update(None, "user_version", 4)
                .map_err(db_error)?;
        }
        // V4 -> V5 adds the optional production capture.gesture measurements.
        // Older strict companion decoders must refuse this database. Keep
        // homophoneContext and all existing payload bytes unchanged.
        if current < 5 {
            transaction
                .pragma_update(None, "user_version", 5)
                .map_err(db_error)?;
        }
        // V5 -> V6 (#933) adds optional production stream-open split (including
        // separate AUHAL new/initialize/start) and helper-preparation fields.
        // Older strict decoders must refuse them.
        transaction
            .pragma_update(None, "user_version", 6)
            .map_err(db_error)?;
        // V7 adds the optional shadow companion and stop gesture stages.
        transaction
            .pragma_update(None, "user_version", 7)
            .map_err(db_error)?;
        // V8 adds the bounded foreground-latency skip reason.
        transaction
            .pragma_update(None, "user_version", 8)
            .map_err(db_error)?;
        // V9 records live determinism explicitly as not measured in app.
        transaction
            .pragma_update(None, "user_version", 9)
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
    }
    Ok(())
}

fn insert_active(transaction: &Transaction<'_>, active: &ActiveRunV1) -> StoreResult<()> {
    let payload = serde_json::to_string(active).map_err(|_| invalid_record())?;
    let (correlation_kind, correlation_id) = active.correlation.storage_parts();
    transaction
        .execute(
            "INSERT INTO active_runs(
                run_id, kind, correlation_kind, correlation_id, started_at_ms,
                current_stage, payload_json
             ) VALUES (?, ?, ?, ?, ?, ?, ?)",
            params![
                active.run_id,
                active.kind.as_str(),
                correlation_kind,
                to_i64(correlation_id)?,
                active.started_at_ms,
                stage_name(active.current_stage),
                payload
            ],
        )
        .map_err(db_error)?;
    Ok(())
}

fn active_by_correlation_tx(
    transaction: &Transaction<'_>,
    correlation: &RunCorrelationV1,
) -> StoreResult<Option<ActiveRunV1>> {
    let (kind, id) = correlation.storage_parts();
    transaction
        .query_row(
            "SELECT payload_json FROM active_runs
             WHERE correlation_kind = ? AND correlation_id = ?",
            params![kind, to_i64(id)?],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(db_error)?
        .map(|json| serde_json::from_str(&json).map_err(|_| invalid_record()))
        .transpose()
}

fn clear_epoch_tx(transaction: &Transaction<'_>) -> StoreResult<u64> {
    transaction
        .query_row(
            "SELECT value FROM performance_meta WHERE key = 'clear_epoch'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(db_error)?
        .try_into()
        .map_err(|_| invalid_record())
}

fn merge_stages(existing: &mut Vec<StageTimingV1>, incoming: Vec<StageTimingV1>) {
    for stage in incoming {
        if let Some(slot) = existing.iter_mut().find(|entry| entry.stage == stage.stage) {
            if !matches!(
                stage.stage,
                PerformanceStageV1::ModelQueue | PerformanceStageV1::ModelLoad
            ) {
                *slot = stage;
            }
        } else {
            existing.push(stage);
        }
    }
}

const ALL_STAGES: &[PerformanceStageV1] = &[
    PerformanceStageV1::CaptureFinalization,
    PerformanceStageV1::FileDecode,
    PerformanceStageV1::Vad,
    PerformanceStageV1::ModelQueue,
    PerformanceStageV1::ModelLoad,
    PerformanceStageV1::InferenceQueue,
    PerformanceStageV1::InferenceDecode,
    PerformanceStageV1::TranscriptTransform,
    PerformanceStageV1::Cleanup,
    PerformanceStageV1::VoiceCommands,
    PerformanceStageV1::SmartCorrection,
    PerformanceStageV1::HomophoneContext,
    PerformanceStageV1::SmartFormatting,
    PerformanceStageV1::SpokenStructure,
    PerformanceStageV1::SpokenNumbers,
    PerformanceStageV1::IdeContext,
    PerformanceStageV1::CliCommand,
    PerformanceStageV1::FileOutput,
    PerformanceStageV1::ClipboardPaste,
    PerformanceStageV1::FileReturn,
    PerformanceStageV1::TotalProcessing,
    PerformanceStageV1::SelectedTextCapture,
    PerformanceStageV1::InstructionCapture,
    PerformanceStageV1::InstructionAsr,
    PerformanceStageV1::SidecarSpawnLoad,
    PerformanceStageV1::Generation,
    PerformanceStageV1::ReviewReady,
    PerformanceStageV1::Apply,
    PerformanceStageV1::Undo,
    PerformanceStageV1::ReleaseToStop,
    PerformanceStageV1::ReleaseToPaste,
    PerformanceStageV1::StopPressToRelease,
    PerformanceStageV1::StopReleaseToCommand,
];

fn canonical_stages(measured: Vec<StageTimingV1>) -> Vec<StageTimingV1> {
    ALL_STAGES
        .iter()
        .map(|stage| {
            measured
                .iter()
                .find(|timing| timing.stage == *stage)
                .cloned()
                .unwrap_or_else(|| StageTimingV1::not_applicable(*stage))
        })
        .collect()
}

fn prune_completed_tx(transaction: &Transaction<'_>) -> StoreResult<()> {
    transaction
        .execute(
            "DELETE FROM completed_runs
             WHERE run_id NOT IN (
                 SELECT run_id FROM completed_runs
                 ORDER BY finished_at_ms DESC, run_id DESC LIMIT ?
             )",
            [MAX_COMPLETED_RUNS as u32],
        )
        .map_err(db_error)?;
    Ok(())
}

fn prune_resource_samples_tx(transaction: &Transaction<'_>) -> StoreResult<()> {
    // IDs are monotonically increasing but can have gaps. Find the first
    // expired row by position, then use an indexed range delete.
    transaction
        .execute(
            "DELETE FROM resource_samples
             WHERE id <= (
                 SELECT id FROM resource_samples ORDER BY id DESC LIMIT 1 OFFSET ?
             )",
            [MAX_RESOURCE_SAMPLES as u32],
        )
        .map_err(db_error)?;
    Ok(())
}

fn resource_summary_tx(
    transaction: &Transaction<'_>,
    kind: PerformanceRunKindV1,
    started_at_ms: i64,
    finished_at_ms: i64,
) -> StoreResult<ResourceSummaryV1> {
    let samples = resource_samples_tx(transaction, started_at_ms, finished_at_ms)?;
    if samples.is_empty() {
        return Ok(ResourceSummaryV1::unavailable_for(kind));
    }
    let host_cpu = samples
        .iter()
        .filter_map(|sample| sample.host.cpu_percent.value().copied())
        .collect::<Vec<_>>();
    let main_cpu = samples
        .iter()
        .filter_map(|sample| sample.main_process.cpu_percent.value().copied())
        .collect::<Vec<_>>();
    let rss = samples
        .iter()
        .filter_map(|sample| sample.main_process.rss_bytes.value().copied())
        .collect::<Vec<_>>();
    let rust_heap = samples
        .iter()
        .filter_map(|sample| sample.main_process.rust_heap_bytes.value().copied())
        .collect::<Vec<_>>();
    let ffi_heap = samples
        .iter()
        .filter_map(|sample| sample.main_process.ffi_native_heap_bytes.value().copied())
        .collect::<Vec<_>>();
    let sidecar = match kind {
        PerformanceRunKindV1::SelectedTextTransform => {
            let sidecar_cpu = samples
                .iter()
                .filter_map(|sample| sample.sidecar_process.cpu_percent.value().copied())
                .collect::<Vec<_>>();
            let sidecar_rss = samples
                .iter()
                .filter_map(|sample| sample.sidecar_process.rss_bytes.value().copied())
                .collect::<Vec<_>>();
            SidecarResourceSummaryV1 {
                cpu_percent: range_f32(&sidecar_cpu),
                rss_bytes: range_u64(&sidecar_rss),
            }
        }
        PerformanceRunKindV1::Dictation
        | PerformanceRunKindV1::FileTranscription
        | PerformanceRunKindV1::VoiceQuery => SidecarResourceSummaryV1 {
            cpu_percent: ResourceRangeV1::not_applicable(),
            rss_bytes: ResourceRangeV1::not_applicable(),
        },
    };
    Ok(ResourceSummaryV1 {
        sample_count: samples.len().try_into().unwrap_or(u32::MAX),
        host: HostResourceSummaryV1 {
            cpu_percent: range_f32(&host_cpu),
        },
        main_process: ProcessResourceSummaryV1 {
            cpu_percent: range_f32(&main_cpu),
            rss_bytes: range_u64(&rss),
            rust_heap_bytes: range_u64(&rust_heap),
            ffi_native_heap_bytes: range_u64(&ffi_heap),
        },
        sidecar_process: sidecar,
    })
}

fn resource_samples_tx(
    connection: &Connection,
    started_at_ms: i64,
    finished_at_ms: i64,
) -> StoreResult<Vec<ResourceSampleV1>> {
    let mut statement = connection
        .prepare(
            "SELECT record_version, payload_json FROM resource_samples
             WHERE observed_at_ms BETWEEN ? AND ?
             ORDER BY observed_at_ms ASC, id ASC",
        )
        .map_err(db_error)?;
    let rows = statement
        .query_map(params![started_at_ms, finished_at_ms], |row| {
            Ok((row.get::<_, u32>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(db_error)?;
    let mut samples = Vec::new();
    for row in rows {
        let (version, payload) = row.map_err(db_error)?;
        if version != RESOURCE_SAMPLE_SCHEMA_VERSION {
            continue;
        }
        samples.push(serde_json::from_str(&payload).map_err(|_| invalid_record())?);
    }
    Ok(samples)
}

fn range_f32(values: &[f32]) -> ResourceRangeV1<f32> {
    if values.is_empty() {
        return ResourceRangeV1::unavailable(UnavailableReasonV1::NoSamples);
    }
    ResourceRangeV1 {
        start: MeasurementV1::measured(values[0]),
        average: MeasurementV1::measured(
            values.iter().map(|value| f64::from(*value)).sum::<f64>() as f32 / values.len() as f32,
        ),
        peak: MeasurementV1::measured(values.iter().copied().fold(f32::NEG_INFINITY, f32::max)),
        end: MeasurementV1::measured(values[values.len() - 1]),
    }
}

fn range_u64(values: &[u64]) -> ResourceRangeV1<u64> {
    if values.is_empty() {
        return ResourceRangeV1::unavailable(UnavailableReasonV1::NoSamples);
    }
    ResourceRangeV1 {
        start: MeasurementV1::measured(values[0]),
        average: MeasurementV1::measured(
            (values.iter().map(|value| u128::from(*value)).sum::<u128>() / values.len() as u128)
                as u64,
        ),
        peak: MeasurementV1::measured(values.iter().copied().max().unwrap_or(0)),
        end: MeasurementV1::measured(values[values.len() - 1]),
    }
}

fn initial_stage(kind: PerformanceRunKindV1) -> PerformanceStageV1 {
    match kind {
        PerformanceRunKindV1::Dictation => PerformanceStageV1::CaptureFinalization,
        PerformanceRunKindV1::FileTranscription => PerformanceStageV1::FileDecode,
        PerformanceRunKindV1::SelectedTextTransform => PerformanceStageV1::SelectedTextCapture,
        PerformanceRunKindV1::VoiceQuery => PerformanceStageV1::InstructionCapture,
    }
}

const fn stage_name(stage: PerformanceStageV1) -> &'static str {
    match stage {
        PerformanceStageV1::CaptureFinalization => "captureFinalization",
        PerformanceStageV1::FileDecode => "fileDecode",
        PerformanceStageV1::Vad => "vad",
        PerformanceStageV1::ModelQueue => "modelQueue",
        PerformanceStageV1::ModelLoad => "modelLoad",
        PerformanceStageV1::InferenceQueue => "inferenceQueue",
        PerformanceStageV1::InferenceDecode => "inferenceDecode",
        PerformanceStageV1::TranscriptTransform => "transcriptTransform",
        PerformanceStageV1::Cleanup => "cleanup",
        PerformanceStageV1::VoiceCommands => "voiceCommands",
        PerformanceStageV1::SmartCorrection => "smartCorrection",
        PerformanceStageV1::HomophoneContext => "homophoneContext",
        PerformanceStageV1::SmartFormatting => "smartFormatting",
        PerformanceStageV1::SpokenStructure => "spokenStructure",
        PerformanceStageV1::SpokenNumbers => "spokenNumbers",
        PerformanceStageV1::IdeContext => "ideContext",
        PerformanceStageV1::CliCommand => "cliCommand",
        PerformanceStageV1::FileOutput => "fileOutput",
        PerformanceStageV1::ClipboardPaste => "clipboardPaste",
        PerformanceStageV1::FileReturn => "fileReturn",
        PerformanceStageV1::TotalProcessing => "totalProcessing",
        PerformanceStageV1::SelectedTextCapture => "selectedTextCapture",
        PerformanceStageV1::InstructionCapture => "instructionCapture",
        PerformanceStageV1::InstructionAsr => "instructionAsr",
        PerformanceStageV1::SidecarSpawnLoad => "sidecarSpawnLoad",
        PerformanceStageV1::Generation => "generation",
        PerformanceStageV1::ReviewReady => "reviewReady",
        PerformanceStageV1::Apply => "apply",
        PerformanceStageV1::Undo => "undo",
        PerformanceStageV1::ReleaseToStop => "releaseToStop",
        PerformanceStageV1::ReleaseToPaste => "releaseToPaste",
        PerformanceStageV1::StopPressToRelease => "stopPressToRelease",
        PerformanceStageV1::StopReleaseToCommand => "stopReleaseToCommand",
    }
}

fn valid_run_id(run_id: &str) -> bool {
    run_id.len() == 32 && run_id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn retry_operation<T>(
    operation: PerformanceStoreOperationV1,
    mut attempt: impl FnMut() -> StoreResult<T>,
) -> StoreResult<T> {
    for attempt_index in 0..MAX_OPERATION_ATTEMPTS {
        match attempt() {
            Ok(value) => return Ok(value),
            Err(error) if error.class == PerformanceStoreErrorClassV1::BusyLocked => {
                let attempts = attempt_index.saturating_add(1);
                if attempts >= MAX_OPERATION_ATTEMPTS {
                    return Err(PerformanceStoreError {
                        operation,
                        class: PerformanceStoreErrorClassV1::BusyLocked,
                        attempts,
                    });
                }
                thread::sleep(RETRY_BACKOFFS[usize::from(attempt_index)]);
            }
            Err(error) => return Err(error.for_operation(operation)),
        }
    }
    unreachable!("the bounded retry loop always returns")
}

fn unique_quarantine_path(root: &Path, stamp: i64, suffix: &str) -> PathBuf {
    for sequence in 0_u16..=u16::MAX {
        let candidate = root.join(format!("performance-{stamp}-{sequence}.{suffix}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    root.join(format!("performance-{stamp}.overflow.{suffix}"))
}

fn sqlite_sidecar_path(database: &Path, suffix: &str) -> PathBuf {
    crate::sqlite_support::sidecar_path(database, suffix)
}

fn quick_check(connection: &Connection) -> StoreResult<()> {
    let ok = crate::sqlite_support::quick_check(connection).map_err(db_error)?;
    if ok {
        Ok(())
    } else {
        Err(PerformanceStoreError::new(
            PerformanceStoreOperationV1::Initialize,
            PerformanceStoreErrorClassV1::CorruptIntegrity,
        ))
    }
}

fn validate_records(connection: &Connection) -> StoreResult<()> {
    {
        let mut active = connection
            .prepare("SELECT payload_json FROM active_runs")
            .map_err(db_error)?;
        let mut rows = active.query([]).map_err(db_error)?;
        while let Some(row) = rows.next().map_err(db_error)? {
            let payload = row
                .get_ref(0)
                .map_err(db_error)?
                .as_str()
                .map_err(|_| invalid_record())?;
            serde_json::from_str::<ActiveRunV1>(payload).map_err(|_| invalid_record())?;
        }
    }
    {
        let mut completed = connection
            .prepare("SELECT record_version, payload_json FROM completed_runs")
            .map_err(db_error)?;
        let mut rows = completed.query([]).map_err(db_error)?;
        while let Some(row) = rows.next().map_err(db_error)? {
            let version: u32 = row.get(0).map_err(db_error)?;
            if version == PERFORMANCE_RUN_SCHEMA_VERSION {
                let payload = row
                    .get_ref(1)
                    .map_err(db_error)?
                    .as_str()
                    .map_err(|_| invalid_record())?;
                serde_json::from_str::<PerformanceRunV1>(payload).map_err(|_| invalid_record())?;
            }
        }
    }
    {
        let mut samples = connection
            .prepare("SELECT record_version, payload_json FROM resource_samples")
            .map_err(db_error)?;
        let mut rows = samples.query([]).map_err(db_error)?;
        while let Some(row) = rows.next().map_err(db_error)? {
            let version: u32 = row.get(0).map_err(db_error)?;
            if version == RESOURCE_SAMPLE_SCHEMA_VERSION {
                let payload = row
                    .get_ref(1)
                    .map_err(db_error)?
                    .as_str()
                    .map_err(|_| invalid_record())?;
                serde_json::from_str::<ResourceSampleV1>(payload).map_err(|_| invalid_record())?;
            }
        }
    }
    Ok(())
}

fn now_ms() -> i64 {
    crate::sqlite_support::now_ms()
}

fn to_i64(value: u64) -> StoreResult<i64> {
    value.try_into().map_err(|_| invalid_record())
}

#[cfg(test)]
fn count(connection: &Connection, table: &str) -> StoreResult<u64> {
    let sql = format!("SELECT COUNT(*) FROM {table}");
    connection
        .query_row(&sql, [], |row| row.get::<_, i64>(0))
        .and_then(|value| {
            value.try_into().map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    0,
                    rusqlite::types::Type::Integer,
                    Box::new(error),
                )
            })
        })
        .map_err(db_error)
}

fn db_error(error: rusqlite::Error) -> PerformanceStoreError {
    let class = match error {
        rusqlite::Error::SqliteFailure(sqlite, _) => match sqlite.code {
            ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked => {
                PerformanceStoreErrorClassV1::BusyLocked
            }
            ErrorCode::DiskFull => PerformanceStoreErrorClassV1::StorageFull,
            ErrorCode::ReadOnly
            | ErrorCode::PermissionDenied
            | ErrorCode::AuthorizationForStatementDenied => PerformanceStoreErrorClassV1::ReadOnly,
            ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase => {
                PerformanceStoreErrorClassV1::CorruptIntegrity
            }
            ErrorCode::SchemaChanged => PerformanceStoreErrorClassV1::SchemaMigration,
            ErrorCode::SystemIoFailure
            | ErrorCode::CannotOpen
            | ErrorCode::FileLockingProtocolFailed
            | ErrorCode::NoLargeFileSupport => PerformanceStoreErrorClassV1::Io,
            _ => PerformanceStoreErrorClassV1::Io,
        },
        rusqlite::Error::InvalidColumnType(..)
        | rusqlite::Error::FromSqlConversionFailure(..)
        | rusqlite::Error::IntegralValueOutOfRange(..)
        | rusqlite::Error::Utf8Error(..) => PerformanceStoreErrorClassV1::InvalidRecord,
        rusqlite::Error::InvalidQuery
        | rusqlite::Error::InvalidParameterName(..)
        | rusqlite::Error::InvalidColumnName(..)
        | rusqlite::Error::InvalidColumnIndex(..) => PerformanceStoreErrorClassV1::SchemaMigration,
        _ => PerformanceStoreErrorClassV1::Io,
    };
    PerformanceStoreError::new(PerformanceStoreOperationV1::Read, class)
}

fn storage_error(error: std::io::Error) -> PerformanceStoreError {
    let class = match error.kind() {
        std::io::ErrorKind::PermissionDenied => PerformanceStoreErrorClassV1::ReadOnly,
        std::io::ErrorKind::StorageFull => PerformanceStoreErrorClassV1::StorageFull,
        _ => PerformanceStoreErrorClassV1::Io,
    };
    PerformanceStoreError::new(PerformanceStoreOperationV1::Initialize, class)
}

fn invalid_record() -> PerformanceStoreError {
    PerformanceStoreError::new(
        PerformanceStoreOperationV1::Read,
        PerformanceStoreErrorClassV1::InvalidRecord,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU8, Ordering};
    use std::time::Instant;

    fn repository() -> (tempfile::TempDir, PerformanceRepository) {
        let temp = tempfile::tempdir().unwrap();
        let repository = PerformanceRepository::initialize(temp.path().join("diagnostics"))
            .unwrap()
            .0;
        (temp, repository)
    }

    #[test]
    fn primary_connection_uses_expected_pragmas() {
        let (_temp, repository) = repository();
        let connection = repository.open().unwrap();
        let journal_mode: String = connection
            .pragma_query_value(None, "journal_mode", |row| row.get(0))
            .unwrap();
        let synchronous: i64 = connection
            .pragma_query_value(None, "synchronous", |row| row.get(0))
            .unwrap();
        let foreign_keys: i64 = connection
            .pragma_query_value(None, "foreign_keys", |row| row.get(0))
            .unwrap();
        let busy_timeout: i64 = connection
            .pragma_query_value(None, "busy_timeout", |row| row.get(0))
            .unwrap();
        assert_eq!(journal_mode, "wal");
        assert_eq!(synchronous, 1);
        assert_eq!(foreign_keys, 1);
        assert_eq!(busy_timeout, 25);
    }

    fn correlation(id: u64) -> RunCorrelationV1 {
        RunCorrelationV1::Dictation { recording_id: id }
    }

    #[test]
    fn final_inference_wait_survives_zero_preparation_queue_and_reload() {
        let (_temp, repository) = repository();
        let correlation = correlation(41);
        repository
            .begin(
                PerformanceRunKindV1::Dictation,
                correlation.clone(),
                Vec::new(),
                ContentFreeInputSummaryV1::default(),
            )
            .unwrap();
        repository
            .update_active(&correlation, |active| {
                active
                    .stages
                    .push(StageTimingV1::measured(PerformanceStageV1::ModelQueue, 0));
                active
                    .stages
                    .push(StageTimingV1::measured(PerformanceStageV1::ModelLoad, 12));
            })
            .unwrap();
        repository
            .complete(
                &correlation,
                RunOutcomeV1::Success,
                vec![
                    StageTimingV1::measured(PerformanceStageV1::InferenceQueue, 64),
                    StageTimingV1::measured(PerformanceStageV1::ModelLoad, 0),
                    StageTimingV1::measured(PerformanceStageV1::InferenceDecode, 97),
                ],
                None,
                None,
            )
            .unwrap();
        let runs = repository.list(1).unwrap();
        let stages = &runs[0].stages;
        for (stage, expected) in [
            (PerformanceStageV1::ModelQueue, 0),
            (PerformanceStageV1::ModelLoad, 12),
            (PerformanceStageV1::InferenceQueue, 64),
            (PerformanceStageV1::InferenceDecode, 97),
        ] {
            assert_eq!(
                stages
                    .iter()
                    .find(|timing| timing.stage == stage)
                    .unwrap()
                    .duration_ms,
                MeasurementV1::measured(expected),
            );
        }
    }

    fn sample(at: i64, cpu: MeasurementV1<f32>) -> ResourceSampleV1 {
        ResourceSampleV1 {
            schema_version: RESOURCE_SAMPLE_SCHEMA_VERSION,
            observed_at_ms: at,
            host: HostResourceSampleV1 {
                cpu_percent: cpu.clone(),
            },
            main_process: ProcessResourceSampleV1 {
                cpu_percent: cpu,
                rss_bytes: MeasurementV1::measured(100),
                rust_heap_bytes: MeasurementV1::measured(20),
                ffi_native_heap_bytes: MeasurementV1::measured(30),
            },
            sidecar_process: SidecarResourceSampleV1::unavailable(
                UnavailableReasonV1::DependencyPending,
            ),
        }
    }

    #[test]
    fn completed_runs_are_capped_and_completion_is_idempotent() {
        let (_temp, repository) = repository();
        for id in 1..=201 {
            repository
                .begin(
                    PerformanceRunKindV1::Dictation,
                    correlation(id),
                    Vec::new(),
                    ContentFreeInputSummaryV1::audio(1_000),
                )
                .unwrap();
            assert!(repository
                .complete(
                    &correlation(id),
                    RunOutcomeV1::Success,
                    vec![StageTimingV1::measured(
                        PerformanceStageV1::TotalProcessing,
                        id
                    )],
                    None,
                    None,
                )
                .unwrap()
                .is_some());
        }
        assert_eq!(repository.counts().unwrap(), (0, 200, 0));
        assert!(repository
            .complete(
                &correlation(201),
                RunOutcomeV1::Success,
                Vec::new(),
                None,
                None
            )
            .unwrap()
            .is_none());
    }

    #[test]
    fn resource_window_is_capped_and_summarizes_scopes() {
        let (_temp, repository) = repository();
        let active = repository
            .begin(
                PerformanceRunKindV1::Dictation,
                correlation(1),
                Vec::new(),
                ContentFreeInputSummaryV1::audio(1_000),
            )
            .unwrap();
        for index in 0..601 {
            repository
                .insert_resource_sample(&sample(
                    active.started_at_ms,
                    MeasurementV1::measured(index as f32),
                ))
                .unwrap();
        }
        let run = repository
            .complete(
                &correlation(1),
                RunOutcomeV1::Success,
                Vec::new(),
                None,
                None,
            )
            .unwrap()
            .unwrap();
        assert_eq!(repository.counts().unwrap(), (0, 1, 600));
        assert_eq!(run.resources.sample_count, 600);
        assert!(matches!(
            run.resources.sidecar_process.rss_bytes.start,
            MeasurementV1::NotApplicable
        ));
    }

    #[test]
    fn resource_writes_reuse_the_connection_and_prune_by_insertion_order_with_id_gaps() {
        let (_temp, repository) = repository();
        let initial = sample(9999, MeasurementV1::measured(0.0));
        repository.insert_resource_sample(&initial).unwrap();
        {
            let writer = repository.resource_writer.lock().unwrap();
            writer
                .as_ref()
                .unwrap()
                .execute_batch(
                    "CREATE TEMP TABLE connection_marker (marker);
                     UPDATE sqlite_sequence SET seq = 1000 WHERE name = 'resource_samples';",
                )
                .unwrap();
        }
        let writer_clone = repository.clone();
        for observed_at in 1..=MAX_RESOURCE_SAMPLES {
            writer_clone
                .insert_resource_sample(&sample(observed_at as i64, MeasurementV1::measured(0.0)))
                .unwrap();
        }
        let samples = repository.resource_window().unwrap();
        assert_eq!(samples.len(), MAX_RESOURCE_SAMPLES);
        assert_eq!(samples[0].observed_at_ms, 1);
        assert_eq!(
            samples.last().unwrap().observed_at_ms,
            MAX_RESOURCE_SAMPLES as i64
        );
        repository
            .resource_writer
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .execute("INSERT INTO connection_marker VALUES (1)", [])
            .unwrap();
    }

    #[test]
    fn clear_removes_only_diagnostics_and_invalidates_active_runs() {
        let (temp, repository) = repository();
        let unrelated = temp.path().join("logs").join("app.log");
        fs::create_dir_all(unrelated.parent().unwrap()).unwrap();
        fs::write(&unrelated, "keep").unwrap();
        repository
            .begin(
                PerformanceRunKindV1::Dictation,
                correlation(1),
                Vec::new(),
                ContentFreeInputSummaryV1::default(),
            )
            .unwrap();
        repository
            .insert_resource_sample(&sample(1, MeasurementV1::measured(0.0)))
            .unwrap();
        repository.clear().unwrap();
        assert_eq!(repository.counts().unwrap(), (0, 0, 0));
        assert!(repository
            .complete(
                &correlation(1),
                RunOutcomeV1::Success,
                Vec::new(),
                None,
                None
            )
            .unwrap()
            .is_none());
        assert_eq!(fs::read_to_string(unrelated).unwrap(), "keep");
    }

    #[test]
    fn restart_closes_stale_run_and_allows_reused_session_correlation() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("diagnostics");
        let repository = PerformanceRepository::initialize(root.clone()).unwrap().0;
        repository
            .begin(
                PerformanceRunKindV1::Dictation,
                correlation(1),
                Vec::new(),
                ContentFreeInputSummaryV1::default(),
            )
            .unwrap();
        let restarted = PerformanceRepository::initialize(root).unwrap().0;
        let interrupted = restarted.list(10).unwrap();
        assert_eq!(interrupted.len(), 1);
        assert!(matches!(
            interrupted[0].outcome,
            RunOutcomeV1::Interrupted {
                error_code: StableRunErrorV1::InterruptedByRestart,
                ..
            }
        ));

        restarted
            .begin(
                PerformanceRunKindV1::Dictation,
                correlation(1),
                Vec::new(),
                ContentFreeInputSummaryV1::default(),
            )
            .unwrap();
        restarted
            .complete(
                &correlation(1),
                RunOutcomeV1::Success,
                Vec::new(),
                None,
                None,
            )
            .unwrap();
        assert_eq!(restarted.list(10).unwrap().len(), 2);
    }

    #[test]
    fn unsupported_future_database_version_fails_without_rewriting_it() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("diagnostics");
        fs::create_dir_all(&root).unwrap();
        let db = root.join(DB_FILE);
        let connection = Connection::open(&db).unwrap();
        connection.pragma_update(None, "user_version", 99).unwrap();
        drop(connection);

        assert!(PerformanceRepository::initialize(root).is_err());
        let connection = Connection::open(db).unwrap();
        let version: u32 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, 99);
    }

    #[test]
    fn v6_migration_keeps_legacy_payload_bytes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("diagnostics");
        let repository = PerformanceRepository::initialize(root.clone()).unwrap().0;
        repository
            .begin(
                PerformanceRunKindV1::Dictation,
                correlation(78),
                Vec::new(),
                ContentFreeInputSummaryV1::default(),
            )
            .unwrap();
        let run = repository
            .complete(
                &correlation(78),
                RunOutcomeV1::Success,
                Vec::new(),
                None,
                None,
            )
            .unwrap()
            .unwrap();
        let mut old = serde_json::to_value(run).unwrap();
        old["stages"].as_array_mut().unwrap().retain(|s| {
            !["stopPressToRelease", "stopReleaseToCommand"].contains(&s["stage"].as_str().unwrap())
        });
        let payload = serde_json::to_string(&old).unwrap();
        let connection = repository.open().unwrap();
        connection
            .execute("UPDATE completed_runs SET payload_json = ?", [&payload])
            .unwrap();
        connection.pragma_update(None, "user_version", 6).unwrap();
        drop(connection);
        let migrated = PerformanceRepository::initialize(root).unwrap().0;
        let saved: String = migrated
            .open()
            .unwrap()
            .query_row("SELECT payload_json FROM completed_runs", [], |r| r.get(0))
            .unwrap();
        assert_eq!(saved, payload);
    }

    #[test]
    fn rows_written_with_the_retired_shadow_companion_still_decode() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("diagnostics");
        let repo = PerformanceRepository::initialize(root.clone()).unwrap().0;
        repo.begin(
            PerformanceRunKindV1::Dictation,
            correlation(79),
            Vec::new(),
            ContentFreeInputSummaryV1::default(),
        )
        .unwrap();
        let run = repo
            .complete(
                &correlation(79),
                RunOutcomeV1::Success,
                Vec::new(),
                None,
                None,
            )
            .unwrap()
            .unwrap();
        let mut old = serde_json::to_value(&run).unwrap();
        old["shadow"] = serde_json::json!({
            "schemaVersion": 1,
            "pressSample": 16000,
            "pauseSample": null,
            "trailingSilenceBeforePressMs": 0,
            "trailingSilenceBeforeStopMs": 500,
            "pressInputMatches": true,
            "pauseInputMatches": null,
            "previewHeldBackendAtPress": false,
            "determinism": "compared",
            "decodeMatches": false
        });
        let connection = repo.open().unwrap();
        connection
            .execute(
                "UPDATE completed_runs SET payload_json = ?",
                [serde_json::to_string(&old).unwrap()],
            )
            .unwrap();
        drop(connection);
        let reopened = PerformanceRepository::initialize(root).unwrap().0;
        let listed = reopened.list(10).unwrap();
        assert_eq!(listed, vec![run.clone()]);
        assert_eq!(reopened.get(&run.run_id).unwrap(), Some(run));
        assert!(serde_json::to_value(&listed[0])
            .unwrap()
            .get("shadow")
            .is_none());
    }

    #[test]
    fn v3_migration_preserves_absent_homophone_stage_and_persists_new_fallback() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("diagnostics");
        let repository = PerformanceRepository::initialize(root.clone()).unwrap().0;
        repository
            .begin(
                PerformanceRunKindV1::Dictation,
                correlation(91),
                Vec::new(),
                ContentFreeInputSummaryV1::default(),
            )
            .unwrap();
        let mut legacy = repository
            .complete(
                &correlation(91),
                RunOutcomeV1::Success,
                Vec::new(),
                None,
                None,
            )
            .unwrap()
            .unwrap();
        legacy
            .stages
            .retain(|timing| timing.stage != PerformanceStageV1::HomophoneContext);
        let connection = Connection::open(root.join(DB_FILE)).unwrap();
        connection
            .execute(
                "UPDATE completed_runs SET payload_json = ? WHERE run_id = ?",
                params![serde_json::to_string(&legacy).unwrap(), legacy.run_id],
            )
            .unwrap();
        connection.pragma_update(None, "user_version", 3).unwrap();
        drop(connection);
        drop(repository);

        let repository = PerformanceRepository::initialize(root.clone()).unwrap().0;
        assert_eq!(repository.list(10).unwrap(), vec![legacy.clone()]);
        let version: u32 = repository
            .open()
            .unwrap()
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, LATEST_DB_SCHEMA_VERSION);
        repository
            .begin(
                PerformanceRunKindV1::Dictation,
                correlation(92),
                Vec::new(),
                ContentFreeInputSummaryV1::default(),
            )
            .unwrap();
        let timing = StageTimingV1 {
            stage: PerformanceStageV1::HomophoneContext,
            duration_ms: MeasurementV1::measured(151),
            outcome: StageOutcomeV1::Fallback,
        };
        let completed = repository
            .complete(
                &correlation(92),
                RunOutcomeV1::Success,
                vec![timing.clone()],
                None,
                None,
            )
            .unwrap()
            .unwrap();
        drop(repository);
        let reopened = PerformanceRepository::initialize(root).unwrap().0;
        let runs = reopened.list(10).unwrap();
        assert!(runs.contains(&legacy));
        let stored = runs
            .iter()
            .find(|run| run.run_id == completed.run_id)
            .unwrap();
        assert_eq!(
            stored
                .stages
                .iter()
                .find(|entry| entry.stage == PerformanceStageV1::HomophoneContext),
            Some(&timing)
        );
    }

    #[test]
    fn v4_homophone_rows_survive_v5_and_v3_path_preserves_payloads() {
        for source_version in [3, 4, 5] {
            let temp = tempfile::tempdir().unwrap();
            let root = temp.path().join("diagnostics");
            let repository = PerformanceRepository::initialize(root.clone()).unwrap().0;
            repository
                .begin(
                    PerformanceRunKindV1::Dictation,
                    correlation(93),
                    Vec::new(),
                    ContentFreeInputSummaryV1::default(),
                )
                .unwrap();
            let timing = StageTimingV1 {
                stage: PerformanceStageV1::HomophoneContext,
                duration_ms: MeasurementV1::measured(151),
                outcome: StageOutcomeV1::Fallback,
            };
            let stages = if source_version == 4 {
                vec![timing.clone()]
            } else {
                Vec::new()
            };
            let completed = repository
                .complete(&correlation(93), RunOutcomeV1::Success, stages, None, None)
                .unwrap()
                .unwrap();
            let connection = Connection::open(root.join(DB_FILE)).unwrap();
            let before: String = connection
                .query_row(
                    "SELECT payload_json FROM completed_runs WHERE run_id = ?",
                    [&completed.run_id],
                    |row| row.get(0),
                )
                .unwrap();
            connection
                .pragma_update(None, "user_version", source_version)
                .unwrap();
            drop(connection);
            drop(repository);
            let reopened = PerformanceRepository::initialize(root.clone()).unwrap().0;
            assert_eq!(reopened.list(10).unwrap(), vec![completed.clone()]);
            let connection = Connection::open(root.join(DB_FILE)).unwrap();
            let version: u32 = connection
                .pragma_query_value(None, "user_version", |row| row.get(0))
                .unwrap();
            assert_eq!(version, LATEST_DB_SCHEMA_VERSION);
            let after: String = connection
                .query_row(
                    "SELECT payload_json FROM completed_runs WHERE run_id = ?",
                    [&completed.run_id],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(before, after, "migration must preserve all payload bytes");
            if source_version == 4 {
                assert!(completed.stages.contains(&timing));
            }
        }
    }

    #[test]
    fn v2_database_migrates_and_keeps_runs_without_release_timing() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("diagnostics");
        let repository = PerformanceRepository::initialize(root.clone()).unwrap().0;
        repository
            .begin(
                PerformanceRunKindV1::Dictation,
                correlation(81),
                Vec::new(),
                ContentFreeInputSummaryV1::default(),
            )
            .unwrap();
        let legacy = repository
            .complete(
                &correlation(81),
                RunOutcomeV1::Success,
                vec![StageTimingV1::measured(
                    PerformanceStageV1::TotalProcessing,
                    150,
                )],
                None,
                None,
            )
            .unwrap()
            .unwrap();
        drop(repository);

        // Rewrite the run as a v2 build stored it: no release stages.
        let db = root.join(DB_FILE);
        let connection = Connection::open(&db).unwrap();
        let mut stored = legacy.clone();
        stored.stages.retain(|timing| {
            !matches!(
                timing.stage,
                PerformanceStageV1::ReleaseToStop | PerformanceStageV1::ReleaseToPaste
            )
        });
        connection
            .execute(
                "UPDATE completed_runs SET payload_json = ? WHERE run_id = ?",
                params![serde_json::to_string(&stored).unwrap(), legacy.run_id],
            )
            .unwrap();
        connection.pragma_update(None, "user_version", 2).unwrap();
        drop(connection);

        let migrated = PerformanceRepository::initialize(root).unwrap().0;
        let version: u32 = migrated
            .open()
            .unwrap()
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, LATEST_DB_SCHEMA_VERSION);
        let runs = migrated.list(10).unwrap();
        assert_eq!(runs, vec![stored]);

        migrated
            .begin(
                PerformanceRunKindV1::Dictation,
                correlation(82),
                Vec::new(),
                ContentFreeInputSummaryV1::default(),
            )
            .unwrap();
        migrated
            .complete(
                &correlation(82),
                RunOutcomeV1::Success,
                vec![
                    StageTimingV1::measured(PerformanceStageV1::ReleaseToStop, 21),
                    StageTimingV1::measured(PerformanceStageV1::TotalProcessing, 150),
                    StageTimingV1::measured(PerformanceStageV1::ReleaseToPaste, 174),
                ],
                None,
                None,
            )
            .unwrap();
        let run = migrated
            .list(10)
            .unwrap()
            .into_iter()
            .find(|run| run.correlation == correlation(82))
            .unwrap();
        assert_eq!(run.stages.len(), ALL_STAGES.len());
        for (stage, expected) in [
            (PerformanceStageV1::ReleaseToStop, 21),
            (PerformanceStageV1::ReleaseToPaste, 174),
        ] {
            assert_eq!(
                run.stages
                    .iter()
                    .find(|timing| timing.stage == stage)
                    .unwrap()
                    .duration_ms,
                MeasurementV1::measured(expected),
            );
        }
    }

    #[test]
    fn v1_database_migrates_without_losing_completed_or_active_runs() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("diagnostics");
        let repository = PerformanceRepository::initialize(root.clone()).unwrap().0;
        repository
            .begin(
                PerformanceRunKindV1::Dictation,
                correlation(71),
                Vec::new(),
                ContentFreeInputSummaryV1::default(),
            )
            .unwrap();
        let completed = repository
            .complete(
                &correlation(71),
                RunOutcomeV1::Success,
                Vec::new(),
                None,
                None,
            )
            .unwrap()
            .unwrap();
        repository
            .begin(
                PerformanceRunKindV1::Dictation,
                correlation(72),
                Vec::new(),
                ContentFreeInputSummaryV1::default(),
            )
            .unwrap();
        drop(repository);

        let db = root.join(DB_FILE);
        let connection = Connection::open(&db).unwrap();
        for table in ["completed_runs", "active_runs"] {
            let payload: String = connection
                .query_row(
                    &format!("SELECT payload_json FROM {table} LIMIT 1"),
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert!(!payload.contains("queryProcess"));
        }
        connection.pragma_update(None, "user_version", 1).unwrap();
        drop(connection);

        let migrated = PerformanceRepository::initialize(root).unwrap().0;
        let connection = migrated.open().unwrap();
        let version: u32 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, LATEST_DB_SCHEMA_VERSION);
        drop(connection);
        let runs = migrated.list(10).unwrap();
        assert_eq!(runs.len(), 2);
        assert!(runs.iter().any(|run| run.run_id == completed.run_id));
        assert!(runs.iter().any(|run| matches!(
            run.outcome,
            RunOutcomeV1::Interrupted {
                error_code: StableRunErrorV1::InterruptedByRestart,
                ..
            }
        )));
    }

    #[test]
    fn voice_query_keeps_v1_run_envelope_and_canonical_stage_count() {
        let (_temp, repository) = repository();
        let correlation = RunCorrelationV1::VoiceQuery { query_pass_id: 9 };
        repository
            .begin(
                PerformanceRunKindV1::VoiceQuery,
                correlation.clone(),
                Vec::new(),
                ContentFreeInputSummaryV1::default(),
            )
            .unwrap();
        repository
            .update_active(&correlation, |active| {
                active.query_process = Some(QueryProcessSummaryV1 {
                    exit_code: Some(7),
                    stderr_present: true,
                });
            })
            .unwrap();
        let run = repository
            .complete(
                &correlation,
                RunOutcomeV1::Failed {
                    stage: PerformanceStageV1::Generation,
                    error_code: StableRunErrorV1::QueryFailed,
                },
                vec![StageTimingV1::measured(
                    PerformanceStageV1::TotalProcessing,
                    12,
                )],
                None,
                None,
            )
            .unwrap()
            .unwrap();
        assert_eq!(run.schema_version, 1);
        assert_eq!(run.stages.len(), 33);
        assert_eq!(
            run.query_process,
            Some(QueryProcessSummaryV1 {
                exit_code: Some(7),
                stderr_present: true,
            })
        );
        assert!(matches!(
            run.resources.sidecar_process.rss_bytes.start,
            MeasurementV1::NotApplicable
        ));
    }

    #[test]
    fn retry_policy_is_bounded_and_only_retries_busy_locked() {
        let attempts = AtomicU8::new(0);
        let started = Instant::now();
        let error = retry_operation(PerformanceStoreOperationV1::Begin, || {
            attempts.fetch_add(1, Ordering::SeqCst);
            Err::<(), _>(PerformanceStoreError::new(
                PerformanceStoreOperationV1::Read,
                PerformanceStoreErrorClassV1::BusyLocked,
            ))
        })
        .unwrap_err();
        assert_eq!(attempts.load(Ordering::SeqCst), MAX_OPERATION_ATTEMPTS);
        assert_eq!(error.operation, PerformanceStoreOperationV1::Begin);
        assert_eq!(error.attempts, MAX_OPERATION_ATTEMPTS);
        assert!(error.retry_exhausted());
        assert!(started.elapsed() < Duration::from_millis(500));

        let attempts = AtomicU8::new(0);
        let value = retry_operation(PerformanceStoreOperationV1::Update, || {
            let attempt = attempts.fetch_add(1, Ordering::SeqCst) + 1;
            if attempt < MAX_OPERATION_ATTEMPTS {
                Err(PerformanceStoreError::new(
                    PerformanceStoreOperationV1::Read,
                    PerformanceStoreErrorClassV1::BusyLocked,
                ))
            } else {
                Ok(41)
            }
        })
        .unwrap();
        assert_eq!(value, 41);
        assert_eq!(attempts.load(Ordering::SeqCst), MAX_OPERATION_ATTEMPTS);

        let attempts = AtomicU8::new(0);
        let error = retry_operation(PerformanceStoreOperationV1::Complete, || {
            attempts.fetch_add(1, Ordering::SeqCst);
            Err::<(), _>(PerformanceStoreError::new(
                PerformanceStoreOperationV1::Read,
                PerformanceStoreErrorClassV1::Io,
            ))
        })
        .unwrap_err();
        assert_eq!(attempts.load(Ordering::SeqCst), 1);
        assert_eq!(error.class, PerformanceStoreErrorClassV1::Io);
    }

    #[test]
    fn locked_writer_exhausts_quickly_and_a_later_begin_recovers() {
        let (_temp, repository) = repository();
        let blocker = repository.open().unwrap();
        blocker.execute_batch("BEGIN IMMEDIATE;").unwrap();
        let started = Instant::now();
        let error = repository
            .begin(
                PerformanceRunKindV1::Dictation,
                correlation(901),
                Vec::new(),
                ContentFreeInputSummaryV1::default(),
            )
            .unwrap_err();
        assert_eq!(error.class, PerformanceStoreErrorClassV1::BusyLocked);
        assert_eq!(error.attempts, MAX_OPERATION_ATTEMPTS);
        assert!(started.elapsed() < Duration::from_millis(500));
        blocker.execute_batch("ROLLBACK;").unwrap();
        assert!(repository
            .begin(
                PerformanceRunKindV1::Dictation,
                correlation(901),
                Vec::new(),
                ContentFreeInputSummaryV1::default(),
            )
            .is_ok());
    }

    #[test]
    fn corrupt_database_is_quarantined_with_sidecars_and_reinitialized() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("diagnostics");
        fs::create_dir_all(&root).unwrap();
        let db_path = root.join(DB_FILE);
        fs::write(&db_path, b"not a sqlite database").unwrap();
        fs::write(sqlite_sidecar_path(&db_path, "-wal"), b"wal evidence").unwrap();
        fs::write(sqlite_sidecar_path(&db_path, "-shm"), b"shm evidence").unwrap();

        let (repository, outcome) = PerformanceRepository::initialize(root.clone()).unwrap();
        assert!(matches!(
            outcome,
            InitializationOutcome::Reinitialized { .. }
        ));
        assert_eq!(repository.counts().unwrap(), (0, 0, 0));
        let quarantined = fs::read_dir(root.join("quarantine"))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert!(!quarantined.is_empty());
        assert!(quarantined.len() <= 3);
    }

    #[test]
    fn quarantine_preserves_database_wal_and_shm_as_separate_evidence() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("diagnostics");
        fs::create_dir_all(&root).unwrap();
        let repository = PerformanceRepository::new(root.clone());
        fs::write(&repository.db_path, b"database evidence").unwrap();
        fs::write(
            sqlite_sidecar_path(&repository.db_path, "-wal"),
            b"wal evidence",
        )
        .unwrap();
        fs::write(
            sqlite_sidecar_path(&repository.db_path, "-shm"),
            b"shm evidence",
        )
        .unwrap();

        repository.quarantine_database().unwrap();
        assert!(!repository.db_path.exists());
        assert!(!sqlite_sidecar_path(&repository.db_path, "-wal").exists());
        assert!(!sqlite_sidecar_path(&repository.db_path, "-shm").exists());
        let mut evidence = fs::read_dir(root.join("quarantine"))
            .unwrap()
            .map(|entry| fs::read(entry.unwrap().path()).unwrap())
            .collect::<Vec<_>>();
        evidence.sort();
        let mut expected = vec![
            b"database evidence".to_vec(),
            b"wal evidence".to_vec(),
            b"shm evidence".to_vec(),
        ];
        expected.sort();
        assert_eq!(evidence, expected);
    }

    #[test]
    fn explicit_recovery_does_not_quarantine_a_healthy_database() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("diagnostics");
        let (_repository, _) = PerformanceRepository::initialize(root.clone()).unwrap();
        let (_repository, outcome) = PerformanceRepository::reinitialize(root.clone()).unwrap();
        assert_eq!(outcome, InitializationOutcome::Ready);
        assert!(!root.join("quarantine").exists());
    }

    #[test]
    fn reopen_reports_corruption_without_quarantining() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("diagnostics");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join(DB_FILE), b"not a sqlite database").unwrap();

        let error = PerformanceRepository::reopen(root.clone()).unwrap_err();
        assert_eq!(error.class, PerformanceStoreErrorClassV1::CorruptIntegrity);
        assert!(root.join(DB_FILE).exists());
        assert!(!root.join("quarantine").exists());
    }

    #[test]
    fn invalid_supported_record_requires_explicit_evidence_based_reinitialization() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("diagnostics");
        let (repository, _) = PerformanceRepository::initialize(root.clone()).unwrap();
        repository
            .open()
            .unwrap()
            .execute(
                "INSERT INTO completed_runs(
                    run_id, record_version, kind, correlation_kind, correlation_id,
                    started_at_ms, finished_at_ms, outcome_code, payload_json
                 ) VALUES ('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 1, 'dictation',
                           'dictation', 1, 1, 2, 'success', 'not json')",
                [],
            )
            .unwrap();
        drop(repository);

        let error = PerformanceRepository::initialize(root.clone()).unwrap_err();
        assert_eq!(error.class, PerformanceStoreErrorClassV1::InvalidRecord);
        assert!(!root.join("quarantine").exists());

        let (recovered, outcome) = PerformanceRepository::reinitialize(root.clone()).unwrap();
        assert!(matches!(
            outcome,
            InitializationOutcome::Reinitialized { .. }
        ));
        assert_eq!(recovered.counts().unwrap(), (0, 0, 0));
        assert!(!fs::read_dir(root.join("quarantine"))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
            .is_empty());
    }

    #[test]
    fn sqlite_and_filesystem_failures_map_to_stable_safe_classes() {
        let classified = |code| {
            db_error(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(code),
                Some("private SQL and /private/path".to_string()),
            ))
        };
        assert_eq!(
            classified(rusqlite::ffi::SQLITE_BUSY).class,
            PerformanceStoreErrorClassV1::BusyLocked
        );
        assert_eq!(
            classified(rusqlite::ffi::SQLITE_FULL).class,
            PerformanceStoreErrorClassV1::StorageFull
        );
        let read_only = classified(rusqlite::ffi::SQLITE_READONLY);
        assert_eq!(read_only.class, PerformanceStoreErrorClassV1::ReadOnly);
        assert!(!read_only.to_string().contains("private"));
        assert_eq!(
            classified(rusqlite::ffi::SQLITE_IOERR).class,
            PerformanceStoreErrorClassV1::Io
        );
        assert_eq!(
            classified(rusqlite::ffi::SQLITE_CORRUPT).class,
            PerformanceStoreErrorClassV1::CorruptIntegrity
        );
        assert_eq!(
            classified(rusqlite::ffi::SQLITE_SCHEMA).class,
            PerformanceStoreErrorClassV1::SchemaMigration
        );
        assert_eq!(
            storage_error(std::io::Error::from(std::io::ErrorKind::StorageFull)).class,
            PerformanceStoreErrorClassV1::StorageFull
        );
        assert_eq!(
            storage_error(std::io::Error::from(std::io::ErrorKind::PermissionDenied)).class,
            PerformanceStoreErrorClassV1::ReadOnly
        );

        let temp = tempfile::tempdir().unwrap();
        let error = Connection::open(temp.path()).unwrap_err();
        assert_eq!(db_error(error).class, PerformanceStoreErrorClassV1::Io);
    }
}
