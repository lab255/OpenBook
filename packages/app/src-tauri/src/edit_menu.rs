//! macOS only. Edit > Undo and Redo send `undo:` and `redo:` along the responder chain, where
//! only WebKit's own text fields answer. The editor keeps its own history, so on a page both
//! items did nothing. The web view now answers them itself, and asks the page first.
//!
//! ⌘Z reaches the page before the menu. If the menu still gets it, the page left it alone, so
//! it goes on as before and nothing is undone twice.

use std::ffi::CString;

use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
use objc2::{class, ffi, msg_send, sel};
use tauri::WebviewWindow;

const SCRIPT: &str = include_str!("edit_menu.js");

// NSEventTypeKeyDown, NSEventModifierFlagCommand
const KEY_DOWN: usize = 10;
const COMMAND: usize = 1 << 20;

/// Chosen with ⌘Z, not with the mouse or with Return in the open menu.
fn from_shortcut() -> bool {
    // SAFETY: documented calls with their documented types, on the main thread.
    unsafe {
        let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
        let event: *mut AnyObject = msg_send![app, currentEvent];
        if event.is_null() {
            return false;
        }
        let kind: usize = msg_send![event, type];
        let flags: usize = msg_send![event, modifierFlags];
        kind == KEY_DOWN && flags & COMMAND != 0
    }
}

extern "C-unwind" fn choose(view: &AnyObject, action: Sel, sender: *mut AnyObject) {
    // SAFETY: documented calls with their documented types, on the main thread. The script is
    // autoreleased, and WebKit copies it. It accepts a missing completion handler.
    unsafe {
        if from_shortcut() {
            let next: *mut AnyObject = msg_send![view, nextResponder];
            if !next.is_null() {
                let _: bool = msg_send![next, tryToPerform: action, with: sender];
            }
            return;
        }
        let redo = if action == sel!(redo:) { "true" } else { "false" };
        let Ok(script) = CString::new(SCRIPT.replace("REDO", redo)) else { return };
        let script: *mut AnyObject =
            msg_send![class!(NSString), stringWithUTF8String: script.as_ptr()];
        let none: *mut AnyObject = std::ptr::null_mut();
        let _: *mut AnyObject = msg_send![
            view,
            performSelector: sel!(evaluateJavaScript:completionHandler:),
            withObject: script,
            withObject: none
        ];
    }
}

extern "C-unwind" fn validate(view: &AnyObject, _: Sel, item: *mut AnyObject) -> Bool {
    // SAFETY: as above. WKWebView answers for every other item, as it did before.
    unsafe {
        let action: Option<Sel> = msg_send![item, action];
        if action == Some(sel!(undo:)) || action == Some(sel!(redo:)) {
            return Bool::YES;
        }
        msg_send![view, validateUserInterfaceItem: item]
    }
}

/// Call once. Every window's web view has the same class, so one is enough.
pub fn install(window: &WebviewWindow) {
    let asked = window.with_webview(|webview| {
        type Choose = extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject);
        type Validate = extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> Bool;
        // SAFETY: on the main thread, with a live web view. Each function has the signature
        // that its type string describes.
        let added = unsafe {
            let view = webview.inner().cast::<AnyObject>();
            let class: *const AnyClass = msg_send![view, class];
            let class = class.cast_mut();
            let choose = std::mem::transmute::<Choose, Imp>(choose);
            let validate = std::mem::transmute::<Validate, Imp>(validate);
            ffi::class_addMethod(class, sel!(undo:), choose, c"v@:@".as_ptr()).as_bool()
                && ffi::class_addMethod(class, sel!(redo:), choose, c"v@:@".as_ptr()).as_bool()
                && ffi::class_addMethod(class, sel!(validateMenuItem:), validate, c"B@:@".as_ptr())
                    .as_bool()
        };
        if !added {
            eprintln!("[menu] Edit > Undo stays with text fields; the keys still work");
        }
    });
    if let Err(error) = asked {
        eprintln!("[menu] no web view for Edit > Undo: {error}");
    }
}
