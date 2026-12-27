import type {Principal} from '@book.dev/sdk';

// One registry per mounted library. The secret is also a capability for
// anonymous users, who have no distinct verified identity.
export class ReplyCancellation {
  private readonly active = new Map<string, AbortController>();
  private readonly early = new Map<string, ReturnType<typeof setTimeout>>();

  key(person: Principal, id: unknown): string | undefined {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) return;
    return JSON.stringify([person.verifiedVia, person.subject, id]);
  }

  cancel(key: string): void {
    const running = this.active.get(key);
    if (running) {
      running.abort();
      return;
    }
    // A tiny keepalive POST can overtake the original upload. Unknown,
    // foreign and already-finished IDs all follow this same bounded path.
    if (this.early.has(key)) return;
    if (this.early.size >= 1024) this.forget(this.early.keys().next().value!);
    const timer = setTimeout(() => this.early.delete(key), 120_000);
    timer.unref();
    this.early.set(key, timer);
  }

  private forget(key: string): void {
    clearTimeout(this.early.get(key));
    this.early.delete(key);
  }

  register(key: string, controller: AbortController): boolean {
    if (this.early.has(key)) {
      this.forget(key);
      controller.abort();
      return true;
    }
    // Never replace a different live reply, even if a client reuses an ID.
    if (this.active.has(key) || this.active.size >= 1024) return false;
    this.active.set(key, controller);
    return true;
  }

  finish(key: string, controller: AbortController): void {
    if (this.active.get(key) === controller) this.active.delete(key);
  }
}
