//! macOS only. Cmd-Q, Quit in the Dock, logging out and restarting the Mac all send
//! `terminate:`, which tao never lets an app decide about: it only hears that the app is
//! ending, with the main thread already blocked. AppKit asks the app's delegate first, so
//! give tao's delegate the public method it lacks.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use objc2::runtime::{AnyObject, Imp, Sel};
use objc2::{class, ffi, msg_send, sel};
use tauri::{AppHandle, Manager};

// NSApplicationTerminateReply
const CANCEL: usize = 0;
const NOW: usize = 1;
const LATER: usize = 2;

const fn code(name: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*name)
}
/// `kAEQuitReason`: only there when the whole login session is ending ...
const QUIT_REASON: u32 = code(b"why?");
/// ... or for `kAEQuitAll`, which quits apps without ending it.
const QUIT_ALL: u32 = code(b"quia");

static APP: OnceLock<AppHandle> = OnceLock::new();
/// The Mac is waiting for our answer before it logs out or restarts.
static MAC_WAITS: AtomicBool = AtomicBool::new(false);

fn session_is_ending() -> bool {
    // SAFETY: documented calls with their documented types; messages to nil return zero.
    unsafe {
        let manager: *mut AnyObject =
            msg_send![class!(NSAppleEventManager), sharedAppleEventManager];
        let event: *mut AnyObject = msg_send![manager, currentAppleEvent];
        let reason: *mut AnyObject = msg_send![event, attributeDescriptorForKeyword: QUIT_REASON];
        if reason.is_null() {
            return false;
        }
        let reason: u32 = msg_send![reason, typeCodeValue];
        reason != QUIT_ALL
    }
}

extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: *mut AnyObject) -> usize {
    let Some(app) = APP.get() else { return NOW };
    if crate::shutdown_done() {
        return NOW;
    }
    // Logging out waits for our answer. Otherwise say no for now, so that the windows keep
    // working, and exit once everything is saved.
    // A question that is already open can't be answered while the Mac waits.
    let waits = session_is_ending() && !app.state::<crate::quit::Quit>().has_question();
    if waits {
        MAC_WAITS.store(true, Ordering::SeqCst);
    }
    crate::leave(app, crate::quit::Intent::Quit);
    if waits { LATER } else { CANCEL }
}

/// Call once on the main thread, after tao has set its delegate.
pub fn install(app: &AppHandle) {
    let _ = APP.set(app.clone());
    // SAFETY: on the main thread. The delegate lives as long as the app, and the function
    // has the signature that the type string describes.
    let added = unsafe {
        let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
        let delegate: *mut AnyObject = msg_send![ns_app, delegate];
        delegate.as_ref().is_some_and(|delegate| {
            let method: extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> usize =
                should_terminate;
            ffi::class_addMethod(
                (delegate.class() as *const objc2::runtime::AnyClass).cast_mut(),
                sel!(applicationShouldTerminate:),
                std::mem::transmute::<
                    extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> usize,
                    Imp,
                >(method),
                c"Q@:@".as_ptr(),
            )
            .as_bool()
        })
    };
    if !added {
        eprintln!("[quit] could not ask before Cmd-Q; closing the window still saves first");
    }
}

/// Tells a waiting Mac to go on or to stop logging out. `false` if none was waiting.
pub fn answer(app: &AppHandle, go: bool) -> bool {
    if !MAC_WAITS.swap(false, Ordering::SeqCst) {
        return false;
    }
    app.run_on_main_thread(move || {
        // SAFETY: documented call on the main thread, after `should_terminate` returned.
        unsafe {
            let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: () = msg_send![ns_app, replyToApplicationShouldTerminate: go];
        }
    })
    .is_ok()
}
