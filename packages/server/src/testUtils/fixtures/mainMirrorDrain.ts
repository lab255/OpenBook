// Extracted from git show a99c1acb:packages/server/src/mirror.ts.
// Method body is unchanged apart from deindentation; export/signature/import adapted.
import {WriteBudgetError} from '../../mirror';
import type {MainDrainReceiver} from '../mirrorDrain';

export async function mainMirrorDrain(this: MainDrainReceiver): Promise<void> {
  // Defense-in-depth (ER-5 review): once torn down, never touch disk again — an
  // orphaned/stray flush (e.g. a timer that outlived a failed create()) must be a
  // no-op rather than write-through with no lock held. close()'s own final drain
  // sets `closing` to bypass this.
  if (this.closed && !this.closing) return;
  // Process snapshots of the pending set until it's empty (new work can arrive
  // mid-drain). Each entry is cleared after its attempt — a transient failure
  // is recovered on the next reconcile (the DB is canonical), and a crash
  // before the attempt leaves the entry persisted in the journal for replay.
  while (this.pending.size > 0) {
    const batch = [...this.pending.entries()];
    for (const [pageId, op] of batch) {
      try {
        if (op === 'delete') await this.deletePageFile(pageId);
        else await this.writePageFile(pageId);
      } catch (err) {
        // A tripped write budget (ER-2) is a deliberate circuit-breaker, not a
        // transient per-page failure — surface it instead of logging on.
        if (err instanceof WriteBudgetError) {
          this.pending.delete(pageId);
          throw err;
        }
        this.log(`book mirror: failed to ${op} ${pageId}: ${String(err)}`);
      }
      this.pending.delete(pageId);
    }
    await this.persistState();
  }
}

