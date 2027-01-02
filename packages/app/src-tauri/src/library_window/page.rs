//! The library's page in its window: a plain WebKit view that Tauri doesn't know. Nothing is
//! put into it, no address leads from it to the app, and it shows one library.

use std::cell::{Cell, RefCell};
use std::path::{Path, PathBuf};
use std::ptr::NonNull;
use std::rc::Rc;
use std::time::{Duration, Instant};

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, sel, DefinedClass, MainThreadMarker, MainThreadOnly, Message};
use objc2_app_kit::{
    NSAnimatablePropertyContainer, NSAnimationContext, NSApplication, NSAutoresizingMaskOptions, NSEvent, NSModalResponse, NSModalResponseOK,
    NSOpenPanel, NSResponder, NSSavePanel, NSView, NSWindow, NSWorkspace,
};
use objc2_foundation::{
    NSArray, NSData, NSDictionary, NSError, NSHTTPURLResponse, NSInteger, NSRect, NSString, NSURLQuarantinePropertiesKey, NSURLRequest, NSURLResponse,
    NSURL, NSUUID,
};
use objc2_web_kit::*;
use tauri::Url;

use super::link::ENTRANCE;
use super::rules::{way, Step, Way};

/// A file may be ready this long after a press and still open the panel.
const PRESS_COUNTS: Duration = Duration::from_secs(1);
/// How long the line above the page takes to come and to go, in seconds.
const SLIDES_IN: f64 = 0.16;
const SLIDES_OUT: f64 = 0.12;

/// What the page tells the window. It comes from WebKit, not from the page's own code.
#[derive(Debug, PartialEq, Eq)]
pub enum News {
    Shown,
    /// Nobody answered, or the library isn't there right now.
    NoAnswer,
    /// The link was used already, is too old, or doesn't count any more.
    LinkRefused,
    /// The library doesn't let this person in.
    NoAccess,
    SignIn { clicked: bool },
    /// To the person's browser, or to their mail.
    Browser(Url),
    /// What the line above the page says about files is different now (`Page::line`).
    File,
    /// A part of a file is there, or isn't there any more.
    Part { path: PathBuf, there: bool },
}

/// The line above the page, about a file with this name. One that couldn't be saved may have none.
#[derive(Debug, PartialEq, Eq)]
pub enum Line {
    Ready(String),
    NotSaved(String),
}

pub struct Rules {
    library: String,
    tell: Box<dyn Fn(News)>,
    files: RefCell<Vec<File>>,
    /// The last address that was let through, and whether a click led there.
    last: RefCell<(String, bool)>,
    /// Waits for a click in the line above the page. Only the newest.
    ready: RefCell<Option<Ready>>,
    not_saved: RefCell<Option<String>>,
}

/// A file on its way.
struct File {
    download: Retained<WKDownload>,
    clicked: bool,
    name: String,
    place: Option<Place>,
    /// WebKit doesn't hold on to it. The file arrives even if the window closes.
    _guide: Retained<Guide>,
}

/// Where it lands, and where it goes from there once it is complete.
struct Place {
    lands: PathBuf,
    end: PathBuf,
}

/// A file that has no place yet. WebKit wants an answer to each, also to those that get none.
struct Ready {
    download: Retained<WKDownload>,
    name: String,
    take: RcBlock<dyn Fn(*mut NSURL)>,
}

define_class!(
    // SAFETY: both methods only look, and then do what WebKit's do. This has no `Drop`.
    /// Remembers when somebody last pressed the mouse, Return or Space in the page. That comes
    /// from the system, so a page can't make it up.
    #[unsafe(super(WKWebView, NSView, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Cell<Option<Instant>>]
    struct View;

    impl View {
        #[unsafe(method(mouseDown:))]
        fn mouse(&self, event: &NSEvent) {
            self.ivars().set(Some(Instant::now()));
            unsafe { msg_send![super(self), mouseDown: event] }
        }

        #[unsafe(method(keyDown:))]
        fn key(&self, event: &NSEvent) {
            // kVK_Return, kVK_ANSI_KeypadEnter, kVK_Space
            if matches!(event.keyCode(), 36 | 76 | 49) && !event.isARepeat() {
                self.ivars().set(Some(Instant::now()));
            }
            unsafe { msg_send![super(self), keyDown: event] }
        }
    }
);

impl View {
    fn new(mtm: MainThreadMarker, frame: NSRect, config: &WKWebViewConfiguration) -> Retained<Self> {
        let this = mtm.alloc::<Self>().set_ivars(Cell::default());
        // SAFETY: WKWebView's own `init`.
        unsafe { msg_send![super(this), initWithFrame: frame, configuration: config] }
    }

    /// Somebody pressed something here just now, and nothing else has the keyboard or asks.
    fn was_pressed(&self, window: &NSWindow) -> bool {
        let app = NSApplication::sharedApplication(self.mtm());
        self.ivars().get().is_some_and(|at| at.elapsed() <= PRESS_COUNTS)
            && window.isKeyWindow()
            && app.modalWindow().is_none()
            && app.windows().iter().all(|window| window.attachedSheet().is_none())
    }
}

/// From now on the last press counts for nothing.
fn forget_press(view: &WKWebView) {
    if let Some(view) = view.downcast_ref::<View>() {
        view.ivars().set(None);
    }
}

define_class!(
    // SAFETY: NSObject has no rules for its subclasses, and this has no `Drop`.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Rules]
    struct Guide;

    // SAFETY: each method has the signature of its protocol.
    unsafe impl NSObjectProtocol for Guide {}

    unsafe impl WKNavigationDelegate for Guide {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn goes(&self, _: &WKWebView, action: &WKNavigationAction, decide: &DynBlock<dyn Fn(WKNavigationActionPolicy)>) {
            let file = unsafe { action.shouldPerformDownload() };
            decide.call((match self.way(action) {
                Way::Here | Way::File if file => WKNavigationActionPolicy::Download,
                Way::Here => WKNavigationActionPolicy::Allow,
                _ => WKNavigationActionPolicy::Cancel,
            },));
        }

        #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
        fn answers(&self, _: &WKWebView, answer: &WKNavigationResponse, decide: &DynBlock<dyn Fn(WKNavigationResponsePolicy)>) {
            let (response, main) = unsafe { (answer.response(), answer.isForMainFrame()) };
            let response = response.downcast_ref::<NSHTTPURLResponse>();
            let status = response.map_or(200, |response| response.statusCode());
            let entrance = || response.and_then(|response| response.URL()?.path()).is_some_and(|path| path.to_string() == ENTRANCE);
            let news = match status {
                400.. if main && status < 500 && status != 429 && entrance() => Some(News::LinkRefused),
                403 if main => Some(News::NoAccess),
                429 | 500.. if main => Some(News::NoAnswer),
                _ => None,
            };
            if let Some(news) = news {
                self.ivars().tell(news);
                return decide.call((WKNavigationResponsePolicy::Cancel,));
            }
            let file = response
                .and_then(|response| response.valueForHTTPHeaderField(&NSString::from_str("Content-Disposition")))
                .is_some_and(|how| how.to_string().trim_start().to_ascii_lowercase().starts_with("attachment"));
            decide.call((match file || !unsafe { answer.canShowMIMEType() } {
                true => WKNavigationResponsePolicy::Download,
                false => WKNavigationResponsePolicy::Allow,
            },));
        }

        /// Another page, or the same one again.
        #[unsafe(method(webView:didCommitNavigation:))]
        fn begins(&self, view: &WKWebView, _: Option<&WKNavigation>) {
            forget_press(view);
            if self.forget_files() {
                self.ivars().tell(News::File);
            }
        }

        #[unsafe(method(webView:didFinishNavigation:))]
        fn shown(&self, _: &WKWebView, _: Option<&WKNavigation>) {
            self.ivars().tell(News::Shown);
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn not_shown(&self, _: &WKWebView, _: Option<&WKNavigation>, error: &NSError) {
            self.ivars().failed(error);
        }

        /// It came only in part.
        #[unsafe(method(webView:didFailNavigation:withError:))]
        fn broken_off(&self, _: &WKWebView, _: Option<&WKNavigation>, error: &NSError) {
            self.ivars().failed(error);
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        fn ended(&self, view: &WKWebView) {
            unsafe { view.reload() };
        }

        #[unsafe(method(webView:navigationAction:didBecomeDownload:))]
        fn link_is_file(&self, _: &WKWebView, action: &WKNavigationAction, download: &WKDownload) {
            self.comes(download, clicked(action));
        }

        #[unsafe(method(webView:navigationResponse:didBecomeDownload:))]
        fn answer_is_file(&self, _: &WKWebView, answer: &WKNavigationResponse, download: &WKDownload) {
            let from = unsafe { answer.response() }.URL().and_then(|url| url.absoluteString()).map(|url| url.to_string());
            let last = self.ivars().last.borrow();
            self.comes(download, last.1 && from.as_ref() == Some(&last.0));
        }
    }

    unsafe impl WKUIDelegate for Guide {
        #[unsafe(method(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:))]
        fn records(&self, _: &WKWebView, _: &WKSecurityOrigin, _: &WKFrameInfo, _: WKMediaCaptureType, decide: &DynBlock<dyn Fn(WKPermissionDecision)>) {
            decide.call((WKPermissionDecision::Deny,));
        }

        /// There is never a second view. A link that wants a new window goes to the browser.
        #[unsafe(method_id(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        fn new_window(&self, _: &WKWebView, _: &WKWebViewConfiguration, action: &WKNavigationAction, _: &WKWindowFeatures) -> Option<Retained<WKWebView>> {
            self.way(action);
            None
        }

        #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
        fn picks_files(&self, view: &WKWebView, wanted: &WKOpenPanelParameters, _: &WKFrameInfo, take: &DynBlock<dyn Fn(*mut NSArray<NSURL>)>) {
            let Some(window) = view.window() else { return take.call((std::ptr::null_mut(),)) };
            forget_press(view);
            let panel = NSOpenPanel::openPanel(self.mtm());
            panel.setCanChooseFiles(true);
            unsafe {
                panel.setAllowsMultipleSelection(wanted.allowsMultipleSelection());
                panel.setCanChooseDirectories(wanted.allowsDirectories());
            }
            let (take, chosen) = (take.copy(), panel.clone());
            panel.beginSheetModalForWindow_completionHandler(&window, &RcBlock::new(move |said: NSModalResponse| {
                let urls = (said == NSModalResponseOK).then(|| chosen.URLs());
                take.call((urls.as_ref().map_or(std::ptr::null_mut(), |urls| Retained::as_ptr(urls).cast_mut()),));
            }));
        }
    }

    impl Guide {
        // WebKit has no documented way to refuse these. Where it doesn't ask here, it refuses by
        // itself.
        #[unsafe(method(_webView:requestDisplayCapturePermissionForOrigin:initiatedByFrame:withSystemAudio:decisionHandler:))]
        fn films_screen(&self, _: &WKWebView, _: &WKSecurityOrigin, _: &WKFrameInfo, _: Bool, decide: &DynBlock<dyn Fn(NSInteger)>) {
            decide.call((0,));
        }

        #[unsafe(method(_webView:requestGeolocationPermissionForOrigin:initiatedByFrame:decisionHandler:))]
        fn locates(&self, _: &WKWebView, _: &WKSecurityOrigin, _: &WKFrameInfo, decide: &DynBlock<dyn Fn(WKPermissionDecision)>) {
            decide.call((WKPermissionDecision::Deny,));
        }
    }

    impl Guide {
        #[unsafe(method(_webView:requestSpeechRecognitionPermissionForOrigin:decisionHandler:))]
        fn understands_speech(&self, _: &WKWebView, _: &WKSecurityOrigin, decide: &DynBlock<dyn Fn(Bool)>) {
            decide.call((Bool::NO,));
        }
    }

    unsafe impl WKDownloadDelegate for Guide {
        /// Only after a click, one at a time, and only to where the person says. The system asks
        /// before it replaces a file. WebKit forgets the click if the page first gets what it
        /// needs, so a press just before counts as well, for one panel. A file that is ready
        /// later waits for another click, in the line above the page.
        #[unsafe(method(download:decideDestinationUsingResponse:suggestedFilename:completionHandler:))]
        fn saves_file(&self, download: &WKDownload, _: &NSURLResponse, name: &NSString, take: &DynBlock<dyn Fn(*mut NSURL)>) {
            let clicked = match download.respondsToSelector(sel!(isUserInitiated)) {
                true => unsafe { download.isUserInitiated() },
                false => self.file(download, |file| file.clicked) == Some(true),
            };
            let name = file_name(&name.to_string());
            self.file(download, |file| file.name = name.clone());
            let ready = Ready { download: download.retain(), name, take: take.copy() };
            // The hidden page that renews the sign-in has no files.
            let view = unsafe { download.webView() }.filter(|view| !view.isHidden());
            let Some((view, window)) = view.and_then(|view| view.window().map(|window| (view, window))) else {
                return self.refuse(ready);
            };
            let pressed = || view.downcast_ref::<View>().is_some_and(|view| view.was_pressed(&window));
            if clicked && window.attachedSheet().is_none() || pressed() {
                forget_press(&view);
                return self.choose_place(&window, ready);
            }
            if let Some(earlier) = self.ivars().ready.replace(Some(ready)) {
                self.refuse(earlier);
            }
            self.ivars().tell(News::File);
        }

        #[unsafe(method(downloadDidFinish:))]
        fn saved_file(&self, download: &WKDownload) {
            let Some(File { name, place: Some(Place { lands, end }), .. }) = self.gone(download) else { return };
            from_the_internet(&NSURL::fileURLWithPath(&NSString::from_str(&lands.to_string_lossy())));
            if lands != end {
                if std::fs::rename(&lands, &end).is_err() {
                    return self.not_saved(name, Some(lands));
                }
                self.ivars().tell(News::Part { path: lands, there: false });
            }
        }

        #[unsafe(method(download:didFailWithError:resumeData:))]
        fn no_file(&self, download: &WKDownload, _: &NSError, _: Option<&NSData>) {
            // What was refused is gone already.
            let Some(File { name, place, .. }) = self.gone(download) else { return };
            let waits = self.ivars().ready.borrow().as_ref().is_some_and(|ready| *ready.download == *download);
            if let Some(ready) = waits.then(|| self.ivars().ready.take()).flatten() {
                self.refuse(ready);
            }
            self.not_saved(name, place.map(|place| place.lands));
        }
    }
);

/// A file that replaces another lands beside it, so that the old one stays until the new one is
/// complete. Others land where the person said: the system may let the app write only there.
fn lands_at(end: &Path) -> PathBuf {
    match std::fs::symlink_metadata(end) {
        Ok(_) => end.with_file_name(format!(".{}.download", uuid::Uuid::new_v4())),
        Err(_) => end.into(),
    }
}

/// Takes away a part that the app left when it ended. Only a file with such a name.
pub fn delete_part(path: &Path) {
    let name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default();
    let ours = name.strip_prefix('.').and_then(|name| name.strip_suffix(".download")).is_some_and(|id| uuid::Uuid::try_parse(id).is_ok());
    if ours && std::fs::symlink_metadata(path).is_ok_and(|file| file.is_file()) {
        let _ = std::fs::remove_file(path);
    }
}

/// Whether a person did it. A page can also follow a link by itself, and only the undocumented
/// name tells that.
fn clicked(action: &WKNavigationAction) -> bool {
    // SAFETY: WebKit's own call, and a documented one.
    unsafe {
        match action.respondsToSelector(sel!(_isUserInitiated)) {
            true => msg_send![action, _isUserInitiated],
            false => action.navigationType() == WKNavigationType::LinkActivated,
        }
    }
}

/// A name for a file that somebody else chose: without folders, hidden names or control marks.
fn file_name(name: &str) -> String {
    let odd = |c: char| c.is_control() || matches!(c, '/' | ':' | '\\' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}');
    let name: String = name.chars().map(|c| if odd(c) { '-' } else { c }).collect();
    let name = name.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if name.is_empty() { "download" } else { name }.into()
}

/// The system then asks before it opens the file for the first time.
fn from_the_internet(file: &NSURL) {
    // SAFETY: documented keys with their documented types.
    unsafe {
        // kLSQuarantineTypeKey, kLSQuarantineTypeOtherDownload
        let (key, kind) = (NSString::from_str("LSQuarantineType"), NSString::from_str("LSQuarantineTypeOtherDownload"));
        let mark = NSDictionary::from_slices(&[&*key], &[&*kind]);
        let _ = file.setResourceValue_forKey_error(Some(&mark), NSURLQuarantinePropertiesKey);
    }
}

impl Rules {
    fn tell(&self, news: News) {
        (self.tell)(news);
    }

    fn failed(&self, error: &NSError) {
        // WebKitErrorFrameLoadInterruptedByPolicyChange and NSURLErrorCancelled: we said no, it
        // became a download, or something else is loading instead.
        if !matches!(error.code(), 102 | -999) {
            self.tell(News::NoAnswer);
        }
    }
}

impl Guide {
    fn new(mtm: MainThreadMarker, rules: Rules) -> Retained<Self> {
        let this = mtm.alloc::<Self>().set_ivars(rules);
        // SAFETY: NSObject's own `init`.
        unsafe { msg_send![super(this), init] }
    }

    /// A file begins to come.
    fn comes(&self, download: &WKDownload, clicked: bool) {
        unsafe { download.setDelegate(Some(ProtocolObject::from_ref(self))) };
        self.ivars().files.borrow_mut().push(File { download: download.retain(), clicked, name: String::new(), place: None, _guide: self.retain() });
    }

    fn file<T>(&self, download: &WKDownload, change: impl FnOnce(&mut File) -> T) -> Option<T> {
        self.ivars().files.borrow_mut().iter_mut().find(|file| *file.download == *download).map(change)
    }

    /// It is complete, or doesn't come.
    fn gone(&self, download: &WKDownload) -> Option<File> {
        let mut files = self.ivars().files.borrow_mut();
        let at = files.iter().position(|file| *file.download == *download)?;
        Some(files.remove(at))
    }

    fn refuse(&self, ready: Ready) {
        let _file = self.gone(&ready.download); // It may be the last to hold on to this.
        ready.take.call((std::ptr::null_mut(),));
        // Else WebKit keeps hold of the storage, which then can't be deleted.
        // SAFETY: documented call on the main thread.
        unsafe { ready.download.cancel(None) };
    }

    /// What came of it goes, too. Nothing else was there.
    fn not_saved(&self, name: String, came: Option<PathBuf>) {
        if let Some(path) = came {
            let _ = std::fs::remove_file(&path);
            self.ivars().tell(News::Part { path, there: false });
        }
        self.ivars().not_saved.replace(Some(name));
        self.ivars().tell(News::File);
    }

    fn choose_place(&self, window: &NSWindow, ready: Ready) {
        let panel = NSSavePanel::savePanel(self.mtm());
        panel.setNameFieldStringValue(&NSString::from_str(&ready.name));
        let (this, chosen, ready) = (self.retain(), panel.clone(), RefCell::new(Some(ready)));
        panel.beginSheetModalForWindow_completionHandler(window, &RcBlock::new(move |said: NSModalResponse| {
            let Some(ready) = ready.take() else { return };
            let end = (said == NSModalResponseOK).then(|| chosen.URL()?.path()).flatten().map(|end| PathBuf::from(end.to_string()));
            let lands = end.and_then(|end| {
                let lands = lands_at(&end);
                // Not there any more if it broke off meanwhile.
                this.file(&ready.download, |file| {
                    file.name = end.file_name().unwrap_or_default().to_string_lossy().into();
                    file.place = Some(Place { lands: lands.clone(), end: end.clone() });
                })?;
                if lands != end {
                    this.ivars().tell(News::Part { path: lands.clone(), there: true });
                }
                Some(lands)
            });
            let Some(lands) = lands else { return this.refuse(ready) };
            let url = NSURL::fileURLWithPath(&NSString::from_str(&lands.to_string_lossy()));
            ready.take.call((Retained::as_ptr(&url).cast_mut(),));
        }));
    }

    /// Nothing waits or is said any more. Files that have a place still come.
    fn forget_files(&self) -> bool {
        let (ready, not_saved) = (self.ivars().ready.take(), self.ivars().not_saved.take());
        let said = ready.is_some() || not_saved.is_some();
        if let Some(ready) = ready {
            self.refuse(ready);
        }
        said
    }

    fn way(&self, action: &WKNavigationAction) -> Way {
        // SAFETY: documented calls. The frame that asks is missing for what we load ourselves.
        let (url, main, source) = unsafe {
            let source: Option<Retained<WKFrameInfo>> = msg_send![action, sourceFrame];
            (action.request().URL(), action.targetFrame().map(|frame| frame.isMainFrame()), source)
        };
        let clicked = clicked(action);
        let Some(url) = url.and_then(|url| url.absoluteString()).and_then(|url| Url::parse(&url.to_string()).ok()) else {
            return Way::Nowhere;
        };
        let from_frame = source.is_some_and(|frame| !unsafe { frame.isMainFrame() });
        let way = way(&self.ivars().library, &Step { url: &url, main, from_frame, clicked });
        match way {
            Way::Browser => self.ivars().tell(News::Browser(url)),
            Way::SignIn => self.ivars().tell(News::SignIn { clicked }),
            Way::Here => *self.ivars().last.borrow_mut() = (url.into(), clicked),
            Way::File | Way::Nowhere => {}
        }
        way
    }
}

/// Where a library's page keeps its things: apart from the app and from every other library.
/// Before macOS 14 there is only one place that is kept, so nothing is.
pub fn store(mtm: MainThreadMarker, id: Option<[u8; 16]>) -> Retained<WKWebsiteDataStore> {
    // SAFETY: documented calls. The identifier isn't zero, and the class has the method.
    unsafe {
        let class = objc2::class!(WKWebsiteDataStore);
        let separate = class.class_method(sel!(dataStoreForIdentifier:)).is_some();
        match id.filter(|id| separate && *id != [0; 16]) {
            Some(id) => WKWebsiteDataStore::dataStoreForIdentifier(&NSUUID::from_bytes(id), mtm),
            None => WKWebsiteDataStore::nonPersistentDataStore(mtm),
        }
    }
}

/// All of `parent` but for a line of this height at the top.
fn below(parent: &NSView, line: f64) -> NSRect {
    let mut frame = parent.bounds();
    frame.size.height -= line;
    if parent.isFlipped() {
        frame.origin.y += line;
    }
    frame
}

/// Whose names a script sees.
#[derive(Clone, Copy)]
pub enum World {
    /// The page's own.
    Page,
    /// Its elements only. The page doesn't notice, and can't change what the script uses.
    Apart,
}

/// Deletes what one library's pages kept. They have to be closed.
pub fn delete_store(id: [u8; 16], done: impl Fn(bool) + 'static) {
    let class = objc2::class!(WKWebsiteDataStore);
    let (Some(mtm), true) = (MainThreadMarker::new(), class.class_method(sel!(removeDataStoreForIdentifier:completionHandler:)).is_some()) else {
        return done(true); // Nothing was kept.
    };
    let done = RcBlock::new(move |error: *mut NSError| done(error.is_null()));
    // SAFETY: documented call, and the class has it.
    unsafe { WKWebsiteDataStore::removeDataStoreForIdentifier_completionHandler(&NSUUID::from_bytes(id), &done, mtm) };
}

pub struct Page {
    view: Retained<WKWebView>,
    // WebKit doesn't hold on to it.
    guide: Retained<Guide>,
    /// The height of the line above the view, or the one that it moves to.
    line: Rc<Cell<f64>>,
}

impl Page {
    /// Fills `parent`. `store` decides whose cookies these are. `start` runs before the page's
    /// own scripts.
    pub fn new(parent: &NSView, store: &WKWebsiteDataStore, library: &str, start: Option<&str>, tell: impl Fn(News) + 'static) -> Self {
        let mtm = parent.mtm();
        let guide = Guide::new(mtm, Rules { library: library.into(), tell: Box::new(tell), files: RefCell::default(), last: RefCell::default(), ready: RefCell::default(), not_saved: RefCell::default() });
        // SAFETY: documented calls on the main thread. The configuration is a new one.
        let view = unsafe {
            let config = WKWebViewConfiguration::new(mtm);
            config.setWebsiteDataStore(store);
            if let Some(start) = start {
                let when = WKUserScriptInjectionTime::AtDocumentStart;
                config.userContentController().addUserScript(&WKUserScript::initWithSource_injectionTime_forMainFrameOnly(mtm.alloc(), &NSString::from_str(start), when, true));
            }
            let preferences = config.preferences();
            preferences.setJavaScriptCanOpenWindowsAutomatically(false);
            if preferences.respondsToSelector(sel!(setInactiveSchedulingPolicy:)) {
                preferences.setInactiveSchedulingPolicy(WKInactiveSchedulingPolicy::None); // Saves and live changes go on behind other windows.
            }
            // A window hides before its page has saved. WebKit has no documented way to keep the
            // page from waiting a second for every step then.
            if preferences.respondsToSelector(sel!(_setHiddenPageDOMTimerThrottlingEnabled:)) {
                let _: () = msg_send![&preferences, _setHiddenPageDOMTimerThrottlingEnabled: false];
            }
            let view = View::new(mtm, parent.bounds(), &config).into_super();
            if view.respondsToSelector(sel!(setInspectable:)) {
                view.setInspectable(cfg!(debug_assertions));
            }
            view.setAutoresizingMask(NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable);
            view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*guide)));
            view.setUIDelegate(Some(ProtocolObject::from_ref(&*guide)));
            view
        };
        parent.addSubview(&view);
        Self { view, guide, line: Rc::default() }
    }

    #[allow(dead_code)] // For tests/library_window.rs.
    pub fn view(&self) -> &WKWebView {
        &self.view
    }

    pub fn load(&self, url: &Url) {
        if let Some(url) = NSURL::URLWithString(&NSString::from_str(url.as_str())) {
            unsafe { self.view.loadRequest(&NSURLRequest::requestWithURL(&url)) };
        }
    }

    /// Where the page is now, or is going.
    pub fn address(&self) -> Option<Url> {
        // SAFETY: documented call on the main thread.
        Url::parse(&unsafe { self.view.URL() }?.absoluteString()?.to_string()).ok()
    }

    pub fn line(&self) -> Option<Line> {
        let Rules { ready, not_saved, .. } = self.guide.ivars();
        let not_saved = not_saved.borrow().clone().map(Line::NotSaved);
        not_saved.or_else(|| ready.borrow().as_ref().map(|ready| Line::Ready(ready.name.clone())))
    }

    /// The button in the line. `false` if there is no line.
    pub fn press(&self) -> bool {
        let Rules { ready, not_saved, .. } = self.guide.ivars();
        if not_saved.take().is_some() {
            return true;
        }
        let window = self.view.window().filter(|window| window.attachedSheet().is_none());
        let (Some(window), true) = (window, ready.borrow().is_some()) else { return false };
        if let Some(ready) = ready.take() {
            self.guide.choose_place(&window, ready);
        }
        true
    }

    /// A second page with the same cookies, which nobody sees.
    pub fn hidden_twin(&self, library: &str, tell: impl Fn(News) + 'static) -> Option<Self> {
        // SAFETY: documented calls on the main thread.
        let (parent, store) = unsafe { (self.view.superview()?, self.view.configuration().websiteDataStore()) };
        let twin = Self::new(&parent, &store, library, None, tell);
        twin.cover(None);
        Some(twin)
    }

    pub fn reload(&self) {
        unsafe { self.view.reload() };
    }

    /// Covers the window, but for a line of this height at the top, or not at all. Over a page
    /// that is there, the line slides in and out.
    pub fn cover(&self, line: Option<f64>) {
        let Some(parent) = (unsafe { self.view.superview() }) else { return };
        let (hidden, line) = (line.is_none(), line.unwrap_or_default());
        let was = self.line.replace(line);
        if self.view.isHidden() == hidden && was == line {
            return; // The view keeps to the window's size by itself.
        }
        if self.view.isHidden() == hidden && !NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion() {
            let (view, to) = (self.view.clone(), below(&parent, line));
            let slide = RcBlock::new(move |how: NonNull<NSAnimationContext>| {
                // SAFETY: AppKit passes the one that is for this.
                unsafe { how.as_ref() }.setDuration(if line > was { SLIDES_IN } else { SLIDES_OUT });
                view.animator().setFrame(to);
            });
            let (view, at) = (self.view.clone(), self.line.clone());
            // The window may have another size by then.
            let done = RcBlock::new(move || if at.get() == line { view.setFrame(below(&parent, line)) });
            return NSAnimationContext::runAnimationGroup_completionHandler(&slide, Some(&done));
        }
        self.view.setFrame(below(&parent, line));
        if self.view.isHidden() != hidden {
            self.view.setHidden(hidden);
            if let Some(window) = self.view.window().filter(|_| !hidden) {
                window.makeFirstResponder(Some(&self.view));
            }
        }
    }

    /// Runs `body` and passes on the text it returns, now or later. `None` if the page goes.
    pub fn ask(&self, world: World, body: &str, said: impl Fn(Option<String>) + 'static) {
        let said = RcBlock::new(move |answer: *mut AnyObject, _: *mut NSError| {
            // SAFETY: WebKit passes an object or null, and keeps it while this runs.
            let answer = unsafe { answer.as_ref() }.and_then(|answer| answer.downcast_ref::<NSString>());
            said(answer.map(ToString::to_string));
        });
        // SAFETY: documented call, without arguments.
        unsafe {
            let world = match world {
                World::Page => WKContentWorld::pageWorld(self.view.mtm()),
                World::Apart => WKContentWorld::defaultClientWorld(self.view.mtm()),
            };
            self.view.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(&NSString::from_str(body), None, None, &world, Some(&said));
        }
    }
}

impl Drop for Page {
    fn drop(&mut self) {
        self.guide.forget_files();
        // SAFETY: documented calls on the main thread; `WKWebView` can't leave it.
        unsafe {
            self.view.stopLoading();
            self.view.setNavigationDelegate(None);
            self.view.setUIDelegate(None);
        }
        self.view.removeFromSuperview();
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_a_part_that_the_app_left_is_deleted() {
        let folder = std::env::temp_dir().join(format!("library-window-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&folder).unwrap();
        let end = folder.join("bread.pdf");
        assert_eq!(super::lands_at(&end), end);
        std::fs::write(&end, "x").unwrap();
        let [part, inside] = [super::lands_at(&end), super::lands_at(&end)];
        assert!(part != end && part.parent() == Some(&folder));
        let other = folder.join(".mine.download");
        std::fs::create_dir(&inside).unwrap();
        for file in [&part, &other] {
            std::fs::write(file, "x").unwrap();
        }
        for path in [&end, &part, &other, &inside] {
            super::delete_part(path);
        }
        assert_eq!([&end, &part, &other, &inside].map(|path| path.exists()), [true, false, true, true]);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_file_gets_a_plain_name() {
        for (given, name) in [
            ("bread.pdf", "bread.pdf"), ("../../.zshrc", "-..-.zshrc"), (".hidden", "hidden"), ("a/b:c\\d", "a-b-c-d"), ("photo\u{202e}gpj.app", "photo-gpj.app"), ("...", "download"),
        ] {
            assert_eq!(super::file_name(given), name);
        }
    }
}
