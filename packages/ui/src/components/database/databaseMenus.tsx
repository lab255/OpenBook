import {focusPanelOnTouch} from '@/components/ui/dialog-focus';
import {sectionLabel} from './databaseRecipes';
import React, {useImperativeHandle, useMemo, useRef, useState} from 'react';
import {Select} from '@/components/ui/select';
import {
  ArrowDown,
  ArrowDownAZ,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpAZ,
  ArrowUpDown,
  BarChart3,
  Calendar,
  ChevronDown,
  Columns3,
  ClipboardList,
  Eye,
  Filter,
  GanttChartSquare,
  GripVertical,
  Layers,
  LayoutGrid,
  Link2,
  List,
  ListFilter,
  MapPin,
  MoreHorizontal,
  Pencil,
  PieChart,
  Plus,
  Settings2,
  Sigma,
  Table2,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';
import {
  isFilterGroup,
  isFormWritablePropertyType,
  PARENT_GROUP_ID,
  RELATIVE_DATE_OPS,
  relationSides,
  SELECT_COLORS,
  STATUS_GROUPS,
  TITLE_PROPERTY_ID,
  shortId,
  summarizeColumn,
  type ChartAggregate,
  type ColorRule,
  type DatabaseMetric,
  type DatabaseFilter,
  type DatabaseFilterGroup,
  type FilterNode,
  type DatabaseProperty,
  type DatabasePropertyType,
  type NumberDisplay,
  type DatabaseSelectOption,
  type DatabaseView,
  type DatabaseViewType,
  type FilterOperator,
  type NumberFormat,
  type RelationCardinality,
  type RollupConfig,
  type RollupFunction,
  type StatusGroup,
  type StoredDatabase,
  type SummaryType,
  encodeVisiblePropertyIds,
  explicitPropertyIds,
} from '@book.dev/sdk';
import {useNavigation, useTranslation} from '@/providers';
import {t as translate, type TKey} from '@/i18n';
import {Popover, PopoverAnchor, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {
  menuItemClass,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {inputVariants} from '@/components/ui/input';
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from '@/components/ui/tooltip';
import {IconButton, iconButtonVariants} from '@/components/ui/icon-button';
import {MENU_WIDTH_SM} from '@/components/ui/menu-components';
import {Button} from '@/components/ui/button';
import {EmptyState} from '@/components/ui/empty-state';
import {dismissToast, showToast} from '@/components/ui/toast';
import {isRefused} from '@/components/settings/adminGate';
import {beforeSignOut} from '@/lib/person';
import {sayRefused} from '@/lib/sayRefused';
import {cn} from '@/lib/utils';
import type {Folds} from '@/lib/printing';
import {TOOLBAR, UNDER_TOOLBAR} from '@/screens/page-app-classes';
import {FoldAllColumns, foldsEmptyGroups} from './databaseLayouts';
import {DEFAULT_SWATCH, swatchColor} from './databaseColors';
import {NEW_PROPERTY_VALUE, setupPropertyInput} from './ViewSetupCard';
import {canDeleteDatabaseView, type NewPropertyInput, type UseDatabase} from './useDatabase';
import {ColumnMenuItems, popoverColumnComponents} from './databaseMenuItems';

// Resolve static menu labels when read so switching languages updates existing lists.
const PROPERTY_TYPES: {value: DatabasePropertyType; label: string}[] = [
  {value: 'text', get label() { return translate('database.options.text'); }},
  {value: 'number', get label() { return translate('database.options.number'); }},
  {value: 'rating', get label() { return translate('database.options.rating'); }},
  {value: 'select', get label() { return translate('database.options.select'); }},
  {value: 'multi_select', get label() { return translate('database.options.multiSelect'); }},
  {value: 'status', get label() { return translate('database.options.status'); }},
  {value: 'checkbox', get label() { return translate('database.options.checkbox'); }},
  {value: 'date', get label() { return translate('database.options.date'); }},
  {value: 'url', label: 'URL'},
  {value: 'email', get label() { return translate('database.options.email'); }},
  {value: 'phone', get label() { return translate('database.options.phone'); }},
  {value: 'location', get label() { return translate('database.options.location'); }},
  {value: 'files', get label() { return translate('database.options.filesMedia'); }},
  {value: 'relation', get label() { return translate('database.options.relationHint'); }},
  {value: 'dependency', get label() { return translate('database.options.dependency'); }},
  {value: 'rollup', get label() { return translate('database.options.rollup'); }},
  {value: 'person', get label() { return translate('database.options.person'); }},
  {value: 'verification', get label() { return translate('database.options.verification'); }},
  {value: 'created_time', get label() { return translate('database.options.createdTime'); }},
  {value: 'last_edited_time', get label() { return translate('database.options.lastEditedTime'); }},
  {value: 'unique_id', get label() { return translate('database.options.uniqueId'); }},
  {value: 'formula', get label() { return translate('database.options.formula'); }},
  {value: 'expr', get label() { return translate('database.options.expression'); }},
];

const ROLLUP_FUNCTIONS: {value: RollupFunction; label: string}[] = [
  {value: 'show_original', get label() { return translate('database.options.showOriginal'); }},
  {value: 'count', get label() { return translate('database.board.count'); }},
  {value: 'count_values', get label() { return translate('database.board.values'); }},
  {value: 'count_unique', get label() { return translate('database.board.unique'); }},
  {value: 'sum', get label() { return translate('database.board.sum'); }},
  {value: 'avg', get label() { return translate('database.board.average'); }},
  {value: 'min', get label() { return translate('database.board.min'); }},
  {value: 'max', get label() { return translate('database.board.max'); }},
  {value: 'range', get label() { return translate('database.board.range'); }},
  {value: 'median', get label() { return translate('database.board.median'); }},
  {value: 'checked', get label() { return translate('database.options.checked'); }},
  {value: 'percent_checked', get label() { return translate('database.options.percentChecked'); }},
];

const NUMBER_FORMATS: {value: NumberFormat; label: string}[] = [
  {value: 'plain', get label() { return translate('database.options.plain'); }},
  {value: 'integer', get label() { return translate('database.options.integer'); }},
  {value: 'decimal', get label() { return translate('database.options.decimal'); }},
  {value: 'percent', get label() { return translate('database.options.percent'); }},
  {value: 'dollar', get label() { return translate('database.options.dollar'); }},
  {value: 'euro', get label() { return translate('database.options.euro'); }},
  {value: 'pound', get label() { return translate('database.options.pound'); }},
  {value: 'yen', get label() { return translate('database.options.yen'); }},
  {value: 'rupee', get label() { return translate('database.options.rupee'); }},
];

const NUMBER_DISPLAYS: {value: NumberDisplay; label: string}[] = [
  {value: 'number', get label() { return translate('database.options.number'); }},
  {value: 'bar', get label() { return translate('database.options.bar'); }},
  {value: 'ring', get label() { return translate('database.options.ring'); }},
];

const OPERATOR_LABEL: Record<FilterOperator, string> = {
  get equals() { return translate('database.options.is'); },
  get not_equals() { return translate('database.options.isNot'); },
  get contains() { return translate('database.options.contains'); },
  get not_contains() { return translate('database.options.doesNotContain'); },
  get starts_with() { return translate('database.options.startsWith'); },
  get ends_with() { return translate('database.options.endsWith'); },
  gt: '>',
  lt: '<',
  gte: '≥',
  lte: '≤',
  get before() { return translate('database.options.isBefore'); },
  get after() { return translate('database.options.isAfter'); },
  get on_or_before() { return translate('database.options.isOnOrBefore'); },
  get on_or_after() { return translate('database.options.isOnOrAfter'); },
  get is_today() { return translate('database.options.isToday'); },
  get is_this_week() { return translate('database.options.isThisWeek'); },
  get is_past_week() { return translate('database.options.isInThePastWeek'); },
  get is_next_week() { return translate('database.options.isInTheNextWeek'); },
  get is_this_month() { return translate('database.options.isThisMonth'); },
  get is_empty() { return translate('database.options.isEmpty'); },
  get is_not_empty() { return translate('database.options.isNotEmpty'); },
  get is_checked() { return translate('database.options.isChecked'); },
  get is_unchecked() { return translate('database.options.isUnchecked'); },
};

const VALUELESS = new Set<FilterOperator>([
  'is_empty',
  'is_not_empty',
  'is_checked',
  'is_unchecked',
  ...RELATIVE_DATE_OPS,
]);
const DATE_OPS = new Set<FilterOperator>(['before', 'after', 'on_or_before', 'on_or_after']);

/** The operators that make sense for a property's type (Title → text operators). */
function operatorsFor(type: DatabasePropertyType | undefined): FilterOperator[] {
  switch (type) {
  case 'checkbox':
  case 'verification':
    return ['is_checked', 'is_unchecked'];
  case 'number':
  case 'rating':
  case 'formula':
  case 'rollup':
  case 'expr':
    return ['equals', 'not_equals', 'gt', 'lt', 'gte', 'lte', 'is_empty', 'is_not_empty'];
  case 'date':
  case 'created_time':
  case 'last_edited_time':
    return [
      'equals',
      'before',
      'after',
      'on_or_before',
      'on_or_after',
      'is_today',
      'is_this_week',
      'is_past_week',
      'is_next_week',
      'is_this_month',
      'is_empty',
      'is_not_empty',
    ];
  case 'select':
  case 'status':
    return ['equals', 'not_equals', 'is_empty', 'is_not_empty'];
  case 'multi_select':
  case 'relation':
  case 'dependency':
  case 'files':
    return ['contains', 'not_contains', 'is_empty', 'is_not_empty'];
  case 'location':
    // A location is a coord object — only presence tests make sense.
    return ['is_empty', 'is_not_empty'];
  default:
    return ['contains', 'not_contains', 'equals', 'not_equals', 'starts_with', 'ends_with', 'is_empty', 'is_not_empty'];
  }
}

/** Per-view-type display metadata (icon + label), shared by the toolbar + menus. */
export const VIEW_TYPES: {value: DatabaseViewType; label: string; Icon: React.ComponentType<{className?: string}>}[] = [
  {value: 'table', get label() { return translate('database.options.table'); }, Icon: Table2},
  {value: 'board', get label() { return translate('database.options.board'); }, Icon: Columns3},
  {value: 'gallery', get label() { return translate('database.options.gallery'); }, Icon: LayoutGrid},
  {value: 'list', get label() { return translate('database.options.list'); }, Icon: List},
  {value: 'calendar', get label() { return translate('database.options.calendar'); }, Icon: Calendar},
  {value: 'timeline', get label() { return translate('database.options.timeline'); }, Icon: GanttChartSquare},
  {value: 'map', get label() { return translate('database.options.map'); }, Icon: MapPin},
  {value: 'graph', get label() { return translate('database.options.graph'); }, Icon: Workflow},
  {value: 'form', get label() { return translate('database.options.form'); }, Icon: ClipboardList},
  {value: 'bar', get label() { return translate('database.options.barChart'); }, Icon: BarChart3},
  {value: 'pie', get label() { return translate('database.options.pieChart'); }, Icon: PieChart},
];

export const viewIcon = (type: DatabaseViewType): React.ComponentType<{className?: string}> =>
  VIEW_TYPES.find((v) => v.value === type)?.Icon ?? Table2;

/** Open a file picker and feed the chosen CSV's text to `importCsv`.
 *  Used by the database context menu ("Import CSV"). If it stops, trying again goes on from there, until
 *  whoever chose the file signs out. */
export function importCsvFile(importCsv: (text: string) => Promise<number>): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.csv,text/csv';
  input.onchange = () => {
    const file = input.files?.[0];
    if (!file) return;
    let left = false;
    let toast: number | undefined;
    const done = beforeSignOut(() => {
      left = true;
      if (toast !== undefined) dismissToast(toast);
      done();
    });
    const run = async (): Promise<void> => {
      try {
        const text = await file.text();
        if (left) return;
        await importCsv(text);
        done();
      } catch (error) {
        if (left) return;
        if (isRefused(error)) {
          done();
          return sayRefused(translate('rights.refused'));
        }
        toast = showToast({message: translate('unsaved.csv', {name: file.name}), actionLabel: translate('unsaved.tryAgain'), onAction: () => void run(), onClose: done});
      }
    };
    void run();
  };
  input.click();
}

const fieldClass = inputVariants({inputSize: 'sm'});


/** The `+` column header: add a new property to the database. */
/** Relation cardinality choices (forward-side perspective). */
const CARDINALITIES: {value: RelationCardinality; label: string}[] = [
  {value: 'n:n', get label() { return translate('database.options.manyMany'); }},
  {value: '1:n', get label() { return translate('database.options.oneMany'); }},
  {value: '1:1', get label() { return translate('database.options.oneOne'); }},
];

/** Target-database + cardinality pickers, shared by the add/edit property menus. */
const RelationConfigFields: React.FC<{
  databaseId: string | undefined;
  cardinality: RelationCardinality;
  onDatabase: (id: string) => void;
  onCardinality: (c: RelationCardinality) => void;
  lockDatabase?: boolean;
}> = ({databaseId, cardinality, onDatabase, onCardinality, lockDatabase}) => {
  const {pages, pageLabel} = useNavigation();
  const databases = pages.filter((p) => p.hostedDatabaseId);
  return (
    <>
      <Select inputSize="sm" aria-label={translate('database.options.relatedDatabase')} value={databaseId ?? ''} disabled={lockDatabase} onChange={(e) => onDatabase(e.target.value)} className="w-full">
        <option value="">{translate('database.options.pickADatabase')}</option>
        {databases.map((p) => (
          <option key={p.hostedDatabaseId!} value={p.hostedDatabaseId!}>
            {p.name?.trim() || pageLabel(p.id)}
          </option>
        ))}
      </Select>
      <Select inputSize="sm" aria-label={translate('database.options.relationCardinality')} value={cardinality} onChange={(e) => onCardinality(e.target.value as RelationCardinality)} className="w-full">
        {CARDINALITIES.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </Select>
    </>
  );
};

export const AddPropertyMenu: React.FC<{onAdd: (input: NewPropertyInput) => void; label?: string}> = ({onAdd, label}) => {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [type, setType] = useState<DatabasePropertyType>('text');
  const [options, setOptions] = useState('');
  const [cellName, setCellName] = useState('');
  const [formula, setFormula] = useState('');
  const [numberFormat, setNumberFormat] = useState<NumberFormat>('plain');
  const [dateRange, setDateRange] = useState(false);
  const [description, setDescription] = useState('');
  const [relTarget, setRelTarget] = useState('');
  const [relCard, setRelCard] = useState<RelationCardinality>('n:n');

  const numeric = type === 'number' || type === 'formula' || type === 'expr' || type === 'rollup';

  const submit = () => {
    if (!name.trim()) return;
    onAdd({
      name,
      type,
      options: type === 'select' || type === 'multi_select' ? options.split(',') : undefined,
      cellName: type === 'expr' ? cellName : undefined,
      formula: type === 'formula' ? formula : undefined,
      numberFormat: numeric && numberFormat !== 'plain' ? numberFormat : undefined,
      dateRange: type === 'date' && dateRange ? true : undefined,
      relationDatabaseId: type === 'relation' ? relTarget || undefined : undefined,
      relationCardinality: type === 'relation' ? relCard : undefined,
      description: description.trim() || undefined,
    });
    setName('');
    setOptions('');
    setCellName('');
    setFormula('');
    setNumberFormat('plain');
    setDateRange(false);
    setRelTarget('');
    setRelCard('n:n');
    setDescription('');
    setType('text');
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          className="flex h-full w-full items-center justify-center px-2 text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
          aria-label={label ?? translate('database.options.addColumn')}
          title={label ?? translate('database.options.addAColumn')}
        >
          <Plus className="h-4 w-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-2 p-3">
        <div className={sectionLabel}>{translate('database.options.newProperty')}</div>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && type !== 'formula' && submit()}
          placeholder={translate('database.options.propertyName')}
          className={cn(fieldClass, 'w-full')}
        />
        <Select inputSize="sm" aria-label={translate('database.options.propertyType')} value={type} onChange={(e) => setType(e.target.value as DatabasePropertyType)} className="w-full">
          {PROPERTY_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </Select>
        {(type === 'select' || type === 'multi_select') && (
          <input
            value={options}
            onChange={(e) => setOptions(e.target.value)}
            placeholder={translate('database.options.optionsCommaSeparated')}
            className={cn(fieldClass, 'w-full')}
          />
        )}
        {type === 'relation' && (
          <RelationConfigFields databaseId={relTarget} cardinality={relCard} onDatabase={setRelTarget} onCardinality={setRelCard} />
        )}
        {type === 'expr' && (
          <input
            value={cellName}
            onChange={(e) => setCellName(e.target.value)}
            placeholder={translate('database.options.exportedCellName')}
            className={cn(fieldClass, 'w-full')}
          />
        )}
        {type === 'formula' && (
          <>
            <textarea
              value={formula}
              onChange={(e) => setFormula(e.target.value)}
              placeholder={'e.g. prop("Price") * prop("Qty")'}
              rows={2}
              className={cn(fieldClass, 'w-full font-mono text-xs')}
            />
            <FormulaHint />
          </>
        )}
        {numeric && (
          <Select inputSize="sm" aria-label={translate('database.options.numberFormat')} value={numberFormat} onChange={(e) => setNumberFormat(e.target.value as NumberFormat)} className="w-full">
            {NUMBER_FORMATS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </Select>
        )}
        {type === 'date' && (
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" checked={dateRange} onChange={(e) => setDateRange(e.target.checked)} className="h-3.5 w-3.5 accent-primary" />
            {translate('database.options.endDate')}
          </label>
        )}
        <input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={translate('database.options.description')}
          className={cn(fieldClass, 'w-full')}
        />
        <Button size="sm" className="w-full" onClick={submit}>
          {translate('database.options.addProperty')}
        </Button>
      </PopoverContent>
    </Popover>
  );
};

const FormulaHint: React.FC = () => (
  <div className="rounded bg-muted/50 px-2 py-1.5 text-xs leading-relaxed text-muted-foreground">
    {translate('database.options.referenceOtherColumnsByName')} <code>prop(&quot;Name&quot;)</code> {translate('database.options.orABareWordUse')} <code>+ - * /</code>,{' '}
    <code>if(c, a, b)</code>, <code>round</code>, <code>concat</code>, <code>min</code>, <code>max</code>.
  </div>
);

/** A colored dot that opens a swatch grid to recolor a select option. */
const ColorSwatch: React.FC<{value?: string; onChange: (color: string) => void}> = ({value, onChange}) => (
  <Popover>
    <PopoverTrigger asChild>
      <button
        type="button"
        className="h-5 w-5 shrink-0 rounded-full border border-foreground/10 transition-shadow hover:ring-2 hover:ring-foreground/30 hover:ring-offset-1 dark:border-foreground/20"
        style={{backgroundColor: swatchColor(value ?? 'gray')}}
        aria-label={translate('database.options.optionColor')}
        title={translate(`menu.colour.${SELECT_COLORS.find((c) => c === value) ?? 'gray'}`)}
      />
    </PopoverTrigger>
    <PopoverContent align="start" className="w-auto p-2">
      <div className="grid grid-cols-5 gap-1.5">
        {SELECT_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => onChange(c)}
            title={translate(`menu.colour.${c}`)}
            aria-label={translate(`menu.colour.${c}`)}
            className={cn(
              'h-5 w-5 rounded-full border border-foreground/10 transition-shadow hover:ring-2 hover:ring-foreground/30 hover:ring-offset-1 dark:border-foreground/20',
              (value ?? 'gray') === c && 'ring-2 ring-foreground/50 ring-offset-1',
            )}
            style={{backgroundColor: swatchColor(c)}}
          />
        ))}
      </div>
    </PopoverContent>
  </Popover>
);

const STATUS_LABEL: Record<(typeof STATUS_GROUPS)[number]['id'], TKey> = {
  todo: 'database.options.toDo',
  in_progress: 'database.options.inProgress',
  complete: 'database.options.complete',
};

/** Inline editor for one `select`/`multi_select`/`status` property's options. */
const OptionsEditor: React.FC<{property: DatabaseProperty; db: UseDatabase}> = ({property, db}) => {
  const [draft, setDraft] = useState('');
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const options = property.options ?? [];
  const isStatus = property.type === 'status';

  const setOption = (id: string, patch: Partial<DatabaseSelectOption>) =>
    void db.updateProperty(property.id, {options: options.map((o) => (o.id === id ? {...o, ...patch} : o))});
  const removeOption = (id: string) =>
    void db.updateProperty(property.id, {options: options.filter((o) => o.id !== id)});
  const addOption = () => {
    const label = draft.trim();
    if (!label) return;
    const option: DatabaseSelectOption = {id: shortId('opt'), label, color: SELECT_COLORS[options.length % SELECT_COLORS.length]};
    if (isStatus) option.group = 'todo';
    void db.updateProperty(property.id, {options: [...options, option]});
    setDraft('');
  };
  // Reorder by moving the dragged option to sit where the drop target is. Option
  // order drives the dropdown list and the board's kanban columns.
  const reorder = (fromId: string, toId: string) => {
    if (fromId === toId) return;
    const from = options.findIndex((o) => o.id === fromId);
    const to = options.findIndex((o) => o.id === toId);
    if (from < 0 || to < 0) return;
    const next = [...options];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    void db.updateProperty(property.id, {options: next});
  };

  return (
    <div className="space-y-1.5">
      <div className={sectionLabel}>{translate('database.options.options')}</div>
      {options.map((option) => (
        <div
          key={option.id}
          data-opt-key={option.id}
          onDragOver={(e) => {
            if (dragId && dragId !== option.id) {
              e.preventDefault();
              setOverId(option.id);
            }
          }}
          onDrop={() => {
            if (dragId) reorder(dragId, option.id);
            setDragId(null);
            setOverId(null);
          }}
          className={cn(
            'flex items-center gap-1 rounded',
            dragId === option.id && 'opacity-40',
            overId === option.id && dragId !== option.id && 'border-t-2 border-brand/50',
          )}
        >
          <span
            draggable
            onDragStart={() => setDragId(option.id)}
            onDragEnd={() => {
              setDragId(null);
              setOverId(null);
            }}
            className="shrink-0 cursor-grab text-muted-foreground/80 transition-colors hover:text-muted-foreground active:cursor-grabbing"
            aria-label={translate('database.options.reorderOption')}
          >
            <GripVertical className="h-3.5 w-3.5" />
          </span>
          <ColorSwatch value={option.color} onChange={(color) => setOption(option.id, {color})} />
          <input
            defaultValue={option.label}
            onBlur={(e) => e.target.value.trim() && setOption(option.id, {label: e.target.value.trim()})}
            className={cn(fieldClass, 'min-w-0 flex-1')}
          />
          {isStatus && (
            <Select inputSize="sm"
              value={option.group ?? 'todo'}
              onChange={(e) => setOption(option.id, {group: e.target.value as StatusGroup})}
              className="w-24"
              aria-label={translate('database.options.statusGroup')}
            >
              {STATUS_GROUPS.map((g) => (
                <option key={g.id} value={g.id}>
                  {translate(STATUS_LABEL[g.id])}
                </option>
              ))}
            </Select>
          )}
          <IconButton size="sm" onClick={() => removeOption(option.id)} aria-label={translate('database.options.removeOption')}>
            <Trash2 className="h-3.5 w-3.5" />
          </IconButton>
        </div>
      ))}
      <div className="flex items-center gap-1">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && addOption()}
          placeholder={translate('database.options.newOption')}
          className={cn(fieldClass, 'min-w-0 flex-1')}
        />
        <IconButton size="sm" onClick={addOption} aria-label={translate('database.options.addOption')}>
          <Plus className="h-3.5 w-3.5" />
        </IconButton>
      </div>
    </div>
  );
};

/** Rollup configuration: which relation, which target property, how to fold it. */
const RollupEditor: React.FC<{property: DatabaseProperty; db: UseDatabase}> = ({property, db}) => {
  const props = db.database!.schema.properties;
  const relations = props.filter((p) => p.type === 'relation' || p.type === 'dependency');
  const targets = props.filter((p) => p.id !== property.id && p.type !== 'rollup');
  const cfg: RollupConfig = property.rollup ?? {relationPropertyId: '', targetPropertyId: TITLE_PROPERTY_ID, function: 'count'};
  const set = (patch: Partial<RollupConfig>) => void db.updateProperty(property.id, {rollup: {...cfg, ...patch}});

  return (
    <div className="space-y-1.5">
      <div className={sectionLabel}>{translate('database.options.rollup')}</div>
      <label className="block">
        <span className="text-xs text-muted-foreground">{translate('database.options.relation')}</span>
        <Select inputSize="sm" value={cfg.relationPropertyId} onChange={(e) => set({relationPropertyId: e.target.value})} className="mt-0.5 w-full">
          <option value="">—</option>
          {relations.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      </label>
      <label className="block">
        <span className="text-xs text-muted-foreground">{translate('database.board.property')}</span>
        <Select inputSize="sm" value={cfg.targetPropertyId} onChange={(e) => set({targetPropertyId: e.target.value})} className="mt-0.5 w-full">
          <option value={TITLE_PROPERTY_ID}>{translate('database.options.title')}</option>
          {targets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      </label>
      <label className="block">
        <span className="text-xs text-muted-foreground">{translate('database.board.calculate')}</span>
        <Select inputSize="sm" value={cfg.function} onChange={(e) => set({function: e.target.value as RollupFunction})} className="mt-0.5 w-full">
          {ROLLUP_FUNCTIONS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </Select>
      </label>
    </div>
  );
};

const NEW_GROUP_VALUE = '__new_group__';

/** Which property group a column is in, with a new one named in place. */
const PropertyGroupPicker: React.FC<{
  property: DatabaseProperty;
  db: UseDatabase;
  naming: boolean;
  setNaming: (naming: boolean) => void;
}> = ({property, db, naming, setNaming}) => {
  const {t: tr} = useTranslation();
  const picker = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const groups = db.database?.schema.propertyGroups ?? [];
  const current = groups.some((g) => g.id === property.groupId) ? property.groupId : '';
  React.useEffect(() => {
    if (naming) refocus.current = true;
    else if (refocus.current) {
      refocus.current = false;
      if (document.activeElement === document.body) picker.current?.focus({preventScroll: true});
    }
  }, [naming]);
  const create = (input: string): void => {
    setNaming(false);
    const name = input.trim();
    if (!name) return;
    // Naming a group that is already here means that one.
    const match = groups.find((g) => g.name.toLowerCase() === name.toLowerCase());
    if (!match) void db.addPropertyGroup(name, property.id);
    else if (match.id !== current) void db.updateProperty(property.id, {groupId: match.id});
  };
  return (
    <label className="block">
      <span className={sectionLabel}>{tr('database.columnMenu.propertyGroup')}</span>
      {naming ? (
        <input
          autoFocus
          onBlur={(e) => create(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            // Focus moves to the picker, which this same Enter would open.
            e.preventDefault();
            e.currentTarget.blur();
          }}
          placeholder={tr('database.table.groupName')}
          className={cn(fieldClass, 'mt-1 w-full')}
          aria-label={tr('database.table.groupName')}
        />
      ) : (
        <Select
          ref={picker}
          inputSize="sm"
          value={current}
          onChange={(e) => {
            if (e.target.value === NEW_GROUP_VALUE) setNaming(true);
            else void db.updateProperty(property.id, {groupId: e.target.value || null});
          }}
          className="mt-1 w-full"
          aria-label={tr('database.columnMenu.propertyGroup')}
        >
          <option value="">{tr('database.columnMenu.noPropertyGroup')}</option>
          {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          <hr />
          <option value={NEW_GROUP_VALUE}>{tr('database.columnMenu.newPropertyGroup')}</option>
        </Select>
      )}
    </label>
  );
};

/** Imperative handle so a column header can open its PropertyMenu on right-click. */
export interface PropertyMenuHandle {
  /** Open the menu anchored at the pointer (right-click parity with the `⋯` click). */
  openAtPointer: (e: {clientX: number; clientY: number}) => void;
}

/**
 * Per-column header editor: rename, change type, edit select options / formula /
 * number format, reorder, and delete the property. Opens from the `⋯` in a
 * column header (left-click), or by right-clicking the column header — both
 * routes drive the same menu (see {@link PropertyMenuHandle}).
 */
export const PropertyMenu = React.forwardRef<
  PropertyMenuHandle,
  {property: DatabaseProperty; db: UseDatabase; index: number; count: number}
>(({property, db, index, count}, ref) => {
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  // When set, the menu anchors here (a right-click point) instead of the `⋯`
  // trigger button. Cleared on close so a later `⋯` click re-anchors normally.
  const [pointer, setPointer] = useState<{x: number; y: number} | null>(null);
  const numeric = property.type === 'number' || property.type === 'formula' || property.type === 'expr' || property.type === 'rollup';
  // The shared column items rendered as a popover button stack; any action
  // closes the popover (the same UX as picking a menu item).
  const popoverComponents = useMemo(() => popoverColumnComponents(() => setOpen(false)), []);

  useImperativeHandle(
    ref,
    () => ({
      openAtPointer: (e) => {
        setPointer({x: e.clientX, y: e.clientY});
        setNaming(false);
        setOpen(true);
      },
    }),
    [],
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // Closing takes focus from a new group's name, which saves it.
        if (next) setNaming(false);
        else setPointer(null);
      }}
    >
      <PopoverTrigger asChild>
        <IconButton
          size="inline"
          className="text-muted-foreground/80 opacity-0 transition-[opacity,background-color,color] group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
          aria-label={translate('database.options.propertyOptions')}
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </IconButton>
      </PopoverTrigger>
      {pointer && (
        <PopoverAnchor asChild>
          <div style={{position: 'fixed', left: pointer.x, top: pointer.y}} aria-hidden />
        </PopoverAnchor>
      )}
      <PopoverContent
        align="start"
        onOpenAutoFocus={focusPanelOnTouch}
        onEscapeKeyDown={(e) => {
          // Escape leaves the new group's name first, then the menu.
          if (!naming) return;
          e.preventDefault();
          setNaming(false);
        }}
        className="w-64 space-y-1.5 p-2"
      >
        <input
          defaultValue={property.name}
          onBlur={(e) => e.target.value.trim() !== property.name && db.updateProperty(property.id, {name: e.target.value})}
          className={cn(fieldClass, 'w-full font-medium')}
          aria-label={translate('database.options.propertyName')}
        />
        <Select inputSize="sm"
          aria-label={translate('database.options.propertyType')}
          value={property.type}
          onChange={(e) => void db.updateProperty(property.id, {type: e.target.value as DatabasePropertyType})}
          className="w-full"
        >
          {PROPERTY_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </Select>

        <PropertyGroupPicker property={property} db={db} naming={naming} setNaming={setNaming} />

        {(property.type === 'select' || property.type === 'multi_select' || property.type === 'status') && (
          <OptionsEditor property={property} db={db} />
        )}

        {property.type === 'rollup' && <RollupEditor property={property} db={db} />}

        {property.type === 'relation' && (
          <>
            <RelationConfigFields
              databaseId={property.relationDatabaseId}
              cardinality={property.relationCardinality ?? 'n:n'}
              lockDatabase={Boolean(property.reversePropertyId)}
              onDatabase={(id) => void db.updateProperty(property.id, {relationDatabaseId: id || undefined})}
              onCardinality={(card) =>
                void db.updateProperty(property.id, {relationCardinality: card, relationSingle: relationSides(card).forwardSingle})
              }
            />
            {property.reversePropertyId ? (
              <p className="text-xs text-muted-foreground">{translate('database.options.twoWayLinkEditsSync')}</p>
            ) : (
              <button
                type="button"
                disabled={!property.relationDatabaseId}
                onClick={() => void db.pairRelation(property.id)}
                className={cn('flex w-full items-center justify-center gap-1.5 rounded border border-border px-2 py-1.5 text-xs transition-colors hover:bg-hover disabled:opacity-50')}
              >
                <Link2 className="h-3.5 w-3.5" /> {translate('database.options.addATwoWay')}
              </button>
            )}
          </>
        )}

        {property.type === 'formula' && (
          <>
            <textarea
              defaultValue={property.formula ?? ''}
              onBlur={(e) => db.updateProperty(property.id, {formula: e.target.value})}
              rows={2}
              placeholder={'prop("Price") * prop("Qty")'}
              className={cn(fieldClass, 'w-full font-mono text-xs')}
            />
            <FormulaHint />
          </>
        )}

        {property.type === 'expr' && (
          <input
            defaultValue={property.cellName ?? ''}
            onBlur={(e) => db.updateProperty(property.id, {cellName: e.target.value})}
            placeholder={translate('database.options.exportedCellNameHint')}
            className={cn(fieldClass, 'w-full')}
          />
        )}

        {property.type === 'date' && (
          <>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={!!property.dateRange}
                onChange={(e) => void db.updateProperty(property.id, {dateRange: e.target.checked})}
                className="h-3.5 w-3.5 accent-primary"
              />
              {translate('database.options.endDate')}
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={!!property.includeTime}
                onChange={(e) => void db.updateProperty(property.id, {includeTime: e.target.checked})}
                className="h-3.5 w-3.5 accent-primary"
              />
              {translate('database.options.includeTime')}
            </label>
            <label className="block">
              <span className={sectionLabel}>{translate('database.options.display')}</span>
              <Select inputSize="sm"
                value={property.dateDisplay ?? 'absolute'}
                onChange={(e) => void db.updateProperty(property.id, {dateDisplay: e.target.value as 'absolute' | 'relative'})}
                className="mt-1 w-full"
                aria-label={translate('database.options.dateDisplay')}
              >
                <option value="absolute">{translate('database.options.absolute')}</option>
                <option value="relative">{translate('database.options.relative')}</option>
              </Select>
            </label>
          </>
        )}

        {property.type === 'unique_id' && (
          <input
            defaultValue={property.idPrefix ?? ''}
            onBlur={(e) => e.target.value !== (property.idPrefix ?? '') && db.updateProperty(property.id, {idPrefix: e.target.value})}
            placeholder={translate('database.options.idPrefix')}
            className={cn(fieldClass, 'w-full')}
            aria-label={translate('database.options.idPrefixHint')}
          />
        )}

        {numeric && (
          <Select inputSize="sm"
            aria-label={translate('database.options.numberFormat')}
            value={property.numberFormat ?? 'plain'}
            onChange={(e) => void db.updateProperty(property.id, {numberFormat: e.target.value as NumberFormat})}
            className="w-full"
          >
            {NUMBER_FORMATS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </Select>
        )}

        {property.type === 'number' && (
          <div className="flex items-center gap-1.5">
            <Select inputSize="sm"
              value={property.numberDisplay ?? 'number'}
              onChange={(e) => void db.updateProperty(property.id, {numberDisplay: e.target.value as NumberDisplay})}
              className="flex-1"
              aria-label={translate('database.options.showNumberAs')}
            >
              {NUMBER_DISPLAYS.map((d) => (
                <option key={d.value} value={d.value}>
                  {translate('database.options.showAs')} {d.label}
                </option>
              ))}
            </Select>
            {property.numberDisplay && property.numberDisplay !== 'number' && (
              <input
                type="number"
                defaultValue={property.numberTarget ?? 100}
                onBlur={(e) => void db.updateProperty(property.id, {numberTarget: Number(e.target.value) || 100})}
                className={cn(fieldClass, 'w-20')}
                aria-label={translate('database.options.barTarget')}
                title={translate('database.options.valueThatFillsTheBar')}
              />
            )}
          </div>
        )}

        {property.type === 'rating' && (
          <label className="block">
            <span className={sectionLabel}>{translate('database.options.maxStars')}</span>
            <input
              type="number"
              min={1}
              max={10}
              defaultValue={property.numberTarget ?? 5}
              onBlur={(e) => void db.updateProperty(property.id, {numberTarget: Math.min(10, Math.max(1, Number(e.target.value) || 5))})}
              className={cn(fieldClass, 'mt-1 w-full')}
              aria-label={translate('database.options.maxStars')}
            />
          </label>
        )}

        {property.type === 'dependency' &&
          (property.syncedPropertyId ? (
            <p className="flex items-center gap-1.5 rounded-md bg-muted/60 px-2 py-1.5 text-xs text-muted-foreground">
              <Link2 className="h-3.5 w-3.5 shrink-0" />
              {translate('database.options.twoWayEditsSyncTo')}{' '}
              <span className="font-medium text-foreground">
                {db.database?.schema.properties.find((p) => p.id === property.syncedPropertyId)?.name ?? translate('database.options.related')}
              </span>
            </p>
          ) : (
            <button
              onClick={() => void db.makeDependencyTwoWay(property.id)}
              className={cn(menuItemClass, 'text-muted-foreground w-full justify-center')}
            >
              <Link2 className="h-3.5 w-3.5" /> {translate('database.options.makeTwoWay')}
            </button>
          ))}

        <input
          defaultValue={property.description ?? ''}
          onBlur={(e) => e.target.value !== (property.description ?? '') && db.updateProperty(property.id, {description: e.target.value})}
          placeholder={translate('database.options.descriptionHint')}
          className={cn(fieldClass, 'w-full')}
        />

        <div className="flex items-center gap-1 border-t border-border pt-2">
          <button
            disabled={index <= 0}
            onClick={() => void db.moveProperty(property.id, -1)}
            className={cn(menuItemClass, 'text-muted-foreground flex-1 justify-center disabled:opacity-30')}
          >
            <ArrowLeft className="h-3.5 w-3.5" /> {translate('database.options.left')}
          </button>
          <button
            disabled={index >= count - 1}
            onClick={() => void db.moveProperty(property.id, 1)}
            className={cn(menuItemClass, 'text-muted-foreground flex-1 justify-center disabled:opacity-30')}
          >
            {translate('database.options.right')} <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
        {/* The shared column action list (sort / filter / group / hide / insert /
            duplicate / delete) — the same items as the header's right-click
            ColumnContextMenu, rendered as a button stack (TBL-9, single source).
            No "Edit property…" here: this popover IS the editor. */}
        {db.activeView && (
          <div className="border-t border-border pt-1.5">
            <ColumnMenuItems
              db={db}
              view={db.activeView}
              property={property}
              components={popoverComponents}
            />
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
});
PropertyMenu.displayName = 'PropertyMenu';

interface MenuProps {
  database: StoredDatabase;
  view: DatabaseView;
  onChange: (patch: Partial<DatabaseView>) => void;
  /** Optional controlled state lets a chip's Edit action open this toolbar popover. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/** Property picker options including the reserved Title pseudo-property. */
const propertyChoices = (database: StoredDatabase) => [
  {id: TITLE_PROPERTY_ID, name: translate('database.options.title')},
  ...database.schema.properties.map((p) => ({id: p.id, name: p.name})),
];

/** Count the leaf conditions anywhere in a filter tree (for the toolbar badge). */
const countConditions = (group: DatabaseFilterGroup): number =>
  group.filters.reduce((n, node) => n + (isFilterGroup(node) ? countConditions(node) : 1), 0);

/** Editor for one condition row: property · operator · value, type-aware. */
const ConditionRow: React.FC<{
  database: StoredDatabase;
  filter: DatabaseFilter;
  onChange: (patch: Partial<DatabaseFilter>) => void;
  onRemove: () => void;
}> = ({database, filter, onChange, onRemove}) => {
  const choices = propertyChoices(database);
  const prop = database.schema.properties.find((p) => p.id === filter.propertyId);
  const ops = operatorsFor(filter.propertyId === TITLE_PROPERTY_ID ? undefined : prop?.type);
  // Keep the operator valid for the chosen property type.
  const operator = ops.includes(filter.operator) ? filter.operator : ops[0];
  const options = prop?.options ?? [];
  const isChoice = (prop?.type === 'select' || prop?.type === 'status') && (operator === 'equals' || operator === 'not_equals');

  return (
    <div className="flex items-center gap-1">
      <Select inputSize="sm"
        value={filter.propertyId}
        onChange={(e) => {
          const nextProp = database.schema.properties.find((p) => p.id === e.target.value);
          const nextOps = operatorsFor(e.target.value === TITLE_PROPERTY_ID ? undefined : nextProp?.type);
          onChange({propertyId: e.target.value, operator: nextOps[0], value: ''});
        }}
        className="min-w-0 flex-1"
      >
        {choices.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </Select>
      <Select inputSize="sm" value={operator} onChange={(e) => onChange({operator: e.target.value as FilterOperator})} className="min-w-0 flex-1">
        {ops.map((op) => (
          <option key={op} value={op}>
            {OPERATOR_LABEL[op]}
          </option>
        ))}
      </Select>
      {!VALUELESS.has(operator) &&
        (isChoice ? (
          <Select inputSize="sm"
            value={typeof filter.value === 'string' ? filter.value : ''}
            onChange={(e) => onChange({value: e.target.value})}
            className="w-24"
          >
            <option value="">—</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        ) : (
          <input
            type={DATE_OPS.has(operator) ? 'date' : 'text'}
            value={typeof filter.value === 'string' || typeof filter.value === 'number' ? String(filter.value) : ''}
            onChange={(e) => onChange({value: e.target.value})}
            placeholder={translate('database.options.value')}
            className={cn(fieldClass, 'w-24')}
          />
        ))}
      <IconButton size="sm" onClick={onRemove} aria-label={translate('database.options.removeCondition')}>
        <Trash2 className="h-3.5 w-3.5" />
      </IconButton>
    </div>
  );
};

/** Recursive editor for a filter group (and/or conjunction + conditions + sub-groups). */
const GroupEditor: React.FC<{
  database: StoredDatabase;
  group: DatabaseFilterGroup;
  onChange: (next: DatabaseFilterGroup) => void;
  onRemove?: () => void;
  depth: number;
}> = ({database, group, onChange, onRemove, depth}) => {
  const {t} = useTranslation();
  const choices = propertyChoices(database);
  const setChild = (i: number, node: FilterNode) => onChange({...group, filters: group.filters.map((f, idx) => (idx === i ? node : f))});
  const removeChild = (i: number) => onChange({...group, filters: group.filters.filter((_, idx) => idx !== i)});
  const addCondition = () =>
    onChange({...group, filters: [...group.filters, {id: shortId('flt'), propertyId: choices[0].id, operator: 'contains', value: ''}]});
  const addGroup = () =>
    onChange({...group, filters: [...group.filters, {id: shortId('grp'), conjunction: 'and', filters: []}]});

  return (
    <div className={cn(depth > 0 && 'rounded-md border border-border/70 bg-muted/20 p-2')}>
      <div className="mb-1.5 flex items-center justify-between">
        <div className="inline-flex overflow-hidden rounded border border-border text-xs">
          {(['and', 'or'] as const).map((c) => (
            <button
              key={c}
              onClick={() => onChange({...group, conjunction: c})}
              className={cn('px-2 py-0.5 transition-colors', group.conjunction === c ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-hover')}
            >
              {c === 'and' ? translate('database.board.all') : translate('database.options.any')}
            </button>
          ))}
        </div>
        {onRemove && (
          <IconButton size="sm" onClick={onRemove} aria-label={translate('database.options.removeGroup')}>
            <Trash2 className="h-3.5 w-3.5" />
          </IconButton>
        )}
      </div>
      <div className="space-y-1.5">
        {group.filters.length === 0 && (
          <EmptyState variant="overlay" className="py-1" title={t('database.empty.noConditions')} />
        )}
        {group.filters.map((node, i) =>
          isFilterGroup(node) ? (
            <GroupEditor key={node.id} database={database} group={node} onChange={(n) => setChild(i, n)} onRemove={() => removeChild(i)} depth={depth + 1} />
          ) : (
            <ConditionRow key={node.id} database={database} filter={node} onChange={(patch) => setChild(i, {...node, ...patch})} onRemove={() => removeChild(i)} />
          ),
        )}
      </div>
      <div className="mt-1.5 flex gap-1">
        <button onClick={addCondition} className={cn(menuItemClass, 'text-muted-foreground w-auto')}>
          <Plus className="h-3.5 w-3.5" /> {translate('database.options.condition')}
        </button>
        {depth === 0 && (
          <button onClick={addGroup} className={cn(menuItemClass, 'text-muted-foreground w-auto')}>
            <Plus className="h-3.5 w-3.5" /> {translate('database.options.group')}
          </button>
        )}
      </div>
    </div>
  );
};

/** Filter editor: a nested and/or tree of conditions applied to the current view. */
export const FilterMenu: React.FC<MenuProps> = ({database, view, onChange, open, onOpenChange}) => {
  const root = view.filterRoot ?? {id: 'root', conjunction: 'and' as const, filters: view.filters ?? []};
  const count = countConditions(root);

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <button className={cn(iconButtonVariants(), count > 0 && 'text-foreground', count > 0 && 'w-auto gap-1 px-1.5')} aria-label={`${translate('database.options.filter')}${count > 0 ? ` (${count})` : ''}`}>
                <Filter className="h-4 w-4" />
                {count > 0 && <span className="text-xs tabular-nums">{count}</span>}
              </button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent>{translate('database.options.filter')}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <PopoverContent align="end" onOpenAutoFocus={focusPanelOnTouch} className="w-[24rem] p-3">
        <GroupEditor
          database={database}
          group={root}
          // Writing a tree supersedes the legacy flat list, so clear it.
          onChange={(next) => onChange({filterRoot: next, filters: []})}
          depth={0}
        />
      </PopoverContent>
    </Popover>
  );
};

/** Sort editor: ordered sort keys applied to the current view. */
export const SortMenu: React.FC<MenuProps> = ({database, view, onChange, open, onOpenChange}) => {
  const {t} = useTranslation();
  const choices = propertyChoices(database);
  const sorts = view.sorts ?? [];

  const addSort = () => onChange({sorts: [...sorts, {propertyId: choices[0].id, direction: 'asc'}]});
  const setSort = (index: number, patch: Partial<(typeof sorts)[number]>) =>
    onChange({sorts: sorts.map((s, i) => (i === index ? {...s, ...patch} : s))});
  const removeSort = (index: number) => onChange({sorts: sorts.filter((_, i) => i !== index)});

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <button className={cn(iconButtonVariants(), sorts.length > 0 && 'text-foreground', sorts.length > 0 && 'w-auto gap-1 px-1.5')} aria-label={`${translate('database.options.sort')}${sorts.length > 0 ? ` (${sorts.length})` : ''}`}>
                <ArrowUpDown className="h-4 w-4" />
                {sorts.length > 0 && <span className="text-xs tabular-nums">{sorts.length}</span>}
              </button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent>{translate('database.options.sort')}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <PopoverContent align="end" className="w-80 space-y-2 p-3">
        {sorts.length === 0 && (
          <EmptyState variant="overlay" className="py-1" title={t('database.empty.noSorts')} />
        )}
        {sorts.map((sort, index) => (
          <div key={index} className="flex items-center gap-1">
            <Select inputSize="sm" value={sort.propertyId} onChange={(e) => setSort(index, {propertyId: e.target.value})} className="min-w-0 flex-1">
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            <button
              onClick={() => setSort(index, {direction: sort.direction === 'asc' ? 'desc' : 'asc'})}
              className={cn(fieldClass, 'flex items-center gap-1')}
              title={sort.direction === 'asc' ? translate('database.options.ascending') : translate('database.options.descending')}
            >
              {sort.direction === 'asc' ? <ArrowDownAZ className="h-3.5 w-3.5" /> : <ArrowUpAZ className="h-3.5 w-3.5" />}
            </button>
            <IconButton size="sm" onClick={() => removeSort(index)} aria-label={translate('database.options.removeSort')}>
              <Trash2 className="h-3.5 w-3.5" />
            </IconButton>
          </div>
        ))}
        <button onClick={addSort} className={cn(menuItemClass, 'text-muted-foreground w-full')}>
          <Plus className="h-3.5 w-3.5" /> {translate('database.options.addSort')}
        </button>
      </PopoverContent>
    </Popover>
  );
};

const SUMMARY_TYPES: {value: SummaryType; label: string}[] = [
  {value: 'none', get label() { return translate('database.options.none'); }},
  {value: 'count_all', get label() { return translate('database.options.countAll'); }},
  {value: 'count_values', get label() { return translate('database.board.values'); }},
  {value: 'count_unique', get label() { return translate('database.board.unique'); }},
  {value: 'count_empty', get label() { return translate('database.options.countEmpty'); }},
  {value: 'count_filled', get label() { return translate('database.options.countFilled'); }},
  {value: 'percent_empty', get label() { return translate('database.options.percentEmpty'); }},
  {value: 'percent_filled', get label() { return translate('database.options.percentFilled'); }},
  {value: 'sum', get label() { return translate('database.board.sum'); }},
  {value: 'avg', get label() { return translate('database.board.average'); }},
  {value: 'min', get label() { return translate('database.board.min'); }},
  {value: 'max', get label() { return translate('database.board.max'); }},
  {value: 'range', get label() { return translate('database.board.range'); }},
  {value: 'median', get label() { return translate('database.board.median'); }},
];

/**
 * A table column-footer summary control: shows the computed value (`display`)
 * and, on click, a menu to choose the calculation (count/sum/avg/…). Shows a
 * subtle "Calculate" affordance on hover when no summary is set.
 */
export const SummaryPicker: React.FC<{current: SummaryType; display: string; onChange: (t: SummaryType) => void}> = ({
  current,
  display,
  onChange,
}) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <button className="group/sum flex w-full items-center justify-end gap-1 px-2 py-1 text-right text-xs text-muted-foreground transition-colors hover:text-foreground">
        {current === 'none' ? (
          <span className="flex items-center gap-1 opacity-0 transition-opacity group-hover/sum:opacity-100">
            <Sigma className="h-3 w-3" /> {translate('database.board.calculate')}
          </span>
        ) : (
          <span className="flex items-center gap-1 tabular-nums">
            <span className="text-muted-foreground">{SUMMARY_TYPES.find((s) => s.value === current)?.label}</span>
            <span className="font-medium text-foreground/80">{display}</span>
            <ChevronDown className="h-3 w-3 opacity-0 transition-opacity group-hover/sum:opacity-100" />
          </span>
        )}
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="max-h-72 w-44 overflow-y-auto">
      <DropdownMenuRadioGroup value={current} onValueChange={(value) => onChange(value as SummaryType)}>
        {SUMMARY_TYPES.map((s) => (
          <DropdownMenuRadioItem key={s.value} value={s.value}>
            {s.label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>
);

const METRIC_TYPES = SUMMARY_TYPES.filter((s) => s.value !== 'none');

/** One conditional-formatting rule row: property + operator + value + colour. */
const ColorRuleRow: React.FC<{db: UseDatabase; view: DatabaseView; rule: ColorRule; properties: DatabaseProperty[]}> = ({db, view, rule, properties}) => {
  const prop = properties.find((p) => p.id === rule.propertyId);
  const ops = operatorsFor(prop?.type);
  const update = (patch: Partial<ColorRule>): void =>
    void db.updateView(view.id, {colorRules: (view.colorRules ?? []).map((r) => (r.id === rule.id ? {...r, ...patch} : r))});
  const remove = (): void => void db.updateView(view.id, {colorRules: (view.colorRules ?? []).filter((r) => r.id !== rule.id)});
  const isSelect = prop?.type === 'select' || prop?.type === 'status';

  return (
    <div className="flex items-center gap-1">
      <span className="h-4 w-1.5 shrink-0 rounded-full" style={{backgroundColor: swatchColor(rule.color) ?? DEFAULT_SWATCH}} />
      <Select inputSize="sm"
        value={rule.propertyId}
        onChange={(e) => {
          const next = properties.find((p) => p.id === e.target.value);
          update({propertyId: e.target.value, operator: operatorsFor(next?.type)[0], value: undefined});
        }}
        className="min-w-0 flex-1"
        aria-label={translate('database.options.ruleProperty')}
      >
        {properties.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </Select>
      <Select inputSize="sm" value={rule.operator} onChange={(e) => update({operator: e.target.value as FilterOperator})} className="min-w-0" aria-label={translate('database.options.ruleOperator')}>
        {ops.map((o) => (
          <option key={o} value={o}>
            {OPERATOR_LABEL[o]}
          </option>
        ))}
      </Select>
      {!VALUELESS.has(rule.operator) &&
        (isSelect ? (
          <Select inputSize="sm" value={typeof rule.value === 'string' ? rule.value : ''} onChange={(e) => update({value: e.target.value})} className="min-w-0 flex-1" aria-label={translate('database.options.ruleValue')}>
            <option value="">—</option>
            {(prop?.options ?? []).map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        ) : (
          <input
            value={typeof rule.value === 'string' || typeof rule.value === 'number' ? String(rule.value) : ''}
            onChange={(e) => update({value: prop?.type === 'number' || prop?.type === 'rating' ? Number(e.target.value) : e.target.value})}
            className={cn(fieldClass, 'min-w-0 flex-1')}
            placeholder={translate('database.options.value')}
            aria-label={translate('database.options.ruleValue')}
          />
        ))}
      <Select inputSize="sm" value={rule.color} onChange={(e) => update({color: e.target.value})} className="w-16" aria-label={translate('database.options.ruleColour')}>
        {SELECT_COLORS.map((c) => (
          <option key={c} value={c}>
            {translate(`menu.colour.${c}`)}
          </option>
        ))}
      </Select>
      <IconButton size="inline" onClick={remove} aria-label={translate('database.options.removeRule')} className="text-muted-foreground">
        <X className="h-3.5 w-3.5" />
      </IconButton>
    </div>
  );
};

/** Conditional-formatting editor: rules that tint each row/card edge. */
export const ColorRulesEditor: React.FC<{db: UseDatabase; view: DatabaseView}> = ({db, view}) => {
  const properties = db.database!.schema.properties;
  const rules = view.colorRules ?? [];
  const add = (): void => {
    const prop = properties[0];
    if (!prop) return;
    void db.updateView(view.id, {
      colorRules: [...rules, {id: shortId('rule'), propertyId: prop.id, operator: operatorsFor(prop.type)[0], value: undefined, color: SELECT_COLORS[rules.length % SELECT_COLORS.length]}],
    });
  };
  return (
    <div className="space-y-1.5">
      <div className={sectionLabel}>{translate('database.options.colorRules')}</div>
      {rules.map((rule) => (
        <ColorRuleRow key={rule.id} db={db} view={view} rule={rule} properties={properties} />
      ))}
      <button onClick={add} className={cn(menuItemClass, 'text-muted-foreground w-full')}>
        <Plus className="h-3.5 w-3.5" /> {translate('database.options.addRule')}
      </button>
    </div>
  );
};

/** The label shown above a metric card (a custom label, or "<property> · <summary>"). */
function metricLabel(metric: DatabaseMetric, properties: DatabaseProperty[]): string {
  if (metric.label?.trim()) return metric.label;
  const name = metric.propertyId === TITLE_PROPERTY_ID ? translate('database.options.rows') : properties.find((p) => p.id === metric.propertyId)?.name ?? translate('database.options.rows');
  return `${name} · ${METRIC_TYPES.find((t) => t.value === metric.type)?.label ?? metric.type}`;
}

/** One dashboard metric card: its live value, click to reconfigure or remove. */
const MetricCard: React.FC<{db: UseDatabase; view: DatabaseView; metric: DatabaseMetric}> = ({db, view, metric}) => {
  const properties = db.database!.schema.properties;
  const prop = metric.propertyId === TITLE_PROPERTY_ID ? TITLE_PROPERTY_ID : properties.find((p) => p.id === metric.propertyId);
  // Metrics over a cross-database rollup fold real foreign rows (matches the cells).
  const value = prop ? summarizeColumn(db.visibleRows, prop, metric.type, db.rollupProperties, db.rollupRows) : '—';
  // Parse the formatted value back to a number for the optional progress bar
  // (tolerates thousands separators, currency symbols and a trailing %).
  const numeric = Number(value.replace(/[^0-9.-]/g, ''));
  const pct = metric.target && metric.target > 0 && Number.isFinite(numeric)
    ? Math.max(0, Math.min(100, Math.round((numeric / metric.target) * 100)))
    : null;
  const patch = (changes: Partial<DatabaseMetric>): void =>
    void db.updateView(view.id, {metrics: (view.metrics ?? []).map((m) => (m.id === metric.id ? {...m, ...changes} : m))});
  const remove = (): void => void db.updateView(view.id, {metrics: (view.metrics ?? []).filter((m) => m.id !== metric.id)});

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button className="min-w-[110px] rounded-lg border border-border bg-card px-3 py-2 text-left transition-colors hover:border-foreground/25">
          <div className="truncate text-[10px] font-medium text-muted-foreground" title={metricLabel(metric, properties)}>
            {metricLabel(metric, properties)}
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-xl font-semibold tabular-nums">{value || '—'}</span>
            {pct !== null && <span className="text-xs tabular-nums text-muted-foreground">/ {metric.target} · {pct}%</span>}
          </div>
          {pct !== null && (
            <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full w-full origin-left bg-brand"
                style={{transform: `scaleX(${pct / 100})`, transition: 'transform var(--motion-fast) var(--ease-out-soft)'}}
              />
            </div>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 space-y-2 p-2.5">
        <label className="block">
          <span className={sectionLabel}>{translate('database.board.property')}</span>
          <Select inputSize="sm"
            value={metric.propertyId}
            onChange={(e) => patch({propertyId: e.target.value})}
            className="mt-1 w-full"
          >
            <option value={TITLE_PROPERTY_ID}>{translate('database.board.rows')}</option>
            {properties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </label>
        <label className="block">
          <span className={sectionLabel}>{translate('database.board.calculate')}</span>
          <Select inputSize="sm" value={metric.type} onChange={(e) => patch({type: e.target.value as SummaryType})} className="mt-1 w-full">
            {METRIC_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </Select>
        </label>
        <input
          defaultValue={metric.label ?? ''}
          onBlur={(e) => e.target.value !== (metric.label ?? '') && patch({label: e.target.value || undefined})}
          placeholder={translate('database.options.customLabel')}
          className={cn(fieldClass, 'w-full')}
          aria-label={translate('database.options.metricLabel')}
        />
        <input
          type="number"
          defaultValue={metric.target ?? ''}
          onBlur={(e) => {
            const next = e.target.value === '' ? undefined : Number(e.target.value);
            if (next !== metric.target) patch({target: Number.isFinite(next as number) ? next : undefined});
          }}
          placeholder={translate('database.options.targetGoal')}
          className={cn(fieldClass, 'w-full')}
          aria-label={translate('database.options.metricTarget')}
        />
        <button onClick={remove} className={cn(menuItemClass, 'text-muted-foreground w-full justify-center text-destructive hover:text-destructive')}>
          <Trash2 className="h-3.5 w-3.5" /> {translate('database.options.removeMetric')}
        </button>
      </PopoverContent>
    </Popover>
  );
};

/**
 * Dashboard metric cards above a database view: each is an aggregate (count, sum,
 * average, …) over the view's *filtered* rows, so they update live as filters and
 * data change. Rendered only when the view defines metrics; a trailing "+" adds
 * another (defaulting to a row count — a sensible first metric).
 */
export const MetricsBar: React.FC<{db: UseDatabase; view: DatabaseView}> = ({db, view}) => {
  const metrics = view.metrics ?? [];
  if (metrics.length === 0) return null;
  const add = (): void =>
    void db.updateView(view.id, {metrics: [...metrics, {id: shortId('metric'), propertyId: TITLE_PROPERTY_ID, type: 'count_all'}]});
  return (
    <div className="mb-3 flex flex-wrap items-stretch gap-2">
      {metrics.map((m) => (
        <MetricCard key={m.id} db={db} view={view} metric={m} />
      ))}
      <button
        onClick={add}
        className="flex min-w-[40px] items-center justify-center rounded-lg border border-dashed border-border text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
        aria-label={translate('database.options.addMetric')}
        title={translate('database.options.addMetric')}
      >
        <Plus className="h-4 w-4" />
      </button>
    </div>
  );
};

/** Add the first metric card to a view (a row count) — the dashboard entry point. */
export function addFirstMetric(db: UseDatabase, view: DatabaseView): void {
  void db.updateView(view.id, {metrics: [...(view.metrics ?? []), {id: shortId('metric'), propertyId: TITLE_PROPERTY_ID, type: 'count_all'}]});
}

/** A human label for a filter condition, e.g. "Status is Done". */
function filterChipText(filter: DatabaseFilter, properties: DatabaseProperty[]): string {
  const name = filter.propertyId === TITLE_PROPERTY_ID ? translate('database.options.name') : properties.find((p) => p.id === filter.propertyId)?.name ?? translate('database.board.property');
  const op = OPERATOR_LABEL[filter.operator] ?? filter.operator;
  if (VALUELESS.has(filter.operator)) return `${name} ${op}`;
  const prop = properties.find((p) => p.id === filter.propertyId);
  let value: unknown = filter.value;
  if (prop && (prop.type === 'select' || prop.type === 'status' || prop.type === 'multi_select')) {
    value = prop.options?.find((o) => o.id === value)?.label ?? value;
  }
  return `${name} ${op} ${value ?? ''}`.trim();
}

/** The shared right-click actions every active filter/sort/group chip exposes. */
const ChipContextMenu: React.FC<{
  onEdit: () => void;
  onRemove: () => void;
  reorder?: {
    canMoveUp: boolean;
    canMoveDown: boolean;
    onMoveUp: () => void;
    onMoveDown: () => void;
  };
  children: React.ReactNode;
}> = ({onEdit, onRemove, reorder, children}) => {
  const {t} = useTranslation();
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild onContextMenu={(e) => e.stopPropagation()}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className={MENU_WIDTH_SM}>
        <ContextMenuItem onSelectAfterClose={onEdit}>
          <Pencil className="mr-2 h-4 w-4" />
          {t('database.chipMenu.edit')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={onRemove}>
          <X className="mr-2 h-4 w-4" />
          {t('database.chipMenu.remove')}
        </ContextMenuItem>
        {reorder && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem disabled={!reorder.canMoveUp} onSelect={reorder.onMoveUp}>
              <ArrowUp className="mr-2 h-4 w-4" />
              {t('menu.block.moveUp')}
            </ContextMenuItem>
            <ContextMenuItem disabled={!reorder.canMoveDown} onSelect={reorder.onMoveDown}>
              <ArrowDown className="mr-2 h-4 w-4" />
              {t('menu.block.moveDown')}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
};

/**
 * Active-filter chips: each top-level condition of the view's filter as a small
 * removable pill, so the filters added from the toolbar or a cell's right-click
 * menu are visible at a glance and one click to drop. Nested filter groups stay
 * managed in the Filter menu (a single "advanced" pill stands in for them).
 */
export const FilterChips: React.FC<{db: UseDatabase; view: DatabaseView; onEdit: () => void}> = ({db, view, onEdit}) => {
  const properties = db.database!.schema.properties;
  const root = view.filterRoot ?? {id: 'root', conjunction: 'and' as const, filters: view.filters ?? []};
  const leaves = root.filters.filter((n): n is DatabaseFilter => !isFilterGroup(n));
  const groups = root.filters.length - leaves.length;
  if (leaves.length === 0 && groups === 0) return null;

  const removeLeaf = (id: string): void =>
    void db.updateView(view.id, {filterRoot: {...root, filters: root.filters.filter((n) => isFilterGroup(n) || n.id !== id)}, filters: []});
  const removeGroups = (): void =>
    void db.updateView(view.id, {filterRoot: {...root, filters: root.filters.filter((n) => !isFilterGroup(n))}, filters: []});
  const clearAll = (): void => void db.updateView(view.id, {filterRoot: {...root, filters: []}, filters: []});

  return (
    <div className="mb-2 flex flex-wrap items-center gap-1.5">
      {leaves.map((f, i) => (
        <React.Fragment key={f.id}>
          {i > 0 && <span className="text-xs font-semibold text-muted-foreground">{root.conjunction === 'and' ? translate('database.options.and') : translate('database.options.or')}</span>}
          <ChipContextMenu onEdit={onEdit} onRemove={() => removeLeaf(f.id)}>
            <span className="flex items-center gap-1 rounded-full border border-border bg-muted/50 py-0.5 pl-2 pr-1 text-xs">
              <Filter className="h-3 w-3 shrink-0 text-muted-foreground" />
              <span className="max-w-[16rem] truncate text-muted-foreground" title={filterChipText(f, properties)}>
                {filterChipText(f, properties)}
              </span>
              <button onClick={() => removeLeaf(f.id)} aria-label={translate('database.options.removeFilter')} className="rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
                <X className="h-3 w-3" />
              </button>
            </span>
          </ChipContextMenu>
        </React.Fragment>
      ))}
      {groups > 0 && (
        <ChipContextMenu onEdit={onEdit} onRemove={removeGroups}>
          <span className="rounded-full border border-dashed border-border px-2 py-0.5 text-xs text-muted-foreground">+{groups} {translate('database.options.advanced')}</span>
        </ChipContextMenu>
      )}
      {leaves.length + groups > 1 && (
        <button onClick={clearAll} className="ml-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground">
          {translate('database.options.clearAll')}
        </button>
      )}
    </div>
  );
};

/**
 * Active-sort chips: each sort key as a removable pill — click the label to flip
 * its direction, the × to drop it. Mirrors {@link FilterChips} so the otherwise
 * hidden sort state is visible and editable at a glance.
 */
export const SortChips: React.FC<{db: UseDatabase; view: DatabaseView; onEdit: () => void}> = ({db, view, onEdit}) => {
  const properties = db.database!.schema.properties;
  const sorts = view.sorts ?? [];
  if (sorts.length === 0) return null;
  const name = (id: string): string => (id === TITLE_PROPERTY_ID ? translate('database.options.name') : properties.find((p) => p.id === id)?.name ?? translate('database.board.property'));
  const flip = (i: number): void =>
    void db.updateView(view.id, {sorts: sorts.map((s, j) => (j === i ? {...s, direction: s.direction === 'asc' ? 'desc' : 'asc'} : s))});
  const remove = (i: number): void => void db.updateView(view.id, {sorts: sorts.filter((_, j) => j !== i)});
  const move = (i: number, delta: -1 | 1): void => {
    if (i + delta < 0 || i + delta >= sorts.length) return;
    const next = [...sorts];
    const [moved] = next.splice(i, 1);
    next.splice(i + delta, 0, moved);
    void db.updateView(view.id, {sorts: next});
  };

  return (
    <div className="mb-2 flex flex-wrap items-center gap-1.5">
      {sorts.map((sort, i) => (
        <ChipContextMenu
          key={i}
          onEdit={onEdit}
          onRemove={() => remove(i)}
          reorder={
            sorts.length >= 2
              ? {
                canMoveUp: i > 0,
                canMoveDown: i < sorts.length - 1,
                onMoveUp: () => move(i, -1),
                onMoveDown: () => move(i, 1),
              }
              : undefined
          }
        >
          <span className="flex items-center gap-1 rounded-full border border-border bg-muted/50 py-0.5 pl-1.5 pr-1 text-xs text-muted-foreground">
            <button onClick={() => flip(i)} className="flex items-center gap-1 transition-colors hover:text-foreground" title={translate('database.options.flipSortDirection')}>
              <span className="max-w-[12rem] truncate">{name(sort.propertyId)}</span>
              {sort.direction === 'asc' ? <ArrowDownAZ className="h-3 w-3 shrink-0" /> : <ArrowUpAZ className="h-3 w-3 shrink-0" />}
            </button>
            <button onClick={() => remove(i)} aria-label={translate('database.options.removeSort')} className="rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
              <X className="h-3 w-3" />
            </button>
          </span>
        </ChipContextMenu>
      ))}
    </div>
  );
};

/** Per-layout one-liner for the add-view menu (mirrors the slash menu's hints). */
export const VIEW_TYPE_HINT_KEY: Record<DatabaseViewType, TKey> = {
  table: 'database.addView.hints.table',
  board: 'database.addView.hints.board',
  gallery: 'database.addView.hints.gallery',
  list: 'database.addView.hints.list',
  calendar: 'database.addView.hints.calendar',
  timeline: 'database.addView.hints.timeline',
  map: 'database.addView.hints.map',
  graph: 'database.addView.hints.graph',
  form: 'database.addView.hints.form',
  bar: 'database.addView.hints.bar',
  pie: 'database.addView.hints.pie',
};

/** Layouts that need a property before they can lay rows out (the add-view
 *  menu annotates these; adding one renders an in-body setup card to fix it). */
export const VIEW_TYPE_NEEDS_KEY: Partial<Record<DatabaseViewType, TKey>> = {
  calendar: 'database.addView.needs.date',
  timeline: 'database.addView.needs.date',
  map: 'database.addView.needs.location',
  graph: 'database.addView.needs.dependency',
  form: 'database.addView.needs.form',
  bar: 'database.addView.needs.group',
  pie: 'database.addView.needs.group',
};

/** The `+` next to the view tabs: add a new view of a chosen layout. Items are
 *  two lines — the layout name plus a hint (and, for layouts that need a
 *  property, what they need). The hint is decorative: `aria-label` pins each
 *  item's accessible name to exactly the layout name. */
export const AddViewMenu: React.FC<{onAdd: (type: DatabaseViewType) => void}> = ({onAdd}) => {
  const {t} = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button className={iconButtonVariants()} aria-label={translate('database.options.addView')}>
          <Plus className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-64 overflow-y-auto"
      >
        {VIEW_TYPES.map(({value, label, Icon}) => (
          <DropdownMenuItem key={value} aria-label={label} onClick={() => onAdd(value)} className="items-start">
            <Icon className="mr-2 mt-0.5 h-4 w-4 shrink-0" />
            <span className="flex min-w-0 flex-col">
              <span>{label}</span>
              {/* Let the requirement note wrap onto its own line rather than share
                  the hint's truncated line — clipping it away was hiding the most
                  useful part ("Needs a … property"). */}
              <span className="text-xs text-muted-foreground">
                {t(VIEW_TYPE_HINT_KEY[value])}
                {VIEW_TYPE_NEEDS_KEY[value] && <span className="text-muted-foreground"> · {t(VIEW_TYPE_NEEDS_KEY[value])}</span>}
              </span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/**
 * A property picker for a grouping dimension: the shared "Group by" /
 * "Sub-group by" / timeline "Group by" control. Offers the parent-item sentinel
 * plus every property; an empty choice clears the grouping.
 */
const GroupByPicker: React.FC<{
  label: string;
  value: string | undefined;
  properties: DatabaseProperty[];
  onChange: (id: string | undefined) => void;
  /** Optional "+ New select property" sentinel: creates the property and groups by it in one step. */
  onCreate?: {label: string; run: () => void};
}> = ({label, value, properties, onChange, onCreate}) => (
  <label className="block">
    <span className={sectionLabel}>{label}</span>
    <Select
      inputSize="sm"
      value={value ?? ''}
      onChange={(e) => {
        if (onCreate && e.target.value === NEW_PROPERTY_VALUE) onCreate.run();
        else onChange(e.target.value || undefined);
      }}
      className="mt-1 w-full"
    >
      <option value="">—</option>
      <option value={PARENT_GROUP_ID}>{translate('database.options.subItems')}</option>
      {properties.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
      {onCreate && <option value={NEW_PROPERTY_VALUE}>{onCreate.label}</option>}
    </Select>
  </label>
);

/** The view layouts whose rows can be grouped (the ViewOptionsMenu "Group by"
 *  set — calendars group by day and graphs by edges, so they're excluded). */
export const GROUPABLE_VIEW_TYPES = new Set<DatabaseViewType>(['board', 'bar', 'pie', 'table', 'list', 'gallery', 'map', 'timeline']);
/** The view layouts with a configurable visible-property set. */
export const FIELDABLE_VIEW_TYPES = new Set<DatabaseViewType>(['table', 'list', 'gallery', 'board', 'calendar', 'timeline', 'map']);

/**
 * Toolbar "Group" control: the active view's grouping one popover away — a
 * peer of Filter/Sort rather than a setting buried in View options. Reuses
 * {@link GroupByPicker} (including its "+ New select property" sentinel, which
 * closes the popover once the property is created and wired). Boards get the
 * swimlane sub-group here too, mirroring the View options.
 */
export const GroupMenu: React.FC<{db: UseDatabase; view: DatabaseView; open?: boolean; onOpenChange?: (open: boolean) => void}> = ({
  db,
  view,
  open,
  onOpenChange,
}) => {
  const {t} = useTranslation();
  const [internalOpen, setInternalOpen] = useState(false);
  const menuOpen = open ?? internalOpen;
  const setMenuOpen = (next: boolean): void => {
    setInternalOpen(next);
    onOpenChange?.(next);
  };
  const triggerRef = useRef<HTMLButtonElement>(null);
  // In a narrow toolbar this button is folded into View options and can't take focus,
  // but the Group chip still opens the menu here.
  const returnFocus = (event: Event): void => {
    const trigger = triggerRef.current;
    if (!trigger || getComputedStyle(trigger).visibility !== 'hidden') return;
    event.preventDefault();
    trigger.closest('[data-database-toolbar]')?.querySelector<HTMLElement>('[data-view-options]')?.focus();
  };
  if (!GROUPABLE_VIEW_TYPES.has(view.type)) return null;
  const properties = db.database!.schema.properties;
  const createFor = (field: 'groupByPropertyId' | 'subGroupByPropertyId'): void => {
    void db.addPropertyForView(view.id, setupPropertyInput('select', properties, t), field).then((id) => {
      if (id) setMenuOpen(false);
    });
  };
  return (
    <Popover open={menuOpen} onOpenChange={setMenuOpen}>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <button ref={triggerRef} className={cn(iconButtonVariants(), view.groupByPropertyId && 'text-foreground')} aria-label={translate('database.toolbar.group')}>
                <Layers className="h-4 w-4" />
              </button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent>{t('database.toolbar.group')}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <PopoverContent align="end" className="w-72 space-y-2.5 p-3" onCloseAutoFocus={returnFocus}>
        <GroupByPicker
          label={translate('database.options.groupBy')}
          value={view.groupByPropertyId}
          properties={properties}
          onChange={(id) => void db.updateView(view.id, {groupByPropertyId: id})}
          onCreate={{label: t('database.setup.newProperty.select'), run: () => createFor('groupByPropertyId')}}
        />
        {view.type === 'board' && view.groupByPropertyId && (
          <GroupByPicker
            label={translate('database.options.subGroupBy')}
            value={view.subGroupByPropertyId}
            properties={properties.filter((p) => p.id !== view.groupByPropertyId)}
            onChange={(id) => void db.updateView(view.id, {subGroupByPropertyId: id})}
            onCreate={{label: t('database.setup.newProperty.select'), run: () => createFor('subGroupByPropertyId')}}
          />
        )}
      </PopoverContent>
    </Popover>
  );
};

/**
 * Which properties the current view shows — the checklist shared by the View
 * options panel and the toolbar {@link FieldsMenu}. An unset
 * `visiblePropertyIds` means "all".
 */
export const PropertyVisibilityList: React.FC<{db: UseDatabase; view: DatabaseView}> = ({db, view}) => {
  const properties = db.database!.schema.properties;
  const visible = explicitPropertyIds(view);
  const isVisible = (id: string): boolean => (visible ? visible.includes(id) : true);
  const toggleVisible = (id: string): void => {
    const shown = visible ?? properties.map((p) => p.id);
    const next = shown.includes(id) ? shown.filter((x) => x !== id) : [...shown, id];
    db.updateView(view.id, {visiblePropertyIds: encodeVisiblePropertyIds(next)});
  };
  return (
    <div className="max-h-40 space-y-0.5 overflow-y-auto">
      {properties.map((p) => (
        <label key={p.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-hover">
          <input type="checkbox" checked={isVisible(p.id)} onChange={() => toggleVisible(p.id)} className="h-3.5 w-3.5 accent-primary" />
          <span className="truncate">{p.name}</span>
        </label>
      ))}
    </div>
  );
};

/**
 * Toolbar "Fields" control: toggle the view's visible properties without a
 * trip into View options. Lit up once the view has an explicit property set.
 */
export const FieldsMenu: React.FC<{db: UseDatabase; view: DatabaseView}> = ({db, view}) => {
  const {t} = useTranslation();
  if (!FIELDABLE_VIEW_TYPES.has(view.type) || db.database!.schema.properties.length === 0) return null;
  const customized = explicitPropertyIds(view) !== undefined;
  return (
    <Popover>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <button className={cn(iconButtonVariants(), customized && 'text-foreground')} aria-label={translate('database.options.fields')}>
                <Eye className="h-4 w-4" />
              </button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent>{t('database.toolbar.fields')}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <PopoverContent align="end" className="w-64 space-y-1.5 p-3">
        <div className={sectionLabel}>{translate('database.options.properties')}</div>
        <PropertyVisibilityList db={db} view={view} />
      </PopoverContent>
    </Popover>
  );
};

/**
 * Active-grouping chip: the view's group-by property as a removable pill, so
 * the otherwise invisible grouping state reads at a glance and is one click to
 * drop. Mirrors {@link FilterChips}/{@link SortChips}; clearing it also drops
 * a board's sub-group (swimlanes make no sense without the primary group).
 */
export const GroupChips: React.FC<{db: UseDatabase; view: DatabaseView; onEdit: () => void}> = ({db, view, onEdit}) => {
  const {t} = useTranslation();
  const properties = db.database!.schema.properties;
  const id = view.groupByPropertyId;
  // Mirror GroupMenu's gate: switching a grouped board to a non-groupable
  // layout (calendar/graph) must not leave a stray, inert grouping chip.
  if (!id || !GROUPABLE_VIEW_TYPES.has(view.type)) return null;
  const name =
    id === PARENT_GROUP_ID ? translate('database.options.subItemsHint') : id === TITLE_PROPERTY_ID ? translate('database.options.name') : properties.find((p) => p.id === id)?.name ?? translate('database.board.property');
  return (
    <div className={cn('mb-2 flex flex-wrap items-center gap-1.5', UNDER_TOOLBAR.fold)}>
      <ChipContextMenu
        onEdit={onEdit}
        onRemove={() => void db.updateView(view.id, {groupByPropertyId: undefined, subGroupByPropertyId: undefined})}
      >
        <span className="flex items-center gap-1 rounded-full border border-border bg-muted/50 py-0.5 pl-2 pr-1 text-xs text-muted-foreground">
          <Layers className="h-3 w-3 shrink-0" />
          <span className="max-w-[12rem] truncate" title={name}>
            {name}
          </span>
          <button
            onClick={() => void db.updateView(view.id, {groupByPropertyId: undefined, subGroupByPropertyId: undefined})}
            aria-label={t('database.toolbar.removeGrouping')}
            className="rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      </ChipContextMenu>
    </div>
  );
};

/**
 * The active view's settings: rename, switch layout, configure layout-specific
 * options (board/chart grouping, chart aggregation, calendar date, visible
 * columns), duplicate, and delete.
 */
export const ViewOptionsMenu: React.FC<{
  db: UseDatabase;
  view: DatabaseView;
  /** A board's folded columns: a narrow toolbar has no room to fold them all. */
  folds?: Folds;
}> = ({db, view, folds}) => {
  const {t} = useTranslation();
  const [isOpen, setOpen] = useState(false);
  const properties = db.database!.schema.properties;
  /** One-click "+ New … property" sentinel action: create the typed property
   *  and point this view's `field` at it, atomically (see addPropertyForView).
   *  On success the popover closes to reveal the freshly-configured view (and
   *  sidesteps Escape being flaky right after the schema-save re-render). */
  const createFor = (kind: Parameters<typeof setupPropertyInput>[0], field: Parameters<UseDatabase['addPropertyForView']>[2], opts?: {range?: boolean}): void => {
    void db.addPropertyForView(view.id, setupPropertyInput(kind, properties, t, opts), field).then((id) => {
      if (id) setOpen(false);
    });
  };
  const groupable = properties; // any property can group
  const numericProps = properties.filter((p) => p.type === 'number' || p.type === 'formula' || p.type === 'expr');
  const dateProps = properties.filter((p) => p.type === 'date' || p.type === 'created_time' || p.type === 'last_edited_time');
  const aggregate: ChartAggregate = view.aggregate ?? {type: 'count'};

  const showGroup = GROUPABLE_VIEW_TYPES.has(view.type);
  // A second grouping dimension: board swimlanes (shown once the primary group is set).
  const showSubGroup = view.type === 'board';
  const showMap = view.type === 'map';
  const locationProps = properties.filter((p) => p.type === 'location');
  const addressProps = properties.filter((p) => p.type === 'text' || p.type === 'url');
  const showChart = view.type === 'bar' || view.type === 'pie';
  const showDate = view.type === 'calendar' || view.type === 'timeline';
  const showTimeline = view.type === 'timeline';
  const showDependency = view.type === 'timeline' || view.type === 'graph';
  const dependencyProps = properties.filter((p) => p.type === 'dependency');
  const showCover = view.type === 'gallery';
  const coverProps = properties.filter((p) => p.type === 'files' || p.type === 'url');
  const showCardColor =
    view.type === 'gallery' ||
    view.type === 'board' ||
    view.type === 'calendar' ||
    view.type === 'timeline' ||
    view.type === 'table' ||
    view.type === 'list';
  const colorProps = properties.filter((p) => p.type === 'select' || p.type === 'status');
  const showColumns = FIELDABLE_VIEW_TYPES.has(view.type);

  return (
    <Popover open={isOpen} onOpenChange={setOpen}>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <button className={cn(iconButtonVariants())} data-view-options aria-label={translate('database.options.viewOptions')}>
                <Settings2 className={cn('h-4 w-4', TOOLBAR.optionsIcon)} />
                <MoreHorizontal className={cn('h-4 w-4', TOOLBAR.moreIcon)} aria-hidden />
              </button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent>{translate('database.options.viewOptions')}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      {/* The panel can outgrow short windows (layout grid + grouping + colour
          rules + metrics) — scroll inside rather than cutting off the tail.
          Cap to the collision-measured available height (like the base
          PopoverContent, which this class would otherwise override away):
          a plain vh cap ignores the anchor offset, so the panel's tail could
          land below the viewport with no way to scroll it into reach. */}
      <PopoverContent
        align="end"
        className="max-h-[min(34rem,var(--radix-popover-content-available-height))] w-72 space-y-2.5 overflow-y-auto p-3"
      >
        <input
          defaultValue={view.name}
          onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== view.name && db.renameView(view.id, e.target.value)}
          className={cn(fieldClass, 'w-full font-medium')}
          aria-label={translate('database.options.viewName')}
        />

        <div>
          <div className={cn(sectionLabel, 'mb-1')}>{translate('database.options.layout')}</div>
          <div className="grid grid-cols-4 gap-1">
            {VIEW_TYPES.map(({value, label, Icon}) => (
              <button
                key={value}
                onClick={() => db.updateView(view.id, viewTypePatch(value, view, properties))}
                disabled={value === 'form' && !canDeleteDatabaseView(db.database!.schema.views, view.id)}
                title={label}
                className={cn(
                  'flex flex-col items-center gap-1 rounded border px-1 py-1.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:opacity-30',
                  view.type === value ? 'border-brand/50 bg-accent text-foreground' : 'border-border text-muted-foreground hover:bg-hover',
                )}
              >
                <Icon className="h-4 w-4" />
                {value === 'bar' ? translate('database.options.shortBar') : value === 'pie' ? translate('database.options.shortPie') : label}
              </button>
            ))}
          </div>
        </div>

        {showGroup && (
          <GroupByPicker
            label={translate('database.options.groupBy')}
            value={view.groupByPropertyId}
            properties={groupable}
            onChange={(id) => db.updateView(view.id, {groupByPropertyId: id})}
            onCreate={{label: t('database.setup.newProperty.select'), run: () => createFor('select', 'groupByPropertyId')}}
          />
        )}

        {showSubGroup && view.groupByPropertyId && (
          // The board's second dimension (horizontal swimlanes). Offered only once
          // the primary group exists, and never the same property as the primary.
          <GroupByPicker
            label={translate('database.options.subGroupBy')}
            value={view.subGroupByPropertyId}
            properties={groupable.filter((p) => p.id !== view.groupByPropertyId)}
            onChange={(id) => db.updateView(view.id, {subGroupByPropertyId: id})}
            onCreate={{label: t('database.setup.newProperty.select'), run: () => createFor('select', 'subGroupByPropertyId')}}
          />
        )}

        {showGroup && view.groupByPropertyId && (
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={foldsEmptyGroups(view)}
              onChange={(e) => db.updateView(view.id, {collapseEmptyGroups: e.target.checked})}
              className="h-3.5 w-3.5 accent-primary"
            />
            {translate('database.options.collapseEmptyGroups')}
          </label>
        )}
        {folds && <FoldAllColumns db={db} view={view} folds={folds} className={cn(menuItemClass, 'w-full text-muted-foreground')} />}

        {view.type === 'table' && (
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={view.wrapCells ?? false}
              onChange={(e) => db.updateView(view.id, {wrapCells: e.target.checked || undefined})}
              className="h-3.5 w-3.5 accent-primary"
            />
            {t('database.toolbar.wrapCells')}
          </label>
        )}

        {showMap && (
          <label className="block">
            <span className={sectionLabel}>{translate('database.options.locationProperty')}</span>
            <Select inputSize="sm"
              value={view.geoPropertyId ?? ''}
              onChange={(e) => {
                if (e.target.value === NEW_PROPERTY_VALUE) createFor('location', 'geoPropertyId');
                else db.updateView(view.id, {geoPropertyId: e.target.value || undefined});
              }}
              className="mt-1 w-full"
            >
              <option value="">—</option>
              {locationProps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value={NEW_PROPERTY_VALUE}>{t('database.setup.newProperty.location')}</option>
            </Select>
          </label>
        )}

        {showMap && (
          <label className="block">
            <span className={sectionLabel}>{translate('database.options.geocodeAddress')}</span>
            <Select inputSize="sm"
              value={view.addressPropertyId ?? ''}
              onChange={(e) => db.updateView(view.id, {addressPropertyId: e.target.value || undefined})}
              className="mt-1 w-full"
            >
              <option value="">{translate('database.options.none')}</option>
              {addressProps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            <span className="mt-1 block text-xs text-muted-foreground">
              {translate('database.options.letsYouLookUpCoordinates')}
            </span>
          </label>
        )}

        {showMap && (
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={view.mapClustered !== false}
              onChange={(e) => db.updateView(view.id, {mapClustered: e.target.checked})}
              className="h-3.5 w-3.5 accent-primary"
            />
            {translate('database.options.clusterMarkers')}
          </label>
        )}

        {showChart && (
          <div className="flex gap-1">
            <label className="flex-1">
              <span className={sectionLabel}>{translate('database.options.measure')}</span>
              <Select inputSize="sm"
                value={aggregate.type}
                onChange={(e) => db.updateView(view.id, {aggregate: {...aggregate, type: e.target.value as ChartAggregate['type']}})}
                className="mt-1 w-full"
              >
                {(['count', 'sum', 'avg', 'min', 'max'] as const).map((t) => (
                  <option key={t} value={t}>
                    {translate(t === 'avg' ? 'database.board.average' : `database.board.${t}`)}
                  </option>
                ))}
              </Select>
            </label>
            {aggregate.type !== 'count' && (
              <label className="flex-1">
                <span className={sectionLabel}>{translate('database.options.of')}</span>
                <Select inputSize="sm"
                  value={aggregate.propertyId ?? ''}
                  onChange={(e) => db.updateView(view.id, {aggregate: {...aggregate, propertyId: e.target.value || undefined}})}
                  className="mt-1 w-full"
                >
                  <option value="">—</option>
                  {numericProps.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </label>
            )}
          </div>
        )}

        {showChart && (
          <label className="block">
            <span className={sectionLabel}>{translate('database.options.breakDownBy')}</span>
            <Select inputSize="sm"
              value={view.breakdownPropertyId ?? ''}
              onChange={(e) => db.updateView(view.id, {breakdownPropertyId: e.target.value || undefined})}
              className="mt-1 w-full"
            >
              <option value="">{translate('database.options.none')}</option>
              {view.groupByPropertyId !== PARENT_GROUP_ID && <option value={PARENT_GROUP_ID}>{translate('database.options.subItems')}</option>}
              {groupable
                .filter((p) => p.id !== view.groupByPropertyId)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </Select>
          </label>
        )}

        {view.type === 'bar' && view.breakdownPropertyId && (
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={!!view.chartStacked100}
              onChange={(e) => db.updateView(view.id, {chartStacked100: e.target.checked})}
              className="h-3.5 w-3.5 accent-primary"
            />
            {translate('database.options.stacked')}
          </label>
        )}

        {showDate && (
          <label className="block">
            <span className={sectionLabel}>{showTimeline ? translate('database.options.startDate') : translate('database.options.dateProperty')}</span>
            <Select inputSize="sm"
              value={view.datePropertyId ?? ''}
              onChange={(e) => {
                // A timeline's created date is a start→end range (bars get width
                // and edge-resize out of the box); a calendar's is a plain day.
                if (e.target.value === NEW_PROPERTY_VALUE) createFor('date', 'datePropertyId', {range: showTimeline});
                else db.updateView(view.id, {datePropertyId: e.target.value || undefined});
              }}
              className="mt-1 w-full"
            >
              <option value="">—</option>
              {dateProps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value={NEW_PROPERTY_VALUE}>{t('database.setup.newProperty.date')}</option>
            </Select>
          </label>
        )}

        {showTimeline && (
          <label className="block">
            <span className={sectionLabel}>{translate('database.options.endDateHint')}</span>
            <Select inputSize="sm"
              value={view.endDatePropertyId ?? ''}
              onChange={(e) => {
                if (e.target.value === NEW_PROPERTY_VALUE) createFor('endDate', 'endDatePropertyId');
                else db.updateView(view.id, {endDatePropertyId: e.target.value || undefined});
              }}
              className="mt-1 w-full"
            >
              <option value="">{translate('database.options.sameAsStart')}</option>
              {dateProps
                .filter((p) => p.id !== view.datePropertyId)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              <option value={NEW_PROPERTY_VALUE}>{t('database.setup.newProperty.date')}</option>
            </Select>
          </label>
        )}

        {showDependency && (
          <label className="block">
            <span className={sectionLabel}>{translate('database.options.dependencies')}</span>
            <Select inputSize="sm"
              value={view.dependencyPropertyId ?? ''}
              onChange={(e) => {
                if (e.target.value === NEW_PROPERTY_VALUE) createFor('dependency', 'dependencyPropertyId');
                else db.updateView(view.id, {dependencyPropertyId: e.target.value || undefined});
              }}
              className="mt-1 w-full"
            >
              <option value="">—</option>
              {dependencyProps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value={NEW_PROPERTY_VALUE}>{t('database.setup.newProperty.dependency')}</option>
            </Select>
          </label>
        )}

        {showCover && (
          <label className="block">
            <span className={sectionLabel}>{translate('database.options.cardCover')}</span>
            <Select inputSize="sm"
              value={view.coverPropertyId ?? ''}
              onChange={(e) => db.updateView(view.id, {coverPropertyId: e.target.value || undefined})}
              className="mt-1 w-full"
            >
              <option value="">{translate('database.options.none')}</option>
              {coverProps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </label>
        )}

        {showCover && (
          <label className="block">
            <span className={sectionLabel}>{translate('database.options.cardSize')}</span>
            <Select inputSize="sm"
              value={view.cardSize ?? 'medium'}
              onChange={(e) => db.updateView(view.id, {cardSize: e.target.value as 'small' | 'medium' | 'large'})}
              className="mt-1 w-full"
              aria-label={translate('database.options.cardSize')}
            >
              <option value="small">{translate('database.options.small')}</option>
              <option value="medium">{translate('database.options.medium')}</option>
              <option value="large">{translate('database.options.large')}</option>
            </Select>
          </label>
        )}

        {showCardColor && colorProps.length > 0 && (
          <label className="block">
            <span className={sectionLabel}>{translate('database.options.colorBy')}</span>
            <Select inputSize="sm"
              value={view.cardColorPropertyId ?? ''}
              onChange={(e) => db.updateView(view.id, {cardColorPropertyId: e.target.value || undefined})}
              className="mt-1 w-full"
            >
              <option value="">{translate('database.options.none')}</option>
              {colorProps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </label>
        )}

        {showCardColor && <ColorRulesEditor db={db} view={view} />}

        {showColumns && properties.length > 0 && (
          <div>
            <div className={cn(sectionLabel, 'mb-1')}>{translate('database.options.properties')}</div>
            <PropertyVisibilityList db={db} view={view} />
          </div>
        )}

        {view.type !== 'form' && (
          <div className="space-y-1.5 border-t border-border pt-2">
            <button onClick={() => addFirstMetric(db, view)} className={cn(menuItemClass, 'text-muted-foreground w-full justify-center')}>
              <Sigma className="h-3.5 w-3.5" /> {translate('database.options.addMetricCard')}
            </button>
            {((view.sorts?.length ?? 0) > 0 || (view.filters?.length ?? 0) > 0 || (view.filterRoot?.filters.length ?? 0) > 0) && (
              <button
                onClick={() => void db.updateView(view.id, {filterRoot: undefined, filters: [], sorts: []})}
                className={cn(menuItemClass, 'text-muted-foreground w-full justify-center')}
              >
                <ListFilter className="h-3.5 w-3.5" /> {translate('database.options.clearFiltersSorts')}
              </button>
            )}
          </div>
        )}

        <div className="flex items-center gap-1 border-t border-border pt-2">
          <button onClick={() => void db.duplicateView(view.id)} className={cn(menuItemClass, 'text-muted-foreground flex-1 justify-center')}>
            {translate('database.options.duplicate')}
          </button>
          <button
            onClick={() => void db.deleteView(view.id)}
            disabled={!canDeleteDatabaseView(db.database!.schema.views, view.id)}
            className={cn(menuItemClass, 'text-muted-foreground flex-1 justify-center text-destructive hover:text-destructive disabled:opacity-30')}
          >
            <Trash2 className="h-3.5 w-3.5" /> {translate('common.delete')}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
};

/** Build the patch for switching a view's layout, defaulting layout-specific config. */
export function viewTypePatch(type: DatabaseViewType, view: DatabaseView, properties: DatabaseProperty[]): Partial<DatabaseView> {
  const patch: Partial<DatabaseView> = {type};
  if (type === 'form' && view.formConfig === undefined) {
    patch.visiblePropertyIds = [
      TITLE_PROPERTY_ID,
      ...properties
        .filter((property) =>
          property.id !== TITLE_PROPERTY_ID
          && !property.id.startsWith('sys_')
          && isFormWritablePropertyType(property.type))
        .map((property) => property.id),
    ];
    patch.formFields = {};
    patch.formConfig = {acceptingResponses: true};
  }
  if ((type === 'board' || type === 'bar' || type === 'pie') && !view.groupByPropertyId) {
    // Mirror defaultView: only a categorical property (select/status/relation)
    // makes a sensible default grouping; otherwise stay ungrouped (one "All"
    // group) rather than splintering by an arbitrary text/number column.
    const categorical = properties.find((p) => p.type === 'select' || p.type === 'status' || p.type === 'relation');
    if (categorical) patch.groupByPropertyId = categorical.id;
  }
  if ((type === 'calendar' || type === 'timeline') && !view.datePropertyId) {
    patch.datePropertyId = properties.find((p) => p.type === 'date' || p.type === 'created_time' || p.type === 'last_edited_time')?.id;
  }
  if (type === 'timeline') {
    const dates = properties.filter((p) => p.type === 'date');
    if (!view.endDatePropertyId && dates.length >= 2 && !dates[0].dateRange) patch.endDatePropertyId = dates[1].id;
    if (!view.dependencyPropertyId) patch.dependencyPropertyId = properties.find((p) => p.type === 'dependency')?.id;
  }
  if (type === 'graph' && !view.dependencyPropertyId) {
    patch.dependencyPropertyId = properties.find((p) => p.type === 'dependency')?.id;
  }
  if (type === 'map') {
    if (!view.geoPropertyId) patch.geoPropertyId = properties.find((p) => p.type === 'location')?.id;
    if (view.mapClustered === undefined) patch.mapClustered = true;
  }
  return patch;
}
