// Has the library's page save, and returns how that goes: 'asking', 'saving', or the answer
// 'saved', 'stay' or 'failed'. The window runs this once for each state (`save` in mod.rs),
// and puts in the capital words: which save this is, and how many states it has already.
if (window.openbookSave) return window.openbookSave(RUN, ROUND, SEEN);

// An older library can't say it. It asks by itself before it closes, but only about what it
// can't send; so for that question it is without a connection, and tells about all its text.
// What else it sends is counted from outside (start.js).
if (SEEN === 0) return 'saving';
let reports = false; // From 4.9.2 on it asks whether it is without a connection, and tells about text.
const unsaved = () => {
  const leaving = new Event('beforeunload', {cancelable: true});
  Object.defineProperty(navigator, 'onLine', {get: () => { reports = true; return false; }, configurable: true});
  try { dispatchEvent(leaving); } finally { delete navigator.onLine; }
  return leaving.defaultPrevented;
};
const sent = window.openbookSent;
const refused = sent.refused;
// Something was typed, and nothing has reached the library since: maybe it isn't saved. A field
// sends what it stores when it is left, or about a second later. If nothing comes, it stores nothing.
const typed = () => {
  const {text, field, stored, failed} = sent;
  if (text > stored) return true;
  if (!field || field.typed < stored) return false;
  return failed > stored || (!field.left && field.element.isConnected) || performance.now() - Math.max(field.typed, field.left) < 1500;
};
const open = () => unsaved() || sent.going > 0 || (!reports && typed());
const end = performance.now() + 2500;
sent.acted = performance.now(); // What the page starts from here on is part of a change, also a read.
unsaved(); // Takes what is being typed in a field.
if (!reports) document.activeElement?.blur?.();
for (let last = performance.now();;) { // One change can wait for the answer to another.
  await new Promise((next) => setTimeout(next, 80));
  const now = performance.now();
  if (sent.refused > refused) return 'failed';
  if (open()) last = now;
  else if (now - Math.max(last, sent.ended) > 150) return 'saved';
  if (now > end) return 'failed';
}
