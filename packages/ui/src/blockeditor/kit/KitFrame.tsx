import React, {useState} from 'react';
import {blockId, blockProp, setBlockProp, type BlockMap} from '../model';
import type {BlockEditorController} from '../useBlockEditor';
import {KitSettings} from './KitSettings';
import {useKitPageLock} from './lock';
import {varNameFromLabel} from './options';
import {useCachedInputScope} from './useCachedEval';
import {NAME_RE} from './scope';
import {cn} from '@/lib/utils';
import {t as translate} from '@/i18n';

/**
 * The shared chrome for every artifact-kit input: a quiet header (display name
 * + optional description, decoupled from the reactive symbol), the control
 * surface, and a ⚙ that opens a settings **popover** which expands into a
 * docked **side panel** for roomier configuration.
 *
 * Inputs are full-width by default; a "Compact" toggle opts back into the
 * inline single-row layout. The reactive symbol (`name`) is edited apart from
 * the human-facing label, so renaming the variable never disturbs the caption.
 */

export const kitSet = (editor: BlockEditorController, block: BlockMap, key: string, value: unknown): void =>
  editor.doc.transact(() => setBlockProp(block, key, value), 'local');

/** Inputs read full-width unless explicitly set compact. */
export const kitWide = (block: BlockMap): boolean => !blockProp<boolean>(block, 'compact');

/** A labelled config row used throughout the settings popover/panel. */
export const ConfigField: React.FC<{label: string; hint?: string; children: React.ReactNode}> = ({label, hint, children}) => (
  <label className="flex flex-col gap-1">
    <span className="text-xs font-medium text-foreground/80">{label}</span>
    {hint && <span className="-mt-0.5 text-xs text-muted-foreground">{hint}</span>}
    {children}
  </label>
);

const INPUT_CLS =
  'w-full rounded-md border border-border bg-card px-2 py-1 text-sm text-foreground outline-hidden focus:border-ring';

export const ConfigInput: React.FC<React.InputHTMLAttributes<HTMLInputElement> & {mono?: boolean}> = ({
  mono,
  className,
  ...props
}) => <input {...props} className={[INPUT_CLS, mono ? 'font-mono' : '', className].filter(Boolean).join(' ')} />;

export const ConfigTextarea: React.FC<React.TextareaHTMLAttributes<HTMLTextAreaElement>> = ({className, ...props}) => (
  <textarea {...props} rows={props.rows ?? 2} className={[INPUT_CLS, 'resize-y', className].filter(Boolean).join(' ')} />
);

/**
 * The page's published variable names as clickable chips, rendered under an
 * expression field. This is where the reactive model teaches itself: an author
 * writing a chart/status/progress expression sees exactly which symbols exist
 * (and one click inserts one) instead of having to discover names through the
 * per-input "Variable" override or the Dataflow pane.
 */
export const ScopeHints: React.FC<{editor: BlockEditorController; onPick: (name: string) => void}> = ({
  editor,
  onPick,
}) => {
  const cached = useCachedInputScope(editor);
  const names = Object.keys(cached.value ?? {}).sort();
  if (cached.pending && !cached.value) {
    return <span className="text-xs text-muted-foreground">{__OB_SAFE_EXPORT_VIEWER__ ? 'Loading variables…' : translate('editor.kit.loadingVariables')}</span>;
  }
  if (names.length === 0) {
    return <span className="text-xs text-muted-foreground">{__OB_SAFE_EXPORT_VIEWER__ ? 'No named inputs on this page yet — add a slider, number, or other input block.' : translate('editor.kit.noNamedInputsOnThisPageHint')}</span>;
  }
  return (
    <div className="flex flex-wrap items-center gap-1 pt-0.5">
      <span className="text-xs text-muted-foreground">{__OB_SAFE_EXPORT_VIEWER__ ? 'Variables:' : translate('editor.kit.variables')}</span>
      {names.map((name) => (
        <button
          key={name}
          type="button"
          disabled={editor.readOnly}
          className="cursor-pointer rounded-sm border border-border bg-muted/40 px-1 py-0.5 font-mono text-xs text-foreground/80 transition-colors hover:bg-hover"
          // preventDefault on mousedown keeps focus in the expression input.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(name)}
          title={__OB_SAFE_EXPORT_VIEWER__ ? `Insert ${name}` : translate('editor.access.insert', {name})}
        >
          {name}
        </button>
      ))}
    </div>
  );
};

/** Append a picked variable to an expression prop (space-separated). */
export const appendVar = (current: string, name: string): string =>
  current.trim().length > 0 ? `${current.trimEnd()} ${name}` : name;

/**
 * A labelled on/off row for the settings panel — the same layout the built-in
 * "Compact" / "Stays interactive when locked" toggles use, lifted out so the
 * new blocks (multi-select, free-entry, gating…) can reuse it instead of
 * re-laying-out a checkbox each time.
 */
export const ConfigToggle: React.FC<{
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}> = ({label, hint, checked, disabled, onChange}) => (
  <label className="flex cursor-pointer items-center justify-between gap-3">
    <span className="flex flex-col">
      <span className="text-xs font-medium text-foreground/80">{label}</span>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </span>
    <input
      type="checkbox"
      checked={checked}
      disabled={disabled}
      aria-label={label}
      onChange={(e) => onChange(e.target.checked)}
    />
  </label>
);

/**
 * A label that reads as plain text but is editable in place — the WYSIWYG way
 * to set a block's display name (and titles) right on the canvas, without
 * opening the settings popover. A borderless auto-sizing input (`field-sizing`)
 * so it looks like the text it replaces; falls back to a static span when the
 * editor is read-only (or the block's group is locked). `stopPropagation` keeps
 * keystrokes out of the surrounding block editor's shortcuts.
 *
 * On a read-only page the widget's *control* revives (interactive exemption)
 * with a `liveEditor`, so `readOnly` arrives `false` here — but the label is
 * chrome, not a control, and must stay frozen. {@link useKitPageLock} re-freezes
 * it independently of the control's editor.
 */
export const KitInlineText: React.FC<{
  value: string;
  placeholder?: string;
  ariaLabel: string;
  readOnly?: boolean;
  className?: string;
  onCommit: (value: string) => void;
}> = ({value, placeholder, ariaLabel, readOnly, className, onCommit}) => {
  const pageLocked = useKitPageLock();
  if (readOnly || pageLocked) {
    return <span className={cn('obe-kit-inline-readonly', className)}>{value || placeholder}</span>;
  }
  return (
    <input
      type="text"
      className={['obe-kit-inline', className].filter(Boolean).join(' ')}
      value={value}
      placeholder={placeholder}
      aria-label={ariaLabel}
      spellCheck={false}
      onChange={(e) => onCommit(e.target.value)}
      onBlur={(e) => {
        if (e.target.value !== '' && e.target.value.trim() === '') onCommit('');
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        e.stopPropagation();
      }}
    />
  );
};

/**
 * The reactive symbol, kept deliberately quiet. It auto-derives from the
 * display name (`varNameFromLabel`), so most authors never need it; it shows as
 * a muted "Variable `darkMode` · override" line that only expands into an input
 * when they choose to pin a custom symbol.
 */
const VariableNameField: React.FC<{block: BlockMap; editor: BlockEditorController; defaultName: string}> = ({
  block,
  editor,
  defaultName,
}) => {
  const explicit = blockProp<string>(block, 'name') ?? '';
  const derived = varNameFromLabel(blockProp<string>(block, 'label') ?? '');
  const [editing, setEditing] = useState(explicit.length > 0);
  const shown = explicit || derived || defaultName || 'value';
  const trimmedExplicit = explicit.trim();
  const invalid = trimmedExplicit !== '' && !NAME_RE.test(trimmedExplicit);

  if (!editing) {
    return (
      <button
        type="button"
        className="obe-kit-symbol-hint"
        onClick={() => !editor.readOnly && setEditing(true)}
        disabled={editor.readOnly}
        title={__OB_SAFE_EXPORT_VIEWER__ ? 'The symbol formulas and charts reference' : translate('editor.kit.theSymbolFormulasAndChartsReference')}
      >
        <span>{__OB_SAFE_EXPORT_VIEWER__ ? 'Variable' : translate('editor.kit.variable')}</span>
        <code className="obe-kit-symbol-code">{shown}</code>
        {!editor.readOnly && <span className="obe-kit-symbol-edit">{__OB_SAFE_EXPORT_VIEWER__ ? 'override' : translate('editor.kit.override')}</span>}
      </button>
    );
  }
  return (
    <ConfigField
      label={__OB_SAFE_EXPORT_VIEWER__ ? 'Variable name' : translate('editor.kit.variableName')}
      hint={__OB_SAFE_EXPORT_VIEWER__ ? (invalid ? 'Letters, digits and _ only — not published' : 'The symbol formulas and charts reference.') : translate(invalid ? 'editor.composer.invalid' : 'editor.kit.theSymbolFormulasAndChartsReference')}
    >
      <ConfigInput
        mono
        autoFocus
        value={explicit}
        placeholder={derived || defaultName}
        readOnly={editor.readOnly}
        spellCheck={false}
        aria-label={__OB_SAFE_EXPORT_VIEWER__ ? 'Variable name' : translate('editor.kit.variableName')}
        onChange={(e) => kitSet(editor, block, 'name', e.target.value)}
        onBlur={(e) => kitSet(editor, block, 'name', e.target.value.trim())}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
    </ConfigField>
  );
};

/**
 * The building block that pairs a **display name** with a **description** —
 * shared by every configuration card (inputs, charts, cards) so the two always
 * travel together. For input blocks (`symbol`) it also tucks in the
 * de-emphasized {@link VariableNameField}.
 */
export const NameDescriptionFields: React.FC<{
  block: BlockMap;
  editor: BlockEditorController;
  /** Prop holding the human display name (default `label`). */
  nameKey?: string;
  /** Placeholder for the display-name input. */
  namePlaceholder?: string;
  /** Prop holding the description (default `description`). */
  descKey?: string;
  /** Show the de-emphasized auto-derived variable name (input blocks only). */
  symbol?: boolean;
  /** Fallback symbol when the label is empty. */
  defaultName?: string;
}> = ({block, editor, nameKey = 'label', namePlaceholder, descKey = 'description', symbol = false, defaultName = ''}) => (
  <div className="flex flex-col gap-2">
    <ConfigField label={__OB_SAFE_EXPORT_VIEWER__ ? 'Display name' : translate('editor.kit.displayName')}>
      <ConfigInput
        value={blockProp<string>(block, nameKey) ?? ''}
        placeholder={namePlaceholder}
        readOnly={editor.readOnly}
        aria-label={__OB_SAFE_EXPORT_VIEWER__ ? 'Display name' : translate('editor.kit.displayName')}
        onChange={(e) => kitSet(editor, block, nameKey, e.target.value)}
      />
    </ConfigField>
    <ConfigField label={__OB_SAFE_EXPORT_VIEWER__ ? 'Description' : translate('editor.kit.description')}>
      <ConfigTextarea
        value={blockProp<string>(block, descKey) ?? ''}
        placeholder={__OB_SAFE_EXPORT_VIEWER__ ? 'Add a description…' : translate('editor.kit.addADescription')}
        readOnly={editor.readOnly}
        aria-label={__OB_SAFE_EXPORT_VIEWER__ ? 'Description' : translate('editor.kit.description')}
        onChange={(e) => kitSet(editor, block, descKey, e.target.value)}
      />
    </ConfigField>
    {symbol && <VariableNameField block={block} editor={editor} defaultName={defaultName} />}
  </div>
);

/** The common name / description / symbol / layout fields, shared by every input. */
const CommonFields: React.FC<{block: BlockMap; editor: BlockEditorController; defaultName: string; supportsWide: boolean}> = ({
  block,
  editor,
  defaultName,
  supportsWide,
}) => (
  <>
    <NameDescriptionFields block={block} editor={editor} symbol defaultName={defaultName} namePlaceholder={defaultName} />
    {supportsWide && (
      <ConfigToggle
        label={__OB_SAFE_EXPORT_VIEWER__ ? 'Compact' : translate('editor.kit.compact')}
        hint="Lay the control out on one row."
        checked={Boolean(blockProp<boolean>(block, 'compact'))}
        disabled={editor.readOnly}
        onChange={(next) => kitSet(editor, block, 'compact', next || undefined)}
      />
    )}
    <ConfigToggle
      label={__OB_SAFE_EXPORT_VIEWER__ ? 'Stays interactive when locked' : translate('editor.kit.staysInteractiveWhenLocked')}
      hint="On by default — readers can still change it inside a locked group."
      checked={blockProp<boolean>(block, 'interactive') ?? true}
      disabled={editor.readOnly}
      // Default is ON, so only the explicit opt-out is persisted (`false`);
      // leaving it on stores nothing (undefined ⇒ the default).
      onChange={(next) => kitSet(editor, block, 'interactive', next ? undefined : false)}
    />
  </>
);

export interface KitFrameProps {
  as?: 'div' | 'figure';
  rootProps?: Record<`data-${string}`, string | number>;
  headerPlaceholder?: string;
  hideEmptyHeaderWhenLocked?: boolean;
  /** Existing display-name prop for containers with their own title contract. */
  labelKey?: string;
  block: BlockMap;
  editor: BlockEditorController;
  /** Adds the `obe-kit-{kind}` class and is the block's value type. */
  kind: string;
  /** Fallback symbol shown in the header when no name is set. */
  defaultName: string;
  /** The control surface (pills, select, stepper…). */
  control: React.ReactNode;
  /** Extra, block-specific settings rendered below the common fields. */
  config?: React.ReactNode;
  /** Offer the full-width/compact toggle and apply the wide layout class. */
  supportsWide?: boolean;
  /** Hide the header label group (e.g. the action button labels itself). */
  hideHeader?: boolean;
  /** Whether this block publishes a named value (shows name/label/description).
   *  False for blocks like the action button that have no symbol of their own. */
  symbol?: boolean;
}

export const KitFrame: React.FC<KitFrameProps> = ({
  block,
  editor,
  kind,
  labelKey = 'label',
  as: Root = 'div',
  rootProps,
  headerPlaceholder,
  hideEmptyHeaderWhenLocked = false,
  defaultName,
  control,
  config,
  supportsWide = false,
  hideHeader = false,
  symbol = true,
}) => {
  const pageLocked = useKitPageLock();
  const Header = Root === 'figure' ? 'figcaption' : 'span';
  const id = blockId(block);
  const explicitName = blockProp<string>(block, 'name') ?? '';
  const displayLabel = blockProp<string>(block, labelKey) ?? '';
  // The symbol the block publishes under: explicit name, else derived from the
  // display label, else the type's fallback. Mirrors scope.ts `publishedName`.
  const name = explicitName.trim() || varNameFromLabel(displayLabel) || defaultName;
  const label = displayLabel.trim().length > 0 ? displayLabel : name;
  const description = blockProp<string>(block, 'description');
  const wide = supportsWide && kitWide(block);

  const fields = (
    <div className="flex flex-col gap-3">
      {symbol && <CommonFields block={block} editor={editor} defaultName={defaultName} supportsWide={supportsWide} />}
      {config}
    </div>
  );

  return (
    <Root
      {...rootProps}
      className={`obe-kit obe-kit-${kind}${wide ? ' obe-kit-wide' : ''}`}
      contentEditable={false}
      data-kit-name={name}
    >
      {!hideHeader && !(hideEmptyHeaderWhenLocked && !displayLabel.trim() && (editor.readOnly || pageLocked)) && (
        <Header className="obe-kit-head">
          <KitInlineText
            className="obe-kit-label"
            value={displayLabel}
            placeholder={headerPlaceholder ?? name}
            readOnly={editor.readOnly}
            ariaLabel={headerPlaceholder ?? (__OB_SAFE_EXPORT_VIEWER__ ? 'Display name' : translate('editor.kit.displayName'))}
            onCommit={(v) => kitSet(editor, block, labelKey, v)}
          />
          {/* Only render the inline description when it HAS content — an empty
              field that unfurled on hover shifted the layout. Add/edit a
              description from the settings gear (NameDescriptionFields). */}
          {description && (
            <KitInlineText
              className="obe-kit-desc obe-kit-desc-edit"
              value={description}
              readOnly={editor.readOnly}
              ariaLabel={__OB_SAFE_EXPORT_VIEWER__ ? 'Description' : translate('editor.kit.description')}
              onCommit={(v) => kitSet(editor, block, 'description', v)}
            />
          )}
        </Header>
      )}
      {control}
      <KitSettings blockId={id} title={label}>
        {fields}
      </KitSettings>
    </Root>
  );
};
