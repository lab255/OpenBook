use std::collections::HashMap;
#[cfg(target_os = "macos")]
use std::ffi::{OsStr, OsString};

/// What the app tells every server it starts, besides its arguments.
pub fn for_server(local_secret: &str) -> HashMap<String, String> {
    [
        // The ONLY thing that arms the sidecar's parent-death watch (stdin-EOF +
        // ppid poll → graceful shutdown). It must be an explicit host signal: a
        // headless/e2e/docker run with `--data-dir` over a /dev/null stdin is
        // otherwise indistinguishable from a sidecar and would self-terminate.
        ("OPENBOOK_SIDECAR", "1"),
        // The loopback-owner hatch: the sidecar trusts requests stamped with this
        // secret of this start (see `AppState::supervision`) as the machine owner.
        ("OPENBOOK_LOCAL_OWNER_SECRET", local_secret),
        // The server also takes its address from here, and it inherits the app's
        // environment. Only the app's own switches decide where it listens, and the
        // shell plugin can't unset a variable. The server ignores an empty one.
        ("OPENBOOK_BIND", ""),
    ]
    .map(|(name, value)| (name.to_owned(), value.to_owned()))
    .into()
}

/// Append Homebrew locations without changing inherited entries or their order.
/// Keep OS strings so a non-UTF-8 directory does not discard the original PATH.
#[cfg(target_os = "macos")]
pub fn macos_path(inherited: Option<&OsStr>) -> OsString {
    let inherited = inherited.unwrap_or_default();
    let entries: Vec<_> = std::env::split_paths(inherited).collect();
    let mut result = inherited.to_os_string();
    for fallback in ["/opt/homebrew/bin", "/usr/local/bin"] {
        if !entries
            .iter()
            .any(|entry| entry == std::path::Path::new(fallback))
        {
            if !result.is_empty() {
                result.push(":");
            }
            result.push(fallback);
        }
    }
    result
}

#[cfg(test)]
mod server_tests {
    use super::for_server;

    #[test]
    fn an_inherited_address_never_reaches_the_server() {
        let env = for_server("secret");
        assert_eq!(env["OPENBOOK_BIND"], "");
        assert_eq!(env["OPENBOOK_SIDECAR"], "1");
        assert_eq!(env["OPENBOOK_LOCAL_OWNER_SECRET"], "secret");
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use std::os::unix::ffi::OsStrExt;

    #[test]
    fn finder_path_gets_both_fallbacks_last() {
        assert_eq!(
            macos_path(Some(OsStr::new("/usr/bin:/bin:/usr/sbin:/sbin"))),
            "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin"
        );
    }

    #[test]
    fn existing_fallbacks_keep_their_order_without_duplicates() {
        for original in [
            "/usr/local/bin:/usr/bin:/opt/homebrew/bin",
            "/opt/homebrew/bin:/usr/local/bin:/usr/bin",
        ] {
            assert_eq!(macos_path(Some(OsStr::new(original))), original);
        }
        assert_eq!(
            macos_path(Some(OsStr::new("/usr/local/bin:/usr/bin"))),
            "/usr/local/bin:/usr/bin:/opt/homebrew/bin"
        );
        assert_eq!(
            macos_path(Some(OsStr::new("/opt/homebrew/bin:/usr/bin"))),
            "/opt/homebrew/bin:/usr/bin:/usr/local/bin"
        );
    }

    #[test]
    fn absent_or_empty_path_does_not_add_current_directory() {
        for original in [None, Some(OsStr::new(""))] {
            assert_eq!(macos_path(original), "/opt/homebrew/bin:/usr/local/bin");
        }
    }

    #[test]
    fn preserves_non_utf8_and_empty_entries_and_is_idempotent() {
        let original = OsStr::from_bytes(b"/custom/\xff/bin::/usr/bin:");
        let result = macos_path(Some(original));
        assert_eq!(
            result.as_bytes(),
            b"/custom/\xff/bin::/usr/bin::/opt/homebrew/bin:/usr/local/bin"
        );
        assert_eq!(macos_path(Some(&result)), result);
    }
}
