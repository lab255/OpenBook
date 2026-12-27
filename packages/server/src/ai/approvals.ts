/** Changes the assistant has asked about and the person has not answered yet. The exact
 *  changes stay here: the app is shown them, and answers with nothing but their id. */
import type {AgentChange} from '@book.dev/sdk';
import {randomUUID} from '../uuid';

/** Whether each tool that prepares a change asks first. False makes the change at once,
 *  as adding a row does; a tool that isn't here asks. */
export const ASKS_FIRST: Record<string, boolean> = {
  delete_row: true,
  create_property: true,
  update_property: true,
  move_page: true,
  update_database: true,
  create_page: false,
  // Always on a new page of its own, never inside an existing one.
  create_database: false,
};

/** A change that waits for approval, worked out from what the library holds now. */
export interface PreparedChange {
  /** What the person is shown. Every name in it comes from the library. */
  changes: AgentChange[];
  /** What else must stay the same until they answer. */
  state?: unknown;
  /** Make the change. Throws when it can't be made. */
  apply: () => Promise<string>;
}

export interface PendingCall {
  tool: string;
  args: Record<string, unknown>;
  /** The {@link fingerprint} of what was shown. */
  shown: string;
}

export interface PendingApproval {
  /** Only the person who was asked can answer. */
  subject: string;
  calls: PendingCall[];
  /** What the reply had done so far, so that it can carry on after the answer. */
  trace: string[];
}

const isGuest = (subject: string): boolean => subject.startsWith('guest:');

/** Two of these match only when the same change would do the same thing. */
export const fingerprint = ({changes, state}: PreparedChange): string => JSON.stringify([changes, state]);

/** Several rows trashed in one database read as one change. */
export function groupChanges(changes: AgentChange[]): AgentChange[] {
  const out: AgentChange[] = [];
  for (const change of changes) {
    const same = change.op === 'trash_rows'
      ? out.find((c): c is typeof change => c.op === 'trash_rows' && c.pageId === change.pageId)
      : undefined;
    if (same && change.op === 'trash_rows') same.rows.push(...change.rows);
    else out.push(change.op === 'trash_rows' ? {...change, rows: [...change.rows]} : change);
  }
  return out;
}

const HOUR = 3_600_000;
/** Requests one person can have open at a time; the oldest ends first. */
const MAX_OPEN = 20;
/** Guests can't be told apart, so none of theirs ends early; past this no more are taken. */
const MAX_GUESTS = 500;
const MAX_RENAMES = 5000;

export class PendingApprovals {
  /** No `approval` once answered. A repeated answer is told what came of the first by `state`. */
  private readonly open = new Map<string, {approval: PendingApproval | null; state?: 'busy' | 'made'; subject: string; ends: number}>();
  /** Names the assistant replaced without asking, by the person it did it for and the page. */
  private readonly renames = new Map<string, {was: string | null; now: string | null; ends: number}>();

  private sweep(): void {
    for (const map of [this.open, this.renames]) for (const [key, {ends}] of map) if (ends <= Date.now()) map.delete(key);
  }

  /** Keep a request for an hour. Nothing when there is no room for one more. */
  add(approval: PendingApproval): string | undefined {
    this.sweep();
    const {subject} = approval;
    const guest = isGuest(subject);
    const mine = [...this.open].filter(([, item]) => (guest ? isGuest(item.subject) : item.subject === subject));
    if (guest && mine.length >= MAX_GUESTS) return undefined;
    if (!guest) for (const [id] of mine.slice(0, Math.max(0, mine.length - MAX_OPEN + 1))) this.open.delete(id);
    const id = randomUUID();
    this.open.set(id, {approval, subject, ends: Date.now() + HOUR});
    return id;
  }

  /** Each request can be answered once, by the person who was asked. */
  take(id: string, subject: string): PendingApproval | 'busy' | 'made' | undefined {
    const item = this.open.get(id);
    if (!item || item.subject !== subject || item.ends <= Date.now()) return undefined;
    const {approval} = item;
    if (!approval) return item.state;
    item.approval = null;
    item.state = 'busy';
    return approval;
  }

  /** The answer has been handled. `made` when anything at all was changed; `again` puts
   *  the request back. */
  settle(id: string, made: boolean, again: PendingApproval | null = null): void {
    const item = this.open.get(id);
    if (!item) return;
    item.state = made ? 'made' : undefined;
    item.approval = again;
  }

  /** Whether an earlier answer changed something, or may be doing so now. */
  isAnswered(id: string, subject: string): boolean {
    const item = this.open.get(id);
    return item?.subject === subject && item.state !== undefined;
  }

  /** Remember the name a page had before the assistant renamed it, however many times.
   *  A name that somebody else gave it since is the one to remember. */
  renamed(subject: string, pageId: string, from: string | null, now: string | null): void {
    this.sweep();
    const key = `${subject} ${pageId}`;
    const last = this.renames.get(key);
    const was = last && last.now === from ? last.was : from;
    if (!last && this.renames.size >= MAX_RENAMES) this.renames.delete(this.renames.keys().next().value!);
    this.renames.set(key, {was, now, ends: Date.now() + 24 * HOUR});
  }

  /** The name the page had before, if its name now is from the assistant and a new one. */
  earlierName(subject: string, pageId: string, now: string | null): {was?: string | null} {
    const rename = this.renames.get(`${subject} ${pageId}`);
    return rename && rename.now === now && rename.was !== now ? {was: rename.was} : {};
  }
}
