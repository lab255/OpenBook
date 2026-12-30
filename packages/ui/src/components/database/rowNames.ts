import {useMemo, useSyncExternalStore} from 'react';
import type {DataClient, RowInput} from '@book.dev/sdk';
import {dismissToast, isToastOpen, showToast} from '@/components/ui/toast';
import {useData} from '@/data';
import {t} from '@/i18n';
import {registerPageSaver, setPageSaveStatus, type PageSaveLifecycle} from '@/lib/pageSaveStatus';
import {lastPerson, watchPerson} from '@/lib/person';

/** A name that was typed and that the library doesn't have. */
export interface UnsavedName {
  key: string;
  name: string;
  /** Somebody asked to try again, and it is being tried. */
  trying: boolean;
}

export interface UnsavedNewRow extends UnsavedName {
  /** The group it was typed in. */
  group: string;
}

interface Entry {
  key: string;
  name: string;
  /** Who typed it. Nobody else sees it, and it is never saved in their name. */
  who: string | null;
  /** A new row, or else a new name for `rowId`, which the library called `saved`. */
  row?: {group: string; input: RowInput; answer: (rowId: string | undefined) => void};
  rowId?: string;
  saved?: string | null;
  /** Waits for its turn. */
  queued: boolean;
  /** Couldn't be saved so far. From then on it shows. */
  failed: boolean;
  asked: boolean;
  /** The library said no, or somebody else has named the row since. Only a person tries again. */
  refused: boolean;
  overtaken: boolean;
  told: boolean;
  sending?: Promise<string | undefined>;
}

interface Unsaved {
  rows: UnsavedNewRow[];
  renames: Map<string, UnsavedName>;
  /** All of the above. "Try again" is for all of them. */
  count: number;
  /** How many belong to somebody who isn't here now. */
  others: number;
}

const NOTHING: Unsaved = {rows: [], renames: new Map(), count: 0, others: 0};
/** A library can come back without the browser noticing, so it is looked for, ever less often. */
const RETRY_MS = 5_000;
const RETRY_MAX_MS = 60_000;
/** "Trying" stays up this long, or nobody would see that anything happened. */
const TRYING_MS = 400;

/** An answer that stays the same however often it is asked for. */
const isFinal = (error: unknown): boolean => /request failed \(4(?!01|08|29)\d\d\b/.test(String(error));
/** The row isn't there any more. */
export const isGone = (error: unknown): boolean => /request failed \(404\b/.test(String(error));
const label = (name: string): string => name.trim() || t('common.untitled');

/** Said once: there is nothing left to try. */
export const tellRowGone = (name: string): void => { showToast({message: t('unsaved.row', {name: label(name)})}); };

/**
 * The names typed in one database, until the library has each of them: for new rows from the
 * start, for other rows once they couldn't be saved. They belong to the window, not to the
 * field or the table, which can both be gone by the time the answer comes. They are sent one
 * after the other, in the order they were typed. One that fails stays here, for a table to
 * show. It is part of what leaving the window saves, and is tried again when somebody asks,
 * when the connection returns, and now and then in between.
 */
class RowNames implements PageSaveLifecycle {
  private entries: Entry[] = [];
  private running: Promise<void> | undefined;
  private stop: (() => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private tries = 0;
  private toast: number | undefined;
  private said: string | undefined;
  private readonly listeners = new Set<() => void>();
  /** What is on show: `''` for a table with its new rows, or a row's own name. */
  private readonly shown = new Map<string, number>();
  private readonly savedLate = new Set<(rowId: string, name: string | null | undefined) => void>();
  private readonly protect = (event: BeforeUnloadEvent): void => { event.preventDefault(); event.returnValue = ''; };
  /** What wasn't saved, for whoever is here. */
  unsaved = NOTHING;

  constructor(private readonly client: DataClient, private readonly databaseId: string) {}

  /** The new row's id, or nothing if it couldn't be added. Never rejects. */
  add(group: string, input: RowInput & {name: string}): Promise<string | undefined> {
    const added = new Promise<string | undefined>((answer) => {
      this.put({name: input.name, row: {group, input, answer}, queued: true, failed: false});
    });
    this.changed();
    void this.run();
    return added;
  }

  /** A new name for a row, that couldn't be saved. `saved` is what the library has. */
  keep(rowId: string, name: string | null, saved: string | null): void {
    void this.drop(rowId);
    if ((name ?? '') !== (saved ?? '')) this.put({name: name ?? '', rowId, saved, queued: false, failed: true});
    this.changed();
    this.tell();
    this.lookAgain();
  }

  /** The row gets another name now. Wait for the answer, if there is one to wait for. */
  drop(rowId: string): Promise<unknown> | undefined {
    const entry = this.entries.find((e) => e.rowId === rowId && this.mine(e));
    if (entry) this.discard(entry.key);
    return entry?.sending;
  }

  /** An earlier name arrived after all. */
  nowSaved(rowId: string, saved: string | null): void {
    for (const entry of this.entries) if (entry.rowId === rowId) entry.saved = saved;
  }

  /** Try all of them again. The answer is the row that `key` stands for, if it has one now. */
  async retry(key?: string): Promise<string | undefined> {
    const entries = this.entries.filter((e) => this.mine(e));
    const pressed = entries.find((e) => e.key === key);
    // Whoever asks again also hears that it failed again.
    for (const entry of entries) Object.assign(entry, {queued: true, asked: true, refused: false, overtaken: false, told: false});
    this.changed();
    const answer = this.run().then(() => pressed && !this.entries.includes(pressed) ? pressed.rowId : undefined);
    void Promise.all([answer, new Promise((done) => { setTimeout(done, TRYING_MS); })]).then(() => {
      for (const entry of entries) entry.asked = false;
      this.changed();
    });
    return answer;
  }

  discard(key: string): void {
    this.entries = this.entries.filter((e) => e.key !== key);
    this.changed();
  }

  /** The names of whoever isn't here. */
  discardOthers(): void {
    this.entries = this.entries.filter((e) => this.mine(e));
    this.changed();
  }

  flush(): Promise<void> {
    for (const entry of this.entries) if (this.mine(entry)) entry.queued = true;
    // Those keep the window from closing, and the table that says so can be anywhere.
    if (this.unsaved.others) this.say(t('unsaved.otherAccount'));
    return this.run();
  }

  resume(): void {}

  leave(): void {
    // There is no time to look what a row is called now.
    for (const entry of [...this.entries]) if (this.mine(entry) && !entry.overtaken) void this.send(entry, true);
  }

  hasUnsavedEdits(): boolean {
    return this.entries.length > 0;
  }

  /** `place` shows what it hears of: a row's name, or a table's new rows (`''`). */
  readonly subscribe = (place: string, listener: () => void): (() => void) => {
    this.listeners.add(listener);
    this.shown.set(place, (this.shown.get(place) ?? 0) + 1);
    return () => {
      this.listeners.delete(listener);
      const left = this.shown.get(place)! - 1;
      if (left) this.shown.set(place, left);
      else this.shown.delete(place);
    };
  };

  /** Hears of what the library has after all. The name is that of a row it had before. */
  onSavedLate(listener: (rowId: string, name: string | null | undefined) => void): () => void {
    this.savedLate.add(listener);
    return () => { this.savedLate.delete(listener); };
  }

  private put(entry: Pick<Entry, 'name' | 'row' | 'rowId' | 'saved' | 'queued' | 'failed'>): void {
    this.entries.push({key: crypto.randomUUID(), who: lastPerson(), asked: false, refused: false, overtaken: false, told: false, ...entry});
  }

  private mine(entry: Entry): boolean {
    return entry.who === null || entry.who === lastPerson();
  }

  /** Whether it is tried again without anybody asking. */
  private alone(entry: Entry): boolean {
    return entry.failed && !entry.refused && !entry.overtaken && this.mine(entry);
  }

  private wake(): void {
    for (const entry of this.entries) if (this.alone(entry)) entry.queued = true;
  }

  private lookAgain(): void {
    if (this.timer !== undefined || !this.entries.some((e) => this.alone(e))) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.tries += 1;
      this.wake();
      void this.run();
    }, Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** this.tries));
  }

  private run(): Promise<void> {
    return this.running ??= (async () => {
      await undefined;
      let woken = false;
      for (let next; (next = this.entries.find((e) => e.queued));) {
        if (!this.mine(next)) Object.assign(next, {queued: false, failed: true});
        else if (await this.send(next) && !woken) {
          // The library is there, so the others can go too.
          woken = true;
          this.tries = 0;
          this.wake();
        }
      }
      this.running = undefined;
      this.changed();
      this.tell();
      this.lookAgain();
    })();
  }

  private send(entry: Entry, leaving = false): Promise<string | undefined> {
    return entry.sending ??= (async () => {
      entry.queued = false;
      this.changed();
      try {
        const rowId = entry.row ? await this.create(entry, entry.row) : await this.rename(entry, leaving);
        if (!rowId) return undefined;
        const here = this.entries.includes(entry);
        // The rows get the name before it stops showing from here, so the old one never flashes.
        if (here && entry.failed) this.savedLate.forEach((listener) => listener(rowId, entry.row ? undefined : entry.name || null));
        this.entries = this.entries.filter((e) => e !== entry);
        entry.row?.answer(rowId);
        return rowId;
      } catch (error) {
        entry.failed = true;
        entry.refused = isFinal(error);
        entry.row?.answer(undefined);
        if (entry.rowId && isGone(error)) this.gone(entry);
        return undefined;
      }
    })().finally(() => {
      entry.sending = undefined;
      this.changed();
    });
  }

  private async create(entry: Entry, row: NonNullable<Entry['row']>): Promise<string> {
    // The key makes it one row, even if only the answer to the first try got lost.
    const {id} = await this.client.createRow(this.databaseId, row.input, {idempotencyKey: entry.key});
    return entry.rowId = id;
  }

  private async rename(entry: Entry, leaving: boolean): Promise<string | undefined> {
    const rowId = entry.rowId!;
    if (!entry.asked && !leaving) {
      // Time has passed. What somebody else has called the row since only goes if a person says so.
      const page = await this.client.getPage(rowId);
      if (!page) return this.gone(entry);
      if ((page.name ?? '') !== (entry.saved ?? '') && (page.name ?? '') !== entry.name) {
        entry.overtaken = true;
        return undefined;
      }
    }
    await this.client.updateRow(this.databaseId, rowId, {name: entry.name || null});
    return rowId;
  }

  private gone(entry: Entry): undefined {
    if (this.entries.includes(entry)) tellRowGone(entry.name);
    this.entries = this.entries.filter((e) => e !== entry);
  }

  /** Say what wasn't saved where nothing shows it. */
  private tell(): void {
    const hidden = this.entries.filter((e) => e.failed && this.mine(e) && !this.shown.has(e.row ? '' : e.rowId!));
    if (hidden.every((e) => e.told)) return;
    for (const entry of hidden) entry.told = true;
    this.say(hidden.length === 1 ? t('unsaved.row', {name: label(hidden[0].name)}) : t('unsaved.rows', {count: hidden.length}), () => void this.retry());
  }

  private say(message: string, onAction?: () => void): void {
    if (this.toast !== undefined && isToastOpen(this.toast)) {
      if (this.said === message) return;
      dismissToast(this.toast);
    }
    this.said = message;
    this.toast = showToast({message, ...(onAction && {actionLabel: t('unsaved.tryAgain'), onAction})});
  }

  /** While there is something to save, leaving waits for it. */
  private watch(): () => void {
    const unregister = registerPageSaver(`new-rows:${this.databaseId}`, this);
    const online = () => {
      this.tries = 0;
      this.wake();
      void this.run();
    };
    const unwatch = watchPerson(() => {
      // What was refused can be allowed for who is here now.
      for (const entry of this.entries) entry.refused = false;
      this.changed();
      online();
    });
    window.addEventListener('online', online);
    return () => {
      unregister();
      unwatch();
      window.removeEventListener('online', online);
      window.removeEventListener('beforeunload', this.protect);
      clearTimeout(this.timer);
      this.timer = undefined;
      this.tries = 0;
    };
  }

  private changed(): void {
    if (this.entries.length) this.stop ??= this.watch();
    else {
      this.stop?.();
      this.stop = undefined;
      if (this.toast !== undefined && isToastOpen(this.toast)) dismissToast(this.toast);
    }
    const failed = this.entries.some((e) => e.failed);
    const mine = this.entries.filter((e) => e.failed && this.mine(e));
    const others = this.entries.filter((e) => !this.mine(e)).length;
    setPageSaveStatus(`new-rows:${this.databaseId}`, !this.entries.length ? null : mine.length ? 'save failed' : others ? 'not yours' : 'saving');
    if (failed) window.addEventListener('beforeunload', this.protect);
    else window.removeEventListener('beforeunload', this.protect);
    const shown = ({key, name, asked}: Entry): UnsavedName => ({key, name, trying: asked});
    this.unsaved = !mine.length && !others ? NOTHING : {
      rows: mine.flatMap((e) => e.row ? [{...shown(e), group: e.row.group}] : []),
      renames: new Map(mine.flatMap((e) => e.row ? [] : [[e.rowId!, shown(e)] as const])),
      count: mine.length,
      others,
    };
    this.listeners.forEach((listener) => listener());
  }
}

const queues = new WeakMap<DataClient, Map<string, RowNames>>();

export function rowNames(client: DataClient, databaseId: string): RowNames {
  const known = queues.get(client) ?? new Map<string, RowNames>();
  queues.set(client, known);
  const names = known.get(databaseId) ?? new RowNames(client, databaseId);
  known.set(databaseId, names);
  return names;
}

function useRowNames<T>(databaseId: string, place: string, pick: (unsaved: Unsaved) => T): T {
  const client = useData();
  const names = useMemo(() => rowNames(client, databaseId), [client, databaseId]);
  const subscribe = useMemo(() => (listener: () => void) => names.subscribe(place, listener), [names, place]);
  const now = () => pick(names.unsaved);
  return useSyncExternalStore(subscribe, now, now);
}

const all = (unsaved: Unsaved): Unsaved => unsaved;

/** The names that weren't saved, for a table, which shows them all. */
export const useUnsavedNames = (databaseId: string): Unsaved => useRowNames(databaseId, '', all);

/** The name a row was given that wasn't saved, for its Name cell. */
export const useUnsavedRename = (databaseId: string, rowId: string): UnsavedName | undefined =>
  useRowNames(databaseId, rowId, (unsaved) => unsaved.renames.get(rowId));
