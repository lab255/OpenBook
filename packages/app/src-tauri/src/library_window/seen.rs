//! The window around a library's page: its title, in a colour that can be read.

use std::ffi::c_void;

use objc2::rc::Retained;
use objc2::{sel, MainThreadMarker};
use objc2_app_kit::{NSAppearance, NSAppearanceCustomization, NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSView, NSWindow, NSWindowButton};
use objc2_foundation::{NSObjectProtocol, NSString};

pub struct Window {
    window: Retained<NSWindow>,
    /// What lies under the title bar.
    pub content: Retained<NSView>,
    pub mtm: MainThreadMarker,
}

impl Window {
    /// From the web view that Tauri made in it.
    ///
    /// # Safety
    /// With a live view.
    pub unsafe fn of(view: *mut c_void) -> Option<Self> {
        let mtm = MainThreadMarker::new()?;
        let view: &NSView = unsafe { &*view.cast() };
        Some(Self { window: view.window()?, content: unsafe { view.superview() }?, mtm })
    }

    /// Beside the name, which its owner chose, the address, which can't be chosen freely.
    pub fn title(&self, address: &str, dark: bool) {
        if self.window.respondsToSelector(sel!(setSubtitle:)) {
            self.window.setSubtitle(&NSString::from_str(address));
        }
        self.title_ink(dark);
    }

    /// Only the title bar: the page goes by what the system says.
    pub fn title_ink(&self, dark: bool) {
        // SAFETY: documented calls and names.
        unsafe {
            let bar = self.window.standardWindowButton(NSWindowButton::CloseButton).and_then(|button| button.superview()).and_then(|bar| bar.superview());
            let ink = NSAppearance::appearanceNamed(if dark { NSAppearanceNameDarkAqua } else { NSAppearanceNameAqua });
            if let Some(bar) = bar {
                bar.setAppearance(ink.as_deref());
            }
        }
    }
}
