import React, {useEffect, useRef, useState} from 'react';
import {Copy, Download, ExternalLink, ImageOff, ImagePlus, Loader2, Maximize2, MoreHorizontal, Pencil, Scaling, Trash2, Upload} from 'lucide-react';
import {t, type TKey} from '@/i18n';
import {openLightbox} from '@/lib/imageLightbox';
import {copyText} from '@/lib/pageActions';
import {blockId, blockProp, removeBlock, setBlockProp, type BlockMap} from './model';
import {
  MAX_IMAGE_DATA_URL_BYTES,
  dataUrlByteLength,
  dataUrlMime,
  dataUrlToBytes,
  imageBlockFromFile,
  isDataUrl,
  isImageFile,
  opensAlone,
  shownMime,
  type ImageBlockProps,
} from './imageBlock';
import {assetBridge} from '@/lib/assetBridge';
import {getPageIdForDoc} from '@/lib/aiBridge';
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuCheckboxItem, DropdownMenuSeparator, DropdownMenuSub,
  DropdownMenuSubTrigger, DropdownMenuSubContent,
} from '@/components/ui/dropdown-menu';
import {MENU_DESTRUCTIVE_CLASS, MENU_WIDTH_MD, MENU_WIDTH_SM} from '@/components/ui/menu-components';
import type {BlockEditorController} from './useBlockEditor';
import type {EditorUI} from './BlockEditor';

function focusAltInput(input: HTMLInputElement | null) {
  input?.focus();
  input?.select();
}

/**
 * The native image block (Assets A2).
 *
 * The picture is stored as an **`assetId`** (a content-addressed asset store id);
 * this view resolves it to an **object URL** via the asset bridge for `<img src>`,
 * revoking the URL on unmount / change so nothing leaks. A block still holding a
 * legacy A0 `data:` URL in `src` renders it directly (back-compat) and — in an
 * editable context with an asset backend — is lazily migrated to an `assetId`
 * once (its bytes uploaded, the inline data-URL dropped from the CRDT). Renders
 * an editable **alt** + **caption**, **resize** handle + preset sizes, and
 * loading / placeholder / broken states. All edit affordances are gated on
 * `editor.readOnly`, so a viewer / present-mode / locked-group reader sees a
 * clean figure with no chrome.
 */

const SIZE_PRESETS: Array<{label: string; title: TKey; width: string | undefined}> = [
  {label: 'S', title: 'blocks.image.sizeSmall', width: '30%'},
  {label: 'M', title: 'blocks.image.sizeMedium', width: '60%'},
  {label: 'L', title: 'blocks.image.sizeFull', width: undefined},
];

export type CopyImageResult = 'image' | 'url' | 'failed';

/**
 * Copy the rendered pixels when the browser exposes the binary clipboard API.
 * WKWebView commonly omits `ClipboardItem`/`clipboard.write` (and cross-origin
 * images can taint a canvas), so unsupported/error paths fall back to a stable
 * image URL through the shared text-copy helper and its `execCommand` fallback.
 * Ephemeral blob URLs and oversized inline data URLs are never copied as text.
 */
export async function copyRenderedImage(
  image: HTMLImageElement,
  src: string,
  originalSrc: string | undefined = src,
): Promise<CopyImageResult> {
  try {
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) throw new Error('binary clipboard unavailable');
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth || image.width || 1;
    canvas.height = image.naturalHeight || image.height || 1;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas unavailable');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((value) => (value ? resolve(value) : reject(new Error('image encoding failed'))), 'image/png');
    });
    await navigator.clipboard.write([new ClipboardItem({'image/png': blob})]);
    return 'image';
  } catch {
    const fallbackSrc = originalSrc ?? src;
    if (
      !fallbackSrc ||
      fallbackSrc.startsWith('blob:') ||
      (isDataUrl(fallbackSrc) && dataUrlByteLength(fallbackSrc) > MAX_IMAGE_DATA_URL_BYTES)
    ) {
      return 'failed';
    }
    return (await copyText(fallbackSrc)) ? 'url' : 'failed';
  }
}

function saveImage(src: string, alt: string): void {
  const anchor = document.createElement('a');
  anchor.href = src;
  anchor.download = `${alt.trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'image'}.png`;
  anchor.rel = 'noreferrer';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

export const ImageBlockView: React.FC<{block: BlockMap; editor: BlockEditorController; ui: EditorUI}> = ({
  block,
  editor,
}) => {
  const id = blockId(block);
  const assetId = blockProp<string>(block, 'assetId');
  const rawSrc = blockProp<string>(block, 'src') ?? '';
  // A legacy inline `data:` URL (A0) vs any other stored `src` (a plain URL).
  const legacyDataUrl = isDataUrl(rawSrc) ? rawSrc : '';
  const directSrc = !isDataUrl(rawSrc) && rawSrc ? rawSrc : '';
  const alt = blockProp<string>(block, 'alt') ?? '';
  const caption = blockProp<string>(block, 'caption') ?? '';
  const width = blockProp<string>(block, 'width');
  const readOnly = editor.readOnly;
  const [altEditing, setAltEditing] = useState(false);
  const [broken, setBroken] = useState(false);
  // The resolved object URL for an assetId, and whether we're still fetching it.
  // `resolving` seeds from whether we have an assetId so a block with one paints
  // the loading state on the FIRST frame — never a flash of the empty "add image"
  // placeholder before the resolve effect runs.
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const shownAs = __OB_SAFE_EXPORT_VIEWER__ ? null : useState('');
  const [resolving, setResolving] = useState(Boolean(assetId));
  // A failed/limited ingest: `soft` (a size cap) reads as a muted info note, a
  // hard error as destructive red — both are announced (role="alert").
  const [notice, setNotice] = useState<{message: string; soft: boolean} | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const altRef = useRef<HTMLInputElement>(null);

  const set = (key: string, value: unknown): void =>
    editor.doc.transact(() => setBlockProp(block, key, value), 'local');

  // ── Resolve an assetId → an object URL for <img src> ───────────────────────
  // Fetch the bytes via the asset bridge, wrap them in a Blob, create an object
  // URL; revoke it on unmount / when the assetId changes so nothing leaks.
  useEffect(() => {
    if (!assetId) {
      setObjectUrl(null);
      return;
    }
    let cancelled = false;
    let created: string | null = null;
    setObjectUrl(null); // show the loading state while (re)resolving
    setResolving(true);
    setBroken(false);
    void assetBridge
      .getAsset(assetId)
      .then((asset) => {
        if (cancelled) return;
        if (!asset) {
          setBroken(true); // missing / unreadable → broken state
          return;
        }
        created = URL.createObjectURL(new Blob([asset.bytes as BlobPart], {type: __OB_SAFE_EXPORT_VIEWER__ ? asset.mime : shownMime(asset.mime)}));
        if (!__OB_SAFE_EXPORT_VIEWER__) shownAs?.[1](shownMime(asset.mime));
        setObjectUrl(created);
      })
      .catch(() => {
        if (!cancelled) setBroken(true);
      })
      .finally(() => {
        if (!cancelled) setResolving(false);
      });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [assetId]);

  // ── Lazy migration: legacy `data:` URL → assetId (Assets A2) ────────────────
  // Once, in an editable context with an asset backend, upload the inline bytes
  // then rewrite the block to an assetId and drop the data-URL from the CRDT.
  // Guarded so it uploads at most once; a transient failure clears the guard for
  // a later retry. A viewer never migrates (can't write) — the data-URL renders
  // directly. Content-addressed dedup makes a re-upload idempotent regardless.
  const migratedRef = useRef(false);
  useEffect(() => {
    if (readOnly || assetId || !legacyDataUrl || migratedRef.current) return;
    if (!assetBridge.ready()) return;
    const pageId = getPageIdForDoc(editor.doc);
    if (!pageId) return;
    const bytes = dataUrlToBytes(legacyDataUrl);
    if (!bytes) return;
    migratedRef.current = true;
    let cancelled = false;
    void (async () => {
      try {
        const {id: newId} = await assetBridge.putAsset(bytes, dataUrlMime(legacyDataUrl), pageId);
        if (cancelled) return;
        editor.doc.transact(() => {
          setBlockProp(block, 'assetId', newId);
          setBlockProp(block, 'src', undefined); // drop the inline base64 from the CRDT
        }, 'local');
      } catch {
        migratedRef.current = false; // allow a retry on the next render / remount
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [assetId, legacyDataUrl, readOnly, editor, block]);

  const pickFile = (): void => fileRef.current?.click();

  const ingestFile = async (file: File | null | undefined): Promise<void> => {
    if (!isImageFile(file)) {
      setNotice({message: (__OB_SAFE_EXPORT_VIEWER__ ? 'That file isn’t an image.' : t('editor.edit.thatFileIsnTAnImage')), soft: false});
      return;
    }
    const res = await imageBlockFromFile(file, getPageIdForDoc(editor.doc) ?? undefined);
    if ('error' in res) {
      setNotice({message: res.error, soft: Boolean(res.soft)});
      return;
    }
    setNotice(null);
    setBroken(false);
    const props = res.block.props as unknown as ImageBlockProps;
    editor.doc.transact(() => {
      // Set the produced form and clear the other, so replacing an image never
      // leaves a stale assetId + src on the same block.
      if (props.assetId) {
        setBlockProp(block, 'assetId', props.assetId);
        setBlockProp(block, 'src', undefined);
      } else if (props.src) {
        setBlockProp(block, 'src', props.src);
        setBlockProp(block, 'assetId', undefined);
      }
      // Seed alt from the file name only when the author hasn't written one.
      if (props.alt && !alt) setBlockProp(block, 'alt', props.alt);
    }, 'local');
  };

  const onFileInput = (e: React.ChangeEvent<HTMLInputElement>): void => {
    void ingestFile(e.target.files?.[0]);
    e.target.value = ''; // allow re-picking the same file
  };

  // Drag the right edge to set a percentage width against the content column.
  const onResizeDown = (e: React.PointerEvent): void => {
    if (readOnly) return;
    e.preventDefault();
    e.stopPropagation();
    const frame = frameRef.current;
    // The frame's parent is the <figure> (.obe-image); it stretches to the
    // content column, so its width is the 100% the percentage is measured against.
    const container = frame?.parentElement;
    if (!frame || !container) return;
    const containerWidth = container.getBoundingClientRect().width;
    if (containerWidth <= 0) return;
    const bounds = frame.getBoundingClientRect();
    const frameCenterX = bounds.left + bounds.width / 2;
    const move = (ev: PointerEvent): void => {
      const px = 2 * Math.abs(ev.clientX - frameCenterX);
      const pct = Math.max(15, Math.min(100, Math.round((px / containerWidth) * 100)));
      set('width', `${pct}%`);
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // The picture URL for <img>: the resolved object URL (assetId path) or a legacy
  // inline data-URL / direct URL (rendered directly for back-compat).
  const displaySrc = assetId ? objectUrl : legacyDataUrl || directSrc;
  const hasImage = Boolean(displaySrc) && !broken;
  // An assetId still resolving (bytes not yet fetched) — a loading state distinct
  // from the empty/broken placeholder.
  const loading = Boolean(assetId) && resolving && !objectUrl && !broken;

  // Open the full-viewport lightbox (LBX-1) on whatever the block is currently
  // showing. `trigger` is the element that opened it, so focus returns there on
  // close. Guarded on a resolved src so a still-loading / broken block is inert.
  const openView = (trigger: HTMLElement | null): void => {
    if (!displaySrc) return;
    openLightbox({src: displaySrc, alt, caption, trigger});
  };

  const focusAlt = (): void => {
    setAltEditing(true);
    // Preserve the standalone viewer bundle. App focus follows the input mount.
    if (__OB_SAFE_EXPORT_VIEWER__) requestAnimationFrame(() => {
      altRef.current?.focus();
      altRef.current?.select();
    });
  };

  // The size cap is a soft, temporary limit → muted info tone; a bad file is a
  // hard error → destructive tone. Both announce via role="alert".
  const noticeEl = notice && (
    <div className={notice.soft ? 'obe-image-notice' : 'obe-image-error'} role="alert">
      {notice.message}
    </div>
  );

  // ── Loading state (resolving an assetId) ───────────────────────────────────
  if (loading) {
    return (
      <figure className="obe-image obe-image-empty" contentEditable={false} data-block-image={id}>
        <div className="obe-image-placeholder obe-image-placeholder-static" aria-label={alt || (__OB_SAFE_EXPORT_VIEWER__ ? 'Loading image' : t('editor.edit.loadingImageHint'))} aria-busy>
          <Loader2 className="obe-image-placeholder-icon animate-spin" aria-hidden />
          <span>{__OB_SAFE_EXPORT_VIEWER__ ? 'Loading image…' : t('editor.edit.loadingImage')}</span>
        </div>
        {caption && <figcaption className="obe-image-caption" style={{width: width ?? '100%'}}>{caption}</figcaption>}
      </figure>
    );
  }

  // ── Placeholder / broken state ─────────────────────────────────────────────
  if (!hasImage) {
    // A viewer never sees an upload affordance — just a quiet marker.
    if (readOnly) {
      return (
        <figure className="obe-image obe-image-empty" contentEditable={false} data-block-image={id}>
          <div className="obe-image-placeholder obe-image-placeholder-static" aria-label={alt || (__OB_SAFE_EXPORT_VIEWER__ ? 'Image' : t('editor.edit.image'))}>
            <ImageOff className="obe-image-placeholder-icon" aria-hidden />
            <span>{broken ? (__OB_SAFE_EXPORT_VIEWER__ ? 'Image unavailable' : t('editor.edit.imageUnavailable')) : (__OB_SAFE_EXPORT_VIEWER__ ? 'Image' : t('editor.edit.image'))}</span>
          </div>
          {caption && <figcaption className="obe-image-caption" style={{width: width ?? '100%'}}>{caption}</figcaption>}
        </figure>
      );
    }
    return (
      <figure className="obe-image obe-image-empty" contentEditable={false} data-block-image={id}>
        <button
          type="button"
          className="obe-image-placeholder"
          aria-label={broken ? (__OB_SAFE_EXPORT_VIEWER__ ? 'Image failed to load — choose another' : t('editor.edit.imageFailedToLoadChooseAnother')) : (__OB_SAFE_EXPORT_VIEWER__ ? 'Upload an image' : t('editor.edit.uploadAnImage'))}
          onClick={pickFile}
        >
          {broken ? <ImageOff className="obe-image-placeholder-icon" aria-hidden /> : <ImagePlus className="obe-image-placeholder-icon" aria-hidden />}
          <span className="obe-image-placeholder-title">{broken ? (__OB_SAFE_EXPORT_VIEWER__ ? 'Image failed to load' : t('editor.edit.imageFailedToLoad')) : (__OB_SAFE_EXPORT_VIEWER__ ? 'Add an image' : t('editor.edit.addAnImage'))}</span>
          <span className="obe-image-placeholder-hint">{__OB_SAFE_EXPORT_VIEWER__ ? 'Click to upload, or paste / drop an image' : t('editor.edit.clickToUploadOrPasteDrop')}</span>
        </button>
        {noticeEl}
        {__OB_SAFE_EXPORT_VIEWER__ ? (<input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="obe-sr-only"
          aria-label={__OB_SAFE_EXPORT_VIEWER__ ? 'Choose an image file' : t('editor.edit.chooseAnImageFile')}
          onChange={onFileInput}
        />) : (<input
          key="image-file"
          ref={fileRef}
          type="file"
          accept="image/*"
          className="obe-sr-only"
          aria-label={__OB_SAFE_EXPORT_VIEWER__ ? 'Choose an image file' : t('editor.edit.chooseAnImageFile')}
          onChange={onFileInput}
        />)}
        {caption && <figcaption className="obe-image-caption" style={{width: width ?? '100%'}}>{caption}</figcaption>}
      </figure>
    );
  }

  const menuItems = (dropdown: boolean): React.ReactNode => {
    const MenuItem = dropdown ? DropdownMenuItem : ContextMenuItem;
    const MenuCheckboxItem = dropdown ? DropdownMenuCheckboxItem : ContextMenuCheckboxItem;
    const MenuSeparator = dropdown ? DropdownMenuSeparator : ContextMenuSeparator;
    const MenuSub = dropdown ? DropdownMenuSub : ContextMenuSub;
    const MenuSubTrigger = dropdown ? DropdownMenuSubTrigger : ContextMenuSubTrigger;
    const MenuSubContent = dropdown ? DropdownMenuSubContent : ContextMenuSubContent;
    return (<>
      <MenuItem
        onSelect={() => imageRef.current && void copyRenderedImage(imageRef.current, displaySrc!, rawSrc)}
      >
        <Copy className="mr-2 h-3.5 w-3.5" /> {t('blocks.image.copy')}
      </MenuItem>
      <MenuItem onSelect={() => saveImage(displaySrc!, alt)}>
        <Download className="mr-2 h-3.5 w-3.5" /> {t('blocks.image.saveAs')}
      </MenuItem>
      {(__OB_SAFE_EXPORT_VIEWER__ || !assetId || opensAlone(shownAs?.[0] ?? '')) && <MenuItem onSelect={() => window.open(displaySrc!, '_blank', 'noopener,noreferrer')}>
        <ExternalLink className="mr-2 h-3.5 w-3.5" /> {t('blocks.image.openOriginal')}
      </MenuItem>}
      {!readOnly && (
        <>
          <MenuItem onSelect={pickFile}>
            <Upload className="mr-2 h-3.5 w-3.5" /> {t('blocks.image.replace')}…
          </MenuItem>
          <MenuItem onSelectAfterClose={focusAlt}>
            <Pencil className="mr-2 h-3.5 w-3.5" /> {t('blocks.image.setAltText')}
          </MenuItem>
          <MenuSub>
            <MenuSubTrigger><Scaling className="mr-2 h-3.5 w-3.5" /> {t('blocks.image.size')}</MenuSubTrigger>
            <MenuSubContent className={MENU_WIDTH_SM}>
              {SIZE_PRESETS.map((preset) => {
                const active = (preset.width ?? undefined) === (width ?? undefined);
                return (
                  <MenuCheckboxItem
                    key={preset.label}
                    checked={active}
                    onSelect={() => set('width', preset.width)}
                  >
                    {t(preset.title)}
                  </MenuCheckboxItem>
                );
              })}
            </MenuSubContent>
          </MenuSub>
          <MenuSeparator />
          <MenuItem
            className={MENU_DESTRUCTIVE_CLASS}
            onSelect={() => {
              removeBlock(editor.doc, id);
              editor.clearSelection();
            }}
          >
            <Trash2 className="mr-2 h-3.5 w-3.5" /> {t('blocks.image.deleteBlock')}
          </MenuItem>
        </>
      )}
    </>);
  };

  // ── Image state ────────────────────────────────────────────────────────────
  return (
    <figure className="obe-image" contentEditable={false} data-block-image={id}>
      <div ref={frameRef} className="obe-image-frame" style={{width: width ?? '100%'}}>
        <ContextMenu>
          <ContextMenuTrigger asChild onContextMenu={(e) => e.stopPropagation()}>
            <img
              ref={imageRef}
              className={`obe-image-img${readOnly ? ' obe-image-img-zoom' : ''}`}
              src={displaySrc ?? ''}
              alt={alt}
              draggable={false}
              onError={() => setBroken(true)}
              onLoad={() => setBroken(false)}
              // Read-only / present mode: a plain click (or Enter/Space, since the
              // image is a focusable button here) opens the lightbox. In edit mode
              // the image stays inert so selection + drag-resize are unaffected —
              // there the Expand button in the hover toolbar is the trigger.
              {...(readOnly
                ? {
                  role: 'button',
                  tabIndex: 0,
                  // Fold the alt text into the accessible name when the author wrote
                  // one, so the trigger announces *which* picture it opens.
                  'aria-label': alt ? t('blocks.image.viewAlt', {alt}) : t('blocks.image.view'),
                  onClick: (e: React.MouseEvent<HTMLImageElement>) => openView(e.currentTarget),
                  onKeyDown: (e: React.KeyboardEvent<HTMLImageElement>) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openView(e.currentTarget);
                    }
                  },
                }
                : {})}
            />
          </ContextMenuTrigger>
          <ContextMenuContent className={MENU_WIDTH_MD} onCloseAutoFocus={(e) => { if (altEditing) e.preventDefault(); }}>
            {menuItems(false)}
          </ContextMenuContent>
        </ContextMenu>
        <div className="obe-media-bar" data-surface="media" contentEditable={false}>
          <button type="button" className="obe-media-btn" data-chrome="view" aria-label={t('blocks.image.expand')} title={t('blocks.image.expand')} onClick={(e) => openView(e.currentTarget)}>
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
          {!readOnly && (<>
            <button type="button" className="obe-media-btn" data-chrome="author" aria-label={t('blocks.image.replace')} title={t('blocks.image.replace')} onClick={pickFile}>
              <Upload className="h-3.5 w-3.5" />
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="obe-media-btn" data-chrome="author" aria-label={__OB_SAFE_EXPORT_VIEWER__ ? 'Image actions' : t('editor.edit.imageActions')} title={__OB_SAFE_EXPORT_VIEWER__ ? 'Image actions' : t('editor.edit.imageActions')}><MoreHorizontal className="h-3.5 w-3.5" /></button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className={MENU_WIDTH_MD} onCloseAutoFocus={(e) => { if (altEditing) e.preventDefault(); }}>{menuItems(true)}</DropdownMenuContent>
            </DropdownMenu>
          </>)}
        </div>
        {!readOnly && (['left', 'right'] as const).map((edge) => (
          <button key={edge} type="button" className="obe-image-resize" data-edge={edge}
            aria-label={edge === 'right' ? (__OB_SAFE_EXPORT_VIEWER__ ? 'Resize image' : t('editor.edit.resizeImage')) : (__OB_SAFE_EXPORT_VIEWER__ ? 'Resize image from left' : t('editor.edit.resizeImageFromLeft'))}
            title={__OB_SAFE_EXPORT_VIEWER__ ? 'Drag to resize' : t('editor.edit.dragToResize')} onPointerDown={onResizeDown} />
        ))}
      </div>
      {!readOnly && altEditing && (
        <input
          ref={__OB_SAFE_EXPORT_VIEWER__ ? altRef : focusAltInput}
          className="obe-image-alt"
          value={alt}
          placeholder={__OB_SAFE_EXPORT_VIEWER__ ? 'Alt text (describe the image for accessibility)' : t('editor.edit.altTextDescribeTheImageFor')}
          aria-label={__OB_SAFE_EXPORT_VIEWER__ ? 'Alt text' : t('editor.edit.altText')}
          spellCheck
          onBlur={() => setAltEditing(false)}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          onChange={(e) => set('alt', e.target.value || undefined)}
        />
      )}
      {readOnly ? (
        caption && <figcaption className="obe-image-caption" style={{width: width ?? '100%'}}>{caption}</figcaption>
      ) : (
        <input
          className="obe-image-caption obe-image-caption-input"
          style={{width: width ?? '100%'}}
          value={caption}
          placeholder={__OB_SAFE_EXPORT_VIEWER__ ? 'Add a caption…' : t('editor.edit.addACaption')}
          aria-label={__OB_SAFE_EXPORT_VIEWER__ ? 'Image caption' : t('editor.edit.imageCaption')}
          spellCheck
          onChange={(e) => set('caption', e.target.value || undefined)}
        />
      )}
      {!readOnly && (
        __OB_SAFE_EXPORT_VIEWER__ ? (<input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="obe-sr-only"
          aria-label={__OB_SAFE_EXPORT_VIEWER__ ? 'Choose an image file' : t('editor.edit.chooseAnImageFile')}
          onChange={onFileInput}
        />) : (<input
          key="image-file"
          ref={fileRef}
          type="file"
          accept="image/*"
          className="obe-sr-only"
          aria-label={__OB_SAFE_EXPORT_VIEWER__ ? 'Choose an image file' : t('editor.edit.chooseAnImageFile')}
          onChange={onFileInput}
        />)
      )}
      {noticeEl}
    </figure>
  );
};

export default ImageBlockView;
