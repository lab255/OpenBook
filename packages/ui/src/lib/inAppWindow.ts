/**
 * Whether this page, at a library's web address, is shown in a window of the app. The app puts
 * the mark there before the page starts (src-tauri/src/library_window). It is only about what
 * to show: anybody can set it in their own browser, and nothing is allowed because of it.
 */
export function inAppWindow(): boolean {
  try {
    return sessionStorage.getItem('openbook.window') === '1';
  } catch {
    return false;
  }
}
