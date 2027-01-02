//! Names in the questions that the system asks. They come from a sign-in or from another
//! computer, so they are shown as plain text and can't pass for something else.

/// The account service. An email address that it vouches for stands alone.
pub const ACCOUNTS: &str = "https://account.book.pub";

/// A name from the other side: shown as plain text, shortened, and never decides anything.
pub fn plain_name(name: &str) -> String {
    plain(name).chars().take(LONGEST).collect::<String>().trim_end().to_string()
}

const LONGEST: usize = 60;

/// An email address or the name of a file in the same way, but with its end, which says the most.
pub fn plain_with_end(name: &str) -> String {
    let all: Vec<char> = plain(name).chars().collect();
    if all.len() <= LONGEST {
        return all.into_iter().collect();
    }
    let (start, end) = (&all[..LONGEST / 2 - 1], &all[all.len() - LONGEST / 2..]);
    start.iter().chain(&['…']).chain(end).collect()
}

/// Brackets of every kind. What stands in them in a question comes from the shell.
pub fn is_bracket(c: char) -> bool {
    matches!(c, '(' | ')' | '[' | ']' | '{' | '}' | '<' | '>'
        | '\u{207d}' | '\u{207e}' | '\u{208d}' | '\u{208e}' | '\u{2329}' | '\u{232a}' | '\u{2768}'..='\u{2775}' | '\u{27e6}'..='\u{27ef}'
        | '\u{2983}'..='\u{2998}' | '\u{29fc}' | '\u{29fd}' | '\u{2e22}'..='\u{2e29}' | '\u{3008}'..='\u{3011}' | '\u{3014}'..='\u{301b}'
        | '\u{fd3e}' | '\u{fd3f}' | '\u{fe17}' | '\u{fe18}' | '\u{fe35}'..='\u{fe44}' | '\u{fe47}' | '\u{fe48}' | '\u{fe59}'..='\u{fe5e}' | '\u{fe64}' | '\u{fe65}'
        | '\u{ff08}' | '\u{ff09}' | '\u{ff1c}' | '\u{ff1e}' | '\u{ff3b}' | '\u{ff3d}' | '\u{ff5b}' | '\u{ff5d}' | '\u{ff5f}' | '\u{ff60}' | '\u{ff62}' | '\u{ff63}')
}

fn plain(name: &str) -> String {
    let hidden = |c: char| {
        c.is_control() || matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{61c}' | '\u{ad}')
    };
    let words: String = name.chars().map(|c| if c.is_whitespace() { ' ' } else { c }).filter(|c| !hidden(*c)).collect();
    words.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// An email address as a question shows it: with the one who vouches for it, unless that is
/// the account service. `None` for one with spaces or brackets, which could pass for more than
/// an address.
pub fn email_of(email: &str, issuer: &str) -> Option<String> {
    let odd = |c: char| c.is_whitespace() || is_bracket(c);
    let email = Some(email.trim()).filter(|email| !email.contains(odd)).map(plain_with_end).filter(|email| !email.is_empty())?;
    if issuer == ACCOUNTS { Some(email) } else { Some(format!("{email} ({})", host_of(issuer)?)) }
}

/// Who vouches for somebody. `None` if nobody can tell from it who that is: also if it only
/// looks like the account service.
pub fn host_of(issuer: &str) -> Option<String> {
    const LONGEST: usize = 60;
    let host = |url: &tauri::Url| url.host_str().map(|host| host.trim_end_matches('.').to_string()).filter(|host| !host.is_empty());
    let url = tauri::Url::parse(issuer).ok()?;
    let host_of_it = host(&url)?;
    if issuer != ACCOUNTS && tauri::Url::parse(ACCOUNTS).ok().and_then(|url| host(&url)).as_ref() == Some(&host_of_it) {
        return None;
    }
    let shown = url.port().map_or(host_of_it.clone(), |port| format!("{host_of_it}:{port}"));
    // A host is in plain letters here, and its end says whose it is.
    Some(if shown.len() > LONGEST { format!("…{}", shown.get(shown.len() - LONGEST + 1..)?) } else { shown })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_plain_and_short() {
        assert_eq!(plain_name("  Ben's\n\tMacBook \u{202e}gnp.\u{200b} "), "Ben's MacBook gnp.");
        assert_eq!(plain_name(&"é".repeat(100)).chars().count(), 60);
        assert_eq!(plain_name("\u{7}\u{feff}"), "");
        assert_eq!(plain_with_end(" ada@\u{202e}example.com\n"), "ada@example.com");
        let long = plain_with_end(&format!("ada@example.com.{}.id.example", "é".repeat(100)));
        assert!(long.chars().count() == 60 && long.starts_with("ada@example.com.") && long.contains('…') && long.ends_with(".id.example"));
    }

    #[test]
    fn whoever_vouches_for_a_person_is_named() {
        let shown = |issuer: &str| email_of("ada@example.com", issuer);
        assert_eq!(shown(ACCOUNTS).as_deref(), Some("ada@example.com"));
        for (issuer, host) in [("https://id.example", "id.example"), ("https://id.example:8443/realms/x", "id.example:8443"), ("https://account.book.pub@id.example", "id.example"), ("https://account.book.pub.id.example", "account.book.pub.id.example"), ("https://\u{430}ccount.book.pub", "xn--ccount-2nf.book.pub")] {
            assert_eq!(shown(issuer), Some(format!("ada@example.com ({host})")), "{issuer}");
        }
        for odd in ["https://account.book.pub/", "http://account.book.pub", "https://account.book.pub:444", "https://ACCOUNT.book.pub", "https://account.book.pub./x", "https://x@account.book.pub", "account.book.pub", "", "x:y"] {
            assert_eq!(shown(odd), None, "{odd}");
        }
        let long = host_of(&format!("https://account.book.pub.{}.id.example", "a.".repeat(60).trim_end_matches('.'))).unwrap();
        assert!(long.starts_with('…') && long.ends_with(".id.example") && long.chars().count() == 60);
        assert_eq!(email_of(" ", ACCOUNTS), None);
        for odd in ["ada@example.com (account.book.pub)", "ada@example.com(account.book.pub)", "ada@example.com\u{a0}x", "ada@example.com\nx", "<ada@example.com>", "ada@example.com（account.book.pub）", "ada@example.com【x】"] {
            assert_eq!((email_of(odd, "https://id.example"), email_of(odd, ACCOUNTS)), (None, None), "{odd}");
        }
        assert_eq!(email_of(" ada+b@example.com\n", ACCOUNTS).as_deref(), Some("ada+b@example.com"));
    }
}
