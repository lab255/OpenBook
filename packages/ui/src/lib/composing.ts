/** Whether a key belongs to an input method, such as Enter accepting a Japanese conversion.
 *  WebKit can send that key once composition has ended, marked only by keyCode 229. */
export const isComposing = (event: KeyboardEvent): boolean => event.isComposing || event.keyCode === 229;
