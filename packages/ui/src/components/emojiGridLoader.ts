// Keep the dynamic import out of the standalone read-only viewer.
export async function loadEmojiGrid() {
  if (__OB_SAFE_EXPORT_VIEWER__) throw new Error('Icon editing is unavailable in the viewer');
  return import('./EmojiGrid');
}

// A first render through React.lazy can still show the Suspense fallback
// even when the browser already has the chunk. Use the resolved grid directly.
export let readyGrid: typeof import('./EmojiGrid').default | undefined;

export async function preloadEmojiGrid() {
  if (readyGrid) return;
  try {
    readyGrid = (await loadEmojiGrid()).default;
  } catch {
    // A speculative request can fail. Let the actual open retry.
  }
}
