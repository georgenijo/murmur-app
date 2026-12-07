#![cfg(test)]

#[cfg(not(feature = "dictation-shadow"))]
pub(crate) type DictationLock = std::sync::Mutex<super::DictationState>;

#[cfg(feature = "dictation-shadow")]
pub(crate) use tracked::DictationLock;

#[cfg(feature = "dictation-shadow")]
mod tracked {
    use super::super::DictationState;
    use crate::MutexExt;
    use std::cell::Cell;
    use std::ops::{Deref, DerefMut};
    use std::ptr;
    use std::sync::atomic::{AtomicPtr, Ordering};
    use std::sync::{LockResult, Mutex, MutexGuard, PoisonError, TryLockError, TryLockResult};

    thread_local! {
        // Only the address serves as the thread's identity. It is never dereferenced.
        static THREAD_TAG: Cell<u8> = const { Cell::new(0) };
    }

    /// Track D's owner in shadow unit tests. All other builds use the std mutex directly.
    pub(crate) struct DictationLock {
        inner: Mutex<DictationState>,
        owner: AtomicPtr<u8>,
    }

    impl DictationLock {
        pub(crate) fn new(state: DictationState) -> Self {
            Self {
                inner: Mutex::new(state),
                owner: AtomicPtr::new(ptr::null_mut()),
            }
        }

        pub(crate) fn held_by_current_thread(&self) -> bool {
            THREAD_TAG.with(|tag| self.owner.load(Ordering::Relaxed) == tag.as_ptr())
        }

        pub(crate) fn lock(&self) -> LockResult<DictationGuard<'_>> {
            self.inner
                .lock()
                .map(|guard| self.track(guard))
                .map_err(|error| PoisonError::new(self.track(error.into_inner())))
        }

        pub(crate) fn try_lock(&self) -> TryLockResult<DictationGuard<'_>> {
            match self.inner.try_lock() {
                Ok(guard) => Ok(self.track(guard)),
                Err(TryLockError::Poisoned(error)) => {
                    Err(PoisonError::new(self.track(error.into_inner())).into())
                }
                Err(TryLockError::WouldBlock) => Err(TryLockError::WouldBlock),
            }
        }

        pub(crate) fn is_poisoned(&self) -> bool {
            self.inner.is_poisoned()
        }

        fn track<'a>(&'a self, inner: MutexGuard<'a, DictationState>) -> DictationGuard<'a> {
            THREAD_TAG.with(|tag| self.owner.store(tag.as_ptr(), Ordering::Relaxed));
            DictationGuard {
                inner,
                owner: &self.owner,
            }
        }
    }

    impl MutexExt<DictationState> for DictationLock {
        type Guard<'a> = DictationGuard<'a>;

        #[track_caller]
        fn lock_or_recover(&self) -> Self::Guard<'_> {
            self.track(self.inner.lock_or_recover())
        }

        fn try_lock_or_recover(&self) -> Option<Self::Guard<'_>> {
            self.inner
                .try_lock_or_recover()
                .map(|guard| self.track(guard))
        }
    }

    pub(crate) struct DictationGuard<'a> {
        inner: MutexGuard<'a, DictationState>,
        owner: &'a AtomicPtr<u8>,
    }

    impl Deref for DictationGuard<'_> {
        type Target = DictationState;

        fn deref(&self) -> &DictationState {
            &self.inner
        }
    }

    impl DerefMut for DictationGuard<'_> {
        fn deref_mut(&mut self) -> &mut DictationState {
            &mut self.inner
        }
    }

    impl Drop for DictationGuard<'_> {
        fn drop(&mut self) {
            // Clear before the inner guard unlocks and another thread can take ownership.
            self.owner.store(ptr::null_mut(), Ordering::Relaxed);
        }
    }
}
