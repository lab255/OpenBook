//! What goes through the door, in both directions. Everything that isn't listed is dropped.
//! Both apps apply these rules, so neither has to trust the other's.

use hyper::header::{HeaderMap, HeaderName, HeaderValue, CONTENT_TYPE};
use hyper::Method;

/// A change here needs the same change in the test below and in the description of the mark.
const TO_LIBRARY: [&str; 5] = ["accept", "content-type", "if-none-match", "idempotency-key", "x-openbook-client"];
const TO_APP: [&str; 8] = [
    "content-type",
    "content-length",
    "cache-control",
    "etag",
    "content-disposition",
    "x-content-type-options",
    "retry-after",
    "x-openbook-stored-updates",
];

/// The longest request the door reads. The library has stricter limits of its own.
pub const MAX_BODY: u64 = 64 * 1024 * 1024;
pub const MAX_TARGET: usize = 8 * 1024;

pub fn method(method: &Method) -> bool {
    [Method::GET, Method::HEAD, Method::POST, Method::PUT, Method::PATCH, Method::DELETE].contains(method)
}

fn unescape(text: &str) -> Vec<u8> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let escaped = (bytes[i] == b'%').then(|| text.get(i + 1..i + 3)).flatten().and_then(|hex| u8::from_str_radix(hex, 16).ok());
        out.push(escaped.unwrap_or(if bytes[i] == b'+' { b' ' } else { bytes[i] }));
        i += if escaped.is_some() { 3 } else { 1 };
    }
    out
}

/// The path and query to ask the library for, or `None` if it can't be asked for from here.
/// Only its API, only paths that can be read in one way, and without a sign-in or key.
pub fn target(asked: &str) -> Option<String> {
    let (path, query) = asked.split_once('?').map_or((asked, None), |(path, query)| (path, Some(query)));
    let lower = path.to_ascii_lowercase();
    // As the library reads it, in which any letter can be written as its number.
    let read = String::from_utf8_lossy(&unescape(path)).to_ascii_lowercase();
    if asked.len() > MAX_TARGET
        || !asked.bytes().all(|b| b.is_ascii_graphic())
        || asked.contains(['\\', '#', '"', '<', '>', '`', '{', '}', '|', '^'])
        || path.contains("//")
        || path.split('/').any(|part| part == "." || part == "..")
        || ["%2e", "%2f", "%5c", "%00"].iter().any(|escaped| lower.contains(escaped))
        || !(path == "/health" || path.starts_with("/api/"))
        // The door's own calls, and who may connect. The library refuses them here as well.
        || ["/api/door", "/api/devices"].iter().any(|own| read.strip_prefix(own).is_some_and(|rest| rest.is_empty() || rest.starts_with('/')))
    {
        return None;
    }
    let kept: Vec<&str> = query
        .unwrap_or("")
        .split('&')
        .filter(|pair| {
            let name = unescape(pair.split('=').next().unwrap_or("")).to_ascii_lowercase();
            !pair.is_empty() && name != b"identity" && name != b"token"
        })
        .collect();
    Some(if kept.is_empty() { path.to_string() } else { format!("{path}?{}", kept.join("&")) })
}

/// The listed headers of a request. `None` if one of them is there twice.
pub fn to_library(headers: &HeaderMap) -> Option<HeaderMap> {
    pick(headers, &TO_LIBRARY)
}

/// The listed headers of an answer. An answer is data: one that calls itself a web page goes
/// on as plain bytes.
pub fn to_app(headers: &HeaderMap) -> Option<HeaderMap> {
    let mut kept = pick(headers, &TO_APP)?;
    let page = kept.get(CONTENT_TYPE).is_some_and(|value| {
        let kind = String::from_utf8_lossy(value.as_bytes()).to_ascii_lowercase();
        kind.contains("html") || kind.contains("xml") && !kind.contains("svg")
    });
    if page {
        kept.insert(CONTENT_TYPE, HeaderValue::from_static("application/octet-stream"));
    }
    Some(kept)
}

fn pick(headers: &HeaderMap, names: &[&'static str]) -> Option<HeaderMap> {
    let mut kept = HeaderMap::new();
    for name in names {
        let mut values = headers.get_all(*name).iter();
        if let Some(value) = values.next() {
            if values.next().is_some() {
                return None;
            }
            kept.insert(HeaderName::from_static(name), value.clone());
        }
    }
    Some(kept)
}

/// A name from the other side: shown as plain text, shortened, and never decides anything.
pub fn plain_name(name: &str) -> String {
    let hidden = |c: char| {
        c.is_control() || matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{61c}' | '\u{ad}')
    };
    let words: String = name.chars().map(|c| if c.is_whitespace() { ' ' } else { c }).filter(|c| !hidden(*c)).collect();
    words.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(60).collect::<String>().trim_end().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(list: &[(&str, &str)]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for (name, value) in list {
            headers.append(HeaderName::from_bytes(name.as_bytes()).unwrap(), HeaderValue::from_str(value).unwrap());
        }
        headers
    }

    fn names(headers: &HeaderMap) -> Vec<&str> {
        let mut names: Vec<&str> = headers.keys().map(|name| name.as_str()).collect();
        names.sort_unstable();
        names
    }

    #[test]
    fn only_the_listed_headers_reach_the_library() {
        let all = map(&[
            ("Accept", "a"), ("Content-Type", "b"), ("If-None-Match", "c"), ("Idempotency-Key", "d"), ("X-OpenBook-Client", "1"),
            ("Authorization", "Bearer x"), ("Cookie", "x"), ("X-OpenBook-Identity", "x"), ("X-OpenBook-Local", "x"),
            ("X-OpenBook-Host", "x"), ("X-OpenBook-Forwarded", "1"), ("X-OpenBook-Device", "x"), ("X-OpenBook-Door", "x"),
            ("X-OpenBook-Guest-Name", "x"), ("Proxy-Authorization", "x"), ("Origin", "x"), ("X-Something-New", "x"),
            ("Connection", "x"), ("Transfer-Encoding", "x"), ("Host", "x"),
        ]);
        assert_eq!(names(&to_library(&all).unwrap()), ["accept", "content-type", "idempotency-key", "if-none-match", "x-openbook-client"]);
        assert!(to_library(&map(&[("Accept", "a"), ("accept", "b")])).is_none());
    }

    #[test]
    fn only_the_listed_headers_come_back() {
        let all = map(&[
            ("Content-Type", "application/json"), ("Content-Length", "1"), ("Cache-Control", "no-store"), ("ETag", "x"),
            ("Content-Disposition", "attachment"), ("X-Content-Type-Options", "nosniff"), ("Retry-After", "1"),
            ("X-OpenBook-Stored-Updates", "1"), ("Set-Cookie", "x"), ("Location", "/x"), ("Access-Control-Allow-Origin", "*"),
            ("Link", "x"), ("Refresh", "0"), ("X-OpenBook-Local-Create", "1"), ("Content-Security-Policy", "x"),
        ]);
        assert_eq!(
            names(&to_app(&all).unwrap()),
            ["cache-control", "content-disposition", "content-length", "content-type", "etag", "retry-after", "x-content-type-options", "x-openbook-stored-updates"],
        );
    }

    #[test]
    fn an_answer_is_never_a_web_page() {
        for page in ["text/html", "Text/HTML; charset=utf-8", "application/xhtml+xml", "text/xml"] {
            assert_eq!(to_app(&map(&[("content-type", page)])).unwrap()["content-type"], "application/octet-stream", "{page}");
        }
        for data in ["application/json", "text/event-stream", "image/svg+xml", "image/png"] {
            assert_eq!(to_app(&map(&[("content-type", data)])).unwrap()["content-type"], data);
        }
    }

    #[test]
    fn a_sign_in_or_key_in_the_address_is_dropped() {
        let kept = |asked: &str| target(asked).unwrap();
        assert_eq!(kept("/api/live?identity=x&a=1&token=y"), "/api/live?a=1");
        assert_eq!(kept("/api/live?Identity=x&TOKEN=y"), "/api/live");
        assert_eq!(kept("/api/live?%69dentity=x&t%6Fken=y&a=%20b"), "/api/live?a=%20b");
        assert_eq!(kept("/api/live?identity&token"), "/api/live");
        assert_eq!(kept("/api/pages?q=identity&limit=5"), "/api/pages?q=identity&limit=5");
        assert_eq!(kept("/health"), "/health");
    }

    #[test]
    fn only_the_api_by_a_path_that_reads_one_way() {
        for bad in [
            "", "api/pages", "/", "/index.html", "/apis", "/api", "//api/pages", "/api//pages", "/api/./pages", "/api/a/../pages", "/api/..",
            "/api/a/%2e%2E/b", "/api/a%2Fb", "/api/a%5cb", "/api/a\\b", "/api/a#b", "/api/a b", "/api/a\r\nx", "/api/ä", "/api/%00",
            "http://127.0.0.1/api/pages", "/health/x", "/api/door", "/api/door/start", "/api/devices", "/API/devices", "/api/Devices/1", "/api/devices?x=1",
            "/api/%64evices", "/api/%64oor/start", "/api/device%73/1", "/api/%44EVICES",
        ] {
            assert_eq!(target(bad), None, "{bad:?}");
        }
        assert!(target(&format!("/api/{}", "a".repeat(MAX_TARGET))).is_none());
        assert!(target("/api/devicesx").is_some());
    }

    #[test]
    fn a_name_is_plain_and_short() {
        assert_eq!(plain_name("  Ben's\n\tMacBook \u{202e}gnp.\u{200b} "), "Ben's MacBook gnp.");
        assert_eq!(plain_name(&"é".repeat(100)).chars().count(), 60);
        assert_eq!(plain_name("\u{7}\u{feff}"), "");
    }
}
