import {expect, test, vi} from 'vitest';
import {accessFixture} from './testUtils/accessFixture';

// Count query cost and record local timing; timing is evidence, not a CI threshold.
for (const actor of ['human', 'PAT'] as const) {
  test(`R6 busy live page with three ${actor} subscribers: credential query cost`, async () => {
    const f = await accessFixture();
    const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
    try {
      const page = await f.page();
      // Keep idle polls out of the measured event count even on a paused/busy
      // worker. Only scheduling is fake; database work and performance.now are real.
      vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      let subscriptions = 0;
      const subscribe = f.hub.subscribeLive.bind(f.hub);
      vi.spyOn(f.hub, 'subscribeLive').mockImplementation((...args) => { subscriptions++; return subscribe(...args); });
      const app = f.app();
      for (let i = 0; i < 3; i++) {
        const headers = actor === 'human' ? f.headers.owner : (await f.mint('read')).headers;
        const response = await app.request('/api/live', {headers});
        const reader = response.body!.getReader();
        readers.push(reader);
        await reader.read();
      }
      await vi.waitFor(() => expect(subscriptions).toBe(3));
      f.hub.publishPage(page);
      await Promise.all(readers.map((r) => r.read()));
      let tokenReads = 0, settingsReads = 0;
      const query = f.db.query.bind(f.db);
      vi.spyOn(f.db, 'query').mockImplementation(async (sql, params) => {
        if (sql.includes('FROM agent_tokens WHERE id = $1')) tokenReads++;
        if (params?.[0] === 'agentApi' && sql.includes('SELECT')) settingsReads++;
        return query(sql, params);
      });
      const frames = 300;
      const start = performance.now();
      for (let i = 0; i < frames; i++) {
        if (i % 3 === 0) f.hub.publishPage(page);
        if (i % 3 === 1) f.hub.publishPageUpdate(page.id, 'AA==', 1);
        if (i % 3 === 2) f.hub.publishPageAwareness(page.id, 'AA==', 1);
        const delivered = await Promise.all(readers.map((r) => r.read()));
        expect(delivered.every((r) => !r.done)).toBe(true);
      }
      const elapsedMs = performance.now() - start;
      expect(tokenReads).toBe(actor === 'PAT' ? frames * 3 * 2 : 0);
      expect(settingsReads).toBe(tokenReads);
      console.info('R6 stream cost', JSON.stringify({actor, subscribers: 3, published: frames, deliveries: frames * 3,
        tokenReads, settingsReads, elapsedMs: Math.round(elapsedMs), deliveriesPerSecond: Math.round(frames * 3 * 1000 / elapsedMs)}));
      if (actor === 'PAT') {
        await vi.advanceTimersByTimeAsync(1000);
        await vi.waitFor(() => {
          expect(tokenReads).toBe(frames * 3 * 2 + 3);
          expect(settingsReads).toBe(tokenReads);
        }, {timeout: 2000});
        // A transient outage is deliberately fail closed for every token stream.
        vi.mocked(f.db.query).mockRejectedValueOnce(new Error('transient token lookup failure'));
        f.hub.publishPage(page);
        // Make subsequent lookups fail too, modelling a shared database outage.
        vi.mocked(f.db.query).mockRejectedValue(new Error('transient database outage'));
        const ended = await Promise.all(readers.map((r) => r.read()));
        expect(ended.every((r) => r.done)).toBe(true);
      }
    } finally {
      vi.restoreAllMocks();
      for (const reader of readers) await reader.cancel();
      vi.useRealTimers();
      await f.close();
    }
  });
}

test('R6 existing finding: membership removal retains tokens. In a review, an agent goes by the name of its token', async () => {
  const f = await accessFixture();
  try {
    const {ISS} = await import('./testUtils/accessFixture');
    const {hashAgentToken} = await import('./agentTokens');
    const token = await f.mint('write', 'viewer');
    const member = (await f.store.listMembers()).find((m) => m.subject === `${ISS}#viewer`)!;
    const page = await f.page();
    await f.store.setPageAcl(page.id, {subject: `${ISS}#viewer`, level: 'read'});
    await f.store.removeMember(member.id);
    expect(await f.store.resolveAgentToken(hashAgentToken(token.token))).not.toBeNull();
    // The pre-existing subject ACL survives removal; token validity is independent.
    const response = await f.app().request(`/api/pages/${page.id}/suggestions`, {
      method: 'POST', headers: {'Content-Type': 'application/json', ...token.headers},
      body: JSON.stringify({authorKind: 'human', authorName: 'Forged human name', kind: 'replace-text', target: {}, payload: {}}),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({authorKind: 'ai', authorName: 'verification (agent)', authorVerified: 'pat', authorSubject: `${ISS}#viewer`});
  } finally { await f.close(); }
});
