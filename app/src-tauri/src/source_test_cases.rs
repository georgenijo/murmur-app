#![cfg(test)]

/// Run source fixtures in one test process so they can reuse the same analysis.
/// Report the original test name on failure and run the remaining cases too.
pub(crate) fn run(cases: &[(&str, fn())]) {
    let failures: Vec<_> = cases
        .iter()
        .filter_map(|&(name, case)| {
            std::panic::catch_unwind(case).err().map(|_| {
                eprintln!("Source fixture failed: {name}");
                name
            })
        })
        .collect();
    assert!(failures.is_empty(), "Source fixtures failed: {failures:?}");
}

macro_rules! run_cases {
    ($($case:ident),+ $(,)?) => {
        $crate::source_test_cases::run(&[$((stringify!($case), $case)),+])
    };
}
pub(crate) use run_cases;

pub(crate) mod recording {
    use std::path::Path;
    use std::sync::LazyLock;
    use syn::spanned::Spanned;

    type FunctionSpan = (String, usize, usize);

    struct RecordingSource {
        text: String,
        spans: Vec<FunctionSpan>,
        lifecycle_bridge: Option<(usize, usize)>,
    }

    // Capture the source and all probe-label spans together. The cutover tests
    // drive multiple runtime scenarios against this same file.
    static SOURCE: LazyLock<RecordingSource> = LazyLock::new(|| {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/commands/recording.rs");
        let text = std::fs::read_to_string(path).expect("recording.rs");
        let file = syn::parse_file(&text).expect("recording.rs parses");
        let mut spans = Vec::new();
        let mut lifecycle_bridge = None;
        for item in &file.items {
            match item {
                syn::Item::Fn(function) => {
                    let first = function.span().start().line;
                    let last = function.span().end().line;
                    if function.sig.ident == "handle_audio_lifecycle_events"
                        && lifecycle_bridge.is_none()
                    {
                        lifecycle_bridge = Some((first, last));
                    }
                    spans.push((function.sig.ident.to_string(), first, last));
                }
                syn::Item::Impl(implementation) => {
                    for member in &implementation.items {
                        if let syn::ImplItem::Fn(function) = member {
                            spans.push((
                                function.sig.ident.to_string(),
                                function.span().start().line,
                                function.span().end().line,
                            ));
                        }
                    }
                }
                _ => {}
            }
        }
        RecordingSource {
            text,
            spans,
            lifecycle_bridge,
        }
    });

    pub(crate) fn recording_source() -> &'static str {
        &SOURCE.text
    }

    /// Every free function and method of recording.rs as (name, first line, last line).
    pub(crate) fn fn_spans() -> &'static [FunctionSpan] {
        &SOURCE.spans
    }

    pub(crate) fn bridge_span() -> (usize, usize) {
        SOURCE
            .lifecycle_bridge
            .expect("the lifecycle bridge is in recording.rs")
    }

    /// The lines of `source` (1-based) that hold `needle`, inside the function `name`.
    pub(crate) fn lines_with(
        source: &str,
        spans: &[(String, usize, usize)],
        name: &str,
        needle: &str,
    ) -> Vec<usize> {
        let (_, first, last) = spans
            .iter()
            .find(|(candidate, _, _)| candidate == name)
            .unwrap_or_else(|| panic!("`{name}` is in recording.rs"));
        source
            .lines()
            .enumerate()
            // Only the function's own lines: scanning the whole file for every function made
            // these tests quadratic in the size of `recording.rs`.
            .skip(first.saturating_sub(1))
            .take((*last + 1).saturating_sub(*first))
            .filter(|(_, line)| line.contains(needle))
            .map(|(at, _)| at + 1)
            .collect()
    }
}
