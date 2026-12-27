import type {ReactNode} from 'react';
import {ShieldCheck} from 'lucide-react';
import type {AgentChange, AgentColumn} from '@book.dev/sdk';
import {Button} from '@/components/ui/button';
import type {TKey} from '@/i18n';
import {useTranslation} from '@/providers';

/** Something the assistant may do only once the person allows it. */
export function ApprovalCard({title, allowLabel, disabled, onAnswer, outcome, children}: {
  title: string;
  allowLabel: string;
  disabled: boolean;
  onAnswer: (allow: boolean) => void;
  /** What came of it. The buttons stay until there is one; an empty one says nothing. */
  outcome?: string;
  children: ReactNode;
}) {
  const {t} = useTranslation();
  return (
    <div data-agent-permission className="flex max-w-full flex-col gap-2 self-start rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5">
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

const COLUMN_TYPE: Partial<Record<AgentColumn['type'], TKey>> = {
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
function describe(change: AgentChange, t: Translate): {text: string; details: string[]} {
  const named = (name: string | null) => name || t('common.untitled');
  const type = (column: AgentColumn) => {
    const key = COLUMN_TYPE[column.type];
    return [key ? t(key) : column.type, column.options?.join(', ')].filter(Boolean).join(': ');
  };
  switch (change.op) {
  case 'trash_rows': {
    const database = named(change.database);
    return change.rows.length === 1
      ? {text: t('agent.change.trashRow', {row: named(change.rows[0]), database}), details: []}
      : {text: t('agent.change.trashRows', {count: change.rows.length, database}), details: change.rows.map(named)};
  }
  case 'add_column':
    return {text: t('agent.change.addColumn', {column: change.column.name, database: named(change.database)}), details: [type(change.column)]};
  case 'rename_column':
    return {text: t('agent.change.renameColumn', {from: change.from, to: change.to, database: named(change.database)}), details: []};
  case 'column_options':
    return {
      text: t('agent.change.columnOptions', {column: change.column, database: named(change.database)}),
      details: [
        ...(change.options.length ? [t('agent.change.optionsAfter', {options: change.options.join(', ')})] : []),
        ...(change.removed.length ? [t('agent.change.optionsRemoved', {options: change.removed.join(', ')})] : []),
      ],
    };
  case 'rename_database':
    return {text: t('agent.change.renameDatabase', {from: named(change.from), to: change.to}), details: []};
  case 'create_database':
    return {text: t('agent.change.createDatabase', {name: change.name}), details: change.columns.map((column) => `${column.name} (${type(column)})`)};
  case 'create_page':
    return {text: t('agent.change.createPage', {name: change.name}), details: change.content ? [change.content] : []};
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

/** Everything the assistant wants to change, in full: the answer covers exactly this. */
export function ChangeList({changes}: {changes: AgentChange[]}) {
  const {t} = useTranslation();
  return (
    <ul className="flex max-h-60 flex-col gap-1.5 overflow-y-auto" tabIndex={0} aria-label={t('agent.changesTitle')}>
      {changes.map((change, i) => {
        const {text, details} = describe(change, t);
        return (
          <li key={i} data-agent-change className="break-words text-xs">
            {text}
            {details.map((detail, line) => (
              <p key={line} className="whitespace-pre-wrap text-[11px] text-muted-foreground">{detail}</p>
            ))}
          </li>
        );
      })}
    </ul>
  );
}
