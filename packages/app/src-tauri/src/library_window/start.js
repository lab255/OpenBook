// Runs in a library's window before the library's page does.
try {
  // The app's look, once for each window: later changes there stay. The mark tells the page
  // that it is in a window of the app (inAppWindow.ts).
  if (!sessionStorage.getItem('openbook.window')) {
    sessionStorage.setItem('openbook.window', '1');
    for (const [key, value] of Object.entries(LOOK)) value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value);
  }
} catch { /* a page without storage starts with its own look */ }

// The page doesn't offer a microphone that it won't get.
delete globalThis.MediaDevices?.prototype.getUserMedia;

// For save.js, where the library can't say itself whether everything is saved: how many changes
// are on their way and how many were refused, when the last one was typed in a text or a field,
// stored, or refused, when somebody last did something, and when the last answer was there. And
// for gone.js: the answers that it waits for.
(() => {
  const sent = {going: 0, refused: 0, text: 0, field: null, stored: 0, failed: 0, acted: -Infinity, ended: 0, answers: null};
  Object.defineProperty(window, 'openbookSent', {value: sent});
  const noChange = /\/(?:updates|sync|awareness)$|^\/api\/(?:agent|mcp|library|workspace|ai)\//;
  const act = () => { sent.acted = performance.now(); };
  const send = window.fetch;
  window.fetch = function (...asks) {
    const answer = send.apply(this, asks);
    sent.answers?.push(answer);
    const [to, how] = asks, start = performance.now();
    // A change can begin with a read, as a new column does, right after a click or a key.
    const reads = ['GET', 'HEAD'].includes((how?.method ?? to?.method ?? 'GET').toUpperCase());
    if (reads && start - sent.acted > 1000 || noChange.test(new URL(to?.url ?? to, location.href).pathname)) return answer;
    sent.going += 1;
    // What follows from an answer starts once all of it is there, and belongs to the same change.
    const comes = async (got) => {
      if (got.headers.get('Content-Type')?.includes('json')) await got.clone().arrayBuffer();
      return got.ok || reads && got.status === 404;
    };
    void answer.then(comes).catch((error) => reads && error?.name === 'AbortError').then((ok) => {
      sent.going -= 1;
      act();
      sent.ended = sent.acted;
      if (!ok) sent.refused += 1;
      if (reads) return;
      if (ok) sent.stored = Math.max(sent.stored, start);
      else sent.failed = performance.now();
    });
    return answer;
  };
  // A field saves when it is left, also if that is long after the last key. A column moves when
  // it is let go.
  for (const what of ['click', 'keydown', 'pointerup', 'drop', 'focusout']) addEventListener(what, act, true);
  addEventListener('input', ({target}) => {
    act();
    // Searching, and asking the AI, change nothing in the library.
    if (target.closest?.('[type=search], [role=combobox], [role=searchbox], [data-agent-input]') || target.parentElement?.querySelector(':scope > .lucide-search')) return;
    if (target.matches?.('input, textarea, select')) sent.field = {element: target, typed: sent.acted, left: 0};
    else sent.text = sent.acted;
  }, true);
  addEventListener('focusout', ({target}) => {
    if (target === sent.field?.element) sent.field.left = performance.now();
  }, true);
})();
