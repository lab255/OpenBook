import {useState} from 'react';
import {Trash2} from 'lucide-react';
import type {StoredSuggestion} from '@book.dev/sdk';
import {Fold, NewText} from '@/components/AgentApproval';
import {DANGER_INK} from '@/components/ui/danger-app-classes';
import {authorLine} from '@/lib/authors';
import {visibleText} from '@/lib/shownName';
import type {ChangeLine} from '@/lib/suggestionPreview';
import {cn} from '@/lib/utils';
import {useTranslation} from '@/providers';
import type {PreviewState} from './useSuggestionPreview';

const visibleLines = (text: string): string => text.split(/\r\n|[\r\n\u2028\u2029]/).map(visibleText).join('\n');

/** How much of a change shows before the rest is folded. */
const LINES = 8;
const LENGTH = 400;

/** The text of a change. What is folded is said to be, and opens. */
function Lines({lines}: {lines: ChangeLine[]}) {
  const {t} = useTranslation();
  const [open, setOpen] = useState(false);
  const folds = lines.length > LINES + 1 || lines.some(({text}) => text.length > LENGTH + 100);
  const short = (text: string): string => (folds && !open && text.length > LENGTH ? `${[...text.slice(0, LENGTH)].slice(0, -1).join('')}…` : text);
  return (
    <div className="rounded-md border border-border bg-muted px-2.5 py-1.5 font-mono text-[11px] leading-relaxed">
      {(folds && !open ? lines.slice(0, LINES) : lines).map(({sign, text}, i) => (
        // The sign has a column of its own, which no line break in the text can reach.
        <div key={i} className={cn('flex gap-2', sign === '-' ? 'text-[var(--data-red-chip-fg)]' : 'text-[var(--data-green-chip-fg)]')}>
          <span>{sign}</span>{' '}
          <bdi className="min-w-0 flex-1 whitespace-pre-wrap break-words">{visibleLines(short(text))}</bdi>
        </div>
      ))}
      {folds && <Fold open={open} onToggle={setOpen} more={lines.length > LINES ? t('trash.moreNames', {count: lines.length - LINES}) : t('agent.change.showAll')} />}
    </div>
  );
}

/** What accepting would do, in the app's own words. */
export function SuggestionChange({preview, onRetry}: {preview: PreviewState; onRetry: () => void}) {
  const {t} = useTranslation();
  switch (preview.state) {
  case 'loading':
    return <p className="text-xs text-muted-foreground">{t('workspace.loading')}</p>;
  case 'failed':
    return (
      <p className="text-xs text-muted-foreground">
        {t('review.unknown')}{' '}
        <button type="button" className="font-medium text-foreground underline-offset-2 hover:underline" onClick={onRetry}>{t('history.retry')}</button>
      </p>
    );
  case 'elsewhere':
    return <p className="text-xs" data-suggestion-elsewhere>{t('review.elsewhere')}</p>;
  default:
    return (
      <>
        <p className="flex items-start gap-1.5 break-words text-xs" data-suggestion-what>
          {preview.state === 'ready' && preview.loses && <Trash2 className={cn('mt-0.5 size-3 shrink-0', DANGER_INK)} aria-hidden />}
          <span className="min-w-0 flex-1">{preview.what}</span>
        </p>
        {preview.state === 'nothing' && <p className="text-xs text-muted-foreground">{t('review.noChange')}</p>}
        {preview.state === 'ready' && preview.where && <p className="break-words text-xs text-muted-foreground" data-suggestion-where>{preview.where}</p>}
        {preview.state === 'ready' && preview.lines.length > 0 && <Lines lines={preview.lines} />}
      </>
    );
  }
}

/** Once it is settled the page has moved on, and only what was said of it is left. */
export function SuggestionWords({suggestion: s}: {suggestion: StoredSuggestion}) {
  const {t} = useTranslation();
  const words = s.after || s.before || (typeof s.payload.summary === 'string' ? s.payload.summary : '');
  if (!words) return null;
  return (
    <div className="text-xs text-muted-foreground" data-suggestion-words>
      <p>{t('review.wrote', {name: authorLine(t, s)})}</p>
      <blockquote className="break-words border-l-2 border-border pl-2"><NewText text={words} /></blockquote>
    </div>
  );
}
