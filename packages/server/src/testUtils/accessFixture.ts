import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LOCAL_OWNER_HEADER, mintIdentityKeypair, signIdentity, type AgentTokenScope, type IdentityClaims } from '@book.dev/sdk';
import { PgliteDb } from '../db';
import { PageStore } from '../store';
import { PageHub } from '../hub';
import { createApp, type AppOptions } from '../app';
import { IdentityService } from '../instanceConfig';
import { accountKeys } from './accountKeys';
import { IDENTITY_HEADER } from '../principal';
import { generateAgentToken } from '../agentTokens';
import { AiService, ModelDownloadConfigError } from '../ai/service';
export const ISS = 'https://account.book.pub';
export const snapshot = { editorjs: { blocks: [] }, values: [], names: [] };
export const classes = [
  'guest', 'stranger', 'viewer', 'dormant', 'reader', 'writer', 'admin', 'owner', 'local', 'read-pat', 'write-pat'
] as const;
export type PrincipalClass = typeof classes[number];
export async function accessFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'ob-ver-access-'));
  const db = await PgliteDb.create('memory://');
  const store = new PageStore(db);
  await store.migrate();
  const kp = await mintIdentityKeypair('access');
  await store.updateInstanceConfig({
    ownerSubject: `${ISS}#owner`, guestAccess: 'read'
  });
  for (const role of ['admin', 'viewer'] as const) {
    await store.addMember({ subject: `${ISS}#${role}`, role, status: 'active' });
  }
  const dormant = await store.addMember({ subject: `${ISS}#dormant`, role: 'admin', status: 'suspended' });
  await store.setSetting('agentApi', { enabled: true });
  const headers: Record<string, Record<string, string>> = { guest: {}, local: { [LOCAL_OWNER_HEADER]: 'fixture-secret' } };
  const identity = async (sub: string, claims: Partial<IdentityClaims> = {}) => {
    const now = Math.floor(Date.now() / 1000);
    return {
      [IDENTITY_HEADER]: await signIdentity(kp.privateKey, { iss: ISS, sub, name: sub, iat: now - 30, exp: now + 3600, jti: `access-${sub}`, ...claims }, kp.publicJwk.kid)
    };
  };
  for (const sub of ['stranger', 'viewer', 'dormant', 'reader', 'writer', 'admin', 'owner']) headers[sub] = await identity(sub);
  const mint = async (scope: AgentTokenScope, sub = 'owner') => {
    const { token, hash, preview } = generateAgentToken();
    const meta = await store.createAgentToken({
      name: 'verification', tokenHash: hash, preview, subject: `${ISS}#${sub}`, issuer: ISS, scope, createdBy: 'test', expiresAt: null
    });
    return { token, id: meta.id, headers: { Authorization: `Bearer ${token}` } };
  };
  for (const scope of ['read', 'write'] as const) {
    headers[`${scope}-pat`] = (await mint(scope)).headers;
  }
  const ai = new AiService(db, dir);
  // No download/network side effects; authorization still executes at the handler.
  ai.startDownload = async () => { throw new ModelDownloadConfigError('fixture: downloads disabled'); };
  const hub = new PageHub();
  const app = (overrides: Partial<AppOptions> = {}) => createApp(store, ai, hub, {
    identity: new IdentityService(store, accountKeys({keys: [kp.publicJwk]})), localOwnerSecret: 'fixture-secret', uiDir: dir,
    ableOidc: {
      clientId: 'fixture', clientSecret: 'fixture', fetchImpl: async () => new Response('', { status: 503 })
    }, ...overrides,
  });
  const page = async () => {
    const p = await store.upsertPage({ name: 'restricted-fixture', data: snapshot });
    await store.setPageVisibility(p.id, 'restricted');
    await store.setPageAcl(p.id, { subject: `${ISS}#reader`, level: 'read' });
    await store.setPageAcl(p.id, { subject: `${ISS}#writer`, level: 'write' });
    return p;
  };
  return {
    db, store, hub, ai, dir, headers, app, page, mint, identity, dormant, close: async () => { await store.close(); rmSync(dir, { recursive: true, force: true }); }
  };
}
export type AccessFixture = Awaited<ReturnType<typeof accessFixture>>;
