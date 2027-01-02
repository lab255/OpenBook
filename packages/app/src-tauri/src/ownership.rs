//! Who owns this computer's library. It changes only when a person says yes in a dialog of the
//! system, whoever asks: for the first owner, and when it moves to another account.
//!
//! The page gives only the sign-in. Whom that proves, and who the owner is, the library says.
//! After a yes the app sends the change itself, with a proof that the page never gets.

use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use hmac::{Hmac, Mac};
use serde::{Serialize, Serializer};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, State, WebviewWindow};
use tokio::sync::{Mutex, OwnedMutexGuard};

use crate::ipc::{self, ConnInfo};
use crate::names::{email_of, host_of, is_bracket, plain_name, ACCOUNTS};
use crate::question::{self, Language, Question};
use crate::AppState;

const PATH: &str = "/api/instance";

/// After that many times No it isn't asked again while the app runs, so that nothing can keep asking.
const NOES: u8 = 3;

/// How long the library has to say whose it is. Whoever pressed the button is still there then,
/// and the other windows don't wait for long.
const FIRST: Duration = Duration::from_secs(15);

/// What the page hears.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Said {
    /// The person said yes, and the library is theirs now.
    Done,
    /// It was theirs before. Nobody was asked.
    Already,
    No,
}

/// Why nobody could be asked, or why a yes changed nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    /// The person has said No often enough. They are asked again after the next start.
    NotAgain,
    /// One question at a time, in all windows together.
    Busy,
    /// The library doesn't accept the sign-in, or nobody can tell from it who vouches for them.
    NoSignIn,
    /// The library has another owner than the one that the question was about.
    Changed,
    Unreachable,
}

impl Serialize for Fault {
    fn serialize<S: Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
        to.serialize_str(match self {
            Self::NotAgain => "not-again",
            Self::Busy => "busy",
            Self::NoSignIn => "no-sign-in",
            Self::Changed => "changed",
            Self::Unreachable => "unreachable",
        })
    }
}

/// How often the person has said No, in any window and for any account.
#[derive(Default)]
struct Noes(u8);

impl Noes {
    /// The answer to `question`, which begins only if it may still be asked.
    async fn ask(&mut self, question: impl Future<Output = bool>) -> Result<bool, Fault> {
        if self.0 >= NOES {
            return Err(Fault::NotAgain);
        }
        let yes = question.await;
        self.0 += u8::from(!yes);
        Ok(yes)
    }
}

/// Held while a question is open and until its answer is carried out.
#[derive(Clone, Default)]
pub struct Ownership(Arc<Mutex<Noes>>);

impl Ownership {
    /// Nobody waits for their turn: the question could come long after they have pressed.
    fn begin(&self) -> Result<OwnedMutexGuard<Noes>, Fault> {
        self.0.clone().try_lock_owned().map_err(|_| Fault::Busy)
    }
}

/// A change that a person can agree to.
#[derive(Clone, Debug, PartialEq)]
struct Change {
    /// Who gets the library.
    subject: String,
    /// `None` if there is nothing to call them by that can be shown.
    name: Option<String>,
    /// The host of whoever vouches for them.
    host: String,
    /// Who has it now.
    owner: Option<String>,
}

#[derive(Debug, PartialEq)]
enum Owner {
    /// It is this person's already.
    Theirs,
    Other(Change),
}

/// Asks the library something with the person's sign-in: method, body, and the change that they
/// agreed to. Status and answer.
type Ask<'a> = dyn Fn(&str, Option<&str>, Option<&Change>) -> Result<(u16, String), String> + 'a;

/// Who owns the library, and who asks.
fn owner(ask: &Ask) -> Result<Owner, Fault> {
    let (status, answer) = ask("GET", None, None).map_err(|_| Fault::Unreachable)?;
    let answer: Value = match status {
        200 => serde_json::from_str(&answer).map_err(|_| Fault::Unreachable)?,
        401 | 403 => return Err(Fault::NoSignIn),
        _ => return Err(Fault::Unreachable),
    };
    let you = &answer["you"];
    let (Some(subject), true) = (you["subject"].as_str().filter(|subject| !subject.is_empty()), you["verifiedVia"] == "jws") else { return Err(Fault::NoSignIn) };
    let owner = answer["ownerSubject"].as_str();
    // It has to say whose it is, and not only that it is somebody's.
    if answer["claimed"].as_bool() != Some(owner.is_some()) {
        return Err(Fault::Unreachable);
    }
    if owner == Some(subject) {
        return Ok(Owner::Theirs);
    }
    let host = you["issuer"].as_str().and_then(host_of).ok_or(Fault::NoSignIn)?;
    Ok(Owner::Other(Change { subject: subject.into(), name: name(you), host, owner: owner.map(str::to_string) }))
}

/// As the question shows them. Without an email address, the name is what the person wrote
/// themselves, so it always stands with the one who vouches for them, and never looks like one.
fn name(you: &Value) -> Option<String> {
    let text = |key: &str| you[key].as_str().filter(|text| !plain_name(text).is_empty());
    let issuer = text("issuer")?;
    if let Some(email) = text("email") {
        return email_of(email, issuer);
    }
    let name = text("name").filter(|name| !name.contains(['@', '\u{ff20}', '\u{fe6b}']))?;
    // Only the one who vouches stands in brackets.
    let name = Some(plain_name(&name.replace(is_bracket, " "))).filter(|name| !name.is_empty())?;
    Some(format!("{name} ({})", host_of(issuer)?))
}

/// The person said yes. Sent once, and the library takes it only from the owner they were told of.
fn carry_out(ask: &Ask, change: &Change) -> Result<(), Fault> {
    let body = json!({"ownerSubject": change.subject}).to_string();
    let answer = ask("PUT", Some(&body), Some(change));
    if matches!(answer, Ok((200, _))) {
        return Ok(());
    }
    // Maybe only the answer was lost.
    let now = owner(ask);
    let code = |text: &str| serde_json::from_str::<Value>(text).is_ok_and(|said| said["code"] == "owner-change-unconfirmed");
    match (now, answer) {
        (Ok(Owner::Theirs), _) => Ok(()),
        (Err(Fault::NoSignIn), _) | (_, Ok((401, _))) => Err(Fault::NoSignIn),
        // It is refused as well if it came too late.
        (Ok(Owner::Other(now)), Ok((403, text))) if code(&text) && now.owner != change.owner => Err(Fault::Changed),
        _ => Err(Fault::Unreachable),
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn mac(key: &[u8], message: &str) -> [u8; 32] {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(message.as_bytes());
    mac.finalize().into_bytes().into()
}

/// Shows the library that a person agreed to this change, and to no other one. Good for a minute.
fn proof(secret: &str, seconds: u64, subject: &str, owner: Option<&str>) -> String {
    const LABEL: &str = "openbook-owner-change";
    let hash = |subject: &str| hex(&Sha256::digest(subject));
    let message = [LABEL, "v1", &seconds.to_string(), &hash(subject), &owner.map_or("none".into(), hash)].join("\n");
    format!("v1.{seconds}.{}", hex(&mac(&mac(secret.as_bytes(), LABEL), &message)))
}

/// The service that the present owner comes from, if it isn't the account service. The library
/// knows no name for them that says something to a person.
fn service(owner: &str, unknown: &str) -> Option<String> {
    let issuer = owner.split_once('#').map(|(issuer, _)| issuer);
    if issuer == Some(ACCOUNTS) { None } else { Some(issuer.and_then(host_of).unwrap_or(unknown.into())) }
}

/// The sign-in comes from the page, so the app can't say that it is the person's own. Where a
/// name would show that, this does.
fn warning(language: Language) -> &'static str {
    match language {
        Language::En => "OpenBook can’t tell whose account this is. Choose Not Now if you didn’t just ask for this. ",
        Language::De => "OpenBook kann nicht erkennen, wem dieses Konto gehört. Wähle „Jetzt nicht“, wenn du das nicht gerade selbst wolltest. ",
        Language::Ja => "OpenBookには、これが誰のアカウントなのか分かりません。たった今ご自身で操作したのでなければ、「今はしない」を選んでください。",
        Language::Zh => "OpenBook 无法判断这是谁的账户。如果这不是你刚刚发起的操作，请选择“暂不”。",
    }
}

fn question(language: Language, change: &Change) -> Question {
    let mut question = words(language, change);
    if change.name.is_none() {
        question.text.insert_str(0, warning(language));
    }
    question
}

fn words(language: Language, Change { name, host, owner, .. }: &Change) -> Question {
    use Language::{De, En, Ja, Zh};
    let name = name.clone().unwrap_or_else(|| {
        let nameless = match language {
            En => "an account without a name",
            De if owner.is_none() => "einem Konto ohne Namen",
            De => "ein Konto ohne Namen",
            Ja => "名前のないアカウント",
            Zh => "一个没有名称的账户",
        };
        format!("{nameless} ({host})")
    });
    let Some(owner) = owner else {
        let (title, text, no, yes) = match language {
            En => (
                format!("Make {name} the owner of this library?"),
                "This account will decide who can open it. Other accounts, and browsers on this computer that aren’t signed in, can’t open it until it is shared. This can’t be undone: the library can only be moved to another account on this computer.",
                "Not Now", "Make Owner",
            ),
            De => (
                format!("Soll diese Bibliothek {name} gehören?"),
                "Dieses Konto bestimmt dann, wer sie öffnen kann. Andere Konten und nicht angemeldete Browser auf diesem Computer können sie erst wieder öffnen, wenn sie geteilt wird. Das lässt sich nicht rückgängig machen: Die Bibliothek kann nur auf ein anderes Konto auf diesem Computer übertragen werden.",
                "Jetzt nicht", "Zuordnen",
            ),
            Ja => (
                format!("このライブラリの所有者を{name}にしますか？"),
                "誰が開けるかは、このアカウントが決めるようになります。ほかのアカウントや、このコンピュータのサインインしていないブラウザでは、共有されるまで開けなくなります。この操作は取り消せません。できるのは、このコンピュータで別のアカウントに移すことだけです。",
                "今はしない", "所有者にする",
            ),
            Zh => (
                format!("要让 {name} 成为这个资料库的所有者吗？"),
                "之后由这个账户决定谁可以打开它。在共享之前，其他账户以及这台电脑上未登录的浏览器都无法打开它。此操作无法撤销：只能在这台电脑上把资料库转移到另一个账户。",
                "暂不", "设为所有者",
            ),
        };
        return Question { title, text: text.into(), no, yes };
    };
    let from = |open: &str, close: &str, unknown: &str| service(owner, unknown).map_or(String::new(), |service| format!("{open}{service}{close}"));
    let (title, text, no, yes) = match language {
        En => (
            format!("Move this library to {name}?"),
            format!("It belongs to another account{} now, which can have the same e-mail address. That account will no longer be the owner and can open only what is shared with it. To undo this, sign in with that account on this computer and move the library back.", from(" (", ")", "unknown service")),
            "Not Now", "Move Library",
        ),
        De => (
            format!("Diese Bibliothek auf {name} übertragen?"),
            format!("Sie gehört jetzt einem anderen Konto{}, das dieselbe E-Mail-Adresse haben kann. Dieses andere Konto ist dann nicht mehr Eigentümer und kann nur noch öffnen, was mit ihm geteilt ist. Um das rückgängig zu machen, melde dich auf diesem Computer mit dem anderen Konto an und übertrage die Bibliothek zurück.", from(" (", ")", "unbekannter Dienst")),
            "Jetzt nicht", "Übertragen",
        ),
        Ja => (
            format!("このライブラリを{name}に移しますか？"),
            format!("今は別のアカウント{}のものです。メールアドレスが同じ場合もあります。そのアカウントは所有者ではなくなり、共有されているものだけを開けるようになります。元に戻すには、このコンピュータでそのアカウントにサインインして、ライブラリを移し直してください。", from("（", "）", "不明なサービス")),
            "今はしない", "移す",
        ),
        Zh => (
            format!("要把这个资料库转移给 {name} 吗？"),
            format!("它现在属于另一个账户{}，两者的邮箱地址可能相同。那个账户将不再是所有者，只能打开与它共享的内容。要撤销，请在这台电脑上登录那个账户，再把资料库转移回去。", from("（", "）", "未知服务")),
            "暂不", "转移",
        ),
    };
    Question { title, text, no, yes }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_secs())
}

/// One request at a time to the library, with the person's sign-in.
fn asks(conn: ConnInfo, identity: String) -> impl Fn(&str, Option<&str>, Option<&Change>) -> Result<(u16, String), String> {
    move |method, body, change| {
        let make = change.map(|change| move |secret: &str| proof(secret, now(), &change.subject, change.owner.as_deref()));
        ipc::signed_in(&conn, method, PATH, body, &identity, make.as_ref().map(|make| make as &dyn Fn(&str) -> String))
    }
}

/// Asks the library, then the person, and then the library again. Only a yes changes anything.
async fn own<F: Future<Output = bool>>(
    noes: &mut Noes,
    ask: impl Fn(&str, Option<&str>, Option<&Change>) -> Result<(u16, String), String> + Send + Sync + 'static,
    limit: Duration,
    language: Language,
    show: impl FnOnce(Question) -> F,
) -> Result<Said, Fault> {
    let ask = Arc::new(ask);
    let first = ask.clone();
    let asked = tauri::async_runtime::spawn_blocking(move || owner(&*first));
    let change = match tokio::time::timeout(limit, asked).await.map_err(|_| Fault::Unreachable)?.map_err(|_| Fault::Unreachable)?? {
        Owner::Theirs => return Ok(Said::Already),
        Owner::Other(change) => change,
    };
    if !noes.ask(async { show(question(language, &change)).await }).await? {
        return Ok(Said::No);
    }
    tauri::async_runtime::spawn_blocking(move || carry_out(&*ask, &change)).await.map_err(|_| Fault::Unreachable)??;
    Ok(Said::Done)
}

/// Makes the library the signed-in person's own, if they say so in the system's dialog. The page
/// gives the sign-in and says in which language to ask.
#[tauri::command]
pub async fn library_own(app: AppHandle, window: WebviewWindow, state: State<'_, AppState>, ownership: State<'_, Ownership>, identity: String, language: String) -> Result<Said, Fault> {
    // A server that somebody started by hand has a secret of its own or none.
    if !state.managed {
        return Err(Fault::Unreachable);
    }
    let mut noes = ownership.begin()?;
    let ask = asks(ConnInfo::from_state(&state), identity);
    own(&mut noes, ask, FIRST, Language::of(&language), |question| async move { question::ask(&app, window.label(), &question).await }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn change(owner: Option<&str>) -> Change {
        Change { subject: "https://account.book.pub#ada".into(), name: Some("ada@example.com".into()), host: "account.book.pub".into(), owner: owner.map(str::to_string) }
    }

    /// What the library says to Ada while `owner` has it.
    fn says(owner: Option<&str>) -> (u16, String) {
        let you = json!({"subject": change(None).subject, "issuer": ACCOUNTS, "email": "ada@example.com", "name": "Ada", "verifiedVia": "jws"});
        (200, json!({"claimed": owner.is_some(), "ownerSubject": owner, "you": you}).to_string())
    }

    #[test]
    fn a_proof_is_the_one_the_server_makes() {
        // The server's tests read the same file.
        let all: Value = serde_json::from_str(include_str!("../../../server/src/testUtils/fixtures/ownerChange.json")).unwrap();
        let all = all.as_array().unwrap();
        assert_eq!(all.len(), 3);
        for one in all {
            let text = |key: &str| one[key].as_str();
            assert_eq!(Some(proof(text("secret").unwrap(), one["seconds"].as_u64().unwrap(), text("subject").unwrap(), text("owner")).as_str()), text("header"));
        }
        let of = |subject, owner| proof("s", 1, subject, owner);
        assert!(of("a", None) != of("a", Some("none")) && of("a", Some("b")) != of("b", Some("a")) && of("a\nb", Some("c")) != of("a", Some("b\nc")));
    }

    #[test]
    fn the_library_says_who_it_is_and_whose_it_is() {
        let of = |status: u16, answer: &str| owner(&|method, body, yes| {
            assert!(method == "GET" && body.is_none() && yes.is_none());
            Ok((status, answer.to_string()))
        });
        assert_eq!(of(200, &says(None).1), Ok(Owner::Other(change(None))));
        assert_eq!(of(200, &says(Some("x#ben")).1), Ok(Owner::Other(change(Some("x#ben")))));
        assert_eq!(of(200, &says(Some(&change(None).subject)).1), Ok(Owner::Theirs));
        // Somebody whom no sign-in proves, and one of whom there is nothing to show.
        for you in [json!({"subject": "guest:anonymous", "verifiedVia": "guest"}), json!({"subject": "local:owner", "verifiedVia": "local", "name": "x"}), json!({"subject": "x#y", "verifiedVia": "jws", "name": "Ada", "email": "ada@example.com"}), json!({"subject": "x#y", "verifiedVia": "pat", "issuer": ACCOUNTS, "email": "ada@example.com"}), json!({"subject": "x#y", "verifiedVia": "jws", "issuer": "https://account.book.pub/", "email": "ada@example.com"}), json!({"subject": "", "verifiedVia": "jws", "issuer": ACCOUNTS, "email": "ada@example.com"}), Value::Null] {
            assert_eq!(of(200, &json!({"claimed": false, "ownerSubject": null, "you": you}).to_string()), Err(Fault::NoSignIn), "{you}");
        }
        // With nothing to call them by, they can still own it.
        let you = json!({"subject": "x#y", "verifiedVia": "jws", "issuer": ACCOUNTS, "name": "ada@example.com"});
        let nameless = Change { subject: "x#y".into(), name: None, host: "account.book.pub".into(), owner: None };
        assert_eq!(of(200, &json!({"claimed": false, "ownerSubject": null, "you": you}).to_string()), Ok(Owner::Other(nameless)));
        // It doesn't say whose it is.
        for (claimed, owner) in [(json!(true), Value::Null), (json!(false), json!("x#ben")), (Value::Null, Value::Null)] {
            let mut answer: Value = serde_json::from_str(&says(None).1).unwrap();
            (answer["claimed"], answer["ownerSubject"]) = (claimed, owner);
            assert_eq!(of(200, &answer.to_string()), Err(Fault::Unreachable));
        }
        assert_eq!((of(401, ""), of(503, ""), of(200, "")), (Err(Fault::NoSignIn), Err(Fault::Unreachable), Err(Fault::Unreachable)));
        assert_eq!(owner(&|_, _, _| Err("no".into())), Err(Fault::Unreachable));
    }

    #[test]
    fn a_person_is_named_with_whoever_vouches_for_them() {
        for (issuer, email, name, result) in [
            (ACCOUNTS, json!("ada@example.com"), "Ben", Some("ada@example.com")),
            ("https://id.example", json!("ada@example.com"), "Ada", Some("ada@example.com (id.example)")),
            ("https://id.example", Value::Null, "Ada\nB", Some("Ada B (id.example)")),
            (ACCOUNTS, Value::Null, "Ada", Some("Ada (account.book.pub)")),
            ("https://id.example", Value::Null, "Ada (account.book.pub)", Some("Ada account.book.pub (id.example)")),
            ("https://id.example", Value::Null, "Ada（account.book.pub）", Some("Ada account.book.pub (id.example)")),
            ("https://id.example", Value::Null, "()", None),
            ("https://id.example", json!("ada@example.com (account.book.pub)"), "Ada", None),
            (ACCOUNTS, json!(" "), "ada@example.com", None),
            ("https://id.example", Value::Null, "ada＠example.com", None),
            ("https://account.book.pub/", json!("ada@example.com"), "Ada", None),
            ("", json!("ada@example.com"), "Ada", None),
        ] {
            assert_eq!(super::name(&json!({"issuer": issuer, "email": email, "name": name})).as_deref(), result, "{issuer} {name}");
        }
    }

    #[test]
    fn a_yes_is_carried_out_once_and_for_what_it_was_about() {
        let unconfirmed = json!({"error": "x", "code": "owner-change-unconfirmed"}).to_string();
        let (ben, eve) = (Some("x#ben"), Some("x#eve"));
        for (answer, then, result) in [
            (Ok((200, String::new())), None, Ok(())),
            (Ok((403, unconfirmed.clone())), Some(says(eve)), Err(Fault::Changed)),
            (Ok((403, String::new())), Some(says(ben)), Err(Fault::Unreachable)),
            (Ok((403, unconfirmed.clone())), Some(says(ben)), Err(Fault::Unreachable)),
            (Ok((403, unconfirmed.clone())), Some((503, String::new())), Err(Fault::Unreachable)),
            (Ok((401, String::new())), Some((401, String::new())), Err(Fault::NoSignIn)),
            (Ok((401, String::new())), Some(says(ben)), Err(Fault::NoSignIn)),
            (Err("the answer was lost".to_string()), Some(says(Some(&change(None).subject))), Ok(())),
            (Ok((403, unconfirmed.clone())), Some(says(Some(&change(None).subject))), Ok(())),
            (Ok((500, String::new())), Some(says(ben)), Err(Fault::Unreachable)),
        ] {
            let puts = RefCell::new(0);
            let ask = |method: &str, body: Option<&str>, yes: Option<&Change>| {
                if method == "GET" {
                    assert!(body.is_none() && yes.is_none());
                    return Ok(then.clone().unwrap());
                }
                *puts.borrow_mut() += 1;
                assert_eq!((method, body, yes), ("PUT", Some(r#"{"ownerSubject":"https://account.book.pub#ada"}"#), Some(&change(ben))));
                answer.clone()
            };
            assert_eq!(carry_out(&ask, &change(ben)), result);
            assert_eq!(*puts.borrow(), 1);
        }
    }

    #[test]
    fn after_the_third_no_it_is_not_asked_again() {
        let asked = RefCell::new(0);
        tauri::async_runtime::block_on(async {
            let mut noes = Noes::default();
            for (answer, result) in [(false, Ok(false)), (true, Ok(true)), (false, Ok(false)), (false, Ok(false)), (true, Err(Fault::NotAgain)), (true, Err(Fault::NotAgain))] {
                let question = async {
                    *asked.borrow_mut() += 1;
                    answer
                };
                assert_eq!(noes.ask(question).await, result);
            }
        });
        assert_eq!(*asked.borrow(), 4);
    }

    #[test]
    fn only_a_yes_changes_anything() {
        let (ada, puts) = (change(None).subject, Arc::new(std::sync::Mutex::new(Vec::new())));
        let mut noes = Noes::default();
        let mut shown = Vec::new();
        for (owner, said, result, sent) in [
            (Some(ada.clone()), None, Ok(Said::Already), false),
            (None, Some(false), Ok(Said::No), false),
            (None, Some(true), Ok(Said::Done), true),
            (Some("x#ben".to_string()), Some(true), Ok(Said::Done), true),
            (Some("x#ben".to_string()), Some(false), Ok(Said::No), false),
            (None, Some(false), Ok(Said::No), false),
            (None, None, Err(Fault::NotAgain), false),
            (Some(ada.clone()), None, Ok(Said::Already), false),
        ] {
            let (sends, has) = (puts.clone(), owner.clone());
            let ask = move |method: &str, _: Option<&str>, yes: Option<&Change>| {
                if method == "PUT" {
                    sends.lock().unwrap().push(yes.unwrap().owner.clone());
                    return Ok((200, String::new()));
                }
                Ok(says(has.as_deref()))
            };
            let before = shown.len();
            let show = |question: Question| {
                shown.push(question.title);
                async move { said.unwrap() }
            };
            assert_eq!(tauri::async_runtime::block_on(own(&mut noes, ask, FIRST, Language::En, show)), result);
            assert_eq!(shown.len() - before, usize::from(said.is_some()));
            assert_eq!(std::mem::take(&mut *puts.lock().unwrap()), if sent { vec![owner] } else { vec![] });
        }
        assert!(shown[1].starts_with("Make ada@example.com the owner") && shown[2].starts_with("Move this library to ada@example.com"));
    }

    #[test]
    fn a_library_that_says_nothing_is_not_waited_for() {
        let (release, held) = std::sync::mpsc::channel::<()>();
        let held = std::sync::Mutex::new(held);
        let ask = move |_: &str, _: Option<&str>, _: Option<&Change>| {
            let _ = held.lock().unwrap().recv();
            Ok(says(None))
        };
        let show = |_| async { panic!("nobody is asked") };
        assert_eq!(tauri::async_runtime::block_on(own(&mut Noes::default(), ask, Duration::from_millis(20), Language::En, show)), Err(Fault::Unreachable));
        drop(release);
    }

    #[test]
    fn one_question_at_a_time_in_all_windows() {
        let ownership = Ownership::default();
        let first = ownership.begin().unwrap();
        assert_eq!(ownership.begin().err(), Some(Fault::Busy));
        drop(first);
        assert!(ownership.begin().is_ok());
    }

    #[test]
    fn the_page_hears_one_word() {
        let word = |value: Value| value.as_str().unwrap().to_string();
        assert_eq!([Said::Done, Said::Already, Said::No].map(|said| word(json!(said))), ["done", "already", "no"]);
        assert_eq!([Fault::NotAgain, Fault::Busy, Fault::NoSignIn, Fault::Changed, Fault::Unreachable].map(|fault| word(json!(fault))), ["not-again", "busy", "no-sign-in", "changed", "unreachable"]);
    }

    #[test]
    fn the_question_says_who_gets_it_and_who_loses_it() {
        let all = [Language::En, Language::De, Language::Ja, Language::Zh];
        for language in all {
            let (first, moves) = (question(language, &change(None)), question(language, &change(Some("https://id.example#b#en"))));
            assert!(first.title.contains("ada@example.com") && moves.title.contains("ada@example.com"));
            assert!(moves.text.contains("id.example") && !moves.text.contains('#') && !first.text.contains("id.example"));
            assert!(first.title != moves.title && first.yes != moves.yes && first.no != first.yes && moves.no != moves.yes);
            // Without brackets it is the account service, as in the title.
            let of = |owner| question(language, &change(Some(owner))).text;
            assert!(!of("https://account.book.pub#ben").contains(['(', '（']));
            // One that nobody could recognise isn't shown, and isn't kept quiet either.
            for odd in ["7q7", "x#7q7", "https://account.book.pub/#7q7"] {
                assert!(of(odd).contains(['(', '（']) && !of(odd).contains("7q7") && !of(odd).contains("book.pub"), "{}", of(odd));
            }
        }
        for (language, first, moves) in [
            (Language::En, "Make an account without a name (id.example) the owner of this library?", "Move this library to an account without a name (id.example)?"),
            (Language::De, "Soll diese Bibliothek einem Konto ohne Namen (id.example) gehören?", "Diese Bibliothek auf ein Konto ohne Namen (id.example) übertragen?"),
        ] {
            let title = |owner: Option<&str>| question(language, &Change { name: None, host: "id.example".into(), ..change(owner) }).title;
            assert_eq!((title(None).as_str(), title(Some("x#ben")).as_str()), (first, moves));
        }
        // Without a name they are warned, in the words of the button.
        for language in all {
            for owner in [None, Some("x#ben")] {
                let named = question(language, &change(owner));
                let nameless = question(language, &Change { name: None, ..change(owner) });
                assert_eq!(nameless.text, format!("{}{}", warning(language), named.text));
                assert!(warning(language).contains(named.no) && nameless.title.contains("(account.book.pub)"));
            }
        }
        let mut titles: Vec<String> = all.map(|language| question(language, &change(None)).title).into();
        titles.dedup();
        assert_eq!(titles.len(), 4);
    }
}
