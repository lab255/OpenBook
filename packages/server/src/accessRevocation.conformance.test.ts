import {expect, test, vi} from 'vitest';
import {exploreSchedules} from '@book.dev/verify';
import type {PageEvent, EventGate} from './hub';
import {accessFixture, ISS} from './testUtils/accessFixture';

for (const [kind, mutant] of [['PAT', false], ['roster', false], ['ACL', false], ['roster', true], ['ACL', true]] as const) test(`${kind === 'PAT' ? 'KNOWN VIOLATION A10' : 'A10'} ${kind} ${mutant ? 'stale-gate mutation' : 'revocation'} with an already-open SSE stream, all 6 schedules`, async () => {
  const result = await exploreSchedules({
    setup: async () => {
      const f = await accessFixture();
      const page = await f.page();
      const token = await f.mint('read');
      let headers = token.headers as Record<string, string>;
      let revoke = async () => {await f.store.revokeAgentToken(token.id);};
      if (kind === 'ACL') {
        headers = f.headers.reader!;
        revoke = async () => {await f.store.removePageAcl(page.id, {subject: `${ISS}#reader`});};
      } else if (kind === 'roster') {
        await f.store.setPageVisibility(page.id, 'members');
        headers = f.headers.viewer!;
        const member = (await f.store.listMembers()).find((m) => m.subject === `${ISS}#viewer`)!;
        revoke = async () => {await f.store.removeMember(member.id);};
      }
      let subscribed!: () => void;
      const ready = new Promise<void>((resolve) => {subscribed = resolve;});
      let processed!: () => void;
      let delivered = new Promise<void>((resolve) => {processed = resolve;});
      const seen: Array<PageEvent | null> = [];
      const subscribe = f.hub.subscribePage.bind(f.hub);
      vi.spyOn(f.hub, 'subscribePage').mockImplementation((id, listener, gate) => {
        const observed: EventGate<PageEvent> = async (event) => {
          const out = mutant ? event : await gate!(event);
          seen.push(out);
          processed();
          return out;
        };
        const stop = subscribe(id, listener, observed);
        subscribed();
        return stop;
      });
      const app = f.app();
      const response = await app.request(`/api/pages/${page.id}/stream`, {headers});
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain(page.id);
      await ready;
      // Warm the per-subscriber decision cache before either concurrent task.
      f.hub.publishPage(page);
      await delivered;
      expect(new TextDecoder().decode((await reader.read()).value)).toContain(page.id);
      seen.length = 0;
      delivered = new Promise<void>((resolve) => {processed = resolve;});
      return {f, page, revoke, seen, delivered, reader, revoked: false, afterRevocation: false};
    },
    tasks: [
      async (c, pause) => {await pause('revoke'); await c.revoke(); c.revoked = true;},
      async (c, pause) => {await pause('publish'); c.afterRevocation = c.revoked; c.f.hub.publishPage(c.page); await c.delivered;},
    ],
    check: async (c) => {
      if (c.afterRevocation && c.seen[0] !== null) {
        const frame = new TextDecoder().decode((await c.reader.read()).value);
        expect(frame).toContain(c.page.id);
      }
      if (c.afterRevocation) expect(c.seen[0], 'revoked stream must not disclose page content').toBeNull();
      else expect(c.seen).toHaveLength(1);
    },
    teardown: async (c) => {await c.reader.cancel(); await c.f.close(); vi.restoreAllMocks();},
  }, {stopOnFailure: false, settleMs: 1000});
  expect(result.complete).toBe(true);
  expect(result.schedules).toBe(6);
  if (kind === 'PAT' || mutant) {
    expect(result.failures.length, 'A10 counterexample disappeared: remove registry row and turn this into a guard').toBeGreaterThan(0);
    expect(result.failures.every((f) => f.kind === 'error' && String(f.error).includes('revoked stream'))).toBe(true);
  } else expect(result.failures).toEqual([]);
  console.info(`${kind}: ${result.schedules} schedules, ${result.failures.length} counterexamples`);
}, 30_000);
