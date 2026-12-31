import {useMemo, useSyncExternalStore} from 'react';
import {isPageTrashedError, type DatabaseRow, type DataClient, type RowInput} from '@book.dev/sdk';
import {dismissToast, isToastOpen, showToast} from '@/components/ui/toast';
import {useData} from '@/data';
import {t} from '@/i18n';
import {registerPageSaver, setPageSaveStatus, type PageSaveLifecycle} from '@/lib/pageSaveStatus';
import {lastPerson, watchPerson} from '@/lib/person';
import {sayRefused} from '@/lib/sayRefused';
import {isRefused} from '@/components/settings/adminGate';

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
  /** Hears why the library doesn't take it, and may show that in its own way. */
  refuse?: (error: unknown, saved: string | null, name: string | null) => boolean;
  /** What was sent for the same row before, which must not land after this one. */
  after?: Promise<unknown>;
  /** The row has been given another name here since. */
  replaced: boolean;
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
  /** The request itself. Before it, there can be something to wait for or to look up. */
  writing?: Promise<string>;
}

interface Unsaved {
  rows: UnsavedNewRow[];
  renames: Map<string, UnsavedName>;
  /** All of the above. "Try again" is for all of them. */
  count: number;
  /** Whether each of them is a name that was typed. */
  named: boolean;
  trying: boolean;
  /** How many belong to somebody who isn't here now. */
  others: number;
}

const NOTHING: Unsaved = {rows: [], renames: new Map(), count: 0, named: true, trying: false, others: 0};
/** A library can come back without the browser noticing, so it is looked for, ever less often. */
const RETRY_MS = 5_000;
const RETRY_MAX_MS = 60_000;
/** "Trying" stays up this long, or nobody would see that anything happened. */
const TRYING_MS = 400;

/** An answer that stays the same however often it is asked for. */
const isFinal = (error: unknown): boolean => isPageTrashedError(error) || /request failed \(4(?!01|08|29)\d\d\b/.test(String(error));
/** The row isn't there any more. */
const isGone = (error: unknown): boolean => /request failed \(404\b/.test(String(error));
const label = (name: string): string => name.trim() || t('common.untitled');

/** Said once: there is nothing left to try. */
const tellRowGone = (name: string): void => { showToast({message: t('unsaved.row', {name: label(name)})}); };

/**
 * The names typed in one database, for new rows and for others, until the library has each of
 * them. They belong to the window and to who typed them, not to the field or the table, which
 * can both be gone by the time the answer comes. New rows are sent one after the other, in the
 * order they were typed, and so are the names for one row. One that fails stays here, for a
 * table to show. It is part of what leaving the window saves, and is tried again when somebody
 * asks, when the connection returns, and now and then in between.
 */
class RowNames implements PageSaveLifecycle {
  private entries: Entry[] = [];
  /** The last thing sent for a row, until it is answered. */
  private readonly turns = new Map<string, Promise<unknown>>();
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

  /** The new row's id, or nothing if it couldn't be added. Never rejects. The row can have no name yet. */
  add(group: string, input: RowInput & {name: string | null}): Promise<string | undefined> {
    const added = new Promise<string | undefined>((answer) => {
      this.put({name: input.name ?? '', row: {group, input, answer}, queued: true, failed: false});
    });
    this.changed();
    void this.run();
    return added;
  }

  /**
   * Give a row another name. `shown` is the one it had on screen. Never rejects. The answer is
   * the name the library still has if this one couldn't be saved.
   */
  async rename(rowId: string, name: string | null, shown: string | null, refuse: Entry['refuse']): Promise<'saved' | 'replaced' | {saved: string | null}> {
    const before = this.entries.find((e) => this.isRename(e, rowId) && this.mine(e));
    if (before) {
      before.replaced = true;
      this.entries = this.entries.filter((e) => e !== before);
    }
    const entry = this.put({
      name: name ?? '', rowId, saved: before ? before.saved : shown, refuse, queued: false, failed: false,
    });
    this.changed();
    const sent = await this.send(entry);
    this.tell();
    this.lookAgain();
    return entry.replaced ? 'replaced' : sent ? 'saved' : {saved: entry.saved ?? null};
  }

  /** Rows read from now on can still have the old name of a row that is just being given another.
   *  Gives them the new one, unless that fails. */
  keepInRows(): (rows: DatabaseRow[]) => DatabaseRow[] {
    const going = () => this.entries.filter((e) => !e.row && !e.failed && this.mine(e));
    const before = going();
    return (rows) => {
      const names = new Map([...before.filter((e) => !e.failed && !e.replaced), ...going()].map((e) => [e.rowId!, e.name || null]));
      return names.size ? rows.map((row) => names.has(row.id) ? {...row, name: names.get(row.id)!} : row) : rows;
    };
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
    if (this.unsaved.others) this.say(t('unsaved.othersNames'));
    return this.run();
  }

  resume(): void {}

  leave(): void {
    for (const entry of [...this.entries]) {
      if (!this.mine(entry) || entry.overtaken) continue;
      // There is no time to wait for anything, or to look what a row is called now.
      if (!entry.sending) void this.send(entry, true);
      else if (!entry.writing) void this.write(entry).catch(() => undefined);
    }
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

  private put(typed: Pick<Entry, 'name' | 'row' | 'rowId' | 'saved' | 'refuse' | 'queued' | 'failed'>): Entry {
    const entry = {key: crypto.randomUUID(), who: lastPerson(), replaced: false, asked: false, refused: false, overtaken: false, told: false, ...typed};
    this.entries.push(entry);
    return entry;
  }

  private isRename(entry: Entry, rowId: string): boolean {
    return !entry.row && entry.rowId === rowId;
  }

  /** Whether it is still to be sent. Asked again after every wait: meanwhile somebody can have
   *  discarded it, named the row anew or signed in with another account. */
  private isDue(entry: Entry): boolean {
    if (!this.entries.includes(entry)) return false;
    if (!this.mine(entry)) entry.failed = true;
    return this.mine(entry);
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
    if (entry.sending) return entry.sending;
    const place = entry.row ? undefined : entry.rowId!;
    if (place) entry.after = this.turns.get(place);
    const sending = (async () => {
      entry.queued = false;
      this.changed();
      try {
        if (!leaving && !await this.isReady(entry)) return undefined;
        const rowId = await this.write(entry);
        this.arrived(entry, rowId);
        return rowId;
      } catch (error) {
        entry.failed = true;
        entry.refused = isFinal(error);
        entry.row?.answer(undefined);
        if (!entry.row) this.renameFailed(entry, error);
        else if (entry.refused && !entry.name) {
          // Nothing was typed that could be lost.
          this.entries = this.entries.filter((e) => e !== entry);
          sayRefused(isRefused(error) ? t('rights.refused') : t('unsaved.row', {name: label('')}));
        }
        return undefined;
      }
    })().finally(() => {
      entry.sending = entry.after = undefined;
      if (place && this.turns.get(place) === sending) this.turns.delete(place);
      this.changed();
    });
    if (place) this.turns.set(place, sending);
    return entry.sending = sending;
  }

  private write(entry: Entry): Promise<string> {
    return entry.writing ??= (async () => {
      if (entry.row) {
        // The key makes it one row, even if only the answer to the first try got lost.
        const {id} = await this.client.createRow(this.databaseId, entry.row.input, {idempotencyKey: entry.key});
        return entry.rowId = id;
      }
      await this.client.updateRow(this.databaseId, entry.rowId!, {name: entry.name || null});
      return entry.rowId!;
    })().finally(() => { entry.writing = undefined; });
  }

  private async isReady(entry: Entry): Promise<boolean> {
    if (entry.after) {
      await entry.after;
      entry.after = undefined;
      // Sent directly meanwhile, it can have landed first. So that one doesn't count.
      await entry.writing?.catch(() => undefined);
      if (!this.isDue(entry)) return false;
    }
    if (entry.row || !entry.failed || entry.asked) return true;
    // Time has passed. What somebody else has called the row since only goes if a person says so.
    const page = await this.client.getPage(entry.rowId!);
    if (!this.isDue(entry)) return false;
    if (!page) return this.gone(entry), false;
    const now = page.name ?? '';
    if (entry.asked || now === (entry.saved ?? '') || now === entry.name) return true;
    entry.overtaken = true;
    return false;
  }

  /** The library has it. */
  private arrived(entry: Entry, rowId: string): void {
    const name = entry.name || null;
    const others = this.entries.filter((e) => e !== entry && this.isRename(e, rowId));
    const waiting = others.some((e) => !e.failed);
    // Somebody else's unsaved name still has to find that the row was named since.
    for (const other of others) if (other.who === entry.who || !other.failed) other.saved = name;
    // The rows get the name before it stops showing from here, so the old one never flashes.
    // They have it already if it went at the first try, or if a newer one is on its way.
    if (!waiting && (entry.failed || !this.entries.includes(entry))) this.savedLate.forEach((listener) => listener(rowId, entry.row ? undefined : name));
    this.entries = this.entries.filter((e) => e !== entry);
    entry.row?.answer(rowId);
  }

  private renameFailed(entry: Entry, error: unknown): void {
    // What counts is the row's latest name, even if an older one is refused first.
    const latest = this.entries.find((e) => this.isRename(e, entry.rowId!) && e.who === entry.who);
    if (latest && this.mine(latest) && latest.refuse?.(error, latest.saved ?? null, latest.name || null)) this.entries = this.entries.filter((e) => e !== entry);
    else if (isGone(error)) this.gone(entry);
    // Back to the name it had: nothing is missing.
    else if (entry.name === (entry.saved ?? '')) this.entries = this.entries.filter((e) => e !== entry);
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
    this.say(hidden.length === 1 ? t('unsaved.row', {name: label(hidden[0].name)}) : t(hidden.every((e) => e.name) ? 'unsaved.rows' : 'unsaved.pages', {count: hidden.length}), () => void this.retry());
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
    // What waits for an earlier try isn't on its way yet either.
    const failed = this.entries.some((e) => e.failed || e.after);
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
      named: mine.every((e) => !e.row || !!e.name),
      trying: mine.some((e) => e.asked),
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
