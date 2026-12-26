import {t} from '@/i18n';
import React, {useReducer, useState} from 'react';
import {Check, Copy, Play} from 'lucide-react';
import {blockId, blockProp, setBlockProp, type BlockMap} from './model';
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {Command, CommandInput, CommandList, CommandEmpty, CommandItem} from '@/components/ui/command';
import {CODE_LANGUAGES, codeLanguageName} from './highlight';
import {TextBlockView} from './TextBlockView';
import {formatValue} from './kit/scope';
import {useCachedCell} from './kit/useCachedEval';
import {KitSettings} from './kit/KitSettings';
import {ConfigField, ConfigInput, ConfigToggle} from './kit/KitFrame';
import {copyText} from '@/lib/pageActions';
import type {BlockEditorController} from './useBlockEditor';
import type {EditorUI} from './BlockEditor';

/**
 * The code block, unified with live computation (the old formula block): a
 * toolbar with language · live Run · Copy, and a ⚙ that opens the same settings
 * popover every kit block uses — variable name, language, and the *live* toggle.
 * Live = the code evaluates over the document's reactive scope (inputs + every
 * named live block above it) and publishes under a name later live blocks,
 * charts, status lights and formulas can reference. Off = an ordinary snippet,
 * whose name (if any) is a *filename* — name one `openbook.json` and the page
 * becomes an exportable plugin (see plugins/pagePlugin.ts).
 */
export const CodeBlockView: React.FC<{
  block: BlockMap;
  editor: BlockEditorController;
  ui: EditorUI;
}> = ({block, editor, ui}) => {
  const id = blockId(block);
  const live = Boolean(blockProp<boolean>(block, 'live'));
  const name = blockProp<string>(block, 'name') ?? '';
  const language = blockProp<string>(block, 'language') ?? '';
  const wrap = Boolean(blockProp<boolean>(block, 'wrap'));
  const [languageOpen, setLanguageOpen] = useState(false);
  const collapsed = Boolean(blockProp<boolean>(block, 'collapsed'));
  // "Run" forces a re-render so the scope recomputes against the current inputs;
  // the value itself is always derived from doc state (no stale cache to bust).
  const [, forceRun] = useReducer((x: number) => x + 1, 0);
  const [copied, setCopied] = useState(false);

  const cachedResult = useCachedCell(editor, id, live);
  const result = live ? cachedResult : undefined;
  // Large outputs (a 60-element series, a big object) must not blow out the
  // page — clamp the preview; the full value still flows to consumers.
  const shownValue = (() => {
    if (!result || result.error) return '';
    const full = formatValue(result.value);
    return full.length > 240 ? `${full.slice(0, 240)} …` : full;
  })();

  const set = (key: string, value: unknown): void => {
    if (!editor.readOnly) editor.doc.transact(() => setBlockProp(block, key, value), 'local');
  };

  const onCopy = (): void => {
    void copyText(String(block.get('text') ?? '')).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  };

  const onRun = (): void => {
    editor.evalCache.refresh(editor.version);
    forceRun();
  };

  const config = (
    <div className="flex flex-col gap-3">
      <ConfigField
        label={live ? (__OB_SAFE_EXPORT_VIEWER__ ? 'Output name' : t('editor.edit.outputName')) : (__OB_SAFE_EXPORT_VIEWER__ ? 'File name' : t('editor.edit.fileName'))}
        hint={live ? (__OB_SAFE_EXPORT_VIEWER__ ? 'The symbol later blocks, charts and formulas reference.' : t('editor.edit.theSymbolLaterBlocksChartsAnd')) : (__OB_SAFE_EXPORT_VIEWER__ ? 'Name it openbook.json to make the page an exportable plugin.' : t('editor.edit.nameItOpenbookJsonToMake'))}
      >
        <ConfigInput
          mono
          value={name}
          placeholder={live ? 'result' : 'filename'}
          readOnly={editor.readOnly}
          spellCheck={false}
          aria-label={live ? (__OB_SAFE_EXPORT_VIEWER__ ? 'Output name' : t('editor.edit.outputName')) : (__OB_SAFE_EXPORT_VIEWER__ ? 'File name' : t('editor.edit.fileName'))}
          onChange={(e) => set('name', e.target.value)}
          onBlur={(e) => set('name', e.target.value.trim())}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
      </ConfigField>
      <ConfigToggle label={__OB_SAFE_EXPORT_VIEWER__ ? 'Hide code' : t('editor.edit.hideCode')} checked={collapsed} disabled={editor.readOnly} onChange={(next) => set('collapsed', next)} />
      <ConfigToggle label={__OB_SAFE_EXPORT_VIEWER__ ? 'Wrap code' : t('editor.edit.wrapCode')} checked={wrap} disabled={editor.readOnly} onChange={(next) => set('wrap', next)} />
      <ConfigToggle
        label={__OB_SAFE_EXPORT_VIEWER__ ? 'Live' : t('editor.edit.live')}
        hint={__OB_SAFE_EXPORT_VIEWER__ ? 'Evaluate over the document\'s inputs and publish the result.' : t('editor.edit.evaluateOverTheDocumentSInputs')}
        checked={live}
        disabled={editor.readOnly}
        onChange={(next) => set('live', next || undefined)}
      />
    </div>
  );

  return (
    <div className={`obe-codeblock${live ? ' obe-codeblock-live' : ''}`} data-wrap={wrap}>
      <div className="obe-media-bar" data-surface="plain" contentEditable={false}>
        {!editor.readOnly && (
          <Popover open={languageOpen} onOpenChange={setLanguageOpen}>
            <PopoverTrigger asChild>
              <button type="button" className="obe-media-btn obe-code-lang" data-chrome="author" aria-label={__OB_SAFE_EXPORT_VIEWER__ ? 'Choose code language' : t('editor.edit.chooseCodeLanguage')} title={__OB_SAFE_EXPORT_VIEWER__ ? 'Choose code language' : t('editor.edit.chooseCodeLanguage')}>{codeLanguageName(language)}</button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-56 p-0">
              <Command>
                <CommandInput placeholder={__OB_SAFE_EXPORT_VIEWER__ ? 'Search languages…' : t('editor.edit.searchLanguages')} />
                <CommandList>
                  <CommandEmpty>{__OB_SAFE_EXPORT_VIEWER__ ? 'No languages found.' : t('editor.edit.noLanguagesFound')}</CommandEmpty>
                  {CODE_LANGUAGES.map(([value, label]) => (
                    <CommandItem key={value} onSelect={() => { set('language', value); setLanguageOpen(false); }}>{label}</CommandItem>
                  ))}
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
        )}
        <button
          type="button"
          className="obe-media-btn"
          data-chrome="view"
          aria-label={__OB_SAFE_EXPORT_VIEWER__ ? 'Copy code' : t('editor.edit.copyCode')}
          title={__OB_SAFE_EXPORT_VIEWER__ ? 'Copy code' : t('editor.edit.copyCode')}
          onClick={onCopy}
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        </button>
        {live && (
          <button
            type="button"
            className="obe-media-btn"
            data-chrome="view"
            aria-label={__OB_SAFE_EXPORT_VIEWER__ ? 'Run code' : t('editor.edit.runCode')}
            title={__OB_SAFE_EXPORT_VIEWER__ ? 'Run code' : t('editor.edit.runCode')}
            onClick={onRun}
          >
            <Play className="h-3.5 w-3.5" />
          </button>
        )}
        {!editor.readOnly && <KitSettings media blockId={id} title={name || (__OB_SAFE_EXPORT_VIEWER__ ? 'Code' : t('slash.code.label'))}>
          {config}
        </KitSettings>}
      </div>
      {collapsed ? (
        <button
          type="button"
          className="obe-code-collapsed"
          disabled={editor.readOnly}
          contentEditable={false}
          onClick={() => set('collapsed', undefined)}
        >
          {__OB_SAFE_EXPORT_VIEWER__ ? 'Code hidden — click to show' : t('editor.edit.codeHiddenClickToShow')}
        </button>
      ) : (
        <TextBlockView block={block} editor={editor} ui={ui} />
      )}
      {live && (
        <output className={`obe-code-out${result?.error ? ' obe-code-out-err' : ''}`} aria-live="polite" contentEditable={false}>
          <span className="obe-code-out-name">{name || 'result'}</span> ={' '}
          {result?.error ? `⚠ ${result.error}` : shownValue}
        </output>
      )}
    </div>
  );
};
