use serde::{Deserialize, Serialize};

pub const MEETING_STORE_SCHEMA_VERSION: u32 = 7;
pub const MAX_MEETING_PAGE_SIZE: u32 = 100;
pub const MAX_MEETING_TITLE_CHARS: usize = 200;
pub const MAX_MEETING_ATTENDEE_CHARS: usize = 200;
pub const MAX_MEETING_ATTENDEES: usize = 100;

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MeetingStoreAvailability {
    #[default]
    Unavailable,
    Available,
    Recovered,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MeetingStoreStatus {
    pub availability: MeetingStoreAvailability,
    pub schema_version: u32,
    pub session_count: u64,
    pub pending_segment_count: u64,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum MeetingSpeaker {
    Me,
    Them,
}

impl MeetingSpeaker {
    pub(crate) fn as_db(self) -> &'static str {
        match self {
            Self::Me => "me",
            Self::Them => "them",
        }
    }

    pub(crate) fn from_db(value: &str) -> rusqlite::Result<Self> {
        match value {
            "me" => Ok(Self::Me),
            "them" => Ok(Self::Them),
            _ => Err(rusqlite::Error::InvalidQuery),
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MeetingSessionStatus {
    Active,
    Complete,
    Interrupted,
    Failed,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MeetingTitleSource {
    Manual,
    Calendar,
    Generated,
}

impl MeetingTitleSource {
    pub(crate) fn as_db(self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::Calendar => "calendar",
            Self::Generated => "generated",
        }
    }

    pub(crate) fn from_db(value: &str) -> rusqlite::Result<Self> {
        match value {
            "manual" => Ok(Self::Manual),
            "calendar" => Ok(Self::Calendar),
            "generated" => Ok(Self::Generated),
            _ => Err(rusqlite::Error::InvalidQuery),
        }
    }
}

impl MeetingSessionStatus {
    pub(crate) fn as_db(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Complete => "complete",
            Self::Interrupted => "interrupted",
            Self::Failed => "failed",
        }
    }

    pub(crate) fn from_db(value: &str) -> rusqlite::Result<Self> {
        match value {
            "active" => Ok(Self::Active),
            "complete" => Ok(Self::Complete),
            "interrupted" => Ok(Self::Interrupted),
            "failed" => Ok(Self::Failed),
            _ => Err(rusqlite::Error::InvalidQuery),
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MeetingSegmentStatus {
    Pending,
    Final,
    Failed,
}

impl MeetingSegmentStatus {
    pub(crate) fn from_db(value: &str) -> rusqlite::Result<Self> {
        match value {
            "pending" => Ok(Self::Pending),
            "final" => Ok(Self::Final),
            "failed" => Ok(Self::Failed),
            _ => Err(rusqlite::Error::InvalidQuery),
        }
    }
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MeetingSession {
    pub id: String,
    pub title: Option<String>,
    pub title_source: Option<MeetingTitleSource>,
    pub attendees: Vec<String>,
    pub started_at_ms: u64,
    pub ended_at_ms: Option<u64>,
    pub status: MeetingSessionStatus,
    pub model_name: String,
    pub language: String,
    pub smart_punctuation: bool,
    pub retain_audio: bool,
    pub duration_ms: u64,
    pub segment_count: u64,
    pub preview: String,
    pub error_code: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashedMeeting {
    pub id: String,
    pub started_at_ms: u64,
    pub deleted_at_ms: u64,
    pub title: Option<String>,
    pub preview: String,
}

// The title and preview are meeting content, so Debug shows only their sizes.
impl std::fmt::Debug for TrashedMeeting {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TrashedMeeting")
            .field("started_at_ms", &self.started_at_ms)
            .field("deleted_at_ms", &self.deleted_at_ms)
            .field("has_title", &self.title.is_some())
            .field("preview_bytes", &self.preview.len())
            .finish_non_exhaustive()
    }
}

#[cfg(test)]
#[test]
fn trashed_meeting_debug_is_metadata_only() {
    const MARKER: &str = "synthetic-trash-text-582017";
    let trashed = TrashedMeeting {
        id: "trashed-meeting".into(),
        started_at_ms: 1,
        deleted_at_ms: 2,
        title: Some(MARKER.into()),
        preview: MARKER.into(),
    };
    let debug = format!("{trashed:?}");
    assert!(!debug.contains(MARKER), "{debug}");
    assert!(debug.contains("preview_bytes: 27"), "{debug}");
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveMeetingMetadataRequest {
    pub session_id: String,
    pub title: Option<String>,
    pub attendees: Vec<String>,
}

impl std::fmt::Debug for MeetingSession {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MeetingSession")
            .field("status", &self.status)
            .field("duration_ms", &self.duration_ms)
            .field("segment_count", &self.segment_count)
            .field("preview_bytes", &self.preview.len())
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MeetingSegment {
    pub id: i64,
    pub session_id: String,
    pub speaker: MeetingSpeaker,
    pub remote_speaker_id: Option<u32>,
    pub sequence: u64,
    pub start_ms: u64,
    pub end_ms: u64,
    pub status: MeetingSegmentStatus,
    pub text: String,
    pub audio_available: bool,
    pub error_code: Option<String>,
    /// The Them segment this Me segment re-recorded through the speakers.
    /// Derived from finalized text when a transcript is read; never stored.
    #[serde(default)]
    pub echo_of_segment_id: Option<i64>,
}

impl std::fmt::Debug for MeetingSegment {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MeetingSegment")
            .field("id", &self.id)
            .field("sequence", &self.sequence)
            .field("status", &self.status)
            .field("text_bytes", &self.text.len())
            .field("audio_available", &self.audio_available)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSpeakerLabel {
    pub speaker_id: u32,
    pub label: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PendingMeetingSegment {
    pub id: i64,
    pub session_id: String,
    pub speaker: MeetingSpeaker,
    pub sequence: u64,
    pub start_ms: u64,
    pub end_ms: u64,
    pub audio_relative_path: String,
    pub model_name: String,
    pub language: String,
    pub smart_punctuation: bool,
    pub retain_audio: bool,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MeetingPage {
    pub sessions: Vec<MeetingSession>,
    pub search_matches: std::collections::BTreeMap<String, Vec<MeetingSearchField>>,
    pub total: u64,
    pub offset: u64,
    pub limit: u32,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MeetingSearchField {
    Summary,
    Decision,
    ActionItem,
    OpenQuestion,
    Transcript,
    Title,
}

impl MeetingSearchField {
    pub(super) fn from_db(value: &str) -> rusqlite::Result<Self> {
        match value {
            "summary" => Ok(Self::Summary),
            "decision" => Ok(Self::Decision),
            "action_item" => Ok(Self::ActionItem),
            "open_question" => Ok(Self::OpenQuestion),
            "transcript" => Ok(Self::Transcript),
            "title" => Ok(Self::Title),
            _ => Err(rusqlite::Error::InvalidQuery),
        }
    }
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MeetingDetail {
    pub session: MeetingSession,
    pub segments: Vec<MeetingSegment>,
    pub artifact: Option<crate::meeting_artifact::MeetingArtifactV1>,
}

impl std::fmt::Debug for MeetingDetail {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MeetingDetail")
            .field("session", &self.session)
            .field("segment_count", &self.segments.len())
            .field("has_artifact", &self.artifact.is_some())
            .finish()
    }
}

#[cfg(test)]
#[test]
fn meeting_transcript_debug_is_metadata_only() {
    const MARKER: &str = "synthetic-meeting-text-316840";
    let detail: MeetingDetail = serde_json::from_value(serde_json::json!({
        "session": {
            "id": "session", "title": MARKER, "titleSource": "manual", "attendees": [MARKER],
            "startedAtMs": 0, "status": "complete", "modelName": "test-model", "language": "en",
            "smartPunctuation": true, "retainAudio": false, "durationMs": 120, "segmentCount": 1,
            "preview": MARKER
        },
        "segments": [{
            "id": 1, "sessionId": "session", "speaker": "me", "sequence": 0, "startMs": 0,
            "endMs": 120, "status": "final", "text": MARKER, "audioAvailable": false
        }]
    }))
    .unwrap();
    for debug in [format!("{detail:?}"), format!("{:?}", detail.segments[0])] {
        assert!(!debug.contains(MARKER));
    }
    assert!(serde_json::to_string(&detail).unwrap().contains(MARKER));
}
