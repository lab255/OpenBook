import { expect, test, vi } from 'vitest';
import type { EventGate, LiveEvent, PageEvent } from './hub';
import { accessFixture, ISS } from './testUtils/accessFixture';
// These are two sequential endpoint orders, not internal race schedules.
for (const channel of ['page', 'live'] as const) {
  for (const kind of ['PAT', 'roster', 'ACL'] as const) {
    test(`${kind === 'PAT' ? 'KNOWN VIOLATION A10' : 'A10'} ${channel} ${kind}: two endpoint orders`, async () => {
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
          await publish();
          const shouldDrop = revokeFirst && kind !== 'PAT';
          if (shouldDrop) {
            const assertDropped = (event: LiveEvent | null) => expect(event).toBeNull();
            assertDropped(observed);
            // A seeded stale-allow result must break the same observation check.
            expect(() => assertDropped({ type: 'page', page })).toThrow();
          }
          else {
            expect(observed, 'A10 counterexample disappeared: update the registry').not.toBeNull();
            expect(new TextDecoder().decode((await reader.read()).value)).toContain(page.id);
          }
          if (!revokeFirst)
            await revoke();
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
