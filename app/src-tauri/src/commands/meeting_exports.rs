//! Only a file published by this process may be opened from a meeting receipt.
//! Keep no history on disk and never write destination paths to diagnostics.
use std::collections::VecDeque;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const UNAVAILABLE: &str = "This export is no longer available.";
static RECENT: Mutex<VecDeque<Export>> = Mutex::new(VecDeque::new());

#[derive(Clone)]
struct Export {
    path: PathBuf,
    device: u64,
    inode: u64,
    modified: std::time::SystemTime,
    bytes: u64,
}

impl Export {
    fn matches(&self, path: &Path) -> bool {
        path.symlink_metadata().is_ok_and(|meta| {
            meta.is_file()
                && meta.dev() == self.device
                && meta.ino() == self.inode
                && meta.modified().ok() == Some(self.modified)
                && meta.len() == self.bytes
        })
    }
}

fn remember(path: &Path, meta: std::fs::Metadata) {
    let Ok(modified) = meta.modified() else {
        return;
    };
    let entry = Export {
        path: path.to_owned(),
        device: meta.dev(),
        inode: meta.ino(),
        modified,
        bytes: meta.len(),
    };
    let Ok(mut files) = RECENT.lock() else { return };
    // Two exports to one destination can finish registering out of order.
    // A superseded writer must not evict the receipt for the published file.
    if !entry.matches(path) {
        return;
    }
    files.retain(|f| f.path != path);
    files.push_front(entry);
    files.truncate(8);
}

// Record the identity of the actual output handle, before publication. A
// replacement at the same path must not inherit permission to open.
pub(crate) fn publish(
    path: &Path,
    write: impl FnOnce(&mut std::fs::File) -> Result<u64, String>,
    before_publish: impl FnOnce() -> Result<(), String>,
) -> Result<u64, String> {
    let mut identity = None;
    let bytes = super::export::publish_with(
        path,
        |file| {
            let size = write(file)?;
            identity = file.metadata().ok();
            Ok(size)
        },
        before_publish,
    )?;
    if let Some(meta) = identity {
        remember(path, meta);
    }
    Ok(bytes)
}

fn checked_export(path: &Path) -> Result<Export, String> {
    let entry = RECENT
        .lock()
        .map_err(|_| UNAVAILABLE)?
        .iter()
        .find(|f| f.path == path)
        .cloned()
        .ok_or(UNAVAILABLE)?;
    if !entry.matches(path) {
        return Err(UNAVAILABLE.into());
    }
    Ok(entry)
}

// Pass a persistent file reference to AppKit, never the replaceable pathname.
// Recheck the identity *after* resolving it, including any parent symlinks.
#[cfg(target_os = "macos")]
fn reference(export: &Export) -> Result<objc2::rc::Retained<objc2_foundation::NSURL>, String> {
    let url = objc2_foundation::NSURL::from_file_path(&export.path)
        .and_then(|url| url.fileReferenceURL())
        .filter(|url| url.isFileReferenceURL())
        .ok_or(UNAVAILABLE)?;
    let resolved = url
        .filePathURL()
        .and_then(|url| url.to_file_path())
        .ok_or(UNAVAILABLE)?;
    if !export.matches(&resolved) || !export.matches(&export.path) {
        return Err(UNAVAILABLE.into());
    }
    Ok(url)
}

#[cfg(target_os = "macos")]
fn show(export: &Export, reveal: bool) -> Result<(), String> {
    let url = reference(export)?;
    let workspace = objc2_app_kit::NSWorkspace::sharedWorkspace();
    if reveal {
        workspace.activateFileViewerSelectingURLs(&objc2_foundation::NSArray::from_retained_slice(
            &[url],
        ));
    } else if !workspace.openURL(&url) {
        return Err("No application could open this export.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn open_meeting_export(
    window: tauri::WebviewWindow,
    path: String,
    reveal: bool,
) -> Result<(), String> {
    crate::meeting_audio::require_main_window(window.label())?;
    let export = checked_export(Path::new(&path))?;
    #[cfg(target_os = "macos")]
    return show(&export, reveal);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (export, reveal);
        Err(UNAVAILABLE.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_late_registration_cannot_replace_the_winning_export() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("meeting.md");
        let replacement = dir.path().join("replacement.md");
        std::fs::write(&path, "first").unwrap();
        let earlier = path.metadata().unwrap();
        std::fs::write(&replacement, "second").unwrap();
        std::fs::rename(&replacement, &path).unwrap();
        remember(&path, path.metadata().unwrap());
        remember(&path, earlier);
        assert_eq!(checked_export(&path).unwrap().bytes, 6);
    }

    #[test]
    fn only_the_published_file_can_be_opened() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("meeting.txt");
        let other = dir.path().join("other.txt");
        std::fs::write(&path, "one").unwrap();
        std::fs::write(&other, "two").unwrap();
        assert!(checked_export(&path).is_err());
        remember(&path, path.metadata().unwrap());
        assert_eq!(checked_export(&path).unwrap().path, path);
        #[cfg(target_os = "macos")]
        let reference = super::reference(&checked_export(&path).unwrap()).unwrap();
        assert!(checked_export(&other).is_err());
        let original = dir.path().join("original.txt");
        std::fs::rename(&path, &original).unwrap();
        std::fs::rename(&other, &path).unwrap();
        #[cfg(target_os = "macos")]
        assert_eq!(
            reference
                .filePathURL()
                .unwrap()
                .to_file_path()
                .unwrap()
                .canonicalize()
                .unwrap(),
            original.canonicalize().unwrap()
        );
        assert!(checked_export(&path).is_err());
        remember(&path, path.metadata().unwrap());
        std::fs::rename(&path, &other).unwrap();
        std::os::unix::fs::symlink(&other, &path).unwrap();
        assert!(checked_export(&path).is_err());
    }
}
