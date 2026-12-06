use std::os::fd::FromRawFd;
use std::os::unix::ffi::OsStrExt;

pub(super) fn cpu_percent() -> Option<f32> {
    None
}

pub(super) fn reset_cpu_baseline() {}

pub(super) fn on_external_power() -> bool {
    false
}

pub(crate) fn open_no_symlinks(
    path: impl AsRef<std::path::Path>,
    flags: libc::c_int,
) -> std::io::Result<std::fs::File> {
    let path = std::ffi::CString::new(path.as_ref().as_os_str().as_bytes())?;
    // O_NOFOLLOW checks only the last component. openat2 rejects symlinks
    // throughout the path, matching the meeting store's macOS policy.
    let mut how: libc::open_how = unsafe { std::mem::zeroed() };
    how.flags = (flags | libc::O_RDONLY) as u64;
    how.resolve = libc::RESOLVE_NO_SYMLINKS;
    let fd = unsafe {
        libc::syscall(
            libc::SYS_openat2,
            libc::AT_FDCWD,
            path.as_ptr(),
            &how,
            std::mem::size_of_val(&how),
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    // On success openat2 returns a new descriptor owned by this caller.
    Ok(unsafe { std::fs::File::from_raw_fd(fd as libc::c_int) })
}
