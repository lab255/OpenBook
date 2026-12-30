import {useState, type ReactNode} from 'react';
import {ShieldCheck, Trash2} from 'lucide-react';
import type {AgentChange, AgentColumn, AgentTrashedRow} from '@book.dev/sdk';
import {Button} from '@/components/ui/button';
import {DANGER_INK} from '@/components/ui/danger-app-classes';
import {APP_FOLD} from '@/components/ui/menu-app-classes';
import type {TKey} from '@/i18n';
import {isBlank, shownName, visibleText} from '@/lib/shownName';
import {cn} from '@/lib/utils';
import {useTranslation} from '@/providers';

/** Something the assistant may do only once the person allows it. */
export function ApprovalCard({title, allowLabel, disabled, onAnswer, outcome, readFirst, children}: {
  title: string;
  allowLabel: string;
  disabled: boolean;
  onAnswer: (allow: boolean) => void;
  /** What came of it. The buttons stay until there is one; an empty one says nothing. */
  outcome?: string;
  /** The thread rests at the top of this card instead of at its buttons. */
  readFirst?: boolean;
  children: ReactNode;
}) {
  const {t} = useTranslation();
  return (
    <div data-agent-permission data-agent-read-first={readFirst || undefined} className="flex max-w-full flex-col gap-2 self-start rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5">
      <p className="flex items-center gap-1.5 text-xs font-medium">
        <ShieldCheck className="size-3.5 text-primary" aria-hidden />
        {title}
      </p>
      {children}
      {outcome === undefined ? (
        <div className="flex gap-2">
          <Button size="sm" data-agent-permission-allow onClick={() => onAnswer(true)} disabled={disabled}>
            {allowLabel}
          </Button>
          <Button size="sm" variant="outline" onClick={() => onAnswer(false)} disabled={disabled}>
            {t('agent.permissionKeepReview')}
          </Button>
        </div>
      ) : outcome && <p className="text-[11px] font-medium text-muted-foreground">{outcome}</p>}
    </div>
  );
}

export const COLUMN_TYPE: Partial<Record<AgentColumn['type'], TKey>> = {
  text: 'database.formView.types.text',
  number: 'database.formView.types.number',
  rating: 'database.formView.types.rating',
  select: 'database.formView.types.select',
  multi_select: 'database.formView.types.multiSelect',
  status: 'database.formView.types.status',
  checkbox: 'database.formView.types.checkbox',
  date: 'database.formView.types.date',
  url: 'database.formView.types.url',
  email: 'database.formView.types.email',
  phone: 'database.formView.types.phone',
};

type Translate = ReturnType<typeof useTranslation>['t'];

/** One change as a sentence, and below it what the sentence leaves out. */
function describe(change: AgentChange, t: Translate): {text: string; details: string[]; keep?: number; content?: string} {
  const named = (name: string | null) => shownName(name && !isBlank(name) ? name : t('common.untitled'));
  // A name the assistant proposes is for the person to judge, so it is never shortened.
  const proposed = (name: string) => (isBlank(name) ? named(name) : shownName(name, Infinity));
  const list = (names: string[]) => names.map(proposed).join(', ');
  const type = (column: AgentColumn) => {
    const key = COLUMN_TYPE[column.type];
    return [key ? t(key) : column.type, column.options && list(column.options)].filter(Boolean).join(': ');
  };
  switch (change.op) {
  case 'trash_rows': {
    const database = named(change.database);
    const {rows} = change;
    const pages = rows.reduce((sum, row) => sum + row.inside, 0);
    const text = t(`agent.change.trashRow${rows.length === 1 ? '' : 's'}${pages === 0 ? '' : pages === 1 ? 'Page' : 'Pages'}`, {
      row: rows[0].was === undefined
        ? t('agent.change.rowName', {name: named(rows[0].name)})
        : t('agent.change.rowWas', {name: named(rows[0].name), was: named(rows[0].was)}), count: rows.length, database, pages,
    });
    // A row under a new name is never folded away.
    const renamed = (row: AgentTrashedRow) => row.was !== undefined;
    const line = ({name, was, inside}: AgentTrashedRow) =>
      [was === undefined ? named(name) : t('agent.change.lineWas', {name: named(name), was: named(was)}), ...(inside ? [inside === 1 ? t('agent.change.subpage') : t('agent.change.subpages', {count: inside})] : [])].join(' · ');
    return {text, keep: rows.filter(renamed).length, details: rows.length === 1 ? [] : [...rows.filter(renamed), ...rows.filter((row) => !renamed(row))].map(line)};
  }
  case 'add_column':
    return {text: t('agent.change.addColumn', {column: proposed(change.column.name), database: named(change.database)}), details: [type(change.column)]};
  case 'rename_column':
    return {text: t('agent.change.renameColumn', {from: named(change.from), to: proposed(change.to), database: named(change.database)}), details: []};
  case 'column_options':
    return {
      text: t('agent.change.columnOptions', {column: named(change.column), database: named(change.database)}),
      details: [
        ...(change.options.length ? [t('agent.change.optionsAfter', {options: list(change.options)})] : []),
        ...(change.removed.length ? [t('agent.change.optionsRemoved', {options: change.removed.map(({name, rows, unseen}) => {
          const option = named(name);
          if (unseen) return rows === 0 ? t('agent.change.optionUnseen', {option}) : rows === 1 ? t('agent.change.optionRowUnseen', {option}) : t('agent.change.optionRowsUnseen', {option, count: rows});
          return rows === 0 ? t('agent.change.optionUnused', {option}) : rows === 1 ? t('agent.change.optionRow', {option}) : t('agent.change.optionRows', {option, count: rows});
        }).join(', ')})] : []),
      ],
    };
  case 'rename_database':
    return {text: t('agent.change.renameDatabase', {from: named(change.from), to: proposed(change.to)}), details: []};
  case 'create_database':
    return {text: t('agent.change.createDatabase', {name: proposed(change.name)}), details: change.columns.map((column) => `${proposed(column.name)} (${type(column)})`)};
  case 'create_page':
    return {text: t('agent.change.createPage', {name: proposed(change.name)}), details: [], content: change.content};
  case 'move_page': {
    const names = {page: named(change.page), parent: named(change.parent?.name ?? null), before: named(change.before?.name ?? null)};
    const key = change.reorder
      ? change.before ? 'moveBefore' : 'moveLast'
      : change.parent
        ? change.before ? 'moveIntoBefore' : 'moveInto'
        : change.before ? 'moveTopBefore' : 'moveTop';
    return {text: t(`agent.change.${key}`, names), details: []};
  }
  }
}

/** How many lines a change shows before the rest is folded. */
const SHOWN = 4;

export function Fold({open, onToggle, more}: {open: boolean; onToggle: (open: boolean) => void; more: string}) {
  const {t} = useTranslation();
  return (
    <button type="button" aria-expanded={open} onClick={() => onToggle(!open)} className={cn('rounded-md py-1 font-medium text-foreground underline-offset-2 hover:underline', APP_FOLD)}>
      {open ? t('agent.change.fewer') : more}
    </button>
  );
}

/** What a new page would say: its start, and all of it on request. */
export function NewText({text}: {text: string}) {
  const {t} = useTranslation();
  const [open, setOpen] = useState(false);
  const lines = text.split(/\r\n|[\r\n\u2028\u2029]/);
  const start = [...lines.slice(0, SHOWN).join('\n')].slice(0, 300).join('');
  const folds = lines.length > SHOWN + 1 || start.length < lines.slice(0, SHOWN).join('\n').length;
  return (
    <div className="text-[11px] text-muted-foreground">
      {(folds && !open ? `${start.replace(/[\s.。．…]+$/, '')}…`.split('\n') : lines).map((line, i) => <p key={i} dir="auto" className="whitespace-pre-wrap">{visibleText(line)}</p>)}
      {folds && <Fold open={open} onToggle={setOpen} more={t('agent.change.showAll')} />}
    </div>
  );
}

/** The lines below a change. A long list says how many it folds, and opens; the first
 *  `keep` always show. */
function Details({lines, keep = 0}: {lines: string[]; keep?: number}) {
  const {t} = useTranslation();
  const [open, setOpen] = useState(false);
  const shown = Math.max(SHOWN, keep);
  const folds = lines.length > shown + 1;
  return (
    <div className="text-[11px] text-muted-foreground">
      {(folds && !open ? lines.slice(0, shown) : lines).map((line, i) => <p key={i}>{line}</p>)}
      {folds && <Fold open={open} onToggle={setOpen} more={t('trash.moreNames', {count: lines.length - shown})} />}
    </div>
  );
}

/** Everything the assistant wants to change: the answer covers exactly this. What goes to
 *  the trash is listed first, though the changes are made in the order they were asked for. */
export function ChangeList({changes}: {changes: AgentChange[]}) {
  const {t} = useTranslation();
  const trashes = (change: AgentChange) => change.op === 'trash_rows';
  /** Takes something away that is in use. */
  const loses = (change: AgentChange) => trashes(change) || (change.op === 'column_options' && change.removed.some(({rows, unseen}) => rows > 0 || unseen));
  return (
    <ul className="flex flex-col gap-1.5">
      {[...changes.filter(trashes), ...changes.filter((change) => !trashes(change))].map((change, i) => {
        const {text, details, keep, content} = describe(change, t);
        const was = 'databaseWas' in change ? change.databaseWas : undefined;
        return (
          <li key={i} data-agent-change className="flex items-start gap-1.5 break-words text-xs">
            {loses(change) && <Trash2 className={cn('mt-0.5 size-3 shrink-0', DANGER_INK)} aria-hidden />}
            <div className="min-w-0 flex-1">
              {text}
              {was !== undefined && <Details lines={[t('agent.change.databaseWas', {was: shownName(was && !isBlank(was) ? was : t('common.untitled'))})]} />}
              {details.length > 0 && <Details lines={details} keep={keep} />}
              {content && <NewText text={content} />}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
