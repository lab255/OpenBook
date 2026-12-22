/** Class strings the export viewer never renders (see vite.viewer.config.js). */

/** Left-aligned at every width. The title stays clear of the close button. */
export const DIALOG_HEADER = 'flex flex-col space-y-1.5 text-left [&>h2]:pr-6';
/** For a centred header, which has to ignore the close button to stay centred. */
export const DIALOG_HEADER_CENTERED = 'items-center text-center [&>h2]:pr-0';
