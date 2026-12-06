import { expect, test, vi } from 'vitest';
import type { EventGate, LiveEvent, PageEvent } from './hub';
import { PageStore } from './store';
import { hashAgentToken } from './agentTokens';
import { accessFixture, ISS } from './testUtils/accessFixture';
// Preserve the original endpoint-order scenarios here; concurrent barrier-controlled
// schedules, cross-store checks, and expiry cases follow below.
for (const channel of ['page', 'live'] as const) {
  for (const kind of ['PAT', 'roster', 'ACL'] as const) {
    test(`A10 ${channel} ${kind}: two endpoint orders`, async () => {
      for (const revokeFirst of [false, true]) {
        const f = await accessFixture();
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        try {
          const page = await f.page();
          const token = await f.mint('read');
          let headers: Record<string, string> = token.headers;
          let revoke = async () => { await f.store.revokeAgentToken(token.id); };
          if (kind === 'ACL') {
            headers = f.headers.reader!;
            revoke = async () => { await f.store.removePageAcl(page.id, { subject: `${ISS}#reader` }); };
          }
          else if (kind === 'roster') {
            await f.store.setPageVisibility(page.id, 'members');
            headers = f.headers.viewer!;
            const member = (await f.store.listMembers()).find((m) => m.subject === `${ISS}#viewer`)!;
            revoke = async () => { await f.store.removeMember(member.id); };
          }
          let subscribed!: () => void;
          const ready = new Promise<void>((resolve) => { subscribed = resolve; });
          let processed!: () => void;
          let observed: LiveEvent | null = null;
          const wrap = <E extends LiveEvent>(gate: EventGate<E>): EventGate<E> => async (event) => {
            const out = await gate(event);
            observed = out;
            processed();
            return out;
          };
          if (channel === 'page') {
            const subscribe = f.hub.subscribePage.bind(f.hub);
            vi.spyOn(f.hub, 'subscribePage').mockImplementation((id, listener, gate) => {
              const stop = subscribe(id, listener, wrap<PageEvent>(gate!));
              subscribed();
              return stop;
            });
          }
          else {
            const subscribe = f.hub.subscribeLive.bind(f.hub);
            vi.spyOn(f.hub, 'subscribeLive').mockImplementation((listener, gate) => {
              const stop = subscribe(listener, wrap(gate!));
              subscribed();
              return stop;
            });
          }
          const path = channel === 'page' ? `/api/pages/${page.id}/stream` : '/api/live';
          const response = await f.app().request(path, { headers });
          expect(response.status).toBe(200);
          reader = response.body!.getReader();
          expect(new TextDecoder().decode((await reader.read()).value)).toContain(page.id);
          await ready;
          const publish = async () => {
            const delivered = new Promise<void>((resolve) => { processed = resolve; });
            f.hub.publishPage(page);
            await delivered;
          };
          await publish(); // Warm the decision cache and consume the actual frame.
          expect(new TextDecoder().decode((await reader.read()).value)).toContain(page.id);
          if (revokeFirst)
            await revoke();
          if (revokeFirst && kind === 'PAT') {
            // The local revoke unsubscribes this stream: assert the observable
            // terminal read, rather than assigning a synthetic dropped gate result.
            f.hub.publishPage(page);
            expect(await reader.read()).toEqual({done: true, value: undefined});
            expect((await f.app().request(path, {headers})).status).toBe(401);
          } else {
            await publish();
          }
          const shouldDrop = revokeFirst && kind !== 'PAT';
          if (shouldDrop) {
            const assertDropped = (event: LiveEvent | null) => expect(event).toBeNull();
            assertDropped(observed);
            // A seeded stale-allow result must break the same observation check.
            expect(() => assertDropped({ type: 'page', page })).toThrow();
          }
          else if (!revokeFirst) {
            expect(observed, 'event before revocation').not.toBeNull();
            expect(new TextDecoder().decode((await reader.read()).value)).toContain(page.id);
          }
          if (!revokeFirst)
            await revoke();
          if (kind === 'PAT') {
            expect(await reader.read()).toEqual({done: true, value: undefined});
            expect(await new PageStore(f.db).resolveAgentToken(hashAgentToken(token.token))).toBeNull();
          }
        }
        finally {
          await reader?.cancel();
          vi.restoreAllMocks();
          await f.close();
        }
      }
    }, 30000);
  }
}

const latch = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return {promise, resolve};
};

for (const channel of ['page', 'live'] as const) {
  for (const revokeFirst of [false, true]) {
    test(`A10 ${channel}: concurrent revoke/publish, revokeFirst=${revokeFirst}`, async () => {
      const f = await accessFixture();
      const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
      try {
        const page = await f.page();
        const token = await f.mint('read');
        const other = await f.mint('read');
        const path = channel === 'page' ? `/api/pages/${page.id}/stream` : '/api/live';
        const gateEntered = latch(), releaseGate = latch(), gateDone = latch();
        let armed = false;
        let first = true;
        let subscriptions = 0;
        const wrap = <E extends LiveEvent>(gate: EventGate<E>): EventGate<E> => {
          // Only the first subscription belongs to the token being revoked.
          subscriptions += 1;
          const target = first;
          first = false;
          return async (event) => {
            if (target && armed) {
              gateEntered.resolve();
              await releaseGate.promise;
            }
            const result = await gate(event);
            if (target && armed) gateDone.resolve();
            return result;
          };
        };
        if (channel === 'page') {
          const subscribe = f.hub.subscribePage.bind(f.hub);
          vi.spyOn(f.hub, 'subscribePage').mockImplementation((id, listener, gate) => subscribe(id, listener, wrap(gate!)));
        } else {
          const subscribe = f.hub.subscribeLive.bind(f.hub);
          vi.spyOn(f.hub, 'subscribeLive').mockImplementation((listener, gate) => subscribe(listener, wrap(gate!)));
        }
        for (const headers of [token.headers, other.headers, f.headers.owner!]) {
          const response = await f.app().request(path, {headers});
          const reader = response.body!.getReader();
          readers.push(reader);
          await reader.read();
        }
        await vi.waitFor(() => expect(subscriptions).toBe(3));
        // Warm the real handlers and their decision caches.
        f.hub.publishPage(page);
        for (const reader of readers) await reader.read();
        const revokeEntered = latch(), releaseRevoke = latch();
        const query = f.db.query.bind(f.db);
        vi.spyOn(f.db, 'query').mockImplementation(async (sql, params) => {
          if (sql.startsWith('UPDATE agent_tokens SET revoked_at')) {
            revokeEntered.resolve();
            await releaseRevoke.promise;
          }
          return query(sql, params);
        });
        armed = true;
        const revoking = f.store.revokeAgentToken(token.id);
        f.hub.publishPage({...page, name: 'overlapping'});
        await Promise.all([gateEntered.promise, revokeEntered.promise]);
        if (revokeFirst) {
          releaseRevoke.resolve();
          await revoking;
          releaseGate.resolve();
          await gateDone.promise;
        } else {
          releaseGate.resolve();
          await gateDone.promise;
          expect(new TextDecoder().decode((await readers[0]!.read()).value)).toContain('overlapping');
          releaseRevoke.resolve();
          await revoking;
        }
        for (const reader of readers.slice(1)) await reader.read();
        f.hub.publishPage({...page, name: 'after-revocation'});
        expect(await readers[0]!.read()).toEqual({done: true, value: undefined});
        for (const reader of readers.slice(1)) {
          expect(new TextDecoder().decode((await reader.read()).value)).toContain('after-revocation');
        }
        expect((await f.app().request(path, {headers: token.headers})).status).toBe(401);
        expect(await new PageStore(f.db).resolveAgentToken(hashAgentToken(token.token))).toBeNull();
      } finally {
        for (const reader of readers) await reader.cancel();
        vi.restoreAllMocks();
        await f.close();
      }
    });
  }
  for (const change of ['other-store-revoke', 'expiry', 'scope', 'idle-expiry'] as const) {
    test(`A10 ${channel}: ${change} closes the stream using durable state`, async () => {
      const f = await accessFixture();
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        const page = await f.page();
        const token = await f.mint('write');
        if (change === 'idle-expiry') {
          await f.db.query('UPDATE agent_tokens SET expires_at = now() + interval \'2 seconds\' WHERE id = $1', [token.id]);
        }
        const path = channel === 'page' ? `/api/pages/${page.id}/stream` : '/api/live';
        const ready = latch();
        if (channel === 'page') {
          const subscribe = f.hub.subscribePage.bind(f.hub);
          vi.spyOn(f.hub, 'subscribePage').mockImplementation((...args) => {
            const stop = subscribe(...args); ready.resolve(); return stop;
          });
        } else {
          const subscribe = f.hub.subscribeLive.bind(f.hub);
          vi.spyOn(f.hub, 'subscribeLive').mockImplementation((...args) => {
            const stop = subscribe(...args); ready.resolve(); return stop;
          });
        }
        const response = await f.app().request(path, {headers: token.headers});
        expect(response.status).toBe(200);
        reader = response.body!.getReader();
        await reader.read();
        await ready.promise;
        f.hub.publishPage(page);
        await reader.read();
        if (change === 'other-store-revoke') await new PageStore(f.db).revokeAgentToken(token.id);
        if (change === 'expiry') await f.db.query('UPDATE agent_tokens SET expires_at = now() - interval \'1 second\' WHERE id = $1', [token.id]);
        if (change === 'scope') await f.db.query('UPDATE agent_tokens SET scope = \'read\' WHERE id = $1', [token.id]);
        if (change !== 'idle-expiry') f.hub.publishPage({...page, name: 'must-not-deliver'});
        expect(await reader.read()).toEqual({done: true, value: undefined});
        const reloaded = new PageStore(f.db);
        const resolved = await reloaded.resolveAgentToken(hashAgentToken(token.token));
        if (change === 'scope') expect(resolved?.scope).toBe('read');
        else {
          expect(resolved).toBeNull();
          expect((await f.app().request(path, {headers: token.headers})).status).toBe(401);
        }
      } finally {
        await reader?.cancel();
        vi.restoreAllMocks();
        await f.close();
      }
    });
  }
}
