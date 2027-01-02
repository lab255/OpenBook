//! Questions that the system asks, so nothing in the page can answer them. The page says only
//! in which language.

use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rfd::{MessageButtons, MessageDialogResult};
use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;

/// Nobody has read a question by then. What they pressed was meant for something else.
const TOO_SOON: Duration = Duration::from_millis(500);

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Language {
    #[default]
    En,
    De,
    Ja,
    Zh,
}

impl Language {
    pub fn of(locale: &str) -> Self {
        match locale {
            "de" => Self::De,
            "ja" => Self::Ja,
            "zh" => Self::Zh,
            _ => Self::En,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Question {
    pub title: String,
    pub text: String,
    /// The default, and what closing the question means.
    pub no: &'static str,
    pub yes: &'static str,
}

/// Asks on this app window, and waits for as long as the person takes.
pub async fn ask(app: &AppHandle, window: &str, question: &Question) -> bool {
    answer(|| show(app.clone(), window.to_string(), question.clone())).await
}

async fn answer<F: Future<Output = bool>>(show: impl Fn() -> F) -> bool {
    for _ in 0..2 {
        let since = Instant::now();
        let yes = show().await;
        if since.elapsed() >= TOO_SOON {
            return yes;
        }
    }
    false
}

/// Windows shows the title in one line that can be cut off, so there the whole question is in
/// the text as well.
fn text_of(Question { title, text, .. }: &Question, windows: bool) -> String {
    if windows { format!("{title}\n\n{text}") } else { text.clone() }
}

/// The first button is the default one.
fn buttons(Question { no, yes, .. }: &Question) -> MessageButtons {
    MessageButtons::OkCancelCustom((*no).into(), (*yes).into())
}

/// Only the button itself is a yes.
fn is_yes(Question { yes, .. }: &Question, said: &MessageDialogResult) -> bool {
    matches!(said, MessageDialogResult::Custom(button) if button == yes)
}

/// Closing the question, closing the window it is on, and everything that goes wrong is a No.
async fn show(app: AppHandle, window: String, question: Question) -> bool {
    let Some(window) = app.get_webview_window(&window) else { return false };
    let text = text_of(&question, cfg!(windows));
    if cfg!(target_os = "linux") {
        let _ = app.run_on_main_thread(move || _ = window.show().and_then(|()| window.unminimize()));
        // Only this way the answer is the button itself there. The other one says the same for
        // the second button as for closing the question. It waits, so on a thread of its own.
        let shown = tauri::async_runtime::spawn_blocking(move || {
            let said = rfd::MessageDialog::new().set_level(rfd::MessageLevel::Info).set_title(&question.title).set_description(text).set_buttons(buttons(&question)).show();
            is_yes(&question, &said)
        });
        return shown.await.unwrap_or(false);
    }
    let (tell, told) = oneshot::channel();
    let once = Arc::new(Mutex::new(Some(tell)));
    let tell = move |yes: bool| {
        if let Some(tell) = once.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take() {
            let _ = tell.send(yes);
        }
    };
    // The system wants its dialogs made on the main thread.
    let app_there = app.clone();
    let shown = app.run_on_main_thread(move || {
        // A question whose window goes never answers by itself.
        let gone = tell.clone();
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                gone(false);
            }
        });
        // It can have gone on the way here.
        if app_there.get_webview_window(window.label()).is_none() {
            return tell(false);
        }
        let _ = window.show().and_then(|()| window.unminimize());
        let dialog = rfd::AsyncMessageDialog::new().set_level(rfd::MessageLevel::Info).set_title(&question.title).set_description(text).set_buttons(buttons(&question));
        let choice = dialog.set_parent(&window).show();
        tauri::async_runtime::spawn(async move {
            tell(is_yes(&question, &choice.await));
        });
    });
    shown.is_ok() && told.await.unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    #[test]
    fn the_page_says_only_in_which_language() {
        assert_eq!(["de", "ja", "zh", "en", "fr", ""].map(Language::of), [Language::De, Language::Ja, Language::Zh, Language::En, Language::En, Language::En]);
    }

    #[test]
    fn no_is_the_default_and_only_the_other_button_is_a_yes() {
        let question = Question { title: "Title?".into(), text: "Text.".into(), no: "No", yes: "Yes" };
        assert!(matches!(buttons(&question), MessageButtons::OkCancelCustom(first, second) if first == "No" && second == "Yes"));
        assert!(is_yes(&question, &MessageDialogResult::Custom("Yes".into())));
        for said in [MessageDialogResult::Custom("No".into()), MessageDialogResult::Cancel, MessageDialogResult::No, MessageDialogResult::Ok, MessageDialogResult::Yes] {
            assert!(!is_yes(&question, &said), "{said:?}");
        }
    }

    #[test]
    fn on_windows_the_text_has_the_whole_question() {
        let question = Question { title: "Title?".into(), text: "Text.".into(), no: "No", yes: "Yes" };
        assert_eq!((text_of(&question, true), text_of(&question, false)), ("Title?\n\nText.".into(), "Text.".into()));
    }

    #[test]
    fn an_answer_that_comes_too_soon_isnt_one() {
        for (waits, asked, yes) in [([0, 0], 2, false), ([0, 600], 2, true), ([600, 0], 1, true)] {
            let times = AtomicU32::new(0);
            let said = tauri::async_runtime::block_on(answer(|| {
                let wait = waits[times.fetch_add(1, Ordering::SeqCst) as usize];
                async move {
                    tokio::time::sleep(Duration::from_millis(wait)).await;
                    true
                }
            }));
            assert_eq!((said, times.load(Ordering::SeqCst)), (yes, asked));
        }
    }
}
