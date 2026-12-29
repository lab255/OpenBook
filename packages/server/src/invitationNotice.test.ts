import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {DEFAULT_ACCOUNT_URL, type InstanceConfig} from '@book.dev/sdk';
import {ABLE_OIDC_ISSUER} from './ableOidc';
import {startServer, type RunningServer} from './server';

const SECRET = 'invitation-notice-test';
const CUSTOM_ISSUER = 'https://able.example.test/api/auth';

let dir: string;
let server: RunningServer | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ob-invitation-notice-'));
  for (const name of ['ID', 'SECRET']) vi.stubEnv(`ABLE_OAUTH_CLIENT_${name}`, '');
  for (const name of ['ISSUER', 'DISCOVERY_URL']) vi.stubEnv(`ABLE_OAUTH_${name}`, '');
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(dir, {recursive: true, force: true});
});

/** Start on the same data folder and return what startup said about invitations. */
async function start(able?: {issuer?: string}): Promise<string[]> {
  await server?.close();
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  server = await startServer({
    dataDir: dir, host: '127.0.0.1', port: 0, localOwnerSecret: SECRET,
    trashCleanupIntervalMs: 0, maintenanceIntervalMs: 0, backupCatchUpDelayMs: 60_000,
    ...(able ? {ableOauthClientId: 'client', ableOauthClientSecret: 'secret', ableOauthIssuer: able.issuer} : {}),
  });
  const lines = log.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('email invitations'));
  log.mockRestore();
  return lines;
}

/** The command in DEVELOPMENT.md; `more` stands in for an earlier able sign-in. */
async function choose(emailAuthority: string, more: Partial<InstanceConfig> = {}): Promise<void> {
  const response = await fetch(`${server?.url}/api/instance`, {
    method: 'PUT',
    headers: {'content-type': 'application/json', 'x-openbook-client': '1', 'x-openbook-local': SECRET},
    body: JSON.stringify({emailAuthority, ...more}),
  });
  expect(response.status).toBe(200);
}

describe('the startup line about email invitations', () => {
  it('is left out while account.book.pub is the only sign-in service', async () => {
    expect(await start()).toEqual([]);
  });

  it('says that people who sign in with able can\'t use one, and changes nothing', async () => {
    const said = `confirmed by ${DEFAULT_ACCOUNT_URL}. People who sign in with ${ABLE_OIDC_ISSUER} can't use one.`;
    expect(await start({})).toEqual([expect.stringContaining(said)]);
    expect(await start({})).toEqual([expect.stringContaining(said)]);
  });

  it('names able once the owner has chosen it, also after able was removed from the configuration', async () => {
    await start({issuer: CUSTOM_ISSUER});
    await choose(CUSTOM_ISSUER, {
      trustedIssuers: [DEFAULT_ACCOUNT_URL, CUSTOM_ISSUER].map((issuer) => ({issuer, jwks: {keys: []}})),
    });
    const said = `confirmed by ${CUSTOM_ISSUER}. People who sign in with ${DEFAULT_ACCOUNT_URL} can't use one.`;
    expect(await start({issuer: CUSTOM_ISSUER})).toEqual([expect.stringContaining(said)]);
    expect(await start()).toEqual([expect.stringContaining(said)]);
    await choose(DEFAULT_ACCOUNT_URL);
    expect(await start()).toEqual([]);
  });
});
