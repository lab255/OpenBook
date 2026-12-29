import {createHash, createHmac} from 'node:crypto';
import {beforeEach, describe, expect, it} from 'vitest';
import {FORWARDED_HEADER} from '@book.dev/sdk';
import {createApp} from './app';
import {PgliteDb} from './db';
import {PageHub} from './hub';
import {IdentityService} from './instanceConfig';
import {PageStore} from './store';
import {AGENT_API_SETTING_KEY, AGENT_PROOF_PATH, AGENT_PROOF_RATE_LIMIT, generateAgentToken} from './agentTokens';

const NONCE = '0f'.repeat(32);
// Written out rather than imported: a connector computes these on its own, so they are a contract.
const idOf = (token: string) =>
  createHash('sha256').update(`openbook-agent-proof-id:${createHash('sha256').update(token).digest('hex')}`).digest('hex');
const proofOf = (token: string, nonce: string) =>
  createHmac('sha256', createHash('sha256').update(token).digest('hex')).update(`openbook-agent-proof:${nonce}`).digest('hex');

describe('agent proof', () => {
  let store: PageStore;
  let app: ReturnType<typeof createApp>;
  const mint = async (expiresAt: Date | null = null) => {
    const token = generateAgentToken();
    const meta = await store.createAgentToken({
      name: 'agent', tokenHash: token.hash, preview: token.preview, subject: 'local:owner', issuer: 'local', scope: 'read', createdBy: 'test', expiresAt,
    });
    return {id: meta.id, token: token.token};
  };
  const ask = (token: string, nonce = NONCE, headers: Record<string, string> = {}) =>
    app.request(`${AGENT_PROOF_PATH}?id=${idOf(token)}&nonce=${nonce}`, {headers});

  beforeEach(async () => {
    store = new PageStore(await PgliteDb.create('memory://'));
    await store.migrate();
    await store.setSetting(AGENT_API_SETTING_KEY, {enabled: true, remote: true});
    app = createApp(store, undefined, new PageHub(), {identity: new IdentityService(store)});
  });

  it('proves a live token to a caller that has not authenticated, and says nothing else', async () => {
    await mint();
    const {token} = await mint();
    const res = await ask(token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({proof: proofOf(token, NONCE)});
    expect(res.headers.get('cache-control')).toBe('no-store');
    const other = '1e'.repeat(32);
    expect(await (await ask(token, other)).json()).toEqual({proof: proofOf(token, other)});
  });

  it('answers when guests are kept out, since the caller cannot sign in first', async () => {
    const {token} = await mint();
    await store.updateInstanceConfig({guestAccess: 'off'});
    expect((await app.request('/api/pages')).status).toBe(401);
    expect((await ask(token)).status).toBe(200);
  });

  it('gives one answer for a token it never issued, a revoked one and an expired one', async () => {
    const revoked = await mint();
    await store.revokeAgentToken(revoked.id);
    const expired = await mint(new Date(Date.now() - 1000));
    for (const token of [generateAgentToken().token, revoked.token, expired.token]) {
      const res = await ask(token);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({error: 'no active agent token matches', code: 'agent-token-unknown'});
    }
  });

  it('answers only a full random nonce', async () => {
    const {token} = await mint();
    for (const nonce of ['', '00', 'z'.repeat(64), 'a'.repeat(65)]) expect((await ask(token, nonce)).status).toBe(404);
  });

  it('is capped, before the library is read, and forwarded requests use none of it', async () => {
    const {token} = await mint();
    await ask(token, NONCE, {[FORWARDED_HEADER]: '1'});
    let read = 0;
    const live = store.liveAgentTokenHashes.bind(store);
    store.liveAgentTokenHashes = async () => {
      read += 1;
      return read === 1 ? live() : [];
    };
    expect((await ask(token)).status).toBe(200);
    for (let i = 1; i < AGENT_PROOF_RATE_LIMIT; i += 1) await ask(token);
    expect(read).toBe(AGENT_PROOF_RATE_LIMIT);
    expect((await ask(token)).status).toBe(429);
    expect(read).toBe(AGENT_PROOF_RATE_LIMIT);
  });

  it('is absent while the agent API is off, and to a forwarded request', async () => {
    const {token} = await mint();
    expect((await ask(token, NONCE, {[FORWARDED_HEADER]: '1'})).status).toBe(404);
    await store.setSetting(AGENT_API_SETTING_KEY, {enabled: false});
    expect((await ask(token)).status).toBe(404);
  });
});
