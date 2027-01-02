/**
 * Server-side OAuth 2.1 / OpenID Connect relying party for the able IdP.
 *
 * The upstream ID token is verified with JOSE here. It never enters OpenBook's
 * EdDSA-only identity verifier; instead we mint a short-lived internal assertion
 * with a per-instance Ed25519 key and register only that public key in policy.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import {createLocalJWKSet, jwtVerify, type JSONWebKeySet, type JWTPayload} from 'jose';
import {
  DEFAULT_ACCOUNT_URL,
  mintIdentityKeypair,
  signIdentity,
  type IdentityClaims,
  type Jwk,
} from '@book.dev/sdk';
import type {PageStore} from './store';
import {AbleOidcError, AbleStateError} from './ableOidcError';
import {isAccountService} from './signInServices';

export {AbleOidcError};

export const ABLE_OIDC_ISSUER = 'https://account.able.online/api/auth';
export const ABLE_OIDC_DISCOVERY_URL =
  'https://account.able.online/api/auth/.well-known/openid-configuration';
export const ABLE_OIDC_SCOPES = 'openid profile email offline_access';

/** The bridge's own claims. An email is always written together with the time (in
 * seconds) at which the service last confirmed it. */
type BridgeClaims = IdentityClaims & {email_confirmed_at?: number};
type EmailClaims = Pick<BridgeClaims, 'email' | 'email_confirmed_at'>;

/** How long an email may be carried through renewals that don't confirm it again. */
const EMAIL_CONFIRMATION_TTL_SEC = 24 * 60 * 60;
/** How long signing in, and a renewal, wait for a name and an email. Other windows wait
 * three seconds for a renewal, so that one is short. */
const USERINFO_TIMEOUT_MS = {signIn: 5_000, renewal: 1_500};
/** How long to wait for able's address list and keys, and for a sign-in code or a
 * refresh token to be exchanged. Able may have used up a refresh token even when its
 * answer comes too late, so that one is generous. */
const LOOKUP_TIMEOUT_MS = 5_000;
const TOKEN_TIMEOUT_MS = 10_000;
/** Far more than any of these answers needs. */
const ANSWER_MAX_BYTES = 64 * 1024;
const NAME_MAX_LENGTH = 200;
/** The longest address there can be: 64 characters, an @ and a domain of 255. An
 * assertion travels in a request header, so what it carries has to stay short. */
const EMAIL_MAX_LENGTH = 320;

/** Reads a JSON answer, and stops once it is longer than any real one. */
async function readJson(response: Response): Promise<unknown> {
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > ANSWER_MAX_BYTES) throw new Error('the answer is too long');
    text += decoder.decode(chunk, {stream: true});
  }
  return JSON.parse(text + decoder.decode());
}

/** An email that is one plain address. One with spaces, control characters or
 * characters nobody can see is ignored rather than repaired: that would be a
 * different address. */
function plainEmail(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= EMAIL_MAX_LENGTH &&
    !/[\s\p{C}\p{Default_Ignorable_Code_Point}\u2800]/u.test(value) ? value : undefined;
}

/** The email in an answer from the service: it counts only when the service says,
 * with a literal `true`, that it has been confirmed. */
function confirmedEmail(answer: JWTPayload, now: number): EmailClaims {
  const email = plainEmail(answer.email);
  return email && answer.email_verified === true ? {email, email_confirmed_at: now} : {};
}

/** The email from this server's previous assertion, while its confirmation is
 * recent. Its time isn't renewed, so only another answer can extend it. */
function carriedEmail(prior: JWTPayload | undefined, now: number): EmailClaims {
  const email = plainEmail(prior?.email);
  const at = prior?.email_confirmed_at;
  return email && typeof at === 'number' && now - at < EMAIL_CONFIRMATION_TTL_SEC
    ? {email, email_confirmed_at: at}
    : {};
}

/** Scripts in which a joiner between two letters changes how a word is written. */
const JOINING = `[${[
  'Arab', 'Syrc', 'Nkoo', 'Mong', 'Adlm', 'Rohg', 'Deva', 'Beng', 'Guru', 'Gujr', 'Orya',
  'Taml', 'Telu', 'Knda', 'Mlym', 'Sinh', 'Mymr', 'Khmr',
].map((script) => String.raw`\p{Script_Extensions=${script}}`).join('')}]`;
/** The sign that takes a letter's vowel away; a joiner after it counts at a word's end too. */
const VIRAMA = String.raw`[\u094d\u09cd\u0a4d\u0acd\u0b4d\u0bcd\u0c4d\u0ccd\u0d4d\u0dca]`;
/** Characters nobody can see. The first group is what writing needs, and stays: whole
 * emoji, joiners, and the marks that pick a form of a Han or Mongolian character. */
const INVISIBLE = new RegExp([
  String.raw`(\p{RGI_Emoji}`,
  String.raw`(?<=${JOINING})[\u200c\u200d](?=${JOINING})`,
  String.raw`(?<=${VIRAMA})[\u200c\u200d]`,
  String.raw`(?<=\p{Script=Han})[\ufe00-\ufe02\u{e0100}-\u{e01ef}]`,
  String.raw`(?<=\p{Script=Mongolian})[\u180b-\u180d\u180f])`,
  String.raw`[\p{Default_Ignorable_Code_Point}\p{Surrogate}\ufff9-\ufffc]`,
].join('|'), 'gv');

/** A name as one line of plain text. People choose it themselves, so characters that
 * break the line, change the reading direction or can't be seen are left out, and a
 * name with nothing to see in it is none. */
function plainName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = (text: string): string => text
    .replace(INVISIBLE, (_, needed?: string) => needed ?? '')
    .replace(/[\s\p{Cc}\u2800]+/gu, ' ')
    .trim();
  // Shortening can cut a sequence in two, so what is left is cleaned again.
  const name = clean([...clean(value)].slice(0, NAME_MAX_LENGTH).join(''));
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(name) ? name : undefined;
}

/** What the service says about a person besides the ID token: `null` when it should
 * have answered and didn't, `undefined` when there was nobody to ask. */
type UserInfo = JWTPayload | null | undefined;

/** Who signed in. The ID token is signed, so it comes first. An answer that says an
 * email isn't confirmed always wins over one that says it is. */
function describePerson(
  now: number,
  {idToken, userInfo, prior}: {idToken?: JWTPayload; userInfo: UserInfo; prior?: JWTPayload},
): Pick<BridgeClaims, 'name'> & EmailClaims {
  const answers = [idToken, userInfo].filter((answer): answer is JWTPayload => !!answer);
  const refused = answers.some((answer) => answer.email_verified === undefined
    ? answer.email !== undefined
    : answer.email_verified !== true);
  const silent = answers.length === 0 || (userInfo === null && idToken?.email === undefined);
  const name = plainName(idToken?.name) ?? plainName(userInfo?.name) ??
    (userInfo ? undefined : plainName(prior?.name));
  const said = answers.map((answer) => confirmedEmail(answer, now)).find((email) => email.email);
  return {
    ...(name ? {name} : {}),
    ...(refused ? {} : said ?? (silent ? carriedEmail(prior, now) : {})),
  };
}

/** Startup note naming the sign-in services whose people can't use an email
 * invitation here: one service confirms them, and only the owner chooses which.
 * `ableIssuer` is set only while able sign-in is configured. */
export function emailInvitationNotice(emailAuthority = DEFAULT_ACCOUNT_URL, ableIssuer?: string): string | null {
  const others = [DEFAULT_ACCOUNT_URL, ...(ableIssuer ? [ableIssuer.replace(/\/+$/, '')] : [])]
    .filter((issuer) => issuer !== emailAuthority);
  if (others.length === 0) return null;
  return `OpenBook: email invitations in this library are confirmed by ${emailAuthority}. ` +
    `People who sign in with ${others.join(' or ')} can't use one. ` +
    'The owner can change this: see "Who confirms email invitations" in DEVELOPMENT.md.';
}

const STATE_TTL_MS = 10 * 60 * 1000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const ASSERTION_TTL_SEC = 60 * 60;
/** A timer can fire just after expiry under background-tab throttling. Accept the
 * prior, still-verified bridge assertion only for this narrow renewal window. */
const ASSERTION_REFRESH_GRACE_SEC = 5 * 60;
const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BYTES = 16;
const SAFE_ID_TOKEN_ALG = /^(?:RS|PS|ES)(?:256|384|512)$|^EdDSA$/;

export interface AbleOidcOptions {
  clientId: string;
  clientSecret: string;
  issuer?: string;
  discoveryUrl?: string;
  fetchImpl?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  now?: () => number;
  discoveryTtlMs?: number;
}

interface DiscoveryDocument {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  jwks_uri: string;
  id_token_signing_alg_values_supported?: string[];
}

interface TokenResponse {
  access_token?: unknown;
  id_token?: unknown;
  refresh_token?: unknown;
}

interface Renewed {
  identity: string;
  expiresAt: string;
}

interface Renewal {
  subject: string;
  /** The person signed out meanwhile, so nothing may be stored for them. */
  signedOut: boolean;
  result: Promise<Renewed>;
}

interface Cached<T> {
  value: T;
  at: number;
}

const b64u = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
const stateHash = (state: string): string => createHash('sha256').update(state).digest('hex');

/** RFC 6749 client_secret_basic applies form encoding before joining the pair. */
const formEncode = (value: string): string => new URLSearchParams({v: value}).toString().slice(2);

function safeUrl(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new AbleOidcError(502, `able discovery has no valid ${field}`);
  try {
    const url = new URL(value);
    if (url.username || url.password) throw new Error('userinfo is not allowed');
    const loopbackHttp = url.protocol === 'http:' &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]');
    if (url.protocol !== 'https:' && !loopbackHttp) {
      throw new Error('unsafe scheme');
    }
    return url.toString();
  } catch {
    throw new AbleOidcError(502, `able discovery has no valid ${field}`);
  }
}

/** Signing in works without this one, so a missing or unusable address is no error. */
function optionalUrl(value: unknown): string | undefined {
  try {
    return safeUrl(value, 'userinfo endpoint');
  } catch {
    return undefined;
  }
}

function safeStringEqual(left: unknown, right: string): boolean {
  if (typeof left !== 'string') return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function normalizeDiscovery(value: unknown, expectedIssuer: string): DiscoveryDocument {
  if (!value || typeof value !== 'object') throw new AbleOidcError(502, 'able discovery document is malformed');
  const raw = value as Partial<DiscoveryDocument>;
  if (raw.issuer !== expectedIssuer) throw new AbleOidcError(502, 'able discovery issuer does not match configuration');
  const algorithms = Array.isArray(raw.id_token_signing_alg_values_supported)
    ? raw.id_token_signing_alg_values_supported.filter((alg): alg is string => typeof alg === 'string')
    : undefined;
  const userinfo = optionalUrl(raw.userinfo_endpoint);
  return {
    issuer: raw.issuer,
    authorization_endpoint: safeUrl(raw.authorization_endpoint, 'authorization endpoint'),
    token_endpoint: safeUrl(raw.token_endpoint, 'token endpoint'),
    jwks_uri: safeUrl(raw.jwks_uri, 'JWKS URI'),
    ...(userinfo ? {userinfo_endpoint: userinfo} : {}),
    ...(algorithms ? {id_token_signing_alg_values_supported: algorithms} : {}),
  };
}

function normalizeJwks(value: unknown): JSONWebKeySet {
  if (!value || typeof value !== 'object' || !Array.isArray((value as JSONWebKeySet).keys)) {
    throw new AbleOidcError(502, 'able JWKS is malformed');
  }
  return value as JSONWebKeySet;
}

function deriveEncryptionKey(clientSecret: string): Buffer {
  return scryptSync(clientSecret, 'OpenBook able OIDC secret-at-rest v1', 32);
}

function encryptSecret(secret: string, key: Buffer): {ciphertext: string; iv: string} {
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return {ciphertext: body.toString('base64url'), iv: iv.toString('base64url')};
}

function decryptSecret(ciphertext: string, iv: string, key: Buffer): string {
  const bytes = Buffer.from(ciphertext, 'base64url');
  if (bytes.length <= AES_GCM_TAG_BYTES) throw new Error('invalid encrypted value');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(bytes.subarray(bytes.length - AES_GCM_TAG_BYTES));
  return Buffer.concat([
    decipher.update(bytes.subarray(0, bytes.length - AES_GCM_TAG_BYTES)),
    decipher.final(),
  ]).toString('utf8');
}

function bridgeKeyIsValid(key: Awaited<ReturnType<PageStore['getAbleOidcBridgeKey']>>): key is NonNullable<typeof key> {
  return !!key && key.publicJwk.kty === 'OKP' && key.publicJwk.crv === 'Ed25519' && typeof key.publicJwk.x === 'string';
}

export class AbleOidcService {
  private discoveryCache: Cached<DiscoveryDocument> | null = null;
  private jwksCache: Cached<JSONWebKeySet> | null = null;
  /** Renewals under way, by the assertion they renew. */
  private readonly renewals = new Map<string, Renewal>();
  private readonly encryptionKey: Buffer;
  readonly issuer: string;
  readonly discoveryUrl: string;

  constructor(
    private readonly store: PageStore,
    private readonly opts: AbleOidcOptions,
  ) {
    this.issuer = (opts.issuer ?? ABLE_OIDC_ISSUER).replace(/\/+$/, '');
    if (isAccountService(this.issuer)) {
      throw new AbleOidcError(400, 'able OIDC issuer must differ from the default account issuer');
    }
    this.discoveryUrl = opts.discoveryUrl ??
      (opts.issuer ? `${this.issuer}/.well-known/openid-configuration` : ABLE_OIDC_DISCOVERY_URL);
    this.encryptionKey = deriveEncryptionKey(opts.clientSecret);
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private async fetchJson(url: string, init?: RequestInit): Promise<unknown> {
    const response = await (this.opts.fetchImpl ?? fetch)(url, {
      ...init,
      redirect: 'follow',
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return readJson(response);
  }

  private async discovery(): Promise<DiscoveryDocument> {
    const ttl = this.opts.discoveryTtlMs ?? CACHE_TTL_MS;
    if (this.discoveryCache && this.now() - this.discoveryCache.at < ttl) return this.discoveryCache.value;
    try {
      const value = normalizeDiscovery(await this.fetchJson(this.discoveryUrl), this.issuer);
      this.discoveryCache = {value, at: this.now()};
      return value;
    } catch (error) {
      if (this.discoveryCache) return this.discoveryCache.value;
      if (error instanceof AbleOidcError) throw error;
      throw new AbleOidcError(502, 'able discovery is unavailable');
    }
  }

  private async jwks(discovery: DiscoveryDocument): Promise<JSONWebKeySet> {
    const ttl = this.opts.discoveryTtlMs ?? CACHE_TTL_MS;
    if (this.jwksCache && this.now() - this.jwksCache.at < ttl) return this.jwksCache.value;
    try {
      const value = normalizeJwks(await this.fetchJson(discovery.jwks_uri));
      this.jwksCache = {value, at: this.now()};
      return value;
    } catch (error) {
      if (this.jwksCache) return this.jwksCache.value;
      if (error instanceof AbleOidcError) throw error;
      throw new AbleOidcError(502, 'able signing keys are unavailable');
    }
  }

  async authorizationUrl(origin: string, handoffState = ''): Promise<string> {
    if (handoffState.length > 512) throw new AbleOidcError(400, 'sign-in handoff state is too long');
    const discovery = await this.discovery();
    const state = b64u(randomBytes(32));
    const verifier = b64u(randomBytes(32));
    const nonce = b64u(randomBytes(32));
    const challenge = b64u(createHash('sha256').update(verifier).digest());
    const redirectUri = new URL('/api/auth/oauth2/callback/able', origin).toString();
    const encryptedVerifier = encryptSecret(verifier, this.encryptionKey);
    await this.store.createAbleOidcState({
      stateHash: stateHash(state),
      codeVerifierCiphertext: encryptedVerifier.ciphertext,
      codeVerifierIv: encryptedVerifier.iv,
      nonce,
      handoffState,
      redirectUri,
      expiresAt: new Date(this.now() + STATE_TTL_MS),
    });

    const target = new URL(discovery.authorization_endpoint);
    target.searchParams.set('client_id', this.opts.clientId);
    target.searchParams.set('response_type', 'code');
    target.searchParams.set('redirect_uri', redirectUri);
    target.searchParams.set('scope', ABLE_OIDC_SCOPES);
    target.searchParams.set('state', state);
    target.searchParams.set('nonce', nonce);
    target.searchParams.set('code_challenge', challenge);
    target.searchParams.set('code_challenge_method', 'S256');
    return target.toString();
  }

  /** Sends a request with this server's client secret to the token endpoint. */
  private async tokenRequest(body: Record<string, string>): Promise<Response> {
    const discovery = await this.discovery();
    const authorization = Buffer.from(
      `${formEncode(this.opts.clientId)}:${formEncode(this.opts.clientSecret)}`,
      'utf8',
    ).toString('base64');
    return (this.opts.fetchImpl ?? fetch)(discovery.token_endpoint, {
      method: 'POST',
      // The client secret goes to this address only.
      redirect: 'error',
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
      headers: {
        authorization: `Basic ${authorization}`,
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: new URLSearchParams(body),
    });
  }

  private async exchangeCode(code: string, verifier: string, redirectUri: string): Promise<TokenResponse> {
    try {
      const response = await this.tokenRequest({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      });
      if (!response.ok) throw new Error('token endpoint rejected the code');
      return (await readJson(response)) as TokenResponse;
    } catch (error) {
      if (error instanceof AbleOidcError) throw error;
      throw new AbleOidcError(502, 'able token exchange failed');
    }
  }

  private allowedAlgorithms(discovery: DiscoveryDocument): string[] {
    const advertised = discovery.id_token_signing_alg_values_supported ?? [];
    const safe = advertised.filter((alg) => SAFE_ID_TOKEN_ALG.test(alg));
    if (safe.length === 0) throw new AbleOidcError(502, 'able discovery advertises no supported ID-token algorithm');
    return safe;
  }

  // callback MUST pass nonce; refresh grant has none (OIDC Core 12.2)
  private async verifyIdToken(idToken: string, expectedNonce?: string): Promise<JWTPayload> {
    const discovery = await this.discovery();
    const keys = await this.jwks(discovery);
    try {
      const {payload} = await jwtVerify(idToken, createLocalJWKSet(keys), {
        issuer: this.issuer,
        audience: this.opts.clientId,
        algorithms: this.allowedAlgorithms(discovery),
        clockTolerance: 60,
        currentDate: new Date(this.now()),
      });
      if (!payload.sub || typeof payload.iat !== 'number' || typeof payload.exp !== 'number') {
        throw new Error('missing required claims');
      }
      if (expectedNonce !== undefined && !safeStringEqual(payload.nonce, expectedNonce)) {
        throw new Error('nonce mismatch');
      }
      if (payload.azp !== undefined && payload.azp !== this.opts.clientId) throw new Error('azp mismatch');
      if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== this.opts.clientId) {
        throw new Error('multiple audiences require azp');
      }
      return payload;
    } catch {
      throw new AbleOidcError(400, 'able ID token could not be verified');
    }
  }

  /** Asks the service for the person's name and email, which an ID token need not
   * carry. Signing in never depends on the answer. It counts only for `subject`, the
   * person a verified token or assertion names. */
  private async userInfo(
    accessToken: unknown,
    subject: string,
    moment: keyof typeof USERINFO_TIMEOUT_MS,
  ): Promise<UserInfo> {
    try {
      const endpoint = (await this.discovery()).userinfo_endpoint;
      if (!endpoint || typeof accessToken !== 'string' || !accessToken) return undefined;
      const response = await (this.opts.fetchImpl ?? fetch)(endpoint, {
        // The access token goes to this address only.
        redirect: 'error',
        signal: AbortSignal.timeout(USERINFO_TIMEOUT_MS[moment]),
        headers: {authorization: `Bearer ${accessToken}`, accept: 'application/json'},
      });
      if (!response.ok) return null;
      const answer = await readJson(response) as JWTPayload | null;
      return answer && typeof answer === 'object' && safeStringEqual(answer.sub, subject) ? answer : null;
    } catch {
      return null;
    }
  }

  private async newEncryptedBridgeKey(): Promise<{
    publicJwk: Jwk;
    privateKeyCiphertext: string;
    privateKeyIv: string;
  }> {
    const keypair = await mintIdentityKeypair(`able-${randomUUID()}`);
    const encrypted = encryptSecret(keypair.privateKey, this.encryptionKey);
    return {
      publicJwk: keypair.publicJwk,
      privateKeyCiphertext: encrypted.ciphertext,
      privateKeyIv: encrypted.iv,
    };
  }

  private async bridgeKey(): Promise<{publicJwk: Jwk; privateKey: string}> {
    let stored = await this.store.getAbleOidcBridgeKey(this.issuer);
    if (!stored) {
      const candidate = await this.newEncryptedBridgeKey();
      await this.store.createAbleOidcBridgeKey({issuer: this.issuer, ...candidate});
      stored = await this.store.getAbleOidcBridgeKey(this.issuer);
    }
    if (!bridgeKeyIsValid(stored)) throw new AbleOidcError(502, 'able identity bridge is unavailable');
    try {
      return {
        publicJwk: stored.publicJwk,
        privateKey: decryptSecret(stored.privateKeyCiphertext, stored.privateKeyIv, this.encryptionKey),
      };
    } catch {
      // A deliberate client-secret rotation also rotates this local signing key;
      // assertions minted under the prior secret stop verifying immediately.
      const replacement = await this.newEncryptedBridgeKey();
      await this.store.rotateAbleOidcBridgeKey({issuer: this.issuer, ...replacement});
      return {
        publicJwk: replacement.publicJwk,
        privateKey: decryptSecret(replacement.privateKeyCiphertext, replacement.privateKeyIv, this.encryptionKey),
      };
    }
  }

  private async mintBridgeAssertion(
    subject: string,
    person: Pick<BridgeClaims, 'name'> & EmailClaims,
  ): Promise<{assertion: string; jti: string}> {
    const config = await this.store.getInstanceConfig();
    const currentBridge = config.trustedIssuers.find((entry) => entry.issuer === this.issuer);
    // The owner's own entry for able comes first, until this server has a key for it.
    if (currentBridge?.jwksUrl && !await this.store.getAbleOidcBridgeKey(this.issuer)) {
      throw new AbleOidcError(502, 'able OIDC issuer conflicts with a configured JWKS URL');
    }
    const key = await this.bridgeKey();
    const trustedIssuers = [
      ...config.trustedIssuers.filter((entry) => entry.issuer !== this.issuer),
      {issuer: this.issuer, jwks: {keys: [key.publicJwk]}},
    ];
    // Trust the bridge's key and nothing else. Who confirms email invitations
    // (`emailAuthority`) is the owner's setting, whichever value it has.
    if (JSON.stringify(currentBridge?.jwks?.keys ?? []) !== JSON.stringify([key.publicJwk])) {
      await this.store.updateInstanceConfig({trustedIssuers});
    }
    const now = Math.floor(this.now() / 1000);
    const jti = randomUUID();
    const claims: BridgeClaims = {
      iss: this.issuer,
      sub: subject,
      ...person,
      iat: now,
      exp: now + ASSERTION_TTL_SEC,
      jti,
      ...(config.audience ? {aud: config.audience} : {}),
    };
    return {assertion: await signIdentity(key.privateKey, claims, key.publicJwk.kid), jti};
  }

  /** Verify possession of an assertion minted by this instance. Normal request
   * authentication cannot bind renewal because it rejects an assertion at `exp`;
   * this verifier permits only a five-minute post-expiry grace and never accepts
   * a caller-supplied subject. able-bridge subjects are outside the OB-106
   * revocation set's scope; revoke by removing the account or unmounting able options. */
  private async verifyBridgeAssertion(assertion: string): Promise<JWTPayload> {
    const stored = await this.store.getAbleOidcBridgeKey(this.issuer);
    if (!bridgeKeyIsValid(stored)) throw new AbleOidcError(401, 'able session could not be renewed');
    const config = await this.store.getInstanceConfig();
    const now = Math.floor(this.now() / 1000);
    try {
      const {payload} = await jwtVerify(
        assertion,
        createLocalJWKSet({keys: [stored.publicJwk]}),
        {
          issuer: this.issuer,
          ...(config.audience ? {audience: config.audience} : {}),
          algorithms: ['EdDSA'],
          clockTolerance: ASSERTION_REFRESH_GRACE_SEC,
          currentDate: new Date(this.now()),
        },
      );
      if (
        typeof payload.sub !== 'string' || !payload.sub ||
        typeof payload.jti !== 'string' || !payload.jti ||
        typeof payload.iat !== 'number' || typeof payload.exp !== 'number' ||
        payload.iat > now + 60 ||
        payload.exp < now - ASSERTION_REFRESH_GRACE_SEC ||
        payload.exp - payload.iat > ASSERTION_TTL_SEC + 60
      ) {
        throw new Error('invalid bridge claims');
      }
      return payload;
    } catch {
      throw new AbleOidcError(401, 'able session could not be renewed');
    }
  }

  /** Fails with 401 only when able says that the refresh token itself is no longer
   * good. Anything else (no answer, an error at able, a wrong client secret) says
   * nothing about the person's session and can be tried again. */
  private async exchangeRefreshToken(refreshToken: string): Promise<TokenResponse> {
    try {
      const response = await this.tokenRequest({grant_type: 'refresh_token', refresh_token: refreshToken});
      const answer = await readJson(response) as (TokenResponse & {error?: unknown}) | null;
      if (response.ok && answer && typeof answer === 'object') return answer;
      if (response.status >= 400 && response.status < 500 && answer?.error === 'invalid_grant') {
        throw new AbleOidcError(401, 'able session could not be renewed');
      }
      throw new Error('token endpoint did not renew the session');
    } catch (error) {
      if (error instanceof AbleOidcError) throw error;
      throw new AbleOidcError(502, 'able session could not be renewed');
    }
  }

  /** Renews the session an assertion stands for. Two windows can ask with the same
   * one at the same time; both get the same answer. */
  async refresh(assertion: string): Promise<Renewed> {
    const prior = await this.verifyBridgeAssertion(assertion);
    const jti = prior.jti as string;
    const running = this.renewals.get(jti);
    if (running) return running.result;
    const renewal: Renewal = {
      subject: prior.sub as string,
      signedOut: false,
      result: this.renew(prior, () => renewal.signedOut).finally(() => this.renewals.delete(jti)),
    };
    this.renewals.set(jti, renewal);
    return renewal.result;
  }

  private async renew(prior: JWTPayload, signedOut: () => boolean): Promise<Renewed> {
    const subject = prior.sub as string;
    const jti = prior.jti as string;
    let held = await this.store.consumeAbleOidcRefreshToken(this.issuer, subject, jti);
    if (!held) throw new AbleOidcError(401, 'able session could not be renewed');

    let refreshToken: string;
    try {
      refreshToken = decryptSecret(held.tokenCiphertext, held.tokenIv, this.encryptionKey);
    } catch {
      throw new AbleOidcError(401, 'able session could not be renewed');
    }

    try {
      const tokens = await this.exchangeRefreshToken(refreshToken);
      if (tokens.refresh_token !== undefined) {
        if (typeof tokens.refresh_token !== 'string' || !tokens.refresh_token) {
          throw new AbleOidcError(502, 'able session could not be renewed');
        }
        const next = encryptSecret(tokens.refresh_token, this.encryptionKey);
        held = {tokenCiphertext: next.ciphertext, tokenIv: next.iv};
      }
      const now = Math.floor(this.now() / 1000);
      let idToken: JWTPayload | undefined;
      if (tokens.id_token !== undefined) {
        if (typeof tokens.id_token !== 'string' || !tokens.id_token) {
          throw new AbleOidcError(502, 'able session could not be renewed');
        }
        try {
          idToken = await this.verifyIdToken(tokens.id_token);
        } catch {
          throw new AbleOidcError(502, 'able session could not be renewed');
        }
        if (!safeStringEqual(idToken.sub, subject)) {
          throw new AbleOidcError(401, 'able session could not be renewed');
        }
      }

      const userInfo = await this.userInfo(tokens.access_token, subject, 'renewal');
      const renewed = await this.mintBridgeAssertion(subject, describePerson(now, {idToken, userInfo, prior}));
      // After signing out, or a new sign-in, an assertion from this renewal could never
      // be renewed again. A new sign-in has its own.
      if (signedOut() ||
        !await this.store.replaceTakenAbleOidcRefreshToken({issuer: this.issuer, subject, ...held, assertionJti: renewed.jti})) {
        throw new AbleOidcError(401, 'able session could not be renewed');
      }
      return {
        identity: renewed.assertion,
        expiresAt: new Date(this.now() + ASSERTION_TTL_SEC * 1000).toISOString(),
      };
    } catch (error) {
      // Unless the session is over, the same assertion can ask again, with the newest
      // refresh token able has given out.
      if (!signedOut() && !(error instanceof AbleOidcError && error.status === 401)) {
        await this.store.replaceTakenAbleOidcRefreshToken({issuer: this.issuer, subject, ...held, assertionJti: jti});
      }
      throw error;
    }
  }

  async remove(assertion: string): Promise<void> {
    const subject = (await this.verifyBridgeAssertion(assertion)).sub as string;
    for (const renewal of this.renewals.values()) if (renewal.subject === subject) renewal.signedOut = true;
    await this.store.deleteAbleOidcRefreshToken(this.issuer, subject);
  }

  /** Drop a sign-in that ended without a code. Its state can't be used again.
   * Returns the app's own state for it, or '' if no such sign-in was waiting. */
  async abandon(state: string): Promise<string> {
    if (!state || state.length > 512) return '';
    const pending = await this.store.consumeAbleOidcState(stateHash(state), new Date(this.now()));
    return pending?.handoffState ?? '';
  }

  async callback(origin: string, state: string, code: string): Promise<string> {
    if (!state || !code) throw new AbleOidcError(400, 'able callback is missing code or state');
    if (state.length > 512 || code.length > 8192) throw new AbleOidcError(400, 'able callback parameters are invalid');
    const pending = await this.store.consumeAbleOidcState(stateHash(state), new Date(this.now()));
    if (!pending) throw new AbleStateError();
    try {
      return await this.finish(origin, state, code, pending);
    } catch (error) {
      if (error instanceof AbleOidcError) error.appState = pending.handoffState;
      throw error;
    }
  }

  private async finish(
    origin: string,
    state: string,
    code: string,
    pending: NonNullable<Awaited<ReturnType<PageStore['consumeAbleOidcState']>>>,
  ): Promise<string> {
    let verifier: string;
    try {
      verifier = decryptSecret(
        pending.codeVerifierCiphertext,
        pending.codeVerifierIv,
        this.encryptionKey,
      );
    } catch {
      throw new AbleStateError();
    }
    const tokens = await this.exchangeCode(code, verifier, pending.redirectUri);
    if (typeof tokens.id_token !== 'string') throw new AbleOidcError(502, 'able token response has no ID token');
    const payload = await this.verifyIdToken(tokens.id_token, pending.nonce);
    const subject = payload.sub as string;
    const userInfo = await this.userInfo(tokens.access_token, subject, 'signIn');
    const assertion = await this.mintBridgeAssertion(
      subject,
      describePerson(Math.floor(this.now() / 1000), {idToken: payload, userInfo}),
    );

    if (typeof tokens.refresh_token === 'string' && tokens.refresh_token.length > 0) {
      const encrypted = encryptSecret(tokens.refresh_token, this.encryptionKey);
      await this.store.setAbleOidcRefreshToken({
        issuer: this.issuer,
        subject,
        tokenCiphertext: encrypted.ciphertext,
        tokenIv: encrypted.iv,
        assertionJti: assertion.jti,
      });
    }

    const handoff = new URL('/account/callback', origin);
    handoff.hash = new URLSearchParams({
      token: assertion.assertion,
      state: pending.handoffState || state,
    }).toString();
    return handoff.toString();
  }
}
