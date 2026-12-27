import type {Principal} from '@book.dev/sdk';

type ReplyKey = {owner: string; id: string};
const MAX_BUCKETS = 128;
const MAX_ACTIVE = 8;
const MAX_EARLY = 32;

// Each library has separate registries for guests and signed-in people.
// Early cancels never reserve space needed to start a reply.
// Self-named guests share their socket peer’s allowance regardless of name.
export class ReplyCancellation {
  private readonly active = new Map<string, Map<string, AbortController>>();
  private readonly early = new Map<string, Map<string, ReturnType<typeof setTimeout>>>();

  key(person: Principal, id: unknown, peer: string): ReplyKey | undefined {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) return;
    const subject = JSON.stringify([person.verifiedVia, person.subject]);
    return person.kind === 'guest' ? {owner: peer, id: subject + id} : {owner: subject, id};
  }

  private bucket<T>(groups: Map<string, Map<string, T>>, owner: string): Map<string, T> | undefined {
    const existing = groups.get(owner);
    if (existing) return existing;
    if (groups.size >= MAX_BUCKETS) return;
    const bucket = new Map<string, T>();
    groups.set(owner, bucket);
    return bucket;
  }

  cancel({owner, id}: ReplyKey): void {
    const running = this.active.get(owner)?.get(id);
    if (running) {
      running.abort();
      return;
    }
    // A tiny keepalive POST can overtake the original upload.
    const pending = this.bucket(this.early, owner);
    if (!pending || pending.has(id)) return;
    if (pending.size >= MAX_EARLY) this.forget(owner, pending.keys().next().value!);
    const timer = setTimeout(() => this.forget(owner, id), 120_000);
    timer.unref();
    pending.set(id, timer);
  }

  private forget(owner: string, id: string): void {
    const pending = this.early.get(owner);
    if (!pending) return;
    clearTimeout(pending.get(id));
    pending.delete(id);
    if (!pending.size) this.early.delete(owner);
  }

  register({owner, id}: ReplyKey, controller: AbortController): 'registered' | 'cancelled' | 'duplicate' | 'full' {
    if (this.early.get(owner)?.has(id)) {
      this.forget(owner, id);
      controller.abort();
      return 'cancelled';
    }
    const running = this.bucket(this.active, owner);
    if (running?.has(id)) return 'duplicate';
    if (!running || running.size >= MAX_ACTIVE) return 'full';
    running.set(id, controller);
    return 'registered';
  }

  finish({owner, id}: ReplyKey, controller: AbortController): void {
    const running = this.active.get(owner);
    if (running?.get(id) !== controller) return;
    running.delete(id);
    if (!running.size) this.active.delete(owner);
  }
}
