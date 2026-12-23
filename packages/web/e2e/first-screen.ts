/**
 * How long the first screen may take when the app runs on its embedded store.
 *
 * With no server configured, nothing paints until PGlite has compiled about
 * 10 MB of WebAssembly and created a new database in the browser. That is mostly
 * CPU work: 5 to 8 seconds on a normal CI runner, but slow runners have finished
 * just after the default 10 second limit (CI run 51251884147 drew Home 0.1 s too
 * late). Use it only for the wait on that first screen, so later steps keep the
 * default limit.
 */
export const EMBEDDED_FIRST_SCREEN_MS = 30_000;

/** Whole-test limit for those specs: the first screen, plus the usual 30 seconds. */
export const EMBEDDED_TEST_MS = EMBEDDED_FIRST_SCREEN_MS + 30_000;
