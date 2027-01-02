//! macOS only. A library at its web address, in a window of its own.
//!
//! The window is Tauri's, with a small page of ours that only says why the library isn't
//! there. Over it lies the library's page, in a web view that Tauri doesn't know (`page.rs`).
//! The app's sign-in goes to the account service and nowhere else: the shell gets a link from
//! there that opens this library once (`link.rs`). The library then keeps its own sign-in,
//! which a hidden second view renews while the window stays as it is.

pub mod link;
pub mod page;
pub mod rules;
pub mod seen;

use std::cell::RefCell;
use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::menu::{IsMenuItem, MenuItem, Submenu};
use tauri::webview::Color;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, TitleBarStyle, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use uuid::Uuid;

use crate::quit::{self, Intent, Quit, Reply};
use link::No;
use page::{Line, News, Page, World};

pub use rules::{guarded, LABEL};

/// The library's own sign-in lasts twelve hours. Time enough to try more than once.
const RENEW_AFTER: Duration = Duration::from_secs(11 * 60 * 60);
const LOOK_EVERY: Duration = Duration::from_secs(5);
/// Nobody gets an answer after so long.
const ANSWER_LIMIT: Duration = Duration::from_secs(30);
/// However long a service says to wait.
const LONGEST_WAIT: Duration = Duration::from_secs(600);
/// The height of the line above the page, as in `library-window.html`.
const BAR: f64 = 44.0;
/// How far a new window stands from the main one.
const STEP: i32 = 28;

/// What the app's page hands over to open a library. Its words are in the person's language.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Opening {
    address: String,
    name: String,
    /// Whose sign-in opens it. Without one it opens as for any visitor.
    account: Option<String>,
    words: Words,
    look: Look,
    /// Opened again after a start: it stays behind the main window.
    behind: bool,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Words {
    opening: String,
    cant_reach: String,
    try_again: String,
    cant_open: String,
    sign_in_again: String,
    sign_in: String,
    /// With `{file}` for its name.
    file_ready: String,
    save: String,
    not_saved: String,
    /// For one that never got a name.
    file_not_saved: String,
    ok: String,
    cancel: String,
    close: Question,
    reload: Question,
    quit: Question,
    sign_out: Question,
}

#[derive(Clone, Deserialize)]
struct Question {
    title: String,
    body: String,
    leave: String,
}

/// How the app looks. The library's page starts the same way; it says nothing about anybody.
#[derive(Clone, Deserialize)]
struct Look {
    dark: bool,
    sidebar: (u8, u8, u8),
    /// The app's settings for it, as its page keeps them.
    mode: Option<String>,
    appearance: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Shows {
    Opening,
    CantReach,
    CantOpen,
    Library,
    /// The library, with a line above it: it takes no more changes without a new sign-in.
    SignIn,
}

/// A window that is open.
struct Live {
    opening: Opening,
    library: String,
    shows: Shows,
    /// The library's page was there. It stays from then on.
    shown: bool,
    /// The library did not take a link. It gets a new one once.
    second_link: bool,
    asking: bool,
    asked_at: Instant,
    tries: u32,
    again_at: Instant,
    renewed: SystemTime,
    signing_out: bool,
    /// The account service doesn't know this sign-in any more.
    signed_out: bool,
    /// The way out in which the page had its one question (`save`).
    question: Option<u32>,
}

/// A library that was opened in a window, as kept on disk: where its page keeps its things,
/// where the window stood, and whether it opens again. No link and no sign-in.
#[derive(Clone, Serialize, Deserialize)]
struct Kept {
    library: String,
    name: String,
    account: String,
    storage: Uuid,
    open: bool,
    place: Option<(PhysicalPosition<i32>, PhysicalSize<u32>)>,
}

#[derive(Default, Serialize, Deserialize)]
struct Book {
    windows: Vec<Kept>,
    /// Storage that has to go and couldn't yet.
    delete: Vec<Uuid>,
    /// Parts of files that are on their way.
    #[serde(default)]
    parts: Vec<PathBuf>,
}

type Answer = Pin<Box<dyn Future<Output = Result<Url, No>> + Send>>;

pub struct Windows {
    file: PathBuf,
    book: Mutex<Book>,
    live: Mutex<HashMap<String, Live>>,
    /// Gets a link for an account and a library.
    ask: Box<dyn Fn(String, String) -> Answer + Send + Sync>,
    looking: AtomicBool,
}

/// What belongs to the main thread.
pub struct Views {
    pub page: Page,
    /// The hidden one that renews the sign-in.
    pub renews: Option<Page>,
}

thread_local!(pub static VIEWS: RefCell<HashMap<String, Views>> = RefCell::default());

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// One window for each account and library.
fn label_of(account: Option<&str>, library: &str) -> String {
    let sum = Sha256::digest(format!("{}\n{library}", account.unwrap_or_default()));
    sum[..8].iter().fold(LABEL.to_string(), |label, byte| label + &format!("{byte:02x}"))
}

impl Windows {
    pub fn new(file: PathBuf, ask: impl Fn(String, String) -> Answer + Send + Sync + 'static) -> Self {
        let book = std::fs::read(&file).ok().and_then(|book| serde_json::from_slice(&book).ok()).unwrap_or_default();
        Self { file, book: Mutex::new(book), live: Mutex::default(), ask: Box::new(ask), looking: AtomicBool::new(false) }
    }

    fn write(&self) {
        let written = serde_json::to_vec(&*lock(&self.book)).map_err(std::io::Error::from).and_then(|book| {
            let next = self.file.with_extension("new");
            std::fs::write(&next, book)?;
            std::fs::rename(next, &self.file)
        });
        if let Err(error) = written {
            eprintln!("[library window] can't keep the list of windows: {error}");
        }
    }

    fn with<T>(&self, label: &str, change: impl FnOnce(&mut Live) -> T) -> Option<T> {
        lock(&self.live).get_mut(label).map(change)
    }

    fn kept<T>(&self, label: &str, change: impl FnOnce(&mut Kept) -> T) -> Option<T> {
        lock(&self.book).windows.iter_mut().find(|kept| label_of(Some(&kept.account), &kept.library) == label).map(change)
    }
}

/// How the app's menu shows a library.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listed {
    address: String,
    name: String,
    account: Option<String>,
    /// It has a window now.
    open: bool,
    /// It had one when the app closed.
    again: bool,
    cant_reach: bool,
}

fn listed(windows: &Windows) -> Vec<Listed> {
    let live = lock(&windows.live);
    let address = |library: &str| format!("https://{library}");
    let mut all: Vec<Listed> = live
        .values()
        .map(|one| Listed {
            address: address(&one.library),
            name: one.opening.name.clone(),
            account: one.opening.account.clone(),
            open: true,
            again: false,
            cant_reach: one.shows == Shows::CantReach,
        })
        .collect();
    for kept in lock(&windows.book).windows.iter().filter(|kept| kept.open) {
        if !live.contains_key(&label_of(Some(&kept.account), &kept.library)) {
            all.push(Listed { address: address(&kept.library), name: kept.name.clone(), account: Some(kept.account.clone()), open: false, again: true, cant_reach: false });
        }
    }
    all
}

/// To the app's own windows only.
fn tell_app<T: Serialize + Clone>(app: &AppHandle, event: &str, what: T) {
    for label in app.webview_windows().into_keys().filter(|label| !label.starts_with(LABEL)) {
        let _ = app.emit_to(label, event, what.clone());
    }
}

fn changed(app: &AppHandle) {
    tell_app(app, "library-windows", listed(&app.state::<Windows>()));
}

#[tauri::command]
pub fn library_windows(windows: State<Windows>) -> Vec<Listed> {
    listed(&windows)
}

/// Opens a library in its window, or brings that window to the front.
#[tauri::command]
pub async fn library_window_open(app: AppHandle, opening: Opening) -> Result<(), String> {
    let library = rules::host(&opening.address).ok_or("not the web address of a library")?;
    let label = label_of(opening.account.as_deref(), &library);
    if let Some(window) = app.get_webview_window(&label) {
        let waits = app.state::<Windows>().with(&label, |live| {
            live.opening = opening;
            live.shows != Shows::Library
        });
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        if waits == Some(true) {
            connect(&app, &label, true);
        }
        return Ok(());
    }
    // They had it open as a visitor, and have signed in since.
    let visited = app.get_webview_window(&label_of(None, &library)).filter(|_| opening.account.is_some());
    add_to_view_menu(&app).map_err(|error| error.to_string())?;
    build(&app, &label, library, opening).map_err(|error| error.to_string())?;
    connect(&app, &label, true);
    if let Some(visited) = visited {
        quit::close(visited);
    }
    look_after(&app);
    changed(&app);
    Ok(())
}

fn build(app: &AppHandle, label: &str, library: String, opening: Opening) -> tauri::Result<()> {
    let windows = app.state::<Windows>();
    let (mut storage, mut place) = (None, None);
    if let Some(account) = &opening.account {
        let mut book = lock(&windows.book);
        let known = book.windows.iter().position(|kept| kept.library == library && kept.account == *account);
        let known = known.unwrap_or_else(|| {
            book.windows.push(Kept { library: library.clone(), name: String::new(), account: account.clone(), storage: Uuid::new_v4(), open: true, place: None });
            book.windows.len() - 1
        });
        let kept = &mut book.windows[known];
        (kept.open, kept.name) = (true, opening.name.clone());
        (storage, place) = (Some(*kept.storage.as_bytes()), kept.place);
    }
    windows.write();

    let (name, look, behind) = (crate::names::plain_name(&opening.name), opening.look.clone(), opening.behind);
    let live = Live {
        opening,
        library: library.clone(),
        shows: Shows::Opening,
        shown: false,
        second_link: false,
        asking: false,
        asked_at: Instant::now(),
        tries: 0,
        again_at: Instant::now(),
        renewed: SystemTime::now(),
        signing_out: false,
        signed_out: false,
        question: None,
    };
    lock(&windows.live).insert(label.into(), live);

    let main = app.get_webview_window("main");
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::App("library-window.html".into()))
        .title(&name)
        .incognito(true)
        .title_bar_style(TitleBarStyle::Transparent)
        .background_color(Color(look.sidebar.0, look.sidebar.1, look.sidebar.2, 255))
        .inner_size(1440.0, 900.0)
        .disable_drag_drop_handler()
        .visible(false)
        .focused(!behind)
        .build();
    let window = match window {
        Ok(window) => window,
        Err(error) => {
            lock(&windows.live).remove(label);
            return Err(error);
        }
    };
    let place = place.filter(|place| on_screen(&window, place)).or_else(|| {
        let main = main.as_ref()?;
        let (at, size) = (main.outer_position().ok()?, main.inner_size().ok()?);
        let step = (f64::from(STEP) * main.scale_factor().ok()?) as i32;
        Some((PhysicalPosition::new(at.x + step, at.y + step), size))
    });
    if let Some((at, size)) = place {
        let _ = window.set_size(size);
        let _ = window.set_position(at);
    }
    let (app_, label_) = (app.clone(), label.to_string());
    window.with_webview(move |view| {
        // SAFETY: on the main thread, with the live view.
        let Some(seen) = (unsafe { seen::Window::of(view.inner()) }) else { return };
        seen.title(&library, look.dark);
        let start = starts_like(&look);
        let page = Page::new(&seen.content, &page::store(seen.mtm, storage), &library, Some(&start), tell(&app_, &label_, false));
        page.cover(None);
        VIEWS.with_borrow_mut(|views| views.insert(label_, Views { page, renews: None }));
    })?;
    window.show()?;
    if let Some(main) = main.filter(|_| behind) {
        let _ = main.set_focus();
    }
    Ok(())
}

fn on_screen(window: &WebviewWindow, (at, size): &(PhysicalPosition<i32>, PhysicalSize<u32>)) -> bool {
    // Enough of the title bar to take hold of.
    let (x, y) = (at.x + size.width as i32 / 2, at.y + 10);
    window.available_monitors().unwrap_or_default().iter().any(|screen| {
        let (from, size) = (screen.position(), screen.size());
        (from.x..from.x + size.width as i32).contains(&x) && (from.y..from.y + size.height as i32).contains(&y)
    })
}

/// Runs before the library's page does.
fn starts_like(look: &Look) -> String {
    let given = serde_json::json!({ "theme": look.mode, "openbook.appearance": look.appearance });
    include_str!("start.js").replace("LOOK", &given.to_string())
}

/// Passes on what WebKit says about a page. Later, because it says so in the middle of its work.
fn tell(app: &AppHandle, label: &str, renews: bool) -> impl Fn(News) + 'static {
    let (app, label) = (app.clone(), label.to_string());
    move |news| {
        let (app, label) = (app.clone(), label.clone());
        tauri::async_runtime::spawn(async move { heard(&app, &label, renews, news) });
    }
}

/// Gets the library's page, or a new sign-in for the one that is there.
fn connect(app: &AppHandle, label: &str, by_hand: bool) {
    let windows = app.state::<Windows>();
    let asks = windows.with(label, |live| {
        if live.asking {
            return None;
        }
        (live.asking, live.asked_at) = (true, Instant::now());
        if by_hand {
            (live.tries, live.second_link) = (0, false);
            if !live.shown {
                live.shows = Shows::Opening;
            }
        }
        Some((live.opening.account.clone(), live.library.clone()))
    });
    let Some(Some((account, library))) = asks else { return };
    render(app, label);
    let link = account.map(|account| (windows.ask)(account, library.clone()));
    let (app, label) = (app.clone(), label.to_string());
    tauri::async_runtime::spawn(async move {
        let url = match link {
            Some(link) => link.await,
            None => Url::parse(&format!("https://{library}/")).map_err(|_| No::NotAvailable),
        };
        match url {
            Ok(url) => load(&app, &label, url),
            Err(no) => refused(&app, &label, no),
        }
    });
}

fn load(app: &AppHandle, label: &str, url: Url) {
    let (app_, label) = (app.clone(), label.to_string());
    let _ = app.run_on_main_thread(move || {
        let Some((shown, library)) = app_.state::<Windows>().with(&label, |live| (live.shown, live.library.clone())) else { return };
        VIEWS.with_borrow_mut(|views| {
            let Some(views) = views.get_mut(&label) else { return };
            if !shown {
                return views.page.load(&url);
            }
            views.renews = views.page.hidden_twin(&library, tell(&app_, &label, true));
            if let Some(renews) = &views.renews {
                renews.load(&url);
            }
        });
    });
}

fn later(live: &mut Live, wait: Option<Duration>) {
    live.asking = false;
    live.again_at = Instant::now() + wait.map_or(LOOK_EVERY * 2u32.pow(live.tries.min(4)), |wait| wait.min(LONGEST_WAIT));
    live.tries += 1;
}

fn refused(app: &AppHandle, label: &str, no: No) {
    let mut sign_in = None;
    let windows = app.state::<Windows>();
    windows.with(label, |live| match no {
        No::Later(wait) => {
            later(live, wait);
            if !live.shown {
                live.shows = Shows::CantReach;
            }
        }
        No::SignedOut => {
            later(live, None);
            live.signed_out = true;
            if live.shown {
                live.shows = Shows::SignIn;
            } else {
                sign_in = Some(live.opening.address.clone());
            }
        }
        No::NotAvailable => {
            later(live, None);
            live.shows = if live.shown { Shows::SignIn } else { Shows::CantOpen };
        }
    });
    if let Some(address) = sign_in {
        ask_sign_in(app, label, address);
    }
    render(app, label);
}

/// Nothing of the library was there yet. The app's usual sign-in comes first, and then the
/// window again.
fn ask_sign_in(app: &AppHandle, label: &str, address: String) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.destroy();
    }
    tell_app(app, "library-window-sign-in", address);
}

fn heard(app: &AppHandle, label: &str, renews: bool, news: News) {
    let windows = app.state::<Windows>();
    let mut shows_page = false;
    let mut again = false;
    let mut sign_in = None;
    let renewed = |live: &mut Live| {
        (live.asking, live.tries, live.second_link) = (false, 0, false);
        live.renewed = SystemTime::now();
        (live.shows, live.signed_out) = (Shows::Library, false);
    };
    match news {
        News::Browser(url) => return to_browser(app, &url),
        News::File => return render(app, label),
        News::Part { path, there } => {
            {
                let parts = &mut lock(&windows.book).parts;
                parts.retain(|part| *part != path);
                if there {
                    parts.push(path);
                }
            }
            return windows.write();
        }
        News::Shown if renews => {
            windows.with(label, renewed);
        }
        News::Shown => {
            shows_page = true;
            windows.with(label, |live| {
                // A page that loads again brings no new sign-in.
                if live.asking || !live.shown {
                    renewed(live);
                }
                live.shown = true;
            });
        }
        News::LinkRefused => {
            windows.with(label, |live| {
                live.asking = false;
                if live.second_link {
                    later(live, None);
                    live.shows = if live.shown { Shows::SignIn } else { Shows::CantOpen };
                } else {
                    live.second_link = true;
                    again = true;
                }
            });
        }
        News::NoAnswer => {
            windows.with(label, |live| {
                if renews || !live.shown {
                    later(live, None);
                }
                if !live.shown {
                    live.shows = Shows::CantReach;
                }
            });
        }
        News::NoAccess => {
            windows.with(label, |live| {
                if renews || !live.shown {
                    later(live, None);
                    live.shows = if live.shown { Shows::SignIn } else { Shows::CantOpen };
                }
            });
        }
        News::SignIn { clicked } => {
            windows.with(label, |live| {
                live.asking = false;
                match live.opening.account {
                    // The library doesn't know them any more, or a link in it asks.
                    Some(_) if !live.second_link => (live.second_link, again) = (true, true),
                    Some(_) => live.shows = if live.shown { Shows::SignIn } else { Shows::CantOpen },
                    // A visitor's page stays until they have signed in (`library_window_open`).
                    None if live.shown && !clicked => {}
                    None => sign_in = Some((live.opening.address.clone(), live.shown)),
                }
            });
        }
    }
    if renews {
        let label = label.to_string();
        let _ = app.run_on_main_thread(move || {
            let done = VIEWS.with_borrow_mut(|views| views.get_mut(&label).and_then(|views| views.renews.take()));
            drop(done);
        });
    }
    if let Some((address, shown)) = sign_in {
        return if shown { tell_app(app, "library-window-sign-in", address) } else { ask_sign_in(app, label, address) };
    }
    if shows_page {
        app.state::<Quit>().ready(label);
        follow_colour(app, label, String::new());
    }
    if again {
        return connect(app, label, false);
    }
    render(app, label);
}

fn to_browser(app: &AppHandle, url: &Url) {
    use tauri_plugin_opener::OpenerExt;
    if crate::may_open_browser() {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

/// Says in the window why the library isn't there, and covers that with the library's page.
/// Above the page there is a line if the library or a file needs something.
pub fn render(app: &AppHandle, label: &str) {
    let (app_, label) = (app.clone(), label.to_string());
    let _ = app.run_on_main_thread(move || {
        let Some((shows, words, look)) = app_.state::<Windows>().with(&label, |live| (live.shows, live.opening.words.clone(), live.opening.look.clone())) else { return };
        let about = |words: String, file: String| words.replace("{file}", &crate::names::plain_with_end(&file));
        VIEWS.with_borrow(|views| {
            let page = views.get(&label).map(|views| &views.page);
            let (said, press, cover) = match shows {
                Shows::Opening => (words.opening, None, None),
                Shows::CantReach => (words.cant_reach, Some(words.try_again), None),
                Shows::CantOpen => (words.cant_open, None, None),
                Shows::SignIn => (words.sign_in_again, Some(words.sign_in), Some(BAR)),
                Shows::Library => match page.and_then(Page::line) {
                    Some(Line::Ready(file)) => (about(words.file_ready, file), Some(words.save), Some(BAR)),
                    Some(Line::NotSaved(file)) if file.is_empty() => (words.file_not_saved, Some(words.ok), Some(BAR)),
                    Some(Line::NotSaved(file)) => (about(words.not_saved, file), Some(words.ok), Some(BAR)),
                    None => (String::new(), None, Some(0.0)),
                },
            };
            let (red, green, blue) = look.sidebar;
            let show = serde_json::json!({
                "words": said, "press": press.unwrap_or_default(), "later": shows == Shows::Opening, "bar": cover == Some(BAR),
                "dark": look.dark, "colour": format!("rgb({red} {green} {blue})"),
            });
            if let Some(window) = app_.get_webview_window(&label) {
                let _ = window.eval(format!("window.show?.({show})"));
            }
            if let Some(page) = page {
                page.cover(cover);
            }
        });
    });
    changed(app);
}

/// The button in the window.
#[tauri::command]
pub fn library_window_press(app: AppHandle, window: WebviewWindow) {
    let said = app.state::<Windows>().with(window.label(), |live| (live.shows, live.opening.address.clone()));
    match said {
        Some((Shows::CantReach, _)) => connect(&app, window.label(), true),
        Some((Shows::SignIn, address)) => tell_app(&app, "library-window-sign-in", address),
        Some((Shows::Library, _)) => {
            let (app_, label) = (app.clone(), window.label().to_string());
            let _ = app.run_on_main_thread(move || {
                if VIEWS.with_borrow(|views| views.get(&label).is_some_and(|views| views.page.press())) {
                    render(&app_, &label);
                }
            });
        }
        _ => {}
    }
}

/// Tries again where nobody answered, and renews the sign-ins in time, also after sleep.
fn look_after(app: &AppHandle) {
    if app.state::<Windows>().looking.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(LOOK_EVERY).await;
            let silent: Vec<(String, bool)> = lock(&app.state::<Windows>().live)
                .iter()
                .filter(|(_, live)| live.asking && live.asked_at.elapsed() >= ANSWER_LIMIT)
                .map(|(label, live)| (label.clone(), live.shown))
                .collect();
            for (label, renews) in silent {
                heard(&app, &label, renews, News::NoAnswer);
            }
            let due: Vec<String> = lock(&app.state::<Windows>().live)
                .iter()
                .filter(|(_, live)| !live.asking && Instant::now() >= live.again_at)
                .filter(|(_, live)| match live.shows {
                    Shows::CantReach => true,
                    Shows::Library => live.opening.account.is_some() && live.renewed.elapsed().unwrap_or(RENEW_AFTER) >= RENEW_AFTER,
                    _ => false,
                })
                .map(|(label, _)| label.clone())
                .collect();
            for label in due {
                connect(&app, &label, false);
            }
        }
    });
}

/// The title bar takes the colour at the top left of the page, and follows it.
fn follow_colour(app: &AppHandle, label: &str, last: String) {
    let (app_, label) = (app.clone(), label.to_string());
    let _ = app.run_on_main_thread(move || {
        let script = COLOUR.replace("LAST", &serde_json::json!(last).to_string());
        let (app, name) = (app_.clone(), label.clone());
        let next = move |said: Option<String>| {
            let Some(said) = said else { return }; // Another page comes, and asks anew.
            let parts: Vec<u8> = said.split(' ').filter_map(|part| part.parse().ok()).collect();
            let [red, green, blue] = parts[..] else { return };
            let dark = 0.299 * f64::from(red) + 0.587 * f64::from(green) + 0.114 * f64::from(blue) < 140.0;
            app.state::<Windows>().with(&name, |live| (live.opening.look.sidebar, live.opening.look.dark) = ((red, green, blue), dark));
            if let Some(window) = app.get_webview_window(&name) {
                let _ = window.set_background_color(Some(Color(red, green, blue, 255)));
                let _ = window.with_webview(move |view| {
                    // SAFETY: on the main thread, with the live view.
                    if let Some(seen) = unsafe { seen::Window::of(view.inner()) } {
                        seen.title_ink(dark);
                    }
                });
            }
            let (app, name) = (app.clone(), name.clone());
            tauri::async_runtime::spawn(async move { follow_colour(&app, &name, said) });
        };
        VIEWS.with_borrow(|views| {
            if let Some(views) = views.get(&label) {
                views.page.ask(World::Apart, &script, next);
            }
        });
    });
}

/// Ends with the colour as soon as it isn't LAST. Nothing in the page calls back into the app.
const COLOUR: &str = r#"
  const paint = new OffscreenCanvas(1, 1).getContext('2d', {willReadFrequently: true});
  const top = () => {
    for (let at = document.elementFromPoint(6, 6); at; at = at.parentElement) {
      paint.clearRect(0, 0, 1, 1);
      paint.fillStyle = getComputedStyle(at).backgroundColor;
      paint.fillRect(0, 0, 1, 1);
      const [red, green, blue, seen] = paint.getImageData(0, 0, 1, 1).data;
      if (seen === 255) return `${red} ${green} ${blue}`;
    }
    return '';
  };
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  for (;;) {
    const now = top();
    if (now && now !== LAST) return now;
    await new Promise((end) => {
      const look = new MutationObserver(() => done());
      const done = () => { look.disconnect(); removeEventListener('click', done); scheme.removeEventListener('change', done); clearTimeout(soon); end(); };
      const soon = now ? undefined : setTimeout(done, 200);
      look.observe(document.documentElement, {attributes: true});
      addEventListener('click', done);
      scheme.addEventListener('change', done);
    });
    await new Promise((end) => setTimeout(end, 250)); // Until it has faded over.
  }
"#;

/// Has the page save, and says how that goes. Part of every way out (`quit.rs`), which asks
/// again in the same `round` after a question.
pub fn save(app: &AppHandle, label: &str, round: u32, said: impl Fn(Reply) + Send + Sync + 'static) {
    static RUNS: AtomicU32 = AtomicU32::new(0);
    next_state(app, label, RUNS.fetch_add(1, Ordering::Relaxed), round, 0, Arc::new(said));
}

/// Asks for one state after the other (`save.js`) until there is an answer.
fn next_state(app: &AppHandle, label: &str, run: u32, round: u32, seen: u32, said: Arc<dyn Fn(Reply) + Send + Sync>) {
    let (app_, label) = (app.clone(), label.to_string());
    let _ = app.run_on_main_thread(move || {
        let words = [("RUN", run.to_string()), ("ROUND", round.to_string()), ("SEEN", seen.to_string())];
        let script = words.iter().fold(include_str!("save.js").to_string(), |script, (word, value)| script.replace(word, value));
        let (app, name, tell) = (app_, label.clone(), said.clone());
        let next = move |state: Option<String>| {
            // One question for each way out: a page can't hold the app open with more of them.
            let may_ask = || app.state::<Windows>().with(&name, |live| live.question.replace(round) != Some(round)) == Some(true);
            let (reply, more) = match state.as_deref() {
                Some("saved") => (Reply::Saved, false),
                Some("stay") => (Reply::Stay, false),
                Some("saving") if seen < 4 => (Reply::Saving, true),
                Some("asking") if seen < 4 && may_ask() => (Reply::Asking, true),
                _ => (Reply::Failed, false),
            };
            tell(reply);
            if more {
                next_state(&app, &name, run, round, seen + 1, tell.clone());
            }
        };
        VIEWS.with_borrow(|views| match views.get(&label) {
            Some(views) => views.page.ask(World::Page, &script, next),
            None => said(Reply::Saved),
        });
    });
}

/// The pages in these windows go now: nobody can stay any more. They say so to their libraries
/// (`gone.js`), and get this long for it.
pub fn say_gone(app: &AppHandle, labels: Vec<String>, limit: Duration) {
    let (send, gone) = std::sync::mpsc::channel();
    let (end, all) = (Instant::now() + limit, labels.len());
    let _ = app.run_on_main_thread(move || {
        VIEWS.with_borrow(|views| {
            for label in labels {
                let send = send.clone();
                match views.get(&label) {
                    Some(views) => views.page.ask(World::Page, include_str!("gone.js"), move |_| {
                        let _ = send.send(());
                    }),
                    None => {
                        let _ = send.send(());
                    }
                }
            }
        });
    });
    for _ in 0..all {
        if gone.recv_timeout(end.saturating_duration_since(Instant::now())).is_err() {
            return;
        }
    }
}

/// The question about changes that can't be saved, for a window of a library.
pub fn question(app: &AppHandle, label: &str, intent: Intent) -> Option<(String, String, String, String)> {
    app.state::<Windows>().with(label, |live| {
        let words = &live.opening.words;
        let about = match intent {
            Intent::Close if live.signing_out => &words.sign_out,
            Intent::Close => &words.close,
            Intent::Reload => &words.reload,
            _ => &words.quit,
        };
        (about.title.clone(), about.body.clone(), words.cancel.clone(), about.leave.clone())
    })
}

/// Closes the windows of everybody but `account`, and deletes what their pages kept. Before
/// signing out, so `false` if somebody wants to keep one open.
#[tauri::command]
pub async fn library_windows_only(app: AppHandle, account: Option<String>) -> bool {
    let others: Vec<String> = lock(&app.state::<Windows>().live)
        .iter_mut()
        .filter(|(_, live)| live.opening.account.is_some() && live.opening.account != account)
        .map(|(label, live)| {
            live.signing_out = true;
            label.clone()
        })
        .collect();
    for label in others {
        let Some(window) = app.get_webview_window(&label) else { continue };
        let (send, receive) = std::sync::mpsc::channel();
        quit::request(&app, Intent::Close, Some(window.clone()), move |_, leave| {
            if leave {
                let _ = window.destroy();
            }
            let _ = send.send(leave);
        });
        if !tauri::async_runtime::spawn_blocking(move || receive.recv().unwrap_or(false)).await.unwrap_or(false) {
            lock(&app.state::<Windows>().live).values_mut().for_each(|live| live.signing_out = false);
            return false;
        }
    }
    let windows = app.state::<Windows>();
    {
        let mut book = lock(&windows.book);
        let (stay, go): (Vec<Kept>, Vec<Kept>) = std::mem::take(&mut book.windows).into_iter().partition(|kept| Some(&kept.account) == account.as_ref());
        book.windows = stay;
        book.delete.extend(go.into_iter().map(|kept| kept.storage));
    }
    windows.write();
    delete_storage(&app);
    true
}

/// What was left when the app ended: parts of files, and storage that couldn't be deleted.
pub fn tidy(app: &AppHandle) {
    let windows = app.state::<Windows>();
    let parts = std::mem::take(&mut lock(&windows.book).parts);
    if !parts.is_empty() {
        parts.iter().for_each(|part| page::delete_part(part));
        windows.write();
    }
    delete_storage(app);
}

fn delete_storage(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // WebKit lets go of a closed page a little later, and on a busy computer later still.
        // What can't be deleted now goes at the next start (`tidy`).
        for wait in [500, 1000, 2000, 4000, 8000] {
            tokio::time::sleep(Duration::from_millis(wait)).await;
            let all = lock(&app.state::<Windows>().book).delete.clone();
            if all.is_empty() {
                return;
            }
            let app_ = app.clone();
            let _ = app.run_on_main_thread(move || {
                for id in all {
                    let app = app_.clone();
                    page::delete_store(*id.as_bytes(), move |gone| {
                        if gone {
                            let windows = app.state::<Windows>();
                            lock(&windows.book).delete.retain(|one| *one != id);
                            windows.write();
                        }
                    });
                }
            });
        }
    });
}

pub fn moved(window: &tauri::Window) {
    if let (Ok(at), Ok(size), Ok(false)) = (window.outer_position(), window.inner_size(), window.is_fullscreen()) {
        window.state::<Windows>().kept(window.label(), |kept| kept.place = Some((at, size)));
    }
}

/// The window is closed. The ones that are open when the app ends open again. What a page kept
/// stays only as long as the sign-in does.
pub fn closed(app: &AppHandle, label: &str) {
    let windows = app.state::<Windows>();
    let live = lock(&windows.live).remove(label);
    drop(VIEWS.with_borrow_mut(|views| views.remove(label)));
    if live.is_some_and(|live| live.signed_out) {
        if let Some(old) = windows.kept(label, |kept| std::mem::replace(&mut kept.storage, Uuid::new_v4())) {
            lock(&windows.book).delete.push(old);
            delete_storage(app);
        }
    }
    if !app.state::<Quit>().leaving() {
        windows.kept(label, |kept| kept.open = false);
        changed(app);
    }
    windows.write();
}

/// Before the app ends.
pub fn keep(app: &AppHandle) {
    app.state::<Windows>().write();
}

const RELOAD: &str = "reload-library";
const BROWSER: &str = "library-in-browser";

/// What the View menu has while a window with a library from the web has the keyboard. Other
/// windows neither reload nor have a page for the browser.
struct ViewMenu {
    menu: Submenu<tauri::Wry>,
    items: [MenuItem<tauri::Wry>; 2],
}

/// Before the first of these windows. Until then the menu is as it always was.
fn add_to_view_menu(app: &AppHandle) -> tauri::Result<()> {
    if app.try_state::<ViewMenu>().is_some() {
        return Ok(());
    }
    let parts = app.menu().map(|menu| menu.items()).transpose()?.unwrap_or_default();
    let view = parts.iter().filter_map(|part| part.as_submenu()).find(|part| part.text().is_ok_and(|text| text == "View"));
    let Some(menu) = view.cloned() else { return Ok(()) };
    let items = [
        MenuItem::with_id(app, RELOAD, "Reload", true, Some("CmdOrCtrl+R"))?,
        MenuItem::with_id(app, BROWSER, "Open in Browser", true, None::<&str>)?,
    ];
    app.manage(ViewMenu { menu, items });
    app.on_menu_event(|app, event| {
        let chosen: fn(&AppHandle, &str) = match event.id().as_ref() {
            RELOAD => reload,
            BROWSER => in_browser,
            _ => return,
        };
        if let Some(window) = app.webview_windows().into_values().find(|window| window.is_focused().unwrap_or(false)) {
            chosen(app, window.label());
        }
    });
    Ok(())
}

/// A window has the keyboard now, or has it no more.
pub fn focused(app: &AppHandle, label: &str, has: bool) {
    let Some(view) = app.try_state::<ViewMenu>() else { return };
    let ViewMenu { menu, items } = &*view;
    let here = has && label.starts_with(LABEL);
    let there = menu.get(RELOAD).is_some();
    for (at, item) in items.iter().enumerate() {
        let item: &dyn IsMenuItem<tauri::Wry> = item;
        let _ = match (here, there) {
            (true, false) => menu.insert(item, at),
            (false, true) => menu.remove(item),
            _ => Ok(()),
        };
    }
}

/// On the main thread.
fn in_browser(app: &AppHandle, label: &str) {
    let Some(library) = app.state::<Windows>().with(label, |live| live.library.clone()) else { return };
    let shown = VIEWS.with_borrow(|views| views.get(label).and_then(|views| views.page.address()));
    if let Some(url) = rules::in_browser(&library, shown) {
        to_browser(app, &url);
    }
}

/// Saves first, and asks if that doesn't work, as closing does.
pub fn reload(app: &AppHandle, label: &str) {
    let (Some(window), label) = (app.get_webview_window(label), label.to_string()) else { return };
    quit::request(app, Intent::Reload, Some(window), move |app, leave| {
        if !leave {
            return;
        }
        let _ = app.run_on_main_thread(move || {
            VIEWS.with_borrow(|views| {
                if let Some(views) = views.get(&label) {
                    views.page.reload();
                }
            });
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_account_and_library_has_its_own_window() {
        let one = label_of(Some("ada"), "recipes.book.cloud");
        assert!(one.starts_with(LABEL) && one.len() == LABEL.len() + 16);
        assert_eq!(one, label_of(Some("ada"), "recipes.book.cloud"));
        assert_ne!(one, label_of(Some("ben"), "recipes.book.cloud"));
        assert_ne!(one, label_of(Some("ada"), "travel.book.cloud"));
        assert_ne!(one, label_of(None, "recipes.book.cloud"));
    }

    #[test]
    fn the_look_is_handed_over_as_data() {
        let look = Look { dark: true, sidebar: (1, 2, 3), mode: Some("</script>'\"`${1}".into()), appearance: None };
        let script = starts_like(&look);
        assert!(script.contains(r#""theme":"</script>'\"`${1}""#), "{script}");
        assert!(script.contains(r#""openbook.appearance":null"#));
    }
}
