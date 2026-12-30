import {useState} from 'react';
import type {PageSharing, PageVisibility, SharingKept} from '@book.dev/sdk';
import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Select} from '@/components/ui/select';
import {databaseRows} from '@/lib/networkAudience';
import {includedPages} from '@/lib/sharePages';
import {isBlank, shownName} from '@/lib/shownName';
import {useTranslation} from '@/providers';

/** How many pages the sentence names before "and 9 more". */
const NAMED = 3;

/** Asked before a change for one page keeps pages under it separate, or gives them the
 *  setting they had as their own. Both are hard to undo. */
export function KeptAsTheyAre({kept: {separate, same, setting, atLeast, lose}, action, busy, onCancel, onGo}: {kept: SharingKept; action: string; busy: boolean; onCancel: () => void; onGo: () => void}) {
  const {t, locale} = useTranslation();
  const some = (n: number) => (n === 1 ? 'One' : 'Many');
  const first = separate || setting;
  const text = t(
    separate && setting ? `sharePages.both${some(separate)}${some(setting)}` : `sharePages.${!separate ? 'keepSetting' : same ? 'staysSeparate' : 'separates'}${some(first)}`,
    {n: atLeast ? t('sharePages.atLeast', {n: first}) : first, m: setting},
  );
  const all = separate + setting;
  const lost = lose && t(lose < all ? 'sharePages.loseSome' : all === 1 && !atLeast ? 'sharePages.lose' : 'sharePages.loseAll', {n: lose});
  return (
    <div role="group" data-share-line className="flex items-center justify-between gap-3 text-xs">
      <span aria-live="polite" className="min-w-0 break-words">{lost ? `${text}${locale === 'ja' || locale === 'zh' ? '' : ' '}${lost}` : text}</span>
      <span className="flex shrink-0 gap-2">
        <Button variant="outline" size="xs" onClick={onCancel}>{t('common.cancel')}</Button>
        <Button size="xs" disabled={busy} onClick={onGo}>{action}</Button>
      </span>
    </div>
  );
}

/**
 * Whether sharing a page takes in the pages under it, and which ones those are. The list
 * is there before anything is shared. Where the page is shared already, including them
 * opens them to those people, so that is asked first.
 */
export function SharePagesUnder({sharing, scope, include, shared, still, people, busy, onChoose, onChange, onEnd}: {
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
  /** Something was picked in the menu, which may still ask before it changes anything. */
  onChoose: () => void;
  onChange: (include: boolean) => void;
  /** Share this page only, for everybody. */
  onEnd: () => void;
}) {
  const {t, locale} = useTranslation();
  const [asking, setAsking] = useState<'under' | 'only' | 'end' | null>(null);
  const [all, setAll] = useState(false);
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

  return (
    <div className="flex flex-col gap-1" data-testid="share-pages-under">
      <div data-share-line className="flex items-center justify-between gap-3">
        <Label className="shrink-0 whitespace-nowrap" htmlFor="share-pages">{t('sharePages.label')}</Label>
        <Select
          id="share-pages"
          inputSize="sm"
          aria-label={t('sharePages.label')}
          title={listed ? under : t('sharePages.only')}
          value={listed ? 'under' : 'only'}
          disabled={busy}
          wrapperClassName="min-w-44"
          onChange={(e) => {
            const next = e.target.value === 'under';
            onChoose();
            if (next && shared && !include) setAsking('under');
            else if (!next && shared && include && kept) setAsking('only');
            else {
              setAsking(null);
              if (next !== include) onChange(next);
            }
          }}
        >
          <option value="under" disabled={!allowed && !include}>{under}</option>
          <option value="only">{t('sharePages.only')}</option>
        </Select>
      </div>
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
          action={t(asking === 'only' ? 'sharePages.only' : 'sharePages.end')}
          busy={busy}
          onCancel={() => setAsking(null)}
          onGo={() => {setAsking(null); if (asking === 'only') onChange(false); else onEnd();}}
        />
      )}
      {asking === 'under' && (
        <div role="group" data-share-line className="flex items-center justify-between gap-3 text-xs">
          <span aria-live="polite">{t('sharePages.ask')}</span>
          <span className="flex shrink-0 gap-2">
            <Button variant="outline" size="xs" onClick={() => setAsking(null)}>{t('common.cancel')}</Button>
            <Button size="xs" disabled={busy} onClick={() => {setAsking(null); onChange(true);}}>{t('sharePages.include')}</Button>
          </span>
        </div>
      )}
    </div>
  );
}
