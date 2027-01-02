import {createHash} from 'node:crypto';
import {rmSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {decodeJwt, exportJWK, generateKeyPair, SignJWT} from 'jose';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {API, DEFAULT_ACCOUNT_URL, LOCAL_OWNER_HEADER, mintIdentityKeypair, signIdentity, type Jwk, type TrustedIssuerConfig} from '@book.dev/sdk';
import {createApp} from './app';
import {generateAgentToken, AGENT_API_SETTING_KEY} from './agentTokens';
import {emailInvitationNotice, AbleOidcService, type AbleOidcOptions} from './ableOidc';
import {PgliteDb} from './db';
import {PageHub} from './hub';
import {IdentityService} from './instanceConfig';
import {accountKeys} from './testUtils/accountKeys';
import {IDENTITY_HEADER} from './principal';
import {PageStore} from './store';

const UPSTREAM_ISSUER = 'https://able.test/api/auth';
const DISCOVERY_URL = `${UPSTREAM_ISSUER}/.well-known/openid-configuration`;
const AUTHORIZE_URL = `${UPSTREAM_ISSUER}/oauth2/authorize`;
const TOKEN_URL = `${UPSTREAM_ISSUER}/oauth2/token`;
const JWKS_URL = `${UPSTREAM_ISSUER}/oauth2/jwks`;
const USERINFO_URL = `${UPSTREAM_ISSUER}/oauth2/userinfo`;
const CLIENT_ID = 'openbook';
const CLIENT_SECRET = 'test client:secret+never/log';
const NOW = Date.now();

let store: PageStore;
let dir: string;
let seq = 0;

beforeEach(async () => {
  seq += 1;
  dir = join(tmpdir(), `ob-able-oidc-${process.pid}-${seq}`);
  rmSync(dir, {recursive: true, force: true});
  store = new PageStore(await PgliteDb.create(dir));
  await store.migrate();
});

afterEach(async () => {
  await store.close();
  rmSync(dir, {recursive: true, force: true});
});

/** What the ID token says about email. `absent` is the usual answer: a sign-in
 * service need not put a name or an address in the token at all. */
type EmailAnswer = 'absent' | 'confirmed' | 'unconfirmed' | 'unstated' | 'confirmed-as-text';

const EMAIL_CLAIMS: Record<EmailAnswer, Record<string, unknown>> = {
  absent: {email_verified: true},
  confirmed: {name: 'Ada Able', email: 'ADA@EXAMPLE.COM', email_verified: true},
  unconfirmed: {name: 'Ada Able', email: 'ADA@EXAMPLE.COM', email_verified: false},
  unstated: {name: 'Ada Able', email: 'ADA@EXAMPLE.COM'},
  'confirmed-as-text': {name: 'Ada Able', email: 'ADA@EXAMPLE.COM', email_verified: 'true'},
};

/** The answer to a request for the person's name and email, or a function that fails. */
type UserInfoAnswer = Record<string, unknown> | (() => Response | Promise<Response>);
const ADA = {sub: 'able-user-7', name: 'Ada Able', email: 'ADA@EXAMPLE.COM', email_verified: true};

interface IdpHarness {
  options: AbleOidcOptions;
  tokenCalls: Array<{authorization: string; body: URLSearchParams}>;
  /** Replaces the token endpoint's answer; `null` brings the usual one back. */
  setTokenAnswer: (answer: ((init: RequestInit) => Response | Promise<Response>) | null) => void;
  setNonce: (nonce: string) => void;
  setTokenKind: (kind: 'valid' | 'bad-iss' | 'bad-aud' | 'expired' | 'bad-sig') => void;
  setSubject: (subject: string) => void;
  setEmail: (email: EmailAnswer) => void;
  /** Offers the userinfo endpoint, at `url` if given. */
  setUserInfo: (answer: UserInfoAnswer, url?: string) => void;
  userInfoCalls: RequestInit[];
  setRefreshIdToken: (included: boolean) => void;
  setNow: (now: number) => void;
  /** Makes able's address list longer than any real one. */
  padDiscovery: () => void;
  failDiscovery: () => void;
  discoveryCalls: () => number;
}

async function idpHarness(): Promise<IdpHarness> {
  const {privateKey, publicKey} = await generateKeyPair('RS256');
  const wrong = await generateKeyPair('RS256');
  const publicJwk = await exportJWK(publicKey);
  Object.assign(publicJwk, {kid: 'able-rs1', use: 'sig', alg: 'RS256'});
  let nonce = '';
  let subject = 'able-user-7';
  let email: EmailAnswer = 'confirmed';
  let kind: 'valid' | 'bad-iss' | 'bad-aud' | 'expired' | 'bad-sig' = 'valid';
  let includeRefreshIdToken = true;
  let currentNow = NOW;
  let refreshes = 0;
  let discoveryDown = false;
  let padding = '';
  let discoveries = 0;
  let tokenAnswer: ((init: RequestInit) => Response | Promise<Response>) | null = null;
  let userInfo: UserInfoAnswer | undefined;
  let userInfoUrl = USERINFO_URL;
  const userInfoCalls: RequestInit[] = [];
  const tokenCalls: Array<{authorization: string; body: URLSearchParams}> = [];

  const idToken = async (): Promise<string> => {
    const now = Math.floor(currentNow / 1000);
    const signer = kind === 'bad-sig' ? wrong.privateKey : privateKey;
    return new SignJWT({
      sub: subject,
      ...EMAIL_CLAIMS[email],
      nonce,
    })
      .setProtectedHeader({alg: 'RS256', kid: 'able-rs1', typ: 'JWT'})
      .setIssuer(kind === 'bad-iss' ? 'https://evil.test' : UPSTREAM_ISSUER)
      .setAudience(kind === 'bad-aud' ? 'someone-else' : CLIENT_ID)
      .setIssuedAt(now)
      .setExpirationTime(kind === 'expired' ? now - 3600 : now + 3600)
      .sign(signer);
  };

  const fetchImpl: NonNullable<AbleOidcOptions['fetchImpl']> = async (input, init) => {
    const url = input.toString();
    if (url === DISCOVERY_URL) {
      discoveries += 1;
      if (discoveryDown) throw new Error('offline');
      return Response.json({
        issuer: UPSTREAM_ISSUER,
        ...(padding ? {padding} : {}),
        authorization_endpoint: AUTHORIZE_URL,
        token_endpoint: TOKEN_URL,
        ...(userInfo ? {userinfo_endpoint: userInfoUrl} : {}),
        jwks_uri: JWKS_URL,
        id_token_signing_alg_values_supported: ['RS256', 'HS256', 'none'],
      });
    }
    if (url === JWKS_URL) return Response.json({keys: [publicJwk]});
    if (url === USERINFO_URL && userInfo) {
      userInfoCalls.push(init ?? {});
      return typeof userInfo === 'function' ? userInfo() : Response.json(userInfo);
    }
    if (url === TOKEN_URL) {
      const headers = new Headers(init?.headers);
      const body = new URLSearchParams(String(init?.body ?? ''));
      tokenCalls.push({authorization: headers.get('authorization') ?? '', body});
      if (tokenAnswer) return tokenAnswer(init ?? {});
      const isRefresh = body.get('grant_type') === 'refresh_token';
      if (isRefresh) refreshes += 1;
      return Response.json({
        token_type: 'Bearer',
        access_token: 'upstream-access-token',
        ...(!isRefresh || includeRefreshIdToken ? {id_token: await idToken()} : {}),
        refresh_token: isRefresh
          ? `upstream-refresh-token-rotated-${refreshes}`
          : 'upstream-refresh-token-plaintext',
      });
    }
    throw new Error(`unexpected fetch ${url}`);
  };

  return {
    options: {
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      issuer: UPSTREAM_ISSUER,
      discoveryUrl: DISCOVERY_URL,
      fetchImpl,
      now: () => currentNow,
    },
    tokenCalls,
    setTokenAnswer: (answer) => {
      tokenAnswer = answer;
    },
    setNonce: (value) => {
      nonce = value;
    },
    setTokenKind: (value) => {
      kind = value;
    },
    setSubject: (value) => {
      subject = value;
    },
    setEmail: (value) => {
      email = value;
    },
    setUserInfo: (answer, url = USERINFO_URL) => {
      userInfo = answer;
      userInfoUrl = url;
    },
    userInfoCalls,
    setRefreshIdToken: (included) => {
      includeRefreshIdToken = included;
    },
    setNow: (value) => {
      currentNow = value;
    },
    padDiscovery: () => {
      padding = 'x'.repeat(70_000);
    },
    failDiscovery: () => {
      discoveryDown = true;
    },
    discoveryCalls: () => discoveries,
  };
}

function readAuthorizeLocation(response: Response): URL {
  expect(response.status).toBe(302);
  return new URL(response.headers.get('location') ?? '');
}

async function begin(app: ReturnType<typeof createApp>, handoffState = ''): Promise<URL> {
  const suffix = handoffState ? `?handoff_state=${encodeURIComponent(handoffState)}` : '';
  return readAuthorizeLocation(await app.request(`${API.ableOauthAuthorize}${suffix}`));
}

async function signIn(app: ReturnType<typeof createApp>, idp: IdpHarness): Promise<string> {
  const target = await begin(app);
  idp.setNonce(target.searchParams.get('nonce') ?? '');
  const state = target.searchParams.get('state') ?? '';
  const callback = await app.request(
    `${API.ableOauthCallback}?state=${encodeURIComponent(state)}&code=authorization-code`,
  );
  expect(callback.status).toBe(302);
  const handoff = new URL(callback.headers.get('location') ?? '');
  return new URLSearchParams(handoff.hash.slice(1)).get('token') ?? '';
}

describe('able OIDC relying party', () => {
  it('offers a side-effect-free same-origin capability probe only when mounted', async () => {
    const idp = await idpHarness();
    const app = createApp(store, undefined, new PageHub(), {ableOidc: idp.options});
    const response = await app.request(`${API.ableOauthAuthorize}?probe=1`);
    expect(response.status).toBe(204);
    expect(idp.discoveryCalls()).toBe(0);
  });

  it('is inert unless both confidential-client credentials are supplied', async () => {
    const absent = createApp(store);
    expect((await absent.request(API.ableOauthAuthorize)).status).toBe(404);
    const partial = createApp(store, undefined, new PageHub(), {
      // `createApp` receives the already-resolved all-or-nothing option; an
      // incomplete environment therefore passes no `ableOidc` at all.
      accessToken: 'unrelated',
    });
    expect((await partial.request(API.ableOauthAuthorize)).status).toBe(404);
  });

  it('refuses an able issuer that collides with the default account issuer', async () => {
    const idp = await idpHarness();
    expect(() => createApp(store, undefined, new PageHub(), {
      ableOidc: {...idp.options, issuer: DEFAULT_ACCOUNT_URL},
    })).toThrow('able OIDC issuer must differ from the default account issuer');
  });

  it('builds an S256 authorize redirect with state, nonce, exact scopes, and request-origin callback', async () => {
    const idp = await idpHarness();
    const app = createApp(store, undefined, new PageHub(), {ableOidc: idp.options});
    const target = await begin(app, 'ui-csrf-state');

    expect(target.origin + target.pathname).toBe(AUTHORIZE_URL);
    expect(target.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(target.searchParams.get('response_type')).toBe('code');
    expect(target.searchParams.get('scope')).toBe('openid profile email offline_access');
    expect(target.searchParams.get('redirect_uri')).toBe(
      `http://localhost${API.ableOauthCallback}`,
    );
    expect(target.searchParams.get('code_challenge_method')).toBe('S256');
    expect(target.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(target.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(target.searchParams.get('nonce')).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const db = (store as unknown as {db: {query<T>(sql: string): Promise<T[]>}}).db;
    const [saved] = await db.query<{state_hash: string; code_verifier_ciphertext: string}>(
      'SELECT state_hash, code_verifier_ciphertext FROM able_oidc_states',
    );
    const rawState = target.searchParams.get('state') ?? '';
    expect(saved.state_hash).toBe(createHash('sha256').update(rawState).digest('hex'));
    expect(saved.state_hash).not.toContain(rawState);
    expect(saved.code_verifier_ciphertext).not.toBe(target.searchParams.get('code_challenge'));
  });

  it('does not read an address list of more than 64 KB', async () => {
    const idp = await idpHarness();
    idp.padDiscovery();
    const app = createApp(store, undefined, new PageHub(), {ableOidc: idp.options});
    const response = await app.request(API.ableOauthAuthorize);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({error: 'able discovery is unavailable'});
  });

  it('rejects mismatched state before the token endpoint and consumes a valid state only once', async () => {
    const idp = await idpHarness();
    const app = createApp(store, undefined, new PageHub(), {ableOidc: idp.options});
    const target = await begin(app);
    idp.setNonce(target.searchParams.get('nonce') ?? '');

    const mismatch = await app.request(`${API.ableOauthCallback}?state=wrong&code=code-1`);
    expect(mismatch.status).toBe(400);
    expect(idp.tokenCalls).toHaveLength(0);

    const state = target.searchParams.get('state') ?? '';
    const first = await app.request(
      `${API.ableOauthCallback}?state=${encodeURIComponent(state)}&code=code-1`,
    );
    expect(first.status).toBe(302);
    expect(idp.tokenCalls).toHaveLength(1);
    const replay = await app.request(
      `${API.ableOauthCallback}?state=${encodeURIComponent(state)}&code=code-1`,
    );
    expect(replay.status).toBe(400);
    expect(idp.tokenCalls).toHaveLength(1);
  });

  it('rejects and does not exchange an expired state row', async () => {
    const idp = await idpHarness();
    const app = createApp(store, undefined, new PageHub(), {ableOidc: idp.options});
    const target = await begin(app);
    const db = (store as unknown as {db: {query(sql: string): Promise<unknown>}}).db;
    await db.query('UPDATE able_oidc_states SET expires_at = TIMESTAMPTZ \'2000-01-01\'');
    const state = target.searchParams.get('state') ?? '';
    const callback = await app.request(
      `${API.ableOauthCallback}?state=${encodeURIComponent(state)}&code=late-code`,
    );
    expect(callback.status).toBe(400);
    expect(idp.tokenCalls).toHaveLength(0);
  });

  it('caps the live authorization state table at 5000 rows', async () => {
    const db = (store as unknown as {db: {query(sql: string): Promise<unknown>}}).db;
    await db.query(
      `INSERT INTO able_oidc_states
        (state_hash, code_verifier_ciphertext, code_verifier_iv, nonce, handoff_state, redirect_uri, expires_at)
       SELECT 'flood-' || n, 'ciphertext', 'iv', 'nonce', '', 'http://localhost/callback', now() + INTERVAL '10 minutes'
       FROM generate_series(1, 5000) AS n`,
    );
    const idp = await idpHarness();
    const app = createApp(store, undefined, new PageHub(), {ableOidc: idp.options});

    const response = await app.request(API.ableOauthAuthorize);

    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({error: 'too many pending able sign-in requests'});
  });

  it('exchanges with client_secret_basic + the original verifier, encrypts secrets, and bridges to resolvePrincipal', async () => {
    const idp = await idpHarness();
    const identity = new IdentityService(store, {now: () => NOW});
    const app = createApp(store, undefined, new PageHub(), {
      ableOidc: idp.options,
      identity,
    });
    const target = await begin(app, 'ui-state-123');
    idp.setNonce(target.searchParams.get('nonce') ?? '');
    const state = target.searchParams.get('state') ?? '';
    const callback = await app.request(
      `${API.ableOauthCallback}?state=${encodeURIComponent(state)}&code=authorization-code`,
    );

    expect(callback.status).toBe(302);
    expect(idp.tokenCalls).toHaveLength(1);
    const exchange = idp.tokenCalls[0];
    const encodedSecret = new URLSearchParams({v: CLIENT_SECRET}).toString().slice(2);
    expect(exchange.authorization).toBe(
      `Basic ${Buffer.from(`${CLIENT_ID}:${encodedSecret}`).toString('base64')}`,
    );
    expect(exchange.body.get('grant_type')).toBe('authorization_code');
    expect(exchange.body.get('code')).toBe('authorization-code');
    expect(exchange.body.get('redirect_uri')).toBe(`http://localhost${API.ableOauthCallback}`);
    const verifier = exchange.body.get('code_verifier') ?? '';
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(
      target.searchParams.get('code_challenge'),
    );

    const handoff = new URL(callback.headers.get('location') ?? '');
    const fragment = new URLSearchParams(handoff.hash.slice(1));
    expect(handoff.pathname).toBe('/account/callback');
    expect(fragment.get('state')).toBe('ui-state-123');
    const assertion = fragment.get('token') ?? '';
    const info = await (
      await app.request(API.instance, {headers: {[IDENTITY_HEADER]: assertion}})
    ).json() as {you: Record<string, unknown>};
    expect(info.you).toMatchObject({
      kind: 'user',
      subject: `${UPSTREAM_ISSUER}#able-user-7`,
      issuer: UPSTREAM_ISSUER,
      name: 'Ada Able',
      email: 'ada@example.com',
      verifiedVia: 'jws',
    });
    const config = await store.getInstanceConfig();
    expect(config.emailAuthority).toBe(DEFAULT_ACCOUNT_URL);
    expect(config.trustedIssuers.find((entry) => entry.issuer === UPSTREAM_ISSUER)?.jwks?.keys).toHaveLength(1);

    const db = (store as unknown as {db: {query<T>(sql: string): Promise<T[]>}}).db;
    const [refresh] = await db.query<{token_ciphertext: string; assertion_jti: string}>(
      'SELECT token_ciphertext, assertion_jti FROM able_oidc_refresh_tokens',
    );
    expect(refresh.token_ciphertext).not.toContain('upstream-refresh-token-plaintext');
    expect(refresh.assertion_jti).toBe(decodeJwt(assertion).jti);
    const [key] = await db.query<{private_key_ciphertext: string}>('SELECT private_key_ciphertext FROM able_oidc_bridge_keys');
    expect(key.private_key_ciphertext).not.toContain('PRIVATE');
    const settings = await db.query<{value: string}>('SELECT value::text AS value FROM settings');
    expect(JSON.stringify(settings)).not.toContain(CLIENT_SECRET);
    expect(JSON.stringify(settings)).not.toContain('upstream-refresh-token-plaintext');
  });

  it('renews from a just-expired signed bridge assertion and rotates the consumed refresh token', async () => {
    const idp = await idpHarness();
    const identity = new IdentityService(store, {now: () => NOW + 3_600_001});
    const app = createApp(store, undefined, new PageHub(), {
      ableOidc: idp.options,
      identity,
    });
    const prior = await signIn(app, idp);
    idp.setNow(NOW + 3_600_001);

    const first = await app.request(API.ableOauthRefresh, {
      method: 'POST',
      headers: {authorization: `Bearer ${prior}`},
    });

    expect(first.status).toBe(200);
    const renewed = await first.json() as {identity: string; expiresAt: string};
    expect(renewed.identity).not.toBe(prior);
    expect(renewed.expiresAt).toBe(new Date(NOW + 7_200_001).toISOString());
    expect(idp.tokenCalls).toHaveLength(2);
    expect(idp.tokenCalls[1].body.get('grant_type')).toBe('refresh_token');
    expect(idp.tokenCalls[1].body.get('refresh_token')).toBe('upstream-refresh-token-plaintext');
    expect(idp.tokenCalls[1].body.has('code')).toBe(false);
    expect(idp.tokenCalls[1].authorization).toMatch(/^Basic /);

    const info = await (
      await app.request(API.instance, {headers: {[IDENTITY_HEADER]: renewed.identity}})
    ).json() as {you: Record<string, unknown>};
    expect(info.you).toMatchObject({
      kind: 'user',
      subject: `${UPSTREAM_ISSUER}#able-user-7`,
      email: 'ada@example.com',
    });

    const second = await app.request(API.ableOauthRefresh, {
      method: 'POST',
      headers: {authorization: `Bearer ${renewed.identity}`},
    });
    expect(second.status).toBe(200);
    expect(idp.tokenCalls).toHaveLength(3);
    expect(idp.tokenCalls[2].body.get('refresh_token')).toBe('upstream-refresh-token-rotated-1');

    const db = (store as unknown as {db: {query<T>(sql: string): Promise<T[]>}}).db;
    const [stored] = await db.query<{token_ciphertext: string; assertion_jti: string}>(
      'SELECT token_ciphertext, assertion_jti FROM able_oidc_refresh_tokens',
    );
    expect(stored.token_ciphertext).not.toContain('upstream-refresh-token-rotated-2');
    expect(stored.assertion_jti).toBe(decodeJwt((await second.json() as {identity: string}).identity).jti);
  });

  it('rejects an older still-valid assertion before calling the IdP', async () => {
    const idp = await idpHarness();
    const app = createApp(store, undefined, new PageHub(), {ableOidc: idp.options});
    const older = await signIn(app, idp);
    const newer = await signIn(app, idp);
    expect(decodeJwt(older).jti).not.toBe(decodeJwt(newer).jti);
    expect(idp.tokenCalls).toHaveLength(2);

    const response = await app.request(API.ableOauthRefresh, {
      method: 'POST',
      headers: {authorization: `Bearer ${older}`},
    });

    expect(response.status).toBe(401);
    expect(idp.tokenCalls).toHaveLength(2);
  });

  it('carries prior verified claims when refresh returns no ID token', async () => {
    const idp = await idpHarness();
    const app = createApp(store, undefined, new PageHub(), {ableOidc: idp.options});
    const prior = await signIn(app, idp);
    idp.setRefreshIdToken(false);

    const response = await app.request(API.ableOauthRefresh, {
      method: 'POST',
      headers: {authorization: `Bearer ${prior}`},
    });

    expect(response.status).toBe(200);
    const renewed = await response.json() as {identity: string};
    const info = await (
      await app.request(API.instance, {headers: {[IDENTITY_HEADER]: renewed.identity}})
    ).json() as {you: Record<string, unknown>};
    expect(info.you).toMatchObject({name: 'Ada Able', email: 'ada@example.com'});
    expect(idp.tokenCalls[1].body.get('grant_type')).toBe('refresh_token');
  });

  it('binds refresh to the verified prior assertion and rejects replay or a changed upstream subject', async () => {
    const idp = await idpHarness();
    const app = createApp(store, undefined, new PageHub(), {ableOidc: idp.options});
    const prior = await signIn(app, idp);

    const forged = await app.request(API.ableOauthRefresh, {
      method: 'POST',
      headers: {authorization: 'Bearer not-a-signed-bridge-assertion'},
    });
    expect(forged.status).toBe(401);
    expect(await forged.json()).toEqual({error: 'able session could not be renewed'});
    expect(idp.tokenCalls).toHaveLength(1);

    idp.setSubject('different-user');
    const mismatch = await app.request(API.ableOauthRefresh, {
      method: 'POST',
      headers: {authorization: `Bearer ${prior}`},
    });
    expect(mismatch.status).toBe(401);
    expect(await mismatch.json()).toEqual({error: 'able session could not be renewed'});
    expect(idp.tokenCalls).toHaveLength(2);

    idp.setSubject('able-user-7');
    const replay = await app.request(API.ableOauthRefresh, {
      method: 'POST',
      headers: {authorization: `Bearer ${prior}`},
    });
    expect(replay.status).toBe(401);
    expect(idp.tokenCalls).toHaveLength(2);
  });

  it('rejects an assertion beyond the bounded expiry grace before consuming its refresh token', async () => {
    const idp = await idpHarness();
    const app = createApp(store, undefined, new PageHub(), {ableOidc: idp.options});
    const prior = await signIn(app, idp);
    idp.setNow(NOW + 3_600_000 + 5 * 60_000 + 1);

    const response = await app.request(API.ableOauthRefresh, {
      method: 'POST',
      headers: {authorization: `Bearer ${prior}`},
    });

    expect(response.status).toBe(401);
    expect(idp.tokenCalls).toHaveLength(1);
    const db = (store as unknown as {db: {query<T>(sql: string): Promise<T[]>}}).db;
    expect(await db.query('SELECT token_ciphertext FROM able_oidc_refresh_tokens')).toHaveLength(1);
  });

  it('deletes the stored refresh token on authenticated sign-out cleanup', async () => {
    const idp = await idpHarness();
    const app = createApp(store, undefined, new PageHub(), {ableOidc: idp.options});
    const prior = await signIn(app, idp);

    const removed = await app.request(API.ableOauthRefresh, {
      method: 'DELETE',
      headers: {authorization: `Bearer ${prior}`},
    });

    expect(removed.status).toBe(204);
    const retry = await app.request(API.ableOauthRefresh, {
      method: 'POST',
      headers: {authorization: `Bearer ${prior}`},
    });
    expect(retry.status).toBe(401);
    expect(idp.tokenCalls).toHaveLength(1);
  });

  it('rate-limits forged refresh attempts before token lookup or upstream exchange', async () => {
    const idp = await idpHarness();
    const app = createApp(store, undefined, new PageHub(), {ableOidc: idp.options});

    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await app.request(API.ableOauthRefresh, {
        method: 'POST',
        headers: {authorization: `Bearer forged-${attempt}`},
      });
      expect(response.status).toBe(401);
    }
    const limited = await app.request(API.ableOauthRefresh, {
      method: 'POST',
      headers: {authorization: 'Bearer forged-over-limit'},
    });

    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    expect(await limited.json()).toEqual({error: 'too many able session requests'});
    expect(idp.tokenCalls).toHaveLength(0);
  });

  it('lets a person sign out after too many renewals, and limits sign-outs by themselves', async () => {
    const idp = await idpHarness();
    const app = createApp(store, undefined, new PageHub(), {ableOidc: idp.options});
    const assertion = await signIn(app, idp);
    const ask = async (method: string, token: string): Promise<number> =>
      (await app.request(API.ableOauthRefresh, {method, headers: {authorization: `Bearer ${token}`}})).status;
    for (let attempt = 0; attempt < 31; attempt += 1) await ask('POST', 'forged');
    expect(await ask('POST', assertion)).toBe(429);
    expect(await ask('DELETE', assertion)).toBe(204);
    const db = (store as unknown as {db: {query(sql: string): Promise<unknown[]>}}).db;
    expect(await db.query('SELECT 1 FROM able_oidc_refresh_tokens')).toHaveLength(0);
    for (let attempt = 1; attempt < 30; attempt += 1) await ask('DELETE', 'forged');
    expect(await ask('DELETE', assertion)).toBe(429);
  });

  it('does not replace an existing same-issuer JWKS URL with the bridge key', async () => {
    const config = await store.getInstanceConfig();
    await store.updateInstanceConfig({
      trustedIssuers: [...config.trustedIssuers, {issuer: UPSTREAM_ISSUER, jwksUrl: JWKS_URL}],
    });
    const idp = await idpHarness();
    const app = createApp(store, undefined, new PageHub(), {ableOidc: idp.options});
    const target = await begin(app);
    idp.setNonce(target.searchParams.get('nonce') ?? '');
    const state = target.searchParams.get('state') ?? '';

    const callback = await app.request(
      `${API.ableOauthCallback}?state=${encodeURIComponent(state)}&code=authorization-code`,
    );

    expect(callback.status).toBe(502);
    expect(await callback.json()).toEqual({error: 'able OIDC issuer conflicts with a configured JWKS URL'});
    expect(idp.tokenCalls).toHaveLength(1);
    const retained = (await store.getInstanceConfig()).trustedIssuers.find((entry) => entry.issuer === UPSTREAM_ISSUER);
    expect(retained).toMatchObject({jwksUrl: JWKS_URL});
    expect(retained?.jwks).toBeUndefined();
    expect(await store.getAbleOidcBridgeKey(UPSTREAM_ISSUER)).toBeNull();
  });

  describe('the key for able sign-ins', () => {
    const LOCAL = {[LOCAL_OWNER_HEADER]: 'able-key-secret'};
    const ABLE_OWNER = `${UPSTREAM_ISSUER}#able-user-7`;
    const db = () => (store as unknown as {db: {query(sql: string, values?: unknown[]): Promise<unknown>}}).db;
    /** As an earlier version can have left the list. */
    const stored = (entry: TrustedIssuerConfig) => db().query(
      'UPDATE settings SET value = jsonb_set(value, \'{trustedIssuers}\', $1::jsonb) WHERE key = \'instance\'', [JSON.stringify([{issuer: DEFAULT_ACCOUNT_URL}, entry])],
    );

    async function library(claimed: boolean) {
      const other = await mintIdentityKeypair('other');
      const idp = await idpHarness();
      const identity = new IdentityService(store, {now: () => NOW, fetchImpl: async () => Response.json({keys: [other.publicJwk]})});
      const app = createApp(store, undefined, new PageHub(), {ableOidc: idp.options, identity, localOwnerSecret: 'able-key-secret'});
      const person = await signIn(app, idp);
      if (claimed) await store.claimOwnership(ABLE_OWNER);
      const notAble = await signIdentity(other.privateKey, {
        iss: UPSTREAM_ISSUER, sub: 'able-user-7', name: 'Ada', jti: 'j', iat: Math.floor(NOW / 1000), exp: Math.floor(NOW / 1000) + 3600,
      }, other.publicJwk.kid);
      const status = async (assertion: string) => (await app.request(API.instance, {headers: {[IDENTITY_HEADER]: assertion}})).status;
      const change = (patch: unknown) => app.request(API.instance, {
        method: 'PUT', headers: {'content-type': 'application/json', 'x-openbook-client': '1', ...LOCAL}, body: JSON.stringify(patch),
      });
      return {app, idp, person, notAble, status, change, jwks: {keys: [other.publicJwk]}};
    }

    it.each([['before', false], ['after', true]])('is the one this server keeps, %s a claim, whatever the library has stored', async (_, claimed) => {
      const {app, idp, person, notAble, status, jwks} = await library(claimed);
      const revocations = {iss: UPSTREAM_ISSUER, revocations: [{sub: 'able-user-7', since: Math.floor(NOW / 1000) + 10}]};
      for (const entry of [{jwks}, {jwksUrl: JWKS_URL}, {jwks, revocations}, {}]) {
        await stored({issuer: UPSTREAM_ISSUER, ...entry});
        expect(await status(person), JSON.stringify(entry)).toBe(200);
        expect(await status(notAble), JSON.stringify(entry)).toBe(401);
      }
      await stored({issuer: UPSTREAM_ISSUER, jwksUrl: JWKS_URL});
      expect(await status(await signIn(app, idp))).toBe(200);
    });

    it('can\'t be set in the list of sign-in services, which can name able or leave it out', async () => {
      const {person, status, change, jwks} = await library(false);
      const before = await store.getInstanceConfig();
      const list = (...entries: unknown[]) => ({trustedIssuers: [{issuer: DEFAULT_ACCOUNT_URL}, ...entries]});
      for (const entry of [{jwks}, {jwksUrl: JWKS_URL}, {revocations: {iss: UPSTREAM_ISSUER, revocations: []}}]) {
        const refused = await change(list({issuer: UPSTREAM_ISSUER, ...entry}));
        expect(refused.status).toBe(400);
        expect(await refused.text()).toContain(`this server keeps the key for ${UPSTREAM_ISSUER} itself`);
      }
      expect(await store.getInstanceConfig()).toEqual(before);

      expect((await change(list())).status).toBe(200);
      expect(await status(person)).toBe(401);
      expect((await change(list({issuer: UPSTREAM_ISSUER}))).status).toBe(200);
      expect(await status(person)).toBe(200);
    });

    it('doesn\'t keep a list with an older entry from being sent again', async () => {
      const {change, jwks} = await library(true);
      await stored({issuer: UPSTREAM_ISSUER, jwks});
      const {trustedIssuers} = await store.getInstanceConfig();
      expect((await change({trustedIssuers: [...trustedIssuers, {issuer: 'https://sign-in.example', jwks}]})).status).toBe(200);
    });
  });

  describe('a sign-in that fails in the browser', () => {
    const HTML = {headers: {accept: 'text/html,application/xhtml+xml'}};
    const mount = (idp: IdpHarness): ReturnType<typeof createApp> => createApp(store, undefined, new PageHub(), {ableOidc: idp.options});
    const problem = (response: Response): string | null => {
      expect(response.status).toBe(302);
      return response.headers.get('location');
    };

    it('goes to the return page with one of our own words and nothing from the request', async () => {
      const idp = await idpHarness();
      const app = mount(idp);
      const state = (await begin(app, 'app-state')).searchParams.get('state') ?? '';
      const cancelled = await app.request(
        `${API.ableOauthCallback}?error=access_denied&error_description=%3Cb%3Ehello%3C/b%3E&state=${state}`, HTML,
      );
      // The app's own state comes back, so that the app stops waiting.
      expect(problem(cancelled)).toBe('/account/callback#error=cancelled&state=app-state');
      expect(problem(await app.request(`${API.ableOauthCallback}?error=//evil.test`, HTML))).toBe('/account/callback#error=failed');
      expect(problem(await app.request(`${API.ableOauthCallback}?error=temporarily_unavailable`, HTML))).toBe('/account/callback#error=unavailable');
      // Cancelling ended that sign-in: its state no longer takes a code.
      expect(problem(await app.request(`${API.ableOauthCallback}?state=${state}&code=late`, HTML))).toBe('/account/callback#error=expired');
      expect(idp.tokenCalls).toHaveLength(0);
    });

    it.each(['error=', 'error=&code=c', ''])('ends a sign-in that comes back without a code (%j)', async (query) => {
      const idp = await idpHarness();
      const app = mount(idp);
      const state = (await begin(app)).searchParams.get('state') ?? '';
      expect(problem(await app.request(`${API.ableOauthCallback}?state=${state}&${query}`, HTML))).toBe('/account/callback#error=failed');
      expect(problem(await app.request(`${API.ableOauthCallback}?state=${state}&code=late`, HTML))).toBe('/account/callback#error=expired');
      expect(idp.tokenCalls).toHaveLength(0);
    });

    it('tells a token that could not be checked from a service that is away', async () => {
      const idp = await idpHarness();
      const app = mount(idp);
      const target = await begin(app, 'a&token=b');
      idp.setNonce(target.searchParams.get('nonce') ?? '');
      idp.setTokenKind('bad-sig');
      expect(problem(await app.request(`${API.ableOauthCallback}?state=${target.searchParams.get('state')}&code=c`, HTML)))
        .toBe('/account/callback#error=failed&state=a%26token%3Db');
      const away = await idpHarness();
      away.failDiscovery();
      expect(problem(await mount(away).request(API.ableOauthAuthorize, HTML))).toBe('/account/callback#error=unavailable');
    });

    it('still answers other callers with JSON', async () => {
      const response = await mount(await idpHarness()).request(`${API.ableOauthCallback}?error=access_denied`);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({error: 'able authorization was not completed'});
    });
  });

  describe('email', () => {
    const you = async (app: ReturnType<typeof createApp>, assertion: string): Promise<Record<string, unknown>> =>
      (await (await app.request(API.instance, {headers: {[IDENTITY_HEADER]: assertion}})).json() as {you: Record<string, unknown>}).you;
    const mount = (idp: IdpHarness): ReturnType<typeof createApp> => createApp(store, undefined, new PageHub(), {
      ableOidc: idp.options,
      identity: new IdentityService(store, {now: () => NOW}),
    });

    it('signs in a person whose ID token carries no email', async () => {
      const idp = await idpHarness();
      idp.setEmail('absent');
      const app = mount(idp);
      const person = await you(app, await signIn(app, idp));
      expect(person).toMatchObject({kind: 'user', subject: `${UPSTREAM_ISSUER}#able-user-7`, verifiedVia: 'jws'});
      expect(person.email).toBeUndefined();
    });

    it('passes on an email the service has confirmed', async () => {
      const idp = await idpHarness();
      const app = mount(idp);
      expect(await you(app, await signIn(app, idp))).toMatchObject({name: 'Ada Able', email: 'ada@example.com'});
    });

    for (const answer of ['unconfirmed', 'unstated', 'confirmed-as-text'] as const) {
      it(`leaves out an email that is ${answer}, and still signs in`, async () => {
        const idp = await idpHarness();
        idp.setEmail(answer);
        const app = mount(idp);
        const person = await you(app, await signIn(app, idp));
        expect(person).toMatchObject({name: 'Ada Able', subject: `${UPSTREAM_ISSUER}#able-user-7`});
        expect(person.email).toBeUndefined();
      });
    }

    it('drops the email on renewal once it is no longer confirmed', async () => {
      const idp = await idpHarness();
      const app = mount(idp);
      const prior = await signIn(app, idp);
      idp.setEmail('unconfirmed');
      const response = await app.request(API.ableOauthRefresh, {method: 'POST', headers: {authorization: `Bearer ${prior}`}});
      expect(response.status).toBe(200);
      expect((await you(app, (await response.json() as {identity: string}).identity)).email).toBeUndefined();
    });

    it('keeps a confirmed email for a day of renewals without an ID token, and the session for longer', async () => {
      const idp = await idpHarness();
      let now = NOW;
      const app = createApp(store, undefined, new PageHub(), {
        ableOidc: idp.options,
        identity: new IdentityService(store, {now: () => now}),
      });
      let assertion = await signIn(app, idp);
      const renewAt = async (hours: number): Promise<unknown> => {
        now = NOW + hours * 3_600_000;
        idp.setNow(now);
        const response = await app.request(API.ableOauthRefresh, {method: 'POST', headers: {authorization: `Bearer ${assertion}`}});
        expect(response.status).toBe(200);
        assertion = (await response.json() as {identity: string}).identity;
        const person = await you(app, assertion);
        expect(person).toMatchObject({subject: `${UPSTREAM_ISSUER}#able-user-7`, verifiedVia: 'jws'});
        return person.email;
      };
      idp.setRefreshIdToken(false);
      for (let hour = 1; hour < 24; hour += 1) expect(await renewAt(hour)).toBe('ada@example.com');
      expect(await renewAt(24)).toBeUndefined();
      expect(await renewAt(25)).toBeUndefined();
      // An ID token that confirms it brings the email back and starts another day.
      idp.setRefreshIdToken(true);
      expect(await renewAt(26)).toBe('ada@example.com');
      idp.setRefreshIdToken(false);
      expect(await renewAt(27)).toBe('ada@example.com');
    });

    it('does not carry over an email from an assertion that never recorded it as confirmed', async () => {
      const idp = await idpHarness();
      const app = mount(idp);
      const prior = decodeJwt(await signIn(app, idp));
      // The assertion an earlier release minted: an email, and nothing about it.
      const service = new AbleOidcService(store, idp.options);
      const bridge = await (service as unknown as {bridgeKey(): Promise<{publicJwk: Jwk; privateKey: string}>}).bridgeKey();
      const earlier = await signIdentity(bridge.privateKey, {
        iss: UPSTREAM_ISSUER, sub: 'able-user-7', name: 'Ada Able', email: 'ada@example.com',
        iat: prior.iat, exp: prior.exp, jti: prior.jti,
      }, bridge.publicJwk.kid);
      idp.setRefreshIdToken(false);
      const response = await app.request(API.ableOauthRefresh, {method: 'POST', headers: {authorization: `Bearer ${earlier}`}});
      expect(response.status).toBe(200);
      const person = await you(app, (await response.json() as {identity: string}).identity);
      expect(person).toMatchObject({name: 'Ada Able'});
      expect(person.email).toBeUndefined();
    });
  });

  describe('a name and email from the userinfo endpoint', () => {
    const SUBJECT = `${UPSTREAM_ISSUER}#able-user-7`;
    const mount = (idp: IdpHarness): ReturnType<typeof createApp> => createApp(store, undefined, new PageHub(), {ableOidc: idp.options});
    const renew = async (app: ReturnType<typeof createApp>, assertion: string): Promise<string> => {
      const response = await app.request(API.ableOauthRefresh, {method: 'POST', headers: {authorization: `Bearer ${assertion}`}});
      expect(response.status).toBe(200);
      return (await response.json() as {identity: string}).identity;
    };
    /** Signs in with an ID token that has neither, as able's does. */
    const signInWith = async (answer: UserInfoAnswer, url?: string) => {
      const idp = await idpHarness();
      idp.setEmail('absent');
      idp.setUserInfo(answer, url);
      const app = mount(idp);
      const assertion = await signIn(app, idp);
      return {idp, app, assertion, claims: decodeJwt(assertion)};
    };

    it('are passed on, and the access token goes to that address only', async () => {
      const {idp, app, assertion, claims} = await signInWith(ADA);
      expect(claims).toMatchObject({sub: 'able-user-7', name: 'Ada Able', email: 'ADA@EXAMPLE.COM'});
      expect(idp.userInfoCalls).toHaveLength(1);
      expect(idp.userInfoCalls[0].redirect).toBe('error');
      expect(new Headers(idp.userInfoCalls[0].headers).get('authorization')).toBe('Bearer upstream-access-token');
      expect(JSON.stringify(claims)).not.toContain('upstream-access-token');
      const {you} = await (await app.request(API.instance, {headers: {[IDENTITY_HEADER]: assertion}})).json() as {you: object};
      expect(you).toMatchObject({name: 'Ada Able', email: 'ada@example.com', subject: SUBJECT});
    });

    for (const [what, more] of [
      ['unconfirmed', {email_verified: false}],
      ['confirmed only as text', {email_verified: 'true'}],
      ['not said to be confirmed', {email_verified: undefined}],
    ] as const) {
      it(`leave out an email that is ${what}`, async () => {
        const {claims} = await signInWith({...ADA, ...more});
        expect(claims.name).toBe('Ada Able');
        expect(claims.email).toBeUndefined();
        expect(claims.email_confirmed_at).toBeUndefined();
      });
    }

    it('never overrule an ID token that says the email is not confirmed', async () => {
      const idp = await idpHarness();
      idp.setEmail('unconfirmed');
      idp.setUserInfo(ADA);
      expect(decodeJwt(await signIn(mount(idp), idp)).email).toBeUndefined();
    });

    it('count only for the person who signed in', async () => {
      for (const sub of ['somebody-else', undefined]) {
        const {claims} = await signInWith({...ADA, sub});
        expect(claims.sub).toBe('able-user-7');
        expect(claims.name).toBeUndefined();
        expect(claims.email).toBeUndefined();
      }
    });

    it('are not needed for signing in', async () => {
      const failures: UserInfoAnswer[] = [
        () => new Response(null, {status: 503}),
        () => new Response('not json'),
        () => Response.json(null),
        () => { throw new TypeError('redirected'); },
      ];
      for (const failure of failures) expect((await signInWith(failure)).claims).toMatchObject({sub: 'able-user-7'});
      // An address that can't be used is never asked.
      const {idp, claims} = await signInWith(ADA, 'http://able.test/userinfo');
      expect(claims.name).toBeUndefined();
      expect(idp.userInfoCalls).toHaveLength(0);
    });

    it('keep a name on one line and free of direction marks', async () => {
      const {claims} = await signInWith({...ADA, name: `  Ada\n\u202eAble\u2066 ${'x'.repeat(400)}`});
      expect(claims.name).toMatch(/^Ada Able x+$/);
      expect([...String(claims.name)]).toHaveLength(200);
    });

    it('are left out of a name when nobody can see them, and kept where writing needs them', async () => {
      const names: Array<[string, string | undefined]> = [
        // Nothing to see, or nothing but marks without a letter.
        ['\u200b\u200d\u2060\ufeff', undefined],
        ['\u3164', undefined],
        ['\u2800 \u00ad\u115f', undefined],
        ['\u0301', undefined],
        // Hidden characters inside a name.
        ['Ow\u00adn\u200be\u200dr\u200c', 'Owner'],
        ['Ada\u3164\ufe0f\u{e0041}\u{e0042} Able\ud800', 'Ada Able'],
        // A joiner between Persian letters and after a virama, also at a word's end.
        ['\u0639\u0644\u06cc\u200c\u0631\u0636\u0627', '\u0639\u0644\u06cc\u200c\u0631\u0636\u0627'],
        ['\u0d05\u0d28\u0d4d\u200d', '\u0d05\u0d28\u0d4d\u200d'],
        ['\u0dc1\u0dca\u200d\u0dbb\u0dd3', '\u0dc1\u0dca\u200d\u0dbb\u0dd3'],
        ['\u0639\u0644\u06cc\u200c', '\u0639\u0644\u06cc'],
        // The registered form of a Han character, and only one mark for it.
        ['\u845b\u{e0100}\u{e0101}\u57ce', '\u845b\u{e0100}\u57ce'],
        // Emoji made of several characters.
        ['Ada \u{1f469}\u200d\u{1f469}\u200d\u{1f467}', 'Ada \u{1f469}\u200d\u{1f469}\u200d\u{1f467}'],
        ['Ada \u2764\ufe0f', 'Ada \u2764\ufe0f'],
        ['\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}', '\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}'],
        // Shortened in the middle of one: no joiner is left over.
        [`${'x'.repeat(198)}\u{1f469}\u200d\u{1f467}`, `${'x'.repeat(198)}\u{1f469}`],
        ['Zo\u0308e O\u2019Brien-\u674e', 'Zo\u0308e O\u2019Brien-\u674e'],
      ];
      const {idp, app, assertion} = await signInWith(ADA);
      let current = assertion;
      for (const [name, expected] of names) {
        idp.setUserInfo({...ADA, name});
        current = await renew(app, current);
        expect(decodeJwt(current).name).toBe(expected);
      }
    });

    it('ignore an email that is too long or not one plain address, and still sign in', async () => {
      const longest = `${'a'.repeat(64)}@${'b'.repeat(251)}.org`;
      expect(longest).toHaveLength(320);
      expect((await signInWith({...ADA, email: longest})).claims.email).toBe(longest);

      const {idp, app, assertion} = await signInWith(ADA);
      let current = assertion;
      for (const email of [
        `a${longest}`, `${'a'.repeat(20_000)}@example.com`, '', ' ada@example.com', 'ada@example.com\n',
        'ada\u0000@example.com', 'ada\u202e@example.com', 'ada\u200b@example.com', 'ada\u3164@example.com',
      ]) {
        idp.setUserInfo({...ADA, email});
        current = await renew(app, current);
        expect(decodeJwt(current)).toMatchObject({sub: 'able-user-7', name: 'Ada Able'});
        expect(decodeJwt(current).email).toBeUndefined();
        expect(current.length).toBeLessThan(2_000);
      }
    });

    it('are read up to 64 KB, and no further', async () => {
      const answer = (size: number) => () => new Response(JSON.stringify({...ADA, more: ''}).replace(
        '"more":""', `"more":"${'x'.repeat(size)}"`,
      ));
      expect((await signInWith(answer(60_000))).claims.name).toBe('Ada Able');
      expect((await signInWith(answer(70_000))).claims.name).toBeUndefined();

      // An answer without an end is given up, not read until the time is over.
      let sent = 0;
      let stopped = false;
      const {claims} = await signInWith(() => new Response(new ReadableStream<Uint8Array>({
        pull: (controller) => {
          sent += 1;
          controller.enqueue(new Uint8Array(16 * 1024).fill(0x20));
        },
        cancel: () => {
          stopped = true;
        },
      })));
      expect(claims).toMatchObject({sub: 'able-user-7'});
      expect(claims.name).toBeUndefined();
      expect(stopped).toBe(true);
      expect(sent).toBeLessThan(10);
    });

    it('stay for a day while renewals get no answer, and follow a changed answer at once', async () => {
      const {idp, app, assertion} = await signInWith(ADA);
      let current = assertion;
      const at = async (hours: number): Promise<Record<string, unknown>> => {
        idp.setNow(NOW + hours * 3_600_000);
        current = await renew(app, current);
        return decodeJwt(current);
      };
      idp.setUserInfo(() => new Response(null, {status: 503}));
      for (let hour = 1; hour < 24; hour += 1) expect((await at(hour)).email).toBe('ADA@EXAMPLE.COM');
      expect(await at(24)).toMatchObject({name: 'Ada Able'});
      expect(decodeJwt(current).email).toBeUndefined();

      // The answer alone is enough: a renewal need not bring an ID token.
      idp.setRefreshIdToken(false);
      idp.setUserInfo({...ADA, name: 'Ada B.', email: 'new@example.com'});
      expect(await at(25)).toMatchObject({name: 'Ada B.', email: 'new@example.com'});
      idp.setUserInfo({...ADA, email_verified: false});
      expect((await at(26)).email).toBeUndefined();
    });
  });

  describe('requests with the client secret', () => {
    const mount = (idp: IdpHarness): ReturnType<typeof createApp> => createApp(store, undefined, new PageHub(), {ableOidc: idp.options});
    const ask = (app: ReturnType<typeof createApp>, assertion: string, method = 'POST') =>
      app.request(API.ableOauthRefresh, {method, headers: {authorization: `Bearer ${assertion}`}});
    const renewed = async (response: Response): Promise<string> => {
      expect(response.status).toBe(200);
      return (await response.json() as {identity: string}).identity;
    };
    const storedTokens = (): Promise<unknown[]> =>
      (store as unknown as {db: {query(sql: string): Promise<unknown[]>}}).db.query('SELECT 1 FROM able_oidc_refresh_tokens');
    /** An answer that waits until it is let go. */
    const held = () => {
      let release = (): void => {};
      let arrived = (): void => {};
      const asked = new Promise<void>((resolve) => { arrived = resolve; });
      const wait = new Promise<void>((resolve) => { release = resolve; });
      return {asked, release, hold: async () => { arrived(); await wait; }};
    };

    it('are never passed on to another address, and end after ten seconds', async () => {
      const seen: string[] = [];
      const server = createServer((request, response) => {
        seen.push(request.url ?? '');
        if (request.url === '/moved') response.writeHead(307, {location: '/elsewhere'}).end();
        // Every other address stays silent.
      });
      await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
      const limits: number[] = [];
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
        limits.push(ms);
        return timeout(ms === 10_000 ? 300 : ms);
      });
      try {
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const idp = await idpHarness();
        const app = mount(idp);
        const assertion = await signIn(app, idp);
        for (const path of ['/moved', '/silent']) {
          idp.setTokenAnswer((init) => fetch(base + path, init));
          const state = (await begin(app)).searchParams.get('state') ?? '';
          const callback = await app.request(`${API.ableOauthCallback}?state=${state}&code=code`);
          expect(callback.status).toBe(502);
          expect(await callback.json()).toEqual({error: 'able token exchange failed'});
          expect((await ask(app, assertion)).status).toBe(502);
        }
        expect(seen).toEqual(['/moved', '/moved', '/silent', '/silent']);
        expect(limits.filter((ms) => ms === 10_000)).toHaveLength(5);
        expect(limits.filter((ms) => ms === 5_000).length).toBeGreaterThan(0);
        // The session is still there once able answers again.
        idp.setTokenAnswer(null);
        await renewed(await ask(app, assertion));
      } finally {
        vi.restoreAllMocks();
        server.closeAllConnections();
        server.close();
      }
    });

    it('keep the session when able fails, and end it when able says it is over', async () => {
      const idp = await idpHarness();
      const app = mount(idp);
      const assertion = await signIn(app, idp);
      const failures: Array<() => Response> = [
        () => { throw new TypeError('offline'); },
        () => new Response('busy', {status: 503}),
        () => Response.json({error: 'invalid_grant'}, {status: 500}),
        () => Response.json({error: 'invalid_client'}, {status: 401}),
        () => new Response(null, {status: 429}),
        () => new Response('not json'),
        () => Response.json(null),
        () => new Response(`"${'x'.repeat(70_000)}"`),
      ];
      for (const failure of failures) {
        idp.setTokenAnswer(failure);
        expect((await ask(app, assertion)).status).toBe(502);
      }
      idp.setTokenAnswer(null);
      const next = await renewed(await ask(app, assertion));
      expect(idp.tokenCalls.at(-1)?.body.get('refresh_token')).toBe('upstream-refresh-token-plaintext');
      // Renewed, so the earlier assertion can't be used for it again.
      expect((await ask(app, assertion)).status).toBe(401);

      idp.setTokenAnswer(() => Response.json({error: 'invalid_grant'}, {status: 400}));
      expect((await ask(app, next)).status).toBe(401);
      expect(await storedTokens()).toHaveLength(0);
    });

    it('go on with the newest refresh token when a renewal fails after it arrived', async () => {
      const idp = await idpHarness();
      const app = mount(idp);
      const assertion = await signIn(app, idp);
      idp.setTokenKind('bad-sig');
      expect((await ask(app, assertion)).status).toBe(502);
      idp.setTokenKind('valid');
      await renewed(await ask(app, assertion));
      expect(idp.tokenCalls.at(-1)?.body.get('refresh_token')).toBe('upstream-refresh-token-rotated-1');
    });

    it('are sent once for two windows that renew at the same time', async () => {
      const idp = await idpHarness();
      const app = mount(idp);
      const assertion = await signIn(app, idp);
      const slow = held();
      idp.setTokenAnswer(async () => {
        await slow.hold();
        return Response.json({refresh_token: 'next'});
      });
      const first = ask(app, assertion);
      await slow.asked;
      const second = ask(app, assertion);
      // Long enough for the second one to have been turned away.
      await Promise.race([second, new Promise((resolve) => { setTimeout(resolve, 200); })]);
      slow.release();
      expect(await renewed(await second)).toBe(await renewed(await first));
      expect(idp.tokenCalls).toHaveLength(2);
    });

    it('leave nothing behind for somebody who signs out meanwhile', async () => {
      for (const answer of [() => Response.json({refresh_token: 'next'}), () => new Response(null, {status: 503})]) {
        const idp = await idpHarness();
        const app = mount(idp);
        const assertion = await signIn(app, idp);
        const slow = held();
        idp.setTokenAnswer(async () => {
          await slow.hold();
          return answer();
        });
        const renewal = ask(app, assertion);
        await slow.asked;
        expect((await ask(app, assertion, 'DELETE')).status).toBe(204);
        slow.release();
        expect((await renewal).ok).toBe(false);
        expect(await storedTokens()).toHaveLength(0);
      }
    });

    it('do not replace the session of a new sign-in', async () => {
      const idp = await idpHarness();
      const app = mount(idp);
      const assertion = await signIn(app, idp);
      const slow = held();
      idp.setTokenAnswer(async () => {
        await slow.hold();
        return Response.json({refresh_token: 'next'});
      });
      const renewal = ask(app, assertion);
      await slow.asked;
      idp.setTokenAnswer(null);
      const newer = await signIn(app, idp);
      slow.release();
      // The earlier session is over: a key for it could never be renewed again.
      expect((await renewal).status).toBe(401);
      await renewed(await ask(app, newer));
      expect(idp.tokenCalls.at(-1)?.body.get('refresh_token')).toBe('upstream-refresh-token-plaintext');
    });
  });

  describe('email invitations', () => {
    const PAGE_DATA = {editorjs: {blocks: []}, values: [], names: []};

    /** A claimed library with a page shared by email, and the person it was shared with. */
    async function sharedLibrary(emailAuthority?: string): Promise<{
      app: ReturnType<typeof createApp>; idp: IdpHarness; page: string; invited: string; owner: string;
    }> {
      const keys = await mintIdentityKeypair('account');
      const idp = await idpHarness();
      await store.updateInstanceConfig({
        trustedIssuers: [{issuer: DEFAULT_ACCOUNT_URL}, ...(emailAuthority ? [{issuer: emailAuthority}] : [])],
        ownerSubject: `${DEFAULT_ACCOUNT_URL}#owner`,
        ...(emailAuthority ? {emailAuthority} : {}),
      });
      const page = (await store.upsertPage({name: `shared-${seq}`, data: PAGE_DATA})).id;
      await store.setPageVisibility(page, 'restricted');
      const sign = (sub: string, email: string): Promise<string> => signIdentity(keys.privateKey, {
        iss: DEFAULT_ACCOUNT_URL, sub, name: sub, email, jti: `jti-${sub}`,
        iat: Math.floor(NOW / 1000), exp: Math.floor(NOW / 1000) + 3600,
      }, keys.publicJwk.kid);
      const app = createApp(store, undefined, new PageHub(), {
        ableOidc: idp.options,
        identity: new IdentityService(store, {now: () => NOW, ...accountKeys({keys: [keys.publicJwk]})}),
      });
      return {app, idp, page, invited: await sign('dora', 'dora@example.com'), owner: await sign('owner', 'owner@example.com')};
    }
    const share = (app: ReturnType<typeof createApp>, page: string, owner: string, invitee: string): Promise<Response> =>
      Promise.resolve(app.request(`/api/pages/${page}/acl`, {
        method: 'POST',
        headers: {'content-type': 'application/json', 'x-openbook-client': '1', [IDENTITY_HEADER]: owner},
        body: JSON.stringify({invitee, level: 'read'}),
      }));
    const open = async (app: ReturnType<typeof createApp>, page: string, assertion: string): Promise<number> =>
      (await app.request(`/api/pages/${page}`, {headers: {[IDENTITY_HEADER]: assertion}})).status;

    it('still opens for the person invited, after somebody signs in with able', async () => {
      const {app, idp, page, invited, owner} = await sharedLibrary();
      expect((await share(app, page, owner, 'dora@example.com')).status).toBe(201);
      idp.setEmail('absent');
      await signIn(app, idp);
      expect((await store.getInstanceConfig()).emailAuthority).toBe(DEFAULT_ACCOUNT_URL);
      expect(await open(app, page, invited)).toBe(200);
    });

    it('is not accepted by an able identity, even one with the same confirmed email', async () => {
      const {app, idp, page, invited, owner} = await sharedLibrary();
      expect((await share(app, page, owner, 'ada@example.com')).status).toBe(201);
      expect(await open(app, page, await signIn(app, idp))).toBe(404);
      expect((await store.getPageAcl(page))[0]).toMatchObject({email: 'ada@example.com', subject: null});
      expect(await open(app, page, invited)).toBe(404);
    });

    it('treats an email from the userinfo endpoint like one from the ID token', async () => {
      for (const [authority, status] of [[undefined, 404], [UPSTREAM_ISSUER, 200]] as const) {
        const {app, idp, page, owner} = await sharedLibrary(authority);
        expect((await share(app, page, owner, 'ada@example.com')).status).toBe(201);
        idp.setEmail('absent');
        idp.setUserInfo(ADA);
        expect(await open(app, page, await signIn(app, idp))).toBe(status);
      }
    });

    it('needs a confirmed email where the owner has chosen able for invitations', async () => {
      const {app, idp, page, owner} = await sharedLibrary(UPSTREAM_ISSUER);
      expect((await share(app, page, owner, 'ada@example.com')).status).toBe(201);
      idp.setEmail('unconfirmed');
      expect(await open(app, page, await signIn(app, idp))).toBe(404);
      idp.setEmail('confirmed');
      expect(await open(app, page, await signIn(app, idp))).toBe(200);
    });

    it('leaves a server that already uses able for invitations as it is, until the owner changes it', async () => {
      const {app, idp, owner} = await sharedLibrary(UPSTREAM_ISSUER);
      await signIn(app, idp);
      expect((await store.getInstanceConfig()).emailAuthority).toBe(UPSTREAM_ISSUER);
      const changed = await app.request(API.instance, {
        method: 'PUT',
        headers: {'content-type': 'application/json', 'x-openbook-client': '1', [IDENTITY_HEADER]: owner},
        body: JSON.stringify({emailAuthority: DEFAULT_ACCOUNT_URL}),
      });
      expect(changed.status).toBe(200);
      await signIn(app, idp);
      expect((await store.getInstanceConfig()).emailAuthority).toBe(DEFAULT_ACCOUNT_URL);
    });

    it('keeps opened pages, ends roles given by email, and can be sent again after the owner chooses another service', async () => {
      const {app, idp, page, owner, invited} = await sharedLibrary(UPSTREAM_ISSUER);
      const send = (method: string, path: string, body?: unknown): Promise<Response> => Promise.resolve(app.request(path, {
        method,
        headers: {'content-type': 'application/json', 'x-openbook-client': '1', [IDENTITY_HEADER]: owner},
        ...(body ? {body: JSON.stringify(body)} : {}),
      }));
      const role = async (assertion: string): Promise<string | null | undefined> =>
        (await (await app.request(API.instance, {headers: {[IDENTITY_HEADER]: assertion}})).json() as {youRole?: string | null}).youRole;
      for (const invitee of ['ada@example.com', 'dora@example.com']) {
        expect((await share(app, page, owner, invitee)).status).toBe(201);
        expect((await send('POST', API.members, {invitee, role: 'viewer'})).status).toBe(201);
      }
      idp.setEmail('confirmed');
      const ada = await signIn(app, idp);
      expect(await open(app, page, ada)).toBe(200);
      expect(await role(ada)).toBe('viewer');

      expect((await send('PUT', API.instance, {emailAuthority: DEFAULT_ACCOUNT_URL})).status).toBe(200);
      expect(await open(app, page, ada)).toBe(200);
      expect(await role(ada)).toBeNull();

      expect(await open(app, page, invited)).toBe(404);
      expect((await share(app, page, owner, 'dora@example.com')).status).toBe(201);
      expect(await open(app, page, invited)).toBe(200);

      const again = {invitee: 'dora@example.com', role: 'viewer'};
      expect(await role(invited)).toBeNull();
      expect((await send('POST', API.members, again)).status).toBe(409);
      const members = await (await send('GET', API.members)).json() as Array<{id: string; email: string | null}>;
      const waiting = members.find((member) => member.email === again.invitee);
      expect((await send('DELETE', `${API.members}/${waiting?.id}`)).status).toBeLessThan(300);
      expect((await send('POST', API.members, again)).status).toBe(201);
      expect(await role(invited)).toBe('viewer');
    });

    it('names the services whose people can\'t use one, and only those', () => {
      expect(emailInvitationNotice(DEFAULT_ACCOUNT_URL)).toBeNull();
      expect(emailInvitationNotice(undefined)).toBeNull();
      expect(emailInvitationNotice(DEFAULT_ACCOUNT_URL, `${UPSTREAM_ISSUER}/`))
        .toContain(`confirmed by ${DEFAULT_ACCOUNT_URL}. People who sign in with ${UPSTREAM_ISSUER} can't`);
      expect(emailInvitationNotice(UPSTREAM_ISSUER, `${UPSTREAM_ISSUER}/`))
        .toContain(`confirmed by ${UPSTREAM_ISSUER}. People who sign in with ${DEFAULT_ACCOUNT_URL} can't`);
    });
  });

  for (const kind of ['bad-iss', 'bad-aud', 'expired', 'bad-sig'] as const) {
    it(`rejects an ID token with ${kind}`, async () => {
      const idp = await idpHarness();
      idp.setTokenKind(kind);
      const app = createApp(store, undefined, new PageHub(), {ableOidc: idp.options});
      const target = await begin(app);
      idp.setNonce(target.searchParams.get('nonce') ?? '');
      const state = target.searchParams.get('state') ?? '';
      const callback = await app.request(
        `${API.ableOauthCallback}?state=${encodeURIComponent(state)}&code=bad-token-code`,
      );
      expect(callback.status).toBe(400);
      expect(await callback.json()).toEqual({error: 'able ID token could not be verified'});
    });
  }

  it('uses last-good discovery while offline and exempts both routes from access/guest/PAT gates', async () => {
    const idp = await idpHarness();
    const identity = new IdentityService(store, {now: () => NOW});
    await store.updateInstanceConfig({guestAccess: 'off'});
    await store.setSetting(AGENT_API_SETTING_KEY, {enabled: true, remote: false});
    const pat = generateAgentToken();
    await store.createAgentToken({
      name: 'read only',
      tokenHash: pat.hash,
      preview: pat.preview,
      subject: 'local:owner',
      issuer: 'local',
      scope: 'read',
      createdBy: 'test',
      // PAT validation uses the database clock, not the injected OIDC clock.
      expiresAt: new Date(Date.now() + 60_000),
    });
    const app = createApp(store, undefined, new PageHub(), {
      ableOidc: {...idp.options, discoveryTtlMs: 0},
      accessToken: 'lan-secret',
      identity,
    });

    // Valid PAT proves the default-deny PAT path allowlist is explicitly bypassed.
    const patRedirect = await app.request(API.ableOauthAuthorize, {
      headers: {authorization: `Bearer ${pat.token}`},
    });
    expect(patRedirect.status).toBe(302);
    idp.failDiscovery();
    // No bearer proves the instance reachability gate and guestAccess:'off' are
    // bypassed for the callback-entry route; cached discovery survives offline.
    const plainRedirect = await app.request(API.ableOauthAuthorize);
    expect(plainRedirect.status).toBe(302);
    expect(idp.discoveryCalls()).toBe(2);
  });

  it('records the additive OIDC migration and all secret-state tables', async () => {
    const db = (store as unknown as {db: {query<T>(sql: string): Promise<T[]>}}).db;
    const applied = await db.query<{name: string}>(
      'SELECT name FROM _migrations WHERE name = \'0029_able_oidc\'',
    );
    expect(applied).toHaveLength(1);
    const tables = await db.query<{table_name: string}>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name LIKE 'able_oidc_%'`,
    );
    expect(tables.map((row) => row.table_name).sort()).toEqual([
      'able_oidc_bridge_keys',
      'able_oidc_refresh_tokens',
      'able_oidc_states',
    ]);
  });
});
