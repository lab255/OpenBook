import {t, type TKey} from '@/i18n';
import React, {useLayoutEffect, useRef, useState} from 'react';
import type {InlineAttrs} from './model';
import {COLOR_TOKENS} from './colors';
import {formatShortcut} from '@/lib/shortcuts';
import {
  INLINE_TOOLBAR_POSITION_OPTIONS,
  observePopupPosition,
  selectionAnchorRect,
  type PopupPosition,
} from './popupPosition';

/**
 * The floating formatting toolbar shown over a non-collapsed text selection.
 * Buttons use mousedown + preventDefault so the document selection survives
 * the click (the toolbar lives outside the contenteditable).
 */

export interface ToolbarState {
  anchorEl: HTMLElement;
  active: Partial<Record<keyof InlineAttrs, boolean>>;
}

const BUTTONS: {key: keyof InlineAttrs; label: string; title: TKey; className?: string}[] = [
  {key: 'b', label: 'B', title: 'editor.edit.boldB', className: 'obe-tb-bold'},
  {key: 'i', label: 'i', title: 'editor.edit.italicI', className: 'obe-tb-italic'},
  {key: 'u', label: 'U', title: 'editor.edit.underlineU', className: 'obe-tb-underline'},
  {key: 's', label: 'S', title: 'editor.edit.strikethroughS', className: 'obe-tb-strike'},
  {key: 'c', label: '</>', title: 'editor.edit.codeE'},
];

/** With its shortcut, as this machine writes it. */
const named = ({key, title}: (typeof BUTTONS)[number]): string =>
  t(title, {keys: formatShortcut({key: key === 'c' ? 'e' : key, mod: true, shift: key === 's'})});

export const InlineToolbar: React.FC<{
  state: ToolbarState;
  onToggle: (key: keyof InlineAttrs, value?: string) => void;
  /** Set (or, with `null`, clear) a colour on the selection. */
  onColor: (key: 'tc' | 'hl', token: string | null) => void;
}> = ({state, onToggle, onColor}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<PopupPosition | null>(null);
  const [colorOpen, setColorOpen] = useState(false);
  useLayoutEffect(() => {
    return observePopupPosition({
      popup: () => ref.current,
      anchor: () => selectionAnchorRect(state.anchorEl),
      boundary: () => state.anchorEl.closest<HTMLElement>('[data-radix-scroll-area-viewport]'),
      onPosition: setPosition,
      options: INLINE_TOOLBAR_POSITION_OPTIONS,
    });
  }, [state]);

  const pick = (key: 'tc' | 'hl', token: string | null): void => {
    onColor(key, token);
    setColorOpen(false);
  };
  return (
    <div
      ref={ref}
      className="obe-toolbar"
      data-placement={position?.placement}
      role="toolbar"
      aria-label={t('editor.edit.textFormatting')}
      style={
        position
          ? {left: position.left, top: position.top}
          : {left: 0, top: 0, visibility: 'hidden'}
      }
    >
      {BUTTONS.map((b) => (
        <button
          key={b.key}
          type="button"
          title={__OB_SAFE_EXPORT_VIEWER__ ? t(b.title) : named(b)}
          aria-label={__OB_SAFE_EXPORT_VIEWER__ ? t(b.title) : named(b)}
          aria-pressed={Boolean(state.active[b.key])}
          className={`obe-tb-btn ${b.className ?? ''}${state.active[b.key] ? ' obe-tb-on' : ''}`}
          onMouseDown={(e) => {
            e.preventDefault();
            onToggle(b.key);
          }}
        >
          {b.label}
        </button>
      ))}
      <span className="obe-tb-sep" />
      <button
        type="button"
        title={t('editor.edit.link')}
        aria-label={t('editor.edit.addLink')}
        aria-pressed={Boolean(state.active.a)}
        className={`obe-tb-btn${state.active.a ? ' obe-tb-on' : ''}`}
        onMouseDown={(e) => {
          e.preventDefault();
          if (state.active.a) {
            onToggle('a'); // toggles off
            return;
          }
          const url = document.getSelection()?.toString().match(/^https?:\/\/\S+$/)
            ? document.getSelection()!.toString()
            : null;
          // Minimal inline prompt-free flow: selection that *is* a URL links
          // itself; otherwise link to the selected text as https://<text>.
          const fallback = document.getSelection()?.toString().trim() ?? '';
          const href = url ?? (fallback && !fallback.includes(' ') ? `https://${fallback}` : null);
          if (href) onToggle('a', href);
        }}
      >
        ⛓
      </button>
      <span className="obe-tb-sep" />
      <button
        type="button"
        title={t('editor.edit.colourHighlight')}
        aria-label={t('editor.edit.textColourAndHighlight')}
        aria-pressed={colorOpen}
        className={`obe-tb-btn obe-tb-color${colorOpen ? ' obe-tb-on' : ''}`}
        onMouseDown={(e) => {
          e.preventDefault();
          setColorOpen((o) => !o);
        }}
      >
        A<span className="obe-tb-color-bar" aria-hidden />
      </button>
      {colorOpen && (
        <div className="obe-tb-colors" role="menu" aria-label={t('editor.edit.colours')} onMouseDown={(e) => e.preventDefault()}>
          <div className="obe-tb-colors-label">{t('slash.text.label')}</div>
          <div className="obe-tb-colors-row">
            <button type="button" className="obe-sw obe-sw-reset" title={t('menu.colour.default')} aria-label={t('editor.edit.defaultTextColour')} onMouseDown={(e) => {e.preventDefault(); pick('tc', null);}}>A</button>
            {COLOR_TOKENS.map((c) => (
              <button key={c.id} type="button" className={`obe-sw obe-fg-${c.id}`} title={t(`menu.colour.${c.id}` as TKey)} aria-label={t('editor.edit.textColourHint', {colour: t(`menu.colour.${c.id}` as TKey)})} onMouseDown={(e) => {e.preventDefault(); pick('tc', c.id);}}>A</button>
            ))}
          </div>
          <div className="obe-tb-colors-label">{t('editor.edit.highlight')}</div>
          <div className="obe-tb-colors-row">
            <button type="button" className="obe-sw obe-sw-fill obe-sw-reset" title={t('menu.colour.default')} aria-label={t('editor.edit.noHighlight')} onMouseDown={(e) => {e.preventDefault(); pick('hl', null);}} />
            {COLOR_TOKENS.map((c) => (
              <button key={c.id} type="button" className={`obe-sw obe-sw-fill obe-hl-${c.id}`} title={t(`menu.colour.${c.id}` as TKey)} aria-label={t('editor.edit.highlightColour', {colour: t(`menu.colour.${c.id}` as TKey)})} onMouseDown={(e) => {e.preventDefault(); pick('hl', c.id);}} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
