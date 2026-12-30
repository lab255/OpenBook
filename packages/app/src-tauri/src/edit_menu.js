// Edit > Undo and Redo, chosen with the mouse. The page gets the same key press that ⌘Z sends,
// so whatever answers the keys answers the menu too. What it leaves alone, such as a text
// field, has WebKit's own undo. `REDO` is filled in by edit_menu.rs.
(() => {
  const at = document.activeElement ?? document.body;
  const press = new KeyboardEvent('keydown', {key: 'z', code: 'KeyZ', metaKey: true, shiftKey: REDO, bubbles: true, cancelable: true});
  // A frame has its own document, which a key sent from here can't reach.
  if (at.tagName === 'IFRAME' || at.dispatchEvent(press)) document.execCommand(REDO ? 'redo' : 'undo');
})();
