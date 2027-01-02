//! What a library's window may do: which addresses it shows, and which commands it may send.

use tauri::ipc::Invoke;
use tauri::{Runtime, Url};

use super::link::ENTRANCE;

/// Windows with a library from the web. No capability names them.
pub const LABEL: &str = "lib-";
/// The one thing the window's own page can say: its button was pressed.
pub const PRESS: &str = "library_window_press";

/// Where libraries have their web addresses.
const WEB: &str = ".book.cloud";
/// Where people sign in. The window never goes there; the app's own sign-in does.
const ACCOUNT: &str = "account.book.pub";

/// Keeps every command away from windows that show a library from the web.
pub fn guarded<R: Runtime>(
    handler: impl Fn(Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(Invoke<R>) -> bool + Send + Sync + 'static {
    move |invoke| {
        let library = invoke.message.webview_ref().label().starts_with(LABEL);
        if library && invoke.message.command() != PRESS {
            invoke.resolver.reject("not for this window");
            return true;
        }
        handler(invoke)
    }
}

/// The name of a library's web address: `https` on the usual port, one name under
/// `book.cloud`, and nothing else in front of it.
pub fn host(address: &str) -> Option<String> {
    let url = Url::parse(address).ok()?;
    if url.scheme() != "https" || url.port().is_some() || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let host = url.host_str()?;
    let name = host.strip_suffix(WEB)?;
    (!name.is_empty() && !name.contains('.')).then(|| host.to_string())
}

#[derive(Debug, PartialEq, Eq)]
pub enum Way {
    Here,
    /// A file that the page made itself: to save, never to show.
    File,
    /// To the person's browser, or to their mail.
    Browser,
    /// The library wants to know who this is.
    SignIn,
    Nowhere,
}

/// Where the page or a frame in it wants to go.
pub struct Step<'a> {
    pub url: &'a Url,
    /// The page itself, a frame in it, or `None` for a new window.
    pub main: Option<bool>,
    /// A frame asks, not the page itself.
    pub from_frame: bool,
    pub clicked: bool,
}

/// The page itself stays at its library's address, and only it can say where it goes there. A
/// frame shows what it shows in a browser. Other links go to the system, and only after a click.
pub fn way(library: &str, Step { url, main, from_frame, clicked }: &Step) -> Way {
    let here = host(url.as_str()).as_deref() == Some(library);
    match main {
        Some(false) if matches!(url.scheme(), "https" | "about" | "blob" | "data") => Way::Here,
        Some(true) if here && !from_frame => Way::Here,
        Some(true) if !from_frame && url.scheme() == "https" && url.host_str() == Some(ACCOUNT) => Way::SignIn,
        Some(true) | None if matches!(url.scheme(), "blob" | "data") => Way::File,
        Some(true) | None if *clicked && matches!(url.scheme(), "https" | "http" | "mailto") => Way::Browser,
        _ => Way::Nowhere,
    }
}

/// What the browser opens for a window: the page it shows, or else its library. Never a link
/// that signs somebody in.
pub fn in_browser(library: &str, shown: Option<Url>) -> Option<Url> {
    let shows = |url: &Url| host(url.as_str()).as_deref() == Some(library) && url.path() != ENTRANCE;
    shown.filter(shows).or_else(|| Url::parse(&format!("https://{library}/")).ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_is_for_one_web_address() {
        assert_eq!(host("https://recipes.book.cloud/page?x=1").as_deref(), Some("recipes.book.cloud"));
        for other in [
            "http://recipes.book.cloud", "https://recipes.book.cloud:8443", "https://a@recipes.book.cloud", "https://book.cloud",
            "https://.book.cloud", "https://a.b.book.cloud", "https://recipes.book.cloud.example", "https://recipesbook.cloud",
            "https://localhost", "openbook://recipes.book.cloud", "recipes.book.cloud", "",
        ] {
            assert_eq!(host(other), None, "{other}");
        }
    }

    #[test]
    fn the_browser_opens_the_page_but_no_link_that_signs_in() {
        let opens = |shown: Option<&str>| in_browser("recipes.book.cloud", shown.map(|url| Url::parse(url).unwrap())).unwrap().to_string();
        assert_eq!(opens(Some("https://recipes.book.cloud/?page=1")), "https://recipes.book.cloud/?page=1");
        for other in [None, Some("https://recipes.book.cloud/__obauth/callback?token=x"), Some("https://travel.book.cloud/"), Some("about:blank")] {
            assert_eq!(opens(other), "https://recipes.book.cloud/", "{other:?}");
        }
    }

    #[test]
    fn the_page_stays_at_its_address() {
        let step = |url: &str, main, from_frame, clicked| way("recipes.book.cloud", &Step { url: &Url::parse(url).unwrap(), main, from_frame, clicked });
        let go = |url: &str, main, clicked| step(url, main, false, clicked);
        assert_eq!(go("https://recipes.book.cloud/p/1", Some(true), false), Way::Here);
        assert_eq!(go("https://account.book.pub/api/x", Some(true), false), Way::SignIn);
        for other in ["https://travel.book.cloud/", "https://example.com/", "https://recipes.book.cloud:8443/"] {
            assert_eq!(go(other, Some(true), false), Way::Nowhere, "{other}");
            assert_eq!(go(other, Some(true), true), Way::Browser, "{other}");
            assert_eq!(go(other, None, true), Way::Browser, "{other}");
            assert_eq!(go(other, None, false), Way::Nowhere, "{other}");
        }
        for odd in ["file:///etc/hosts", "openbook://page/1", "tauri://localhost/", "ipc://localhost/x", "about:blank", "tel:1", "ftp://example.com/"] {
            assert_eq!(go(odd, Some(true), true), Way::Nowhere, "{odd}");
            assert_eq!(go(odd, None, true), Way::Nowhere, "{odd}");
        }
        for link in ["http://recipes.book.cloud/", "http://example.com/", "mailto:ada@example.com"] {
            for (main, clicked, goes) in [(Some(true), true, Way::Browser), (None, true, Way::Browser), (Some(true), false, Way::Nowhere), (None, false, Way::Nowhere)] {
                assert_eq!(go(link, main, clicked), goes, "{link}");
            }
        }
        for export in ["data:text/html,x", "blob:https://recipes.book.cloud/1"] {
            assert_eq!((go(export, Some(true), true), go(export, None, true)), (Way::File, Way::File), "{export}");
        }
        for frame in ["about:srcdoc", "blob:https://recipes.book.cloud/1", "data:text/html,x", "https://example.com/video"] {
            assert_eq!(go(frame, Some(false), false), Way::Here, "{frame}");
        }
        for address in ["https://recipes.book.cloud/p/1", "https://account.book.pub/", "https://example.com/"] {
            assert_eq!(step(address, Some(true), true, false), Way::Nowhere, "a frame doesn't move the page: {address}");
            assert_eq!(step(address, None, true, false), Way::Nowhere, "{address}");
        }
        for frame in ["file:///etc/hosts", "openbook://page/1", "tauri://localhost/", "ipc://localhost/x", "http://127.0.0.1:4319/", "mailto:ada@example.com"] {
            assert_eq!(go(frame, Some(false), true), Way::Nowhere, "{frame}");
        }
    }
}
