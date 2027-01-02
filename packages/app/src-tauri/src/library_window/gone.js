// The page goes now, whatever becomes of its changes: that is decided. It tells the library, so
// that others don't see this person in it any longer, and returns once that has arrived.
const answers = window.openbookSent.answers = [];
dispatchEvent(new Event('beforeunload', {cancelable: true}));
await new Promise((next) => setTimeout(next));
await Promise.allSettled(answers);
return 'gone';
