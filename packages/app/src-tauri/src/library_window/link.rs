//! Asks the account service for a link that opens one library once. Only the shell asks, and a
//! link is never written down: not in a log, not in an error, not in the list of windows.

use std::time::Duration;

use serde::Deserialize;
use tauri::Url;

/// Where a link leads to, at the library's own address.
pub const ENTRANCE: &str = "/__obauth/callback";

#[derive(Debug, PartialEq, Eq)]
pub enum No {
    /// The app's sign-in doesn't count any more.
    SignedOut,
    /// No such library, or not for this person. Nobody says which.
    NotAvailable,
    /// Nobody answers, or not now. With the time to wait, if they said one.
    Later(Option<Duration>),
}

pub async fn ask(service: &str, sign_in: &str, library: &str) -> Result<Url, No> {
    #[derive(Deserialize)]
    struct Link {
        url: String,
    }
    let unreachable = |_| No::Later(None);
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(unreachable)?;
    let answer = client
        .post(format!("{service}/api/library-links"))
        .bearer_auth(sign_in)
        .json(&serde_json::json!({ "host": library }))
        .send()
        .await
        .map_err(unreachable)?;
    match answer.status().as_u16() {
        201 => {
            let link = answer.json::<Link>().await.map_err(unreachable)?;
            leads_to(&link.url, library).ok_or(No::NotAvailable)
        }
        401 => Err(No::SignedOut),
        400 | 403 | 404 => Err(No::NotAvailable),
        _ => {
            let wait = answer.headers().get("retry-after").and_then(|wait| wait.to_str().ok()?.parse().ok());
            Err(No::Later(wait.map(Duration::from_secs)))
        }
    }
}

/// The link, if it opens exactly this library.
fn leads_to(link: &str, library: &str) -> Option<Url> {
    let url = Url::parse(link).ok()?;
    (super::rules::host(link).as_deref() == Some(library) && url.path() == ENTRANCE).then_some(url)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;

    /// One answer of a stand-in for the service, and what it was asked.
    fn service(answer: &'static str) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let asked = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut read = BufReader::new(&stream);
            let (mut head, mut length) = (String::new(), 0);
            loop {
                let mut line = String::new();
                read.read_line(&mut line).unwrap();
                let line = line.trim_end().to_ascii_lowercase();
                if let Some(said) = line.strip_prefix("content-length: ") {
                    length = said.parse().unwrap();
                }
                if line.is_empty() {
                    break;
                }
                head += &(line + "\n");
            }
            let mut body = vec![0; length];
            read.read_exact(&mut body).unwrap();
            (&stream).write_all(answer.as_bytes()).unwrap();
            head + &String::from_utf8(body).unwrap()
        });
        (address, asked)
    }

    fn asks(answer: &'static str) -> (Result<Url, No>, String) {
        let (address, asked) = service(answer);
        let said = tauri::async_runtime::block_on(ask(&address, "the-sign-in", "recipes.book.cloud"));
        (said, asked.join().unwrap())
    }

    #[test]
    fn the_app_asks_with_its_sign_in_and_nothing_of_a_web_page() {
        let (link, asked) = asks("HTTP/1.1 201 Created\r\nConnection: close\r\n\r\n{\"url\": \"https://recipes.book.cloud/__obauth/callback?token=a\",\"x\": 1}");
        assert_eq!(link.unwrap().as_str(), "https://recipes.book.cloud/__obauth/callback?token=a");
        assert!(asked.starts_with("post /api/library-links http/1.1\n"), "{asked}");
        assert!(asked.contains("authorization: bearer the-sign-in\n"), "{asked}");
        assert!(asked.ends_with("{\"host\":\"recipes.book.cloud\"}"), "{asked}");
        for browser in ["origin:", "cookie:", "sec-fetch", "referer:"] {
            assert!(!asked.contains(browser), "{browser} in {asked}");
        }
    }

    #[test]
    fn a_refusal_says_what_to_do_next() {
        let no = |answer| asks(answer).0.unwrap_err();
        assert_eq!(no("HTTP/1.1 401 x\r\nContent-Length: 0\r\n\r\n"), No::SignedOut);
        assert_eq!(no("HTTP/1.1 404 x\r\nContent-Length: 0\r\n\r\n"), No::NotAvailable);
        assert_eq!(no("HTTP/1.1 429 x\r\nRetry-After: 40\r\nContent-Length: 0\r\n\r\n"), No::Later(Some(Duration::from_secs(40))));
        assert_eq!(no("HTTP/1.1 503 x\r\nContent-Length: 0\r\n\r\n"), No::Later(None));
        // The sign-in goes nowhere else.
        assert_eq!(no("HTTP/1.1 302 x\r\nLocation: http://127.0.0.1:9/\r\nContent-Length: 0\r\n\r\n"), No::Later(None));
        let nobody = tauri::async_runtime::block_on(ask("http://127.0.0.1:9", "x", "recipes.book.cloud"));
        assert_eq!(nobody, Err(No::Later(None)));
    }

    #[test]
    fn a_link_opens_the_library_that_was_asked_for() {
        assert!(leads_to("https://recipes.book.cloud/__obauth/callback?token=a", "recipes.book.cloud").is_some());
        for other in [
            "https://travel.book.cloud/__obauth/callback?token=a", "http://recipes.book.cloud/__obauth/callback?token=a",
            "https://recipes.book.cloud/other?token=a", "https://recipes.book.cloud:8443/__obauth/callback", "",
        ] {
            assert_eq!(leads_to(other, "recipes.book.cloud"), None, "{other}");
        }
    }
}
