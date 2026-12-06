import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { expect, test } from 'vitest';
import { formAllows } from '@book.dev/verify/form-access';
import { requireFormSubmissionAccess, requireFormUploadAccess } from './formAccess';
import type { PageStore } from './store';
import type { AppEnv } from './appEnv';
test('A13 real capability gate: 1024 guard combinations × submit/upload, byte-identical denials', async () => {
  let denials = 0;
  let grants = 0;
  for (let mask = 0; mask < 1024; mask++) {
    const bit = (i: number) => Boolean(mask & (1 << i));
    const page = {
      id: 'page', data: {
        blockdoc: {
          blocks: bit(1) ? [
            {
              type: 'form', props: {
                formId: 'form', submissionKey: 'key', enabled: bit(2), databaseId: 'db', schema: { maxSubmissions: 1, fields: bit(9) ? [{ id: 'file', kind: 'files' }] : [] }
              }
            }
          ] : []
        }
      }
    };
    // Mock only persistence reads; execute the production capability gate.
    const store = {
      getPage: async () => bit(0) ? page : null,
      decidePageAccess: async () => ({ exists: bit(0), decision: { canRead: bit(4), canWrite: false } }),
      getDatabase: async () => bit(5) ? { id: 'db', pageId: bit(6) ? 'page' : 'other' } : null,
      isManagedDatabase: async () => !bit(7), countActiveRows: async () => bit(8) ? 0 : 1,
    } as unknown as PageStore;
    for (const upload of [false, true]) {
      const app = new Hono<AppEnv>();
      app.post('/', async (c) => {
        c.set('principal', { kind: 'guest', subject: 'guest', issuer: '', name: 'guest', verifiedVia: 'guest' });
        await (upload ? requireFormUploadAccess : requireFormSubmissionAccess)(c, store, 'page', 'form', bit(3) ? 'key' : 'wrong');
        return c.json({ operation: upload ? 'stage-upload' : 'create-row' });
      });
      app.onError((err, c) => err instanceof HTTPException ? c.json({ error: err.message }, err.status) : c.json({ error: 'unexpected' }, 500));
      const res = await app.request('/', { method: 'POST' });
      if (formAllows(mask, { upload })) {
        expect(res.status).toBe(200);
        grants++;
      }
      else {
        expect([res.status, await res.text()]).toEqual([404, '{"error":"form not found"}']);
        denials++;
      }
    }
  }
  expect({ grants, denials }).toEqual({ grants: 3, denials: 2045 });
});
test('A13 database-form capability: six guards, 64 combinations, uniform deny bytes', async () => {
  const { hashDatabaseFormCapability, requireDatabaseFormSubmissionAccess } = await import('./formAccess');
  for (let mask = 0; mask < 64; mask++) {
    const bit = (i: number) => Boolean(mask & (1 << i));
    const database = {
      id: 'db', pageId: 'host', schema: {
        properties: [], views: bit(2) ? [{ id: 'form', type: 'form', name: 'form', visiblePropertyIds: [] }] : []
      }
    };
    const store = {
      getDatabase: async () => bit(0) ? database : null,
      getPage: async () => bit(1) ? { id: 'host' } : null,
      getDatabaseFormCapabilityHash: async () => bit(3) ? hashDatabaseFormCapability('secret') : null,
      isManagedDatabase: async () => !bit(4),
    } as unknown as PageStore;
    try {
      await requireDatabaseFormSubmissionAccess(store, 'db', 'form', bit(5) ? 'secret' : 'wrong');
      expect(mask).toBe(63);
    }
    catch (error) {
      expect(mask).not.toBe(63);
      expect(error).toBeInstanceOf(HTTPException);
      const response = (error as HTTPException).getResponse();
      expect([response.status, await response.text()]).toEqual([404, 'form not found']);
    }
  }
});
test('A13 HTTP capability confines effects to one row or one staged upload; fresh store agrees', async () => {
  const { accessFixture, snapshot } = await import('./testUtils/accessFixture');
  const { PageStore: FreshStore } = await import('./store');
  const f = await accessFixture();
  try {
    const page = await f.page();
    const database = await f.store.createDatabase({
      pageId: page.id, schema: {
        properties: [{ id: 'email', name: 'Email', type: 'email' }, { id: 'files', name: 'Files', type: 'files' }], views: []
      }
    });
    const props = {
      formId: 'contact', submissionKey: 'verification-capability', enabled: true, databaseId: database.id, schema: {
        fields: [
          { id: 'email', kind: 'email', label: 'Email', columnId: 'email' }, { id: 'files', kind: 'files', label: 'Files', columnId: 'files' }
        ], confirmation: { message: 'Received' }
      }
    };
    await f.store.upsertPage({
      id: page.id, data: {
        ...snapshot, editor: 'blocks', blockdoc: { v: 1, update: '', blocks: [{ id: 'form', type: 'form', props }] }
      }
    });
    await f.store.setPageVisibility(page.id, 'public');
    const app = f.app();
    const request = (path: string, body: unknown, method = 'POST') => app.request(path, {
      method, headers: { 'Content-Type': 'application/json', 'X-OpenBook-Client': '1' }, body: JSON.stringify(body)
    });
    const submitted = await request(`/api/pages/${page.id}/forms/contact/submissions`, {
      key: props.submissionKey, idempotencyKey: 'verification-one-row', values: { email: 'test@example.test' }
    });
    expect(submitted.status).toBe(201);
    const reloaded = new FreshStore(f.db); // all observations come from SQL, no live PageStore state
    expect(await reloaded.listRows(database.id)).toHaveLength(1);
    const uploaded = await request(`/api/pages/${page.id}/forms/contact/uploads`, {
      key: props.submissionKey, fieldId: 'files', name: 'test.txt', mime: 'text/plain', data: Buffer.from('fixture').toString('base64')
    });
    expect(uploaded.status).toBe(201);
    expect(await reloaded.listRows(database.id)).toHaveLength(1);
    expect(await f.db.query('SELECT token FROM form_uploads WHERE page_id = $1', [page.id])).toHaveLength(1);
    // A valid capability is not a general write credential, even when supplied
    // in the ordinary content/schema write envelope.
    for (const [path, method] of [
      [`/api/pages/${page.id}`, 'PUT'], [`/api/databases/${database.id}/rows`, 'POST'], [`/api/databases/${database.id}`, 'PATCH']
    ]) {
      expect((await request(path!, { key: props.submissionKey, data: snapshot }, method)).status).toBe(403);
    }
    expect(await reloaded.listRows(database.id)).toHaveLength(1);
    // Seed an extra effect in the harness: the exact row-count check detects it.
    await f.store.createRow(database.id, { name: 'seeded-extra-effect' });
    const rows = await reloaded.listRows(database.id);
    expect(() => expect(rows).toHaveLength(1)).toThrow();
  }
  finally {
    await f.close();
  }
});
