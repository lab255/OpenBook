import {useMemo, useSyncExternalStore} from 'react';
import type {DataClient, RowInput} from '@book.dev/sdk';
import {showToast} from '@/components/ui/toast';
import {useData} from '@/data';
import {t} from '@/i18n';
import {registerPageSaver, setPageSaveStatus, type PageSaveLifecycle} from '@/lib/pageSaveStatus';
import {lastPerson, watchPerson} from '@/lib/person';

/** A name typed for a new row that the library doesn't have. */
export interface NewRowName {
  key: string;
  /** The group it was typed in. */
  group: string;
  name: string;
}

interface Entry extends NewRowName {
  input: RowInput;
  /** Who typed it. Nobody else sees it, and it is never saved in their name. */
  who: string | null;
  failed: boolean;
  sending?: Promise<string | undefined>;
  answer: (rowId: string | undefined) => void;
  told?: boolean;
}

/**
 * The names typed for new rows of one database, until the library has each of them. They
 * belong to the window, not to the field or the table, which can both be gone by the time
 * the answer comes. Rows are added one after the other, in the order they were typed. One
 * that fails stays here, for a table to show, and is part of what leaving the window saves.
 */
class NewRowNames implements PageSaveLifecycle {
  private entries: Entry[] = [];
  private running: Promise<void> | undefined;
  private unregister: (() => void) | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly protect = (event: BeforeUnloadEvent): void => { event.preventDefault(); event.returnValue = ''; };
  /** What wasn't saved, for whoever is here. */
  failed: NewRowName[] = [];

  constructor(private readonly client: DataClient, private readonly databaseId: string) {}

  /** The new row's id, or nothing if it couldn't be added. Never rejects. */
  add(group: string, input: RowInput & {name: string}): Promise<string | undefined> {
    const added = new Promise<string | undefined>((answer) => {
      this.entries.push({key: crypto.randomUUID(), group, name: input.name, input, who: lastPerson(), failed: false, answer});
    });
    this.changed();
    void this.run();
    return added;
  }

  retry(key: string): Promise<string | undefined> {
    const entry = this.entries.find((e) => e.key === key);
    if (!entry || !this.mine(entry)) return Promise.resolve(undefined);
    // Whoever asks again also hears that it failed again.
    entry.told = false;
    return this.send(entry);
  }

  discard(key: string): void {
    this.entries = this.entries.filter((e) => e.key !== key);
    this.changed();
  }

  flush(): Promise<void> {
    for (const entry of this.entries) if (this.mine(entry)) entry.failed = false;
    return this.run();
  }

  resume(): void {}

  leave(): void {
    for (const entry of [...this.entries]) if (this.mine(entry)) void this.send(entry);
  }

  hasUnsavedEdits(): boolean {
    return this.entries.length > 0;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    const stop = watchPerson(() => this.changed());
    return () => { this.listeners.delete(listener); stop(); };
  };

  private mine(entry: Entry): boolean {
    return entry.who === null || entry.who === lastPerson();
  }

  private run(): Promise<void> {
    return this.running ??= (async () => {
      await undefined;
      for (let next; (next = this.entries.find((e) => !e.failed));) {
        if (this.mine(next)) await this.send(next);
        else next.failed = true;
      }
      this.running = undefined;
      this.changed();
    })();
  }

  private send(entry: Entry): Promise<string | undefined> {
    return entry.sending ??= (async () => {
      entry.failed = false;
      this.changed();
      try {
        // The key makes it one row, even if only the answer to the first try got lost.
        const {id} = await this.client.createRow(this.databaseId, entry.input, {idempotencyKey: entry.key});
        this.entries = this.entries.filter((e) => e !== entry);
        entry.answer(id);
        return id;
      } catch {
        entry.failed = true;
        entry.answer(undefined);
        if (!this.listeners.size && !entry.told && this.entries.includes(entry)) {
          entry.told = true;
          showToast({message: t('unsaved.row', {name: entry.name}), actionLabel: t('unsaved.tryAgain'), onAction: () => void this.retry(entry.key)});
        }
        return undefined;
      }
    })().finally(() => {
      entry.sending = undefined;
      this.changed();
    });
  }

  private changed(): void {
    const id = `new-rows:${this.databaseId}`;
    if (this.entries.length) this.unregister ??= registerPageSaver(id, this);
    else {
      this.unregister?.();
      this.unregister = undefined;
    }
    const failed = this.entries.some((e) => e.failed);
    setPageSaveStatus(id, !this.entries.length ? null : failed ? 'save failed' : 'saving');
    if (failed) window.addEventListener('beforeunload', this.protect);
    else window.removeEventListener('beforeunload', this.protect);
    this.failed = this.entries.filter((e) => e.failed && this.mine(e));
    this.listeners.forEach((listener) => listener());
  }
}

const queues = new WeakMap<DataClient, Map<string, NewRowNames>>();

export function newRowNames(client: DataClient, databaseId: string): NewRowNames {
  const known = queues.get(client) ?? new Map<string, NewRowNames>();
  queues.set(client, known);
  const names = known.get(databaseId) ?? new NewRowNames(client, databaseId);
  known.set(databaseId, names);
  return names;
}

/** The names that weren't saved. While something shows them, no message has to. */
export function useUnsavedNames(databaseId: string): NewRowName[] {
  const client = useData();
  const names = useMemo(() => newRowNames(client, databaseId), [client, databaseId]);
  return useSyncExternalStore(names.subscribe, () => names.failed, () => names.failed);
}
