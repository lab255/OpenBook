/**
 * Tracks the user's most recent DOCUMENT text selection so the assistant can
 * pass it as context. A module-level `selectionchange` listener (installed once
 * on the client) keeps the last meaningful selection even after focus moves to a
 * composer — by the time the user clicks into the assistant input the live
 * selection has collapsed, so capturing it in the panel would be too late.
 *
 * It is kept with the page it was made on, which the page's document names in
 * `data-document-page`. Selections anywhere else (the assistant panel, the
 * sidebar), across two pages, or in inputs are ignored.
 */
let last: {pageId: string; text: string} | null = null;

const pageOf = (node: Node | null | undefined): string | undefined => {
  const el = node instanceof Element ? node : node?.parentElement;
  return el?.closest('[data-agent-panel], input, textarea') ? undefined : el?.closest<HTMLElement>('[data-document-page]')?.dataset.documentPage;
};

if (typeof document !== 'undefined') {
  document.addEventListener('selectionchange', () => {
    const sel = window.getSelection();
    const text = sel?.toString().trim() ?? '';
    const pageId = text && pageOf(sel?.anchorNode);
    if (pageId && pageId === pageOf(sel?.focusNode)) last = {pageId, text};
  });
}

/** The last text selected on this page, or '' if the last selection was on another one. */
export const lastSelection = (pageId: string | undefined): string => (last && last.pageId === pageId ? last.text : '');
