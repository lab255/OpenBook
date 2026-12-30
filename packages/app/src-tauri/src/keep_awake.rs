//! macOS only. Keeps the Mac awake while it is plugged in and a window has the library on the
//! web, if the person chose that. The screen may still turn off, and closing the lid or
//! choosing Sleep still puts the Mac to sleep.
//!
//! macOS drops the lock itself when the process ends, however it ends. Everything else that
//! can go wrong is in the page, so a window has to ask again and again: one that has hung or
//! crashed lets go of the lock by saying nothing.

use std::collections::HashMap;
use std::ffi::{c_char, c_void};
use std::ptr;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// How long one request holds. The page asks again every minute (`KeepAwake.tsx`).
const LEASE: Duration = Duration::from_secs(5 * 60);
/// How soon it is noticed that the charger was unplugged or a window has gone quiet.
const CHECK_EVERY: Duration = Duration::from_secs(15);

/// Who wants the Mac awake, and the lock `L` while there is one.
struct Holds<L> {
    until: HashMap<String, Instant>,
    lock: Option<L>,
    watched: bool,
    over: bool,
}

impl<L> Default for Holds<L> {
    fn default() -> Self {
        Self { until: HashMap::new(), lock: None, watched: false, over: false }
    }
}

impl<L> Holds<L> {
    /// Takes or drops the lock, whichever is right now. Returns whether anybody still wants it.
    fn settle(&mut self, now: Instant, plugged_in: bool, take: impl FnOnce() -> Option<L>) -> bool {
        self.until.retain(|_, until| *until > now);
        let wanted = !self.over && !self.until.is_empty();
        if !wanted || !plugged_in {
            self.lock = None;
        } else if self.lock.is_none() {
            self.lock = take();
        }
        wanted
    }
}

#[derive(Default)]
pub struct KeepAwake(Arc<Mutex<Holds<SleepLock>>>);

impl KeepAwake {
    /// `window` has the library on the web. Holds for a while, so it has to ask again.
    pub fn hold(&self, window: &str) {
        let mut holds = lock(&self.0);
        let now = Instant::now();
        holds.until.insert(window.into(), now + LEASE);
        if !holds.settle(now, plugged_in(), SleepLock::take) || holds.watched {
            return;
        }
        let shared = self.0.clone();
        holds.watched = std::thread::Builder::new()
            .name("keep-awake".into())
            .spawn(move || loop {
                std::thread::sleep(CHECK_EVERY);
                let mut holds = lock(&shared);
                if !holds.settle(Instant::now(), plugged_in(), SleepLock::take) {
                    holds.watched = false;
                    return;
                }
            })
            .is_ok();
        if !holds.watched {
            // Nobody would notice the charger or a quiet window.
            holds.until.clear();
            holds.lock = None;
        }
    }

    /// `window` no longer wants it: turned off, off the web, reloaded or closed.
    pub fn release(&self, window: &str) {
        let mut holds = lock(&self.0);
        holds.until.remove(window);
        if holds.until.is_empty() {
            holds.lock = None;
        }
    }

    /// The app is quitting. A page that is still there can't take the lock again.
    pub fn end(&self) {
        let mut holds = lock(&self.0);
        holds.over = true;
        holds.until.clear();
        holds.lock = None;
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFStringCreateWithCString(allocator: *const c_void, text: *const c_char, encoding: u32) -> *const c_void;
    fn CFRelease(object: *const c_void);
}

#[link(name = "IOKit", kind = "framework")]
extern "C" {
    fn IOPMAssertionCreateWithName(kind: *const c_void, level: u32, name: *const c_void, id: *mut u32) -> i32;
    fn IOPMAssertionRelease(id: u32) -> i32;
    fn IOPSGetTimeRemainingEstimate() -> f64;
}

const UTF8: u32 = 0x0800_0100; // kCFStringEncodingUTF8
const LEVEL_ON: u32 = 255; // kIOPMAssertionLevelOn
const UNLIMITED: f64 = -2.0; // kIOPSTimeRemainingUnlimited

/// Whether the Mac runs on its charger. A Mac without a battery always does.
fn plugged_in() -> bool {
    // SAFETY: documented call without arguments.
    unsafe { IOPSGetTimeRemainingEstimate() == UNLIMITED }
}

/// Keeps the Mac from going to sleep because nobody is using it, until dropped.
struct SleepLock(u32);

impl SleepLock {
    fn take() -> Option<Self> {
        let mut id = 0;
        // SAFETY: documented calls with their documented types. Both strings are ours to
        // release, and the call keeps its own copies.
        let status = unsafe {
            let kind = CFStringCreateWithCString(ptr::null(), c"PreventUserIdleSystemSleep".as_ptr(), UTF8);
            // Shown to people who look up what keeps the Mac awake.
            let name = CFStringCreateWithCString(ptr::null(), c"OpenBook: the library is on the web".as_ptr(), UTF8);
            let status = if kind.is_null() || name.is_null() {
                -1
            } else {
                IOPMAssertionCreateWithName(kind, LEVEL_ON, name, &mut id)
            };
            for text in [kind, name] {
                if !text.is_null() {
                    CFRelease(text);
                }
            }
            status
        };
        if status != 0 {
            eprintln!("[awake] macOS refused to stay awake: {status:#x}");
            return None;
        }
        Some(Self(id))
    }
}

impl Drop for SleepLock {
    fn drop(&mut self) {
        // SAFETY: the id is ours and released only once.
        unsafe { IOPMAssertionRelease(self.0) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// Counts how many are held.
    struct Fake<'a>(&'a AtomicUsize);
    impl<'a> Fake<'a> {
        fn take(held: &'a AtomicUsize) -> Option<Self> {
            held.fetch_add(1, Ordering::SeqCst);
            Some(Self(held))
        }
    }
    impl Drop for Fake<'_> {
        fn drop(&mut self) {
            self.0.fetch_sub(1, Ordering::SeqCst);
        }
    }

    #[test]
    fn it_is_held_on_the_charger_only() {
        let held = AtomicUsize::new(0);
        let mut holds = Holds::default();
        let now = Instant::now();
        assert!(!holds.settle(now, true, || Fake::take(&held)));
        assert_eq!(held.load(Ordering::SeqCst), 0);

        holds.until.insert("main".into(), now + LEASE);
        for (plugged_in, expected) in [(false, 0), (true, 1), (true, 1), (false, 0), (true, 1)] {
            assert!(holds.settle(now, plugged_in, || Fake::take(&held)));
            assert_eq!(held.load(Ordering::SeqCst), expected, "plugged in: {plugged_in}");
        }
    }

    #[test]
    fn a_window_that_goes_quiet_lets_go_and_the_others_keep_it() {
        let held = AtomicUsize::new(0);
        let mut holds = Holds::default();
        let now = Instant::now();
        holds.until.insert("main".into(), now + LEASE);
        holds.until.insert("win-1".into(), now + LEASE * 2);
        assert!(holds.settle(now, true, || Fake::take(&held)));

        assert!(holds.settle(now + LEASE, true, || Fake::take(&held)));
        assert!(!holds.until.contains_key("main"));
        assert_eq!(held.load(Ordering::SeqCst), 1);

        assert!(!holds.settle(now + LEASE * 2, true, || Fake::take(&held)));
        assert_eq!(held.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn the_last_window_to_let_go_drops_it_at_once() {
        let awake = KeepAwake::default();
        awake.hold("main");
        awake.hold("win-1");
        assert_eq!(lock(&awake.0).lock.is_some(), plugged_in());
        awake.release("main");
        assert_eq!(lock(&awake.0).lock.is_some(), plugged_in());
        awake.release("win-1");
        assert!(lock(&awake.0).lock.is_none());
        awake.release("win-1");
    }

    #[test]
    fn it_can_not_be_taken_again_once_the_app_quits() {
        let awake = KeepAwake::default();
        awake.hold("main");
        awake.end();
        assert!(lock(&awake.0).lock.is_none());
        awake.hold("main");
        assert!(lock(&awake.0).lock.is_none());
    }
}
