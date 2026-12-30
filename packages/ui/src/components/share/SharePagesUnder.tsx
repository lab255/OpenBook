import {useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import type {PageSharing, PageVisibility, SharingKept} from '@book.dev/sdk';
import {Button} from '@/components/ui/button';
import {databaseRows} from '@/lib/networkAudience';
import {includedPages} from '@/lib/sharePages';
import {isBlank, shownName} from '@/lib/shownName';
import {useTranslation} from '@/providers';
import {ChoiceList} from './ChoiceList';

/** How many pages the sentence names before "and 9 more". */
const NAMED = 3;

/** What a choice would do, before it is made. The safe answer has the keyboard first, and
 *  afterwards the keyboard is back where it was. */
function Question({title, lines, action, busy, onCancel, onGo}: {title?: string; lines: string[]; action: string; busy: boolean; onCancel: () => void; onGo: () => void}) {
  const {t} = useTranslation();
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [from] = useState(() => document.activeElement);
  useLayoutEffect(() => {
    const own = box.current;
    return () => {
      if (own?.contains(document.activeElement) && from instanceof HTMLElement && from.isConnected) from.focus();
    };
  }, [from]);
  return (
    <div ref={box} role="group" aria-labelledby={id} className="flex flex-col gap-2.5 rounded-md bg-muted px-3 py-2.5 text-sm">
      <div id={id} className="flex flex-col gap-1.5 break-words">
        {title && <p className="font-medium">{title}</p>}
        {lines.map((line) => <p key={line}>{line}</p>)}
      </div>
      <span className="flex flex-wrap justify-end gap-2">
        <Button autoFocus variant="outline" size="sm" onClick={onCancel}>{t('common.cancel')}</Button>
        <Button size="sm" disabled={busy} onClick={onGo}>{action}</Button>
      </span>
    </div>
  );
}

/** Asked before a change for one page keeps pages under it separate, or gives them the
 *  setting they had as their own, or takes some from others or the person who makes it. All
 *  of it is hard to undo. */
export function KeptAsTheyAre({kept, lost = null, to, action, busy, onCancel, onGo}: {
  kept: SharingKept | null;
  lost?: {pages: number; gone: number} | null;
  /** The choice it is about. It isn't marked as chosen yet. */
  to?: string;
  action?: string;
  busy: boolean; onCancel: () => void; onGo: () => void}) {
  const {t} = useTranslation();
  const {separate, same, setting, atLeast, lose} = kept ?? {separate: 0, same: false, setting: 0, atLeast: false};
  const some = (n: number) => (n === 1 ? 'One' : 'Many');
  const first = separate || setting;
  const text = first > 0 && t(
    separate && setting ? `sharePages.both${some(separate)}${some(setting)}` : `sharePages.${!separate ? 'keepSetting' : same ? 'staysSeparate' : 'separates'}${some(first)}`,
    {n: atLeast ? t('sharePages.atLeast', {n: first}) : first, m: setting},
  );
  const mine = !!lose && t('sharePages.lose', {n: lose});
  const others = !!lost && t(lost.pages === 1 ? 'sharePage.losesOne' : 'sharePage.losesMany', {n: lost.pages});
  const gone = !!lost && lost.gone > 0 && t(lost.gone === lost.pages ? 'sharePage.goneAll' : 'sharePage.goneSome', {n: lost.gone});
  return (
    <Question
      title={to && t('sharePage.changeTo', {choice: to})}
      lines={[others, gone, text, mine].filter((line) => line !== false)}
      action={action ?? t('sharePage.change')}
      busy={busy} onCancel={onCancel} onGo={onGo} />
  );
}

/**
 * Whether sharing a page takes in the pages under it, and which ones those are. The list
 * is there before anything is shared. Where the page is shared already, including them
 * opens them to those people, so that is asked first.
 */
export function SharePagesUnder({sharing, scope, include, shared, still, people, busy, problem, onChoose, onChange, onEnd}: {
  sharing: PageSharing;
  scope: PageVisibility;
  include: boolean;
  /** Whether the page is shared with anybody yet. */
  shared: boolean;
  /** Who the pages under it are still shared with from here, where that isn't the page's own
   *  setting. `null` when they are for invited people only, which leaves nothing to end. */
  still?: string | null;
  /** Whether people were added to this page together with the pages under it. */
  people: boolean;
  busy: boolean;
  /** What went wrong with the last change here. */
  problem?: ReactNode;
  /** Something was picked in the menu, which may still ask before it changes anything. */
  onChoose: () => void;
  onChange: (include: boolean) => void;
  /** Share this page only, for everybody. */
  onEnd: () => void;
}) {
  const {t, locale} = useTranslation();
  const [asking, setAsking] = useState<'under' | 'only' | 'end' | null>(null);
  const [all, setAll] = useState(false);
  // A question is about what was shown when it was asked.
  useEffect(() => setAsking(null), [sharing]);
  const {pages, rows, names, leftOut} = includedPages(sharing, scope);
  const allowed = sharing.people.allowed && sharing.visibility.allowed;
  const kept = sharing.keeps?.only;
  const named = (name: string | null) => (name && !isBlank(name) ? name : t('common.untitled'));
  const after = sharing.underAfter;
  const anyway = !!after && after.than !== 'narrower';
  // What comes instead is wider, so there is nothing to end but the access of people added here.
  const endable = after?.than !== 'wider' || people;
  const ends = after && (anyway || after.visibility !== 'restricted') ? t(
    after.from === 'library' ? anyway ? 'sharePages.anywayLibrary' : 'sharePages.thenLibrary'
      : after.page ? anyway ? 'sharePages.anywayPage' : 'sharePages.thenPage' : anyway ? 'sharePages.anywayAbove' : 'sharePages.thenAbove',
    {page: after.page ? shownName(named(after.page.name)) : ''},
  ) : null;
  const listed = asking === 'under' || (include && !asking);
  const join = (parts: string[]) => parts.join(locale === 'ja' || locale === 'zh' ? '、' : ', ');
  const some = (list: Array<{name: string | null}>, total: number, more: 'includedMore' | 'leftOutMore', whole: 'included' | 'leftOut', rest: string[] = []) => {
    const shown = join([...list.slice(0, NAMED).map(({name}) => shownName(named(name))), ...(total > NAMED ? [] : rest)]);
    return total > NAMED ? t(`sharePages.${more}`, {names: shown, n: total - NAMED}) : t(`sharePages.${whole}`, {names: shown});
  };
  const under = pages === 0 ? t('sharePages.withLater') : t(pages === 1 ? 'sharePages.withOne' : 'sharePages.withMany', {n: pages});
  const folds = names.length > NAMED || leftOut.length > 0;
  const note = (page: (typeof names)[number] | (typeof leftOut)[number]): string => ('why' in page ? [
    t(page.why === 'restricted' ? 'sharePages.whyRestricted' : page.why === 'apart' ? 'sharePages.whyApart' : 'sharePages.whyOwn'),
    page.under > 0 ? t(page.under === 1 ? 'sharePages.underOne' : 'sharePages.underMany', {n: page.under}) : '',
  ].filter(Boolean).join(' · ') : page.ownSetting ? t('sharePages.whyOwn') : '');
  const group = (title: string, list: Array<(typeof names)[number] | (typeof leftOut)[number]>) => list.length > 0 && (
    <div>
      <p className="font-medium text-foreground">{title}</p>
      <ul>
        {list.map((page) => (
          <li key={page.id} data-share-name className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate" title={named(page.name)}>{named(page.name)}</span>
            {note(page) && <span className="shrink-0 text-muted-foreground">{note(page)}</span>}
          </li>
        ))}
      </ul>
    </div>
  );

  // Until the page is shared, there is nothing to choose where no page is under it.
  if (!shared && !still && pages === 0 && rows === 0 && leftOut.length === 0) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="share-pages-under">
      <ChoiceList
        label={t('sharePages.label')}
        choices={[{value: 'under', label: under, disabled: !allowed && !include}, {value: 'only', label: t('sharePages.only')}]}
        value={include ? 'under' : 'only'}
        busy={busy}
        onChoose={(value) => {
          const next = value === 'under';
          onChoose();
          if (next && shared && !include) setAsking('under');
          else if (!next && shared && include && kept) setAsking('only');
          else {
            setAsking(null);
            if (next !== include) onChange(next);
          }
        }}
      />
      {problem}
      {still === null && !asking && <p className="text-xs text-muted-foreground">{t('sharePages.stillClosed')}</p>}
      {still && !asking && (
        <div data-share-stack className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
          <span className="min-w-0 break-words">{[t('sharePages.still', {setting: still}), ends, people && t('sharePages.endsPeople')].filter(Boolean).join(locale === 'ja' || locale === 'zh' ? '' : ' ')}</span>
          {endable && <Button variant="outline" size="xs" className="shrink-0" disabled={busy} onClick={() => (kept ? setAsking('end') : onEnd())}>{t('sharePages.end')}</Button>}
        </div>
      )}
      {!allowed && !include && <p className="text-xs text-muted-foreground">{t('sharePages.cannot')}</p>}
      {listed && (
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          {(pages > 0 || rows > 0) && <p className="break-words">{some(names, pages, 'includedMore', 'included', rows > 0 ? [databaseRows(t, rows)] : [])}</p>}
          {leftOut.length > 0 && <p className="break-words">{some(leftOut, leftOut.length, 'leftOutMore', 'leftOut')}</p>}
          <p>{t('sharePages.later')}</p>
          {folds && (
            <button type="button" aria-expanded={all} className="self-start underline underline-offset-2 transition-colors hover:text-foreground" onClick={() => setAll(!all)}>
              {t(all ? 'sharePages.showLess' : 'sharePages.showAll')}
            </button>
          )}
          {all && folds && (
            <div tabIndex={0} className="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-md border border-border px-2.5 py-1.5">
              {group(t('sharePages.includedTitle'), names)}
              {group(t('sharePages.leftOutTitle'), leftOut)}
            </div>
          )}
        </div>
      )}
      {kept && (asking === 'only' || asking === 'end') && (
        <KeptAsTheyAre
          kept={kept}
          key={asking}
          {...(asking === 'only' ? {to: t('sharePages.only')} : {action: t('sharePages.end')})}
          busy={busy}
          onCancel={() => setAsking(null)}
          onGo={() => {setAsking(null); if (asking === 'only') onChange(false); else onEnd();}}
        />
      )}
      {asking === 'under' && (
        <Question lines={[t('sharePages.ask')]} action={t('sharePages.include')} busy={busy} onCancel={() => setAsking(null)} onGo={() => {setAsking(null); onChange(true);}} />
      )}
    </div>
  );
}
