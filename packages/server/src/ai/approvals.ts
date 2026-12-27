/** Changes the assistant has asked about and the person has not answered yet. The exact
 *  changes stay here: the app is shown them, and answers with nothing but their id. */
import type {AgentChange} from '@book.dev/sdk';
import {randomUUID} from '../uuid';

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

/** Requests one person can have open at a time; the oldest ends first. */
const MAX_OPEN = 20;

export class PendingApprovals {
  private readonly open = new Map<string, PendingApproval>();

  add(approval: PendingApproval): string {
    const mine = [...this.open].filter(([, item]) => item.subject === approval.subject);
    for (const [id] of mine.slice(0, Math.max(0, mine.length - MAX_OPEN + 1))) this.open.delete(id);
    const id = randomUUID();
    this.open.set(id, approval);
    return id;
  }

  /** Each request can be answered once. */
  take(id: string, subject: string): PendingApproval | undefined {
    const approval = this.open.get(id);
    if (approval?.subject !== subject) return undefined;
    this.open.delete(id);
    return approval;
  }
}
