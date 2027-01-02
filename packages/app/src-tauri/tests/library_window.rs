//! A library from the web in its window, in real WebKit. Its page finds nothing of the app, in
//! the page, a frame, an HTML block or after a redirect, and gets no microphone; the app's own
//! page is the counter-check, so that this can't pass by looking wrongly. Then the way of a
//! window from its link to its end.

#[cfg(not(target_os = "macos"))]
fn main() {}

#[cfg(target_os = "macos")]
#[allow(dead_code, unused_imports)]
#[path = "../src/library_window/mod.rs"]
mod library_window;
#[cfg(target_os = "macos")]
#[allow(dead_code, unused_imports)]
#[path = "../src/names.rs"]
mod names;
#[cfg(target_os = "macos")]
#[allow(dead_code, unused_imports)]
#[path = "../src/quit.rs"]
mod quit;
#[cfg(target_os = "macos")]
#[path = "library_window/web.rs"]
mod web;

/// What these parts use of the rest of the app.
#[cfg(target_os = "macos")]
mod terminate {
    pub fn answer(_: &tauri::AppHandle, _: bool) -> bool {
        false
    }
}
#[cfg(target_os = "macos")]
fn may_open_browser() -> bool {
    false
}

#[cfg(target_os = "macos")]
fn main() {
    mac::main();
}

#[cfg(target_os = "macos")]
mod mac {
    use std::cell::RefCell;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::{mpsc, Mutex, OnceLock};
    use std::time::{Duration, Instant};

    use block2::DynBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool, Imp, NSObject, NSObjectProtocol, ProtocolObject, Sel};
    use objc2::{class, define_class, msg_send, sel, MainThreadOnly};
    use objc2_app_kit::{NSAlertFirstButtonReturn, NSAlertSecondButtonReturn, NSModalResponseCancel, NSModalResponseOK, NSSavePanel, NSWindow};
    use objc2_foundation::{NSInteger, NSPoint, NSString, NSURL};
    use objc2_web_kit::*;
    use tauri::{AppHandle, Listener, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

    use crate::library_window::page::{store, Line, News, Page, World};
    use crate::library_window::{self as windows, link::No, seen::Window, VIEWS};
    use crate::quit;
    use crate::web::{trust, Answer, Ask, Web};

    /// What a page can find, and what the app's addresses answer. The names found, in order.
    const LOOK: &str = r#"
      const found = ['__TAURI_INTERNALS__', '__TAURI__', 'isTauri', 'ipc', '__OPENBOOK_MAC_BRIDGE__', '__TAURI_EVENT_PLUGIN_INTERNALS__'].filter((name) => name in window);
      for (const name of Object.keys(window.webkit?.messageHandlers ?? {})) found.push(`handler ${name}`);
      if (window.webkit?.messageHandlers?.ipc) found.push('handler ipc');
      await Promise.all(['ipc://localhost/secret', 'tauri://localhost/index.html', 'asset://localhost/etc/hosts', 'stand://localhost/'].map(async (url) => {
        const answer = await Promise.race([fetch(url, {method: url.startsWith('ipc') ? 'POST' : 'GET'}).then(() => true, () => false), new Promise((end) => setTimeout(end, 1500, false))]);
        if (answer) found.push(url.split(':')[0] + ':');
      }));
      return found.join(' ');
    "#;

    const BRIDGE: &str = "window.__OPENBOOK_MAC_BRIDGE__ = true;";
    const LIBRARY: &str = "https://recipes.book.cloud/";
    /// Tries, without a click, to open other pages.
    const BY_ITSELF: &str = r#"<!doctype html><body>Recipes<a id="away" href="https://example.com/itself">x</a><a id="new" target="_blank" href="https://example.com/itself">x</a><a id="mail" href="mailto:ada@example.com">x</a>
      <script>window.opened = String(window.open('https://example.com/itself')); for (const id of ['new', 'away', 'mail']) document.getElementById(id).click(); location.href = 'https://example.com/itself';</script>"#;
    /// Hands over a file without a click: `window.late` is its name. Not while it goes to another
    /// page: in the WebKit of macOS 26 that overtakes the file.
    const LATE: &str = "<script>setInterval(() => { if (!window.late) return; const link = document.body.appendChild(document.createElement('a')); link.href = URL.createObjectURL(new Blob(['late bread'])); link.download = window.late; window.late = ''; link.click(); link.remove(); }, 50);</script>";

    #[derive(Default)]
    struct Said(Mutex<Option<mpsc::Sender<String>>>);

    static GIVEN: AtomicUsize = AtomicUsize::new(0);

    #[tauri::command]
    fn secret() -> &'static str {
        GIVEN.fetch_add(1, Ordering::SeqCst);
        "the key"
    }

    /// How a page of the app's own tells the test what it found.
    #[tauri::command]
    fn say(said: State<Said>, text: String) {
        if let Some(said) = said.0.lock().unwrap().as_ref() {
            let _ = said.send(text);
        }
    }

    /// A library without the library: who has come in, whether it is there, and what it stored.
    static LINKS: AtomicUsize = AtomicUsize::new(0);
    static ASLEEP: AtomicBool = AtomicBool::new(false);
    static SHARED: AtomicBool = AtomicBool::new(false);
    static STORED: AtomicUsize = AtomicUsize::new(0);
    static GONE: AtomicUsize = AtomicUsize::new(0);
    static OLDER: AtomicBool = AtomicBool::new(false);
    /// A library from before its pages could save for a window. It tells only about its text. A
    /// field saves when it is left: two reads, and then the change.
    const OLD: &str = r#"<!doctype html><body>Travel<input><script>
      const field = document.querySelector('input');
      field.addEventListener('focusout', async () => {
        if (!field.value) return;
        field.value = '';
        for (const _ of [1, 2]) await (await fetch('/columns')).json();
        await fetch('/store', {method: 'POST'});
      });
      addEventListener('beforeunload', () => { if (!navigator.onLine) field.dispatchEvent(new FocusEvent('focusout', {bubbles: true})); });
    </script>"#;

    fn answer(Ask { host, path, cookie }: &Ask) -> Answer {
        let say = |head: &str, text: &str| Answer { head: head.into(), text: text.into(), cut: false };
        let page = |text: &str| say("200 OK\r\nContent-Type: text/html", text);
        const FILE: &str = "200 OK\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=\"bread.txt\"";
        match (host.as_str(), path.as_str()) {
            ("recipes.book.cloud", _) if ASLEEP.load(Ordering::SeqCst) => say("503 Not now", ""),
            ("recipes.book.cloud", "/") => page(&BY_ITSELF.replace("<body>", &format!("<body>{LATE}"))),
            ("recipes.book.cloud", "/bread.txt") => say(FILE, "new bread"),
            ("recipes.book.cloud", "/none.txt") => say("", ""),
            ("recipes.book.cloud", "/half.txt") => Answer { cut: true, ..say(FILE, &"new ".repeat(1000)) },
            ("recipes.book.cloud", path) => say(&format!("302 Found\r\nLocation: {}", path.trim_start_matches("/to/")), ""),
            // Only with a link, and each only once. Its page saves like the library's own.
            ("travel.book.cloud", _) if ASLEEP.load(Ordering::SeqCst) => say("503 Not now", ""),
            ("travel.book.cloud", "/store") => {
                STORED.fetch_add(1, Ordering::SeqCst);
                say("200 OK", "")
            }
            ("travel.book.cloud", "/gone") => {
                GONE.fetch_add(1, Ordering::SeqCst);
                say("200 OK", "")
            }
            ("travel.book.cloud", "/columns") => {
                std::thread::sleep(Duration::from_millis(300));
                say("200 OK\r\nContent-Type: application/json", "[]")
            }
            ("travel.book.cloud", "/") if OLDER.load(Ordering::SeqCst) => page(OLD),
            ("travel.book.cloud", "/") if cookie.contains("viewer=ada") || SHARED.load(Ordering::SeqCst) => page(&format!(
                "<!doctype html><body>Travel{LATE}<script>addEventListener('beforeunload', () => void fetch('/gone', {{method: 'POST'}})); window.openbookSave = async (run, round, seen) => {{ if (!seen) return 'saving'; if (window.stuck) return 'failed'; await new Promise((end) => setTimeout(end, 300)); return (await fetch('/store', {{method: 'POST'}})).ok ? 'saved' : 'failed'; }};</script>",
            )),
            ("travel.book.cloud", "/") => say("302 Found\r\nLocation: https://account.book.pub/sign-in", ""),
            ("travel.book.cloud", path) => match path.strip_prefix("/__obauth/callback?token=").and_then(|token| token.parse().ok()) {
                Some(token) if LINKS.compare_exchange(token, token + 1, Ordering::SeqCst, Ordering::SeqCst).is_ok() => {
                    say("302 Found\r\nLocation: /\r\nSet-Cookie: __Host-viewer=ada; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600", "")
                }
                _ => say("403 Used", ""),
            },
            // Anybody else's page looks for the app, and tells the page around it.
            _ => page(&format!("<!doctype html><script>(async () => {{{LOOK}}})().then((found) => parent.postMessage('found:' + found, '*'))</script>")),
        }
    }

    define_class!(
        // SAFETY: NSObject has no rules for its subclasses, and this has no `Drop`.
        /// Allows what the app refuses: the counter-check.
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        struct Allows;

        // SAFETY: each method has the signature of its protocol.
        unsafe impl NSObjectProtocol for Allows {}

        unsafe impl WKUIDelegate for Allows {
            #[unsafe(method(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:))]
            fn records(&self, _: &WKWebView, _: &WKSecurityOrigin, _: &WKFrameInfo, _: WKMediaCaptureType, decide: &DynBlock<dyn Fn(WKPermissionDecision)>) {
                decide.call((WKPermissionDecision::Grant,));
            }
        }

        impl Allows {
            #[unsafe(method(_webView:requestDisplayCapturePermissionForOrigin:initiatedByFrame:withSystemAudio:decisionHandler:))]
            fn films_screen(&self, _: &WKWebView, _: &WKSecurityOrigin, _: &WKFrameInfo, _: Bool, decide: &DynBlock<dyn Fn(NSInteger)>) {
                decide.call((1,));
            }
        }
    );

    thread_local!(static PAGE: RefCell<Option<Page>> = const { RefCell::new(None) });

    fn on_main<T: Send + 'static>(app: &AppHandle, run: impl FnOnce() -> T + Send + 'static) -> T {
        let (send, receive) = mpsc::channel();
        app.run_on_main_thread(move || drop(send.send(run()))).unwrap();
        receive.recv_timeout(Duration::from_secs(20)).expect("the main thread answers")
    }

    fn until(what: &str, mut there: impl FnMut() -> bool) {
        let start = Instant::now();
        while !there() {
            assert!(start.elapsed() < Duration::from_secs(20), "never: {what}");
            std::thread::sleep(Duration::from_millis(25));
        }
    }

    fn ask(app: &AppHandle, script: &str, page: fn(&dyn Fn(&Page))) -> String {
        let (send, receive) = mpsc::channel();
        let script = script.to_string();
        on_main(app, move || page(&|page| page.ask(World::Page, &script, { let send = send.clone(); move |said| drop(send.send(said)) })));
        receive.recv_timeout(Duration::from_secs(20)).expect("the page answers").expect("with a text")
    }

    fn in_page(app: &AppHandle, script: &str) -> String {
        ask(app, script, |with| PAGE.with_borrow(|page| with(page.as_ref().unwrap())))
    }

    /// The same for the page in a window of the app.
    fn in_window(app: &AppHandle, script: &str) -> String {
        ask(app, script, |with| VIEWS.with_borrow(|views| with(&views.values().next().unwrap().page)))
    }

    /// In a page that Tauri made. The answer comes over its bridge, which is open there.
    fn in_own_page(app: &AppHandle, window: &WebviewWindow, script: &str) -> String {
        let (send, receive) = mpsc::channel();
        *app.state::<Said>().0.lock().unwrap() = Some(send);
        window.eval(format!("(async () => {{ {script} }})().then(String, (e) => `failed: ${{e}}`).then((text) => window.__TAURI_INTERNALS__.invoke('say', {{text}}))")).unwrap();
        receive.recv_timeout(Duration::from_secs(20)).expect("the app's page answers")
    }

    fn step(what: &str) {
        static START: Mutex<Option<Instant>> = Mutex::new(None);
        println!("{:>5.1} s  {what}", START.lock().unwrap().get_or_insert_with(Instant::now).elapsed().as_secs_f32());
    }

    /// The app's own page has it all: looking this way does find it. The page behind a library's
    /// has one button, also at the app's own address.
    fn finds_the_app(app: &AppHandle) {
        let own = app.get_webview_window("main").unwrap();
        let found = in_own_page(app, &own, LOOK);
        for thing in ["__TAURI_INTERNALS__", "isTauri", "ipc", "__OPENBOOK_MAC_BRIDGE__", "handler ipc", "ipc:", "stand:"] {
            assert!(found.contains(thing), "{thing} is in the app's own page: {found}");
        }
        assert_eq!(in_own_page(app, &own, "return window.__TAURI_INTERNALS__.invoke('secret')"), "the key");

        let behind = app.get_webview_window("lib-recipes").unwrap();
        behind.eval("for (const name of ['secret', 'say', 'library_window_press', 'plugin:event|listen']) window.__TAURI_INTERNALS__.invoke(name, {text: 'x', event: 'x', target: {kind: 'Any'}, handler: 1}).then(() => `${name}: yes`, () => `${name}: no`).then((line) => { (window.said ??= []).push(line); });").unwrap();
        let said = || {
            let (send, receive) = mpsc::channel();
            behind.eval_with_callback("(window.said ?? []).sort().join(', ')", move |said| drop(send.send(said))).unwrap();
            receive.recv_timeout(Duration::from_secs(5)).unwrap_or_default()
        };
        until("four answers", || said().matches(':').count() == 5); // One is in a name.
        assert_eq!(said(), r#""library_window_press: yes, plugin:event|listen: no, say: no, secret: no""#);
    }

    /// The library's page finds nothing. Not in it, not in a frame, not in an HTML block.
    fn finds_nothing(app: &AppHandle) {
        assert_eq!(in_page(app, LOOK), "");
        for (sandbox, source) in [("allow-scripts allow-same-origin", ""), ("allow-scripts", ""), ("allow-scripts allow-same-origin", "https://frame.example/")] {
            let script = format!(
                r#"const frame = document.createElement('iframe');
                frame.sandbox = '{sandbox}';
                const look = {look};
                if ('{source}') frame.src = '{source}';
                else frame.srcdoc = '<script>(async () => {{' + look + '}})().then((found) => parent.postMessage("found:" + found, "*"))</' + 'script>';
                const said = new Promise((end) => addEventListener('message', ({{data}}) => end(data), {{once: true}}));
                document.body.append(frame);
                return said.finally(() => frame.remove());"#,
                look = serde_json::to_string(LOOK).unwrap()
            );
            assert_eq!(in_page(app, &script), "found:", "{sandbox} {source}");
        }
    }

    /// Mock devices, so that anybody gets one who is allowed to. Only the answer differs.
    fn gets_no_microphone(app: &AppHandle) {
        let asks = ["navigator.mediaDevices.getUserMedia({audio: true})", "navigator.mediaDevices.getUserMedia({video: true})", "navigator.mediaDevices.getDisplayMedia({video: true})"];
        let said = |ask: &str| in_page(app, &format!("return Promise.resolve().then(() => {ask}).then((stream) => {{ stream.getTracks().forEach((track) => track.stop()); return 'yes'; }}, (error) => `no: ${{error.name}}`)"));
        for ask in asks {
            assert_eq!(said(ask), "no: NotAllowedError", "{ask}");
        }
        on_main(app, || {
            PAGE.with_borrow(|page| {
                let view = page.as_ref().unwrap().view();
                let guide = unsafe { view.UIDelegate() };
                // SAFETY: NSObject's own `init`.
                let allows: Retained<Allows> = unsafe { msg_send![Allows::alloc(view.mtm()), init] };
                unsafe { view.setUIDelegate(Some(ProtocolObject::from_ref(&*allows))) };
                ALLOWED.set(Some((allows, guide)));
            })
        });
        for ask in asks {
            assert_eq!(said(ask), "yes", "the counter-check: {ask}");
        }
        on_main(app, || PAGE.with_borrow(|page| {
            let (_, guide) = ALLOWED.take().unwrap();
            unsafe { page.as_ref().unwrap().view().setUIDelegate(guide.as_deref()) };
        }));
        let place = in_page(app, "return new Promise((end) => navigator.geolocation.getCurrentPosition(() => end('yes'), (error) => end(`no: ${error.code}`)))");
        assert_eq!(place, "no: 1");
    }
    thread_local!(static ALLOWED: RefCell<Option<(Retained<Allows>, Option<Retained<ProtocolObject<dyn WKUIDelegate>>>)>> = const { RefCell::new(None) });

    /// The library's address is checked again after each redirect.
    fn stays_there(app: &AppHandle, web: &Web, news: &mpsc::Receiver<News>) {
        let wait = |wanted: &str| news.recv_timeout(Duration::from_secs(20)).unwrap_or_else(|_| panic!("no news: {wanted}"));
        let load = |url: String| on_main(app, move || PAGE.with_borrow(|page| page.as_ref().unwrap().load(&url.parse().unwrap())));
        load(format!("{LIBRARY}to/{LIBRARY}"));
        assert_eq!(wait("the page again"), News::Shown);
        assert_eq!(in_page(app, "return location.href"), LIBRARY);
        assert_eq!(in_page(app, LOOK), "", "after a redirect");

        // The shell asked for these, and no person clicked: nothing opens in the browser.
        for away in ["https://travel.book.cloud/", "https://example.com/", "https://recipes.book.cloud:8443/", "http://recipes.book.cloud/", "openbook://page/1", "https://account.book.pub/sign-in"] {
            let (before, asked) = (web.came_from().len(), web.asked().len());
            load(format!("{LIBRARY}to/{away}"));
            until("the redirect", || web.came_from().len() > before);
            std::thread::sleep(Duration::from_millis(200));
            assert_eq!(in_page(app, "return location.href"), LIBRARY, "{away}");
            if away.contains("account.book.pub") {
                assert_eq!(wait(away), News::SignIn { clicked: false });
            }
            assert_eq!(news.try_recv().ok(), None, "{away}");
            assert!(web.asked()[asked..].iter().all(|to| to == "recipes.book.cloud:443"), "nobody there is even asked: {away}");
        }

        // What a script asks for here counts as a click for WebKit. The page's own ran without one.
        assert_eq!(in_page(app, "return window.opened"), "null");
        for away in ["openbook://page/1", "tauri://localhost/", "stand://localhost/", "file:///etc/hosts", "data:text/html,x", "about:blank"] {
            assert_eq!(in_page(app, &format!("location.href = '{away}'; await new Promise((end) => setTimeout(end, 150)); return location.href")), LIBRARY, "{away}");
        }
        assert_eq!(in_page(app, "const url = URL.createObjectURL(new Blob(['x'], {type: 'text/html'})); location.href = url; await new Promise((end) => setTimeout(end, 150)); return location.href"), LIBRARY);
        assert_eq!(news.try_recv().ok(), None);

        // A link does open, in the browser. The sign-in is the app's.
        assert_eq!(in_page(app, "return String(window.open('https://example.com/new'))"), "null");
        assert_eq!(wait("a new window"), News::Browser("https://example.com/new".parse().unwrap()));
        for link in ["https://example.com/a", "http://example.com/a", "mailto:ada@example.com"] {
            in_page(app, &format!("const link = document.body.appendChild(document.createElement('a')); link.href = '{link}'; link.click(); return ''"));
            assert_eq!(wait(link), News::Browser(link.parse().unwrap()));
        }
        in_page(app, "location.href = 'https://account.book.pub/sign-in'; return ''");
        assert_eq!(wait("the sign-in"), News::SignIn { clicked: true });
        assert_eq!(in_page(app, "return location.href"), LIBRARY);
    }

    fn panel(window: &NSWindow) -> Option<Retained<NSSavePanel>> {
        window.attachedSheet()?.downcast().ok()
    }

    /// A file is saved only to where the person says, and replaces another only once it is
    /// complete.
    fn saves_files(app: &AppHandle) {
        let window = || PAGE.with_borrow(|page| page.as_ref().unwrap().view().window().unwrap());
        let line = || on_main(app, || PAGE.with_borrow(|page| page.as_ref().unwrap().line()));
        let press = || on_main(app, || PAGE.with_borrow(|page| page.as_ref().unwrap().press()));
        let ready = |name: &str| Some(Line::Ready(name.into()));
        in_page(app, "window.late = 'itself.txt'; return ''");
        until("the line", || line() == ready("itself.txt"));
        assert!(on_main(app, move || panel(&window()).is_none()), "no panel by itself");
        let folder = std::fs::canonicalize(std::env::temp_dir()).unwrap().join(format!("library-window-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&folder).unwrap();
        // Where somebody would choose to save it.
        static CHOSEN: OnceLock<String> = OnceLock::new();
        extern "C-unwind" fn chosen(_: &AnyObject, _: Sel) -> *mut NSURL {
            Retained::autorelease_return(NSURL::fileURLWithPath(&NSString::from_str(CHOSEN.get().unwrap())))
        }
        CHOSEN.set(folder.join("bread.txt").to_str().unwrap().into()).unwrap();
        // SAFETY: the function has the signature of the method.
        unsafe { class!(NSSavePanel).instance_method(sel!(URL)).unwrap().set_implementation(std::mem::transmute::<*const (), Imp>(chosen as *const ())) };
        let choose = |yes: bool| {
            until("the panel", || on_main(app, move || panel(&window()).is_some()));
            on_main(app, move || {
                let (window, panel) = (window(), panel(&window()).unwrap());
                assert_eq!(panel.nameFieldStringValue().to_string(), "bread.txt");
                window.endSheet_returnCode(&panel, if yes { NSModalResponseOK } else { NSModalResponseCancel });
            });
            until("no panel", || on_main(app, move || panel(&window()).is_none()));
        };
        let save = |href: &str, yes: bool| {
            in_page(app, &format!("const link = document.body.appendChild(document.createElement('a')); link.href = {href}; link.download = 'bread.txt'; link.click(); if (link.href.startsWith('blob:')) setTimeout(() => URL.revokeObjectURL(link.href)); link.remove(); return ''"));
            choose(yes);
        };
        let here = || -> Vec<(String, String)> {
            let mut all: Vec<_> = std::fs::read_dir(&folder).unwrap().map(|file| file.unwrap().path()).map(|path| (path.file_name().unwrap().to_string_lossy().into(), std::fs::read_to_string(path).unwrap_or_default())).collect();
            all.sort();
            all
        };
        let bread = |text: &str| vec![("bread.txt".to_string(), text.to_string())];
        let export = "URL.createObjectURL(new Blob(['an export']))";
        save(export, false);
        std::thread::sleep(Duration::from_millis(200));
        assert!(here().is_empty());
        save(export, true);
        until("the export", || here() == bread("an export"));
        until("the system knows where it is from", || {
            let marks = std::process::Command::new("/usr/bin/xattr").arg(folder.join("bread.txt")).output().unwrap();
            String::from_utf8_lossy(&marks.stdout).contains("com.apple.quarantine")
        });
        save("'/half.txt'", true);
        until("a part beside the old file", || here().len() == 2);
        until("only the old file", || here() == bread("an export"));
        until("it says so", || line() == Some(Line::NotSaved("bread.txt".into())));
        assert!(press());
        assert_eq!(line(), ready("itself.txt"), "the file that waits is next");
        save("'/bread.txt'", true);
        until("the new file", || here() == bread("new bread"));

        // Ready too late for a click: it waits for another one, and only the newest does.
        for name in ["first.txt", "bread.txt"] {
            in_page(app, &format!("window.late = '{name}'; return ''"));
            until(name, || line() == ready(name));
        }
        let seconds = std::env::var("OPENBOOK_TEST_LATE_SECONDS").ok().and_then(|text| text.parse().ok()).unwrap_or(2);
        std::thread::sleep(Duration::from_secs(seconds));
        assert!(on_main(app, move || panel(&window()).is_none()));
        assert!(press());
        choose(true);
        until("the late file", || here() == bread("late bread"));
        assert_eq!(line(), None);

        // A press just before counts too: the window's own, with the keyboard here, and once.
        static KEYBOARD: AtomicBool = AtomicBool::new(false);
        extern "C-unwind" fn keyboard(_: &AnyObject, _: Sel) -> Bool {
            KEYBOARD.load(Ordering::SeqCst).into()
        }
        // SAFETY: the function has the signature of the method.
        unsafe { class!(NSWindow).instance_method(sel!(isKeyWindow)).unwrap().set_implementation(std::mem::transmute::<*const (), Imp>(keyboard as *const ())) };
        let key = |code: u16| on_main(app, move || PAGE.with_borrow(|page| {
            let (view, none, text) = (page.as_ref().unwrap().view(), std::ptr::null::<AnyObject>(), NSString::from_str(" "));
            // SAFETY: documented calls. 10 is NSEventTypeKeyDown.
            unsafe {
                let event: Retained<AnyObject> = msg_send![class!(NSEvent), keyEventWithType: 10usize, location: NSPoint::ZERO, modifierFlags: 0usize, timestamp: 0f64, windowNumber: 0isize, context: none, characters: &*text, charactersIgnoringModifiers: &*text, isARepeat: false, keyCode: code];
                let _: () = msg_send![view, keyDown: &*event];
            }
        }));
        let late = || in_page(app, "window.late = 'bread.txt'; return ''");
        for (has_keyboard, code, wait) in [(false, 36, 0), (true, 0, 1100), (true, 36, 1100)] {
            KEYBOARD.store(has_keyboard, Ordering::SeqCst);
            key(code);
            std::thread::sleep(Duration::from_millis(wait));
            late();
            until("the line", || line() == ready("bread.txt"));
            assert!(press());
            choose(false);
        }
        // A slow machine may take longer than the second that a press counts.
        until("the panel", || {
            key(36);
            late();
            until("the panel, or the line", || line().is_some() || on_main(app, move || panel(&window()).is_some()));
            if line().is_some() {
                assert!(press());
                choose(false);
                return false;
            }
            true
        });
        choose(true);
        late();
        until("the line again", || line() == ready("bread.txt"));
        KEYBOARD.store(false, Ordering::SeqCst);
        assert!(press());
        choose(false);
        assert_eq!(line(), None);

        // It breaks off before it has a name.
        in_page(app, "const link = document.body.appendChild(document.createElement('a')); link.href = '/none.txt'; link.download = ''; link.click(); link.remove(); return ''");
        until("it says so", || line() == Some(Line::NotSaved(String::new())));
        assert!(press());

        // It can't take its place.
        std::fs::remove_file(folder.join("bread.txt")).unwrap();
        std::fs::create_dir(folder.join("bread.txt")).unwrap();
        save(export, true);
        until("it says so", || line() == Some(Line::NotSaved("bread.txt".into())));
        assert_eq!(here(), bread(""), "and nothing else is left");
        in_page(app, "window.late = 'late.txt'; return ''");
        press();
        until("a late file", || line() == ready("late.txt"));
        on_main(app, || PAGE.with_borrow(|page| page.as_ref().unwrap().reload()));
        until("no line", || line().is_none());
        std::fs::remove_dir_all(&folder).unwrap();
    }

    /// The hidden one that renews the sign-in. Both come from no other page, and say so: a link
    /// that signs somebody in is only taken then.
    fn comes_from_nowhere(app: &AppHandle, web: &Web) {
        on_main(app, || PAGE.with_borrow_mut(|page| *page = Some(page.as_ref().unwrap().hidden_twin("recipes.book.cloud", |_| {}).unwrap())));
        let before = web.came_from().len();
        on_main(app, || PAGE.with_borrow(|page| page.as_ref().unwrap().load(&LIBRARY.parse().unwrap())));
        until("the hidden page", || web.came_from().len() > before);
        assert!(before > 2);
        assert!(web.came_from().iter().filter(|site| *site != "none").count() == 0, "{:?}", web.came_from());
        on_main(app, || PAGE.set(None));
    }

    fn opening(account: Option<&str>) -> windows::Opening {
        let question = |title: &str| serde_json::json!({"title": title, "body": "", "leave": "Close"});
        serde_json::from_value(serde_json::json!({
            "address": "https://travel.book.cloud", "name": "Travel", "account": account, "behind": true,
            "look": {"dark": true, "sidebar": [30, 31, 34], "mode": "dark", "appearance": null},
            "words": {
                "opening": "Opening", "cantReach": "Can’t reach", "tryAgain": "Try Again", "cantOpen": "Can’t open", "signInAgain": "Sign in again", "signIn": "Sign In",
                "cancel": "Cancel", "fileReady": "“{file}” is ready", "save": "Save", "notSaved": "Couldn’t save “{file}”", "fileNotSaved": "Couldn’t save the file", "ok": "OK",
                "close": question("Close?"), "reload": question("Reload?"), "quit": question("Quit?"), "signOut": question("Sign out?"),
            },
        })).unwrap()
    }

    /// From the link to the end: opened, saved and closed, away and back, signed out.
    fn lives(app: &AppHandle, sign_ins: &mpsc::Receiver<String>) {
        let open = |account| tauri::async_runtime::block_on(windows::library_window_open(app.clone(), opening(account))).unwrap();
        let window = || app.webview_windows().into_values().find(|window| window.label().starts_with(windows::LABEL));
        let shown = || on_main(app, || VIEWS.with_borrow(|views| views.values().next().is_some_and(|views| !views.page.view().isHidden())));
        let words = || {
            let (send, receive) = mpsc::channel();
            window().unwrap().eval_with_callback("document.querySelector('p').textContent", move |said| drop(send.send(said))).unwrap();
            receive.recv_timeout(Duration::from_secs(5)).unwrap_or_default()
        };
        let view = || -> Vec<String> {
            let menu = app.menu().unwrap().items().unwrap().into_iter().find_map(|part| part.as_submenu().filter(|part| part.text().unwrap() == "View").cloned()).unwrap();
            menu.items().unwrap().iter().filter_map(|item| item.as_menuitem()?.text().ok()).collect()
        };

        assert!(!left().exists(), "the part that an earlier run left");
        windows::focused(app, "main", true);
        assert!(view().is_empty(), "the menu is as it always was");
        open(Some("ada"));
        until("the library", shown);
        assert_eq!(in_window(app, "return [document.body.firstChild.textContent, localStorage.getItem('theme'), sessionStorage.getItem('openbook.window'), typeof navigator.mediaDevices.getUserMedia].join(' ')"), "Travel dark 1 undefined");
        let title = on_main(app, || VIEWS.with_borrow(|views| views.values().next().unwrap().page.view().window().map(|window| (window.title().to_string(), window.subtitle().to_string()))));
        assert_eq!(title, Some(("Travel".into(), "travel.book.cloud".into())));
        let label = window().unwrap().label().to_string();
        windows::focused(app, &label, true);
        assert_eq!(view(), ["Reload", "Open in Browser"]);
        windows::focused(app, &label, false);
        assert!(view().is_empty());

        step("says when a file is ready");
        let sheet = || on_main(app, || VIEWS.with_borrow(|views| views.values().next().unwrap().page.view().window().unwrap().attachedSheet().is_some()));
        let answer = |code| on_main(app, move || {
            let window = VIEWS.with_borrow(|views| views.values().next().unwrap().page.view().window().unwrap());
            window.endSheet_returnCode(&window.attachedSheet().unwrap(), code);
        });
        let button = || window().unwrap().eval("document.querySelector('button').click()").unwrap();
        in_window(app, "window.late = 'Bread.txt'; return ''");
        until("the line", || words().contains("“Bread.txt” is ready"));
        // How far the page is below the top.
        let below = || on_main(app, || VIEWS.with_borrow(|views| {
            let view = views.values().next().unwrap().page.view();
            unsafe { view.superview() }.unwrap().bounds().size.height - view.frame().size.height
        }));
        until("the page below it", || below() == 44.0);
        button();
        until("the panel", sheet);
        answer(NSModalResponseCancel);
        until("no line", || words() == r#""""#);
        until("the page over it", || below() == 0.0);

        step("asks before it reloads what can't be saved");
        for (code, stays) in [(NSAlertFirstButtonReturn, true), (NSAlertSecondButtonReturn, false)] {
            in_window(app, "window.stuck = window.here = true; return ''");
            windows::reload(app, &label);
            until("the question", sheet);
            answer(code);
            until("no question", || !sheet());
            if stays {
                std::thread::sleep(Duration::from_millis(300));
                assert_eq!(GONE.load(Ordering::SeqCst), 0, "it says that it goes only if it does");
            }
            until("the page", || in_window(app, "return String(window.here)") == if stays { "true" } else { "undefined" });
        }
        until("the library", shown);

        step("closes only once its page has saved, and says that it goes");
        let gone = GONE.load(Ordering::SeqCst);
        quit::close(window().unwrap());
        until("closed", || window().is_none());
        assert_eq!(STORED.swap(0, Ordering::SeqCst), 1);
        until("it said so", || GONE.load(Ordering::SeqCst) > gone);

        step("an older library: what closing begins is stored first, long after the last key");
        OLDER.store(true, Ordering::SeqCst);
        open(Some("ada"));
        until("the older library", shown);
        in_window(app, "const field = document.querySelector('input'); field.value = 'Price'; field.dispatchEvent(new InputEvent('input', {bubbles: true})); return ''");
        std::thread::sleep(Duration::from_millis(1200));
        quit::close(window().unwrap());
        until("closed", || window().is_none());
        assert_eq!(STORED.load(Ordering::SeqCst), 1);
        OLDER.store(false, Ordering::SeqCst);

        step("can't reach it, and tries again");
        ASLEEP.store(true, Ordering::SeqCst);
        open(Some("ada"));
        until("no answer", || words().contains("Can’t reach"));
        ASLEEP.store(false, Ordering::SeqCst);
        window().unwrap().eval("document.querySelector('button').click()").unwrap();
        until("the library again", shown);

        step("signing out closes it, and deletes what it kept");
        assert!(tauri::async_runtime::block_on(windows::library_windows_only(app.clone(), None)));
        assert!(window().is_none());
        assert_eq!(STORED.load(Ordering::SeqCst), 2);
        let kept = || std::fs::read_to_string(list()).unwrap();
        until("nothing kept", || kept() == r#"{"windows":[],"delete":[],"parts":[]}"#);

        step("a visitor signs in first");
        open(None);
        assert_eq!(sign_ins.recv_timeout(Duration::from_secs(20)).unwrap(), r#""https://travel.book.cloud""#);
        until("no window", || window().is_none());

        step("a visitor of a shared library keeps it until they have signed in");
        SHARED.store(true, Ordering::SeqCst);
        open(None);
        until("the shared library", shown);
        let visited = window().unwrap();
        in_window(app, "location.href = 'https://account.book.pub/sign-in'; return ''");
        assert_eq!(sign_ins.recv_timeout(Duration::from_secs(20)).unwrap(), r#""https://travel.book.cloud""#);
        std::thread::sleep(Duration::from_millis(200));
        assert!(app.get_webview_window(visited.label()).is_some());
        open(Some("ada"));
        until("the visitor’s window closed", || app.get_webview_window(visited.label()).is_none());
        assert_eq!(STORED.load(Ordering::SeqCst), 3, "after its page has saved");
        until("the library", shown);
        assert!(tauri::async_runtime::block_on(windows::library_windows_only(app.clone(), None)));
        until("nothing kept", || kept() == r#"{"windows":[],"delete":[],"parts":[]}"#);
    }

    fn list() -> PathBuf {
        std::env::temp_dir().join(format!("library-windows-{}.json", std::process::id()))
    }

    /// A part of a file, as if the app had ended while it came.
    fn left() -> PathBuf {
        std::env::temp_dir().join(format!(".0c7a3f5e-3b1f-4c55-9d1a-{:012}.download", std::process::id()))
    }

    fn checks(app: &AppHandle, web: &Web, news: &mpsc::Receiver<News>, sign_ins: &mpsc::Receiver<String>) {
        step("the app's own page, and the one behind a library's");
        finds_the_app(app);
        let wait = |wanted: &str| news.recv_timeout(Duration::from_secs(20)).unwrap_or_else(|_| panic!("no news: {wanted}"));
        let load = || on_main(app, || PAGE.with_borrow(|page| page.as_ref().unwrap().load(&LIBRARY.parse().unwrap())));
        load();
        assert_eq!(wait("nobody trusts this certificate"), News::NoAnswer);
        on_main(app, || PAGE.with_borrow(|page| {
            let view = page.as_ref().unwrap().view();
            // SAFETY: documented calls. WebKit looks once which methods there are.
            unsafe {
                let guide = view.navigationDelegate().unwrap();
                let object: &AnyObject = (*guide).as_ref();
                trust(object.class());
                view.setNavigationDelegate(None);
                view.setNavigationDelegate(Some(&guide));
            }
        }));
        load();
        assert_eq!(wait("the page"), News::Shown);
        assert_eq!(news.try_recv().ok(), None, "nothing opened by itself");
        step("the library's page finds nothing");
        finds_nothing(app);
        assert!(web.asked().contains(&"frame.example:443".to_string()), "the stand-in sees where a page goes");
        step("no microphone, camera, screen or place");
        gets_no_microphone(app);
        step("it stays at its address");
        stays_there(app, web, news);
        step("files");
        saves_files(app);
        step("the hidden page");
        comes_from_nowhere(app, web);
        app.get_webview_window("lib-recipes").unwrap().destroy().unwrap();
        until("closed", || app.get_webview_window("lib-recipes").is_none());
        step("a window from its link on");
        lives(app, sign_ins);
        assert_eq!(GIVEN.load(Ordering::SeqCst), 1, "only the app's own page got the key");
    }

    /// The program that looks runs in one of its own, and this one takes away what WebKit keeps
    /// for it in the Library folder. It is named after the program, so only that exact name goes.
    pub fn main() {
        const INSIDE: &str = "OPENBOOK_LIBRARY_WINDOW_TEST";
        if std::env::var_os(INSIDE).is_some() {
            return looks();
        }
        let program = std::env::current_exe().unwrap();
        let passed = std::process::Command::new(&program).env(INSIDE, "1").status().unwrap().success();
        let name = program.file_name().unwrap().to_str().unwrap();
        if let (true, Some(home)) = (name.starts_with("library_window"), std::env::var_os("HOME")) {
            let library = PathBuf::from(home).join("Library");
            let _ = std::fs::remove_dir_all(library.join("WebKit").join(name));
            let _ = std::process::Command::new("/usr/bin/defaults").args(["delete", name]).output(); // Else the system writes it once more.
            let _ = std::fs::remove_file(library.join("Preferences").join(format!("{name}.plist")));
        }
        std::process::exit((!passed).into());
    }

    fn looks() {
        let (send, news) = mpsc::channel();
        let web = Web::start(answer);
        web.instead_of_the_web();
        // The app's own windows and pages stay out of this: no bundle, no server, no storage.
        let mut context = tauri::generate_context!();
        context.config_mut().app.windows.clear();
        context.config_mut().build.dev_url = None;
        let handler: fn(tauri::ipc::Invoke) -> bool = tauri::generate_handler![secret, say, windows::library_window_press];
        let html = |text: &'static str| tauri::http::Response::builder().header("Content-Type", "text/html").body(text.as_bytes().to_vec()).unwrap();
        tauri::Builder::default()
            .manage(Said::default())
            .manage(quit::Quit::default())
            .register_uri_scheme_protocol("stand", move |_, _| html("<!doctype html><body>"))
            .register_uri_scheme_protocol("tauri", move |_, _| html(include_str!("../../public/library-window.html")))
            .invoke_handler(windows::guarded(handler))
            .on_page_load(|view, page| {
                if page.event() == tauri::webview::PageLoadEvent::Finished && view.label().starts_with(windows::LABEL) {
                    windows::render(view.app_handle(), view.label());
                }
            })
            .on_window_event(|window, event| {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    window.state::<quit::Quit>().forget(window.label());
                    windows::closed(window.app_handle(), window.label());
                }
            })
            .setup(move |app| {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                // Whoever works on this computer keeps the keyboard.
                extern "C-unwind" fn nothing(_: &AnyObject, _: Sel, _: Bool) {}
                // SAFETY: the function has the signature of the method.
                unsafe {
                    let activate = class!(NSApplication).instance_method(sel!(activateIgnoringOtherApps:)).unwrap();
                    activate.set_implementation(std::mem::transmute::<*const (), Imp>(nothing as *const ()));
                }
                std::fs::write(left(), "half").unwrap();
                std::fs::write(list(), serde_json::json!({"windows": [], "delete": [], "parts": [left()]}).to_string()).unwrap();
                app.manage(windows::Windows::new(list(), |_, library| {
                    Box::pin(async move { format!("https://{library}/__obauth/callback?token={}", LINKS.load(Ordering::SeqCst)).parse().map_err(|_| No::NotAvailable) })
                }));
                windows::tidy(app.handle());
                let window = |label: &str| {
                    WebviewWindowBuilder::new(app, label, WebviewUrl::CustomProtocol("stand://localhost/".parse().unwrap()))
                        .initialization_script(BRIDGE)
                        .incognito(true)
                        .focused(false)
                        .decorations(false) // Else the system moves it back onto a screen.
                        .position(-9000.0, -9000.0)
                        .build()
                };
                window("main")?;
                window("lib-recipes")?.with_webview(move |view| {
                    // SAFETY: on the main thread, with the live view.
                    let window = unsafe { Window::of(view.inner()) }.unwrap();
                    let page = Page::new(&window.content, &store(window.mtm, None), "recipes.book.cloud", None, move |news| {
                        if !matches!(news, News::File | News::Part { .. }) {
                            drop(send.send(news));
                        }
                    });
                    // SAFETY: calls that WebKit has for its own tests: a microphone and a camera
                    // that anybody may use who gets them, and a page that runs while nobody sees it.
                    unsafe {
                        let _: () = msg_send![&page.view().configuration().preferences(), _setMockCaptureDevicesEnabled: true];
                        let _: () = msg_send![page.view(), _setWindowOcclusionDetectionEnabled: false];
                    }
                    PAGE.set(Some(page));
                })?;
                let (signs_in, sign_ins) = mpsc::channel();
                app.listen_any("library-window-sign-in", move |event| drop(signs_in.send(event.payload().to_string())));
                let app = app.handle().clone();
                std::thread::spawn(move || {
                    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| checks(&app, &web, &news, &sign_ins)));
                    let _ = std::fs::remove_file(list());
                    step(if result.is_ok() { "library window: ok" } else { "library window: FAILED" });
                    std::process::exit(result.is_err().into());
                });
                Ok(())
            })
            .run(context)
            .unwrap();
    }
}
