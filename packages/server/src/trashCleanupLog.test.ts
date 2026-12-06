import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect, test, vi} from 'vitest';
import {PageStore} from './store';
import {startServer, type RunningServer} from './server';

test('hourly cleanup reports a blocked set on change, not on every sweep', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ob-trash-log-'));
  const blocked = [{id: 'blocked', name: 'Blocked'}];
  const purge = vi.spyOn(PageStore.prototype, 'purgeTrash').mockImplementation(async () => ({purged: 0, blockedCount: blocked.length, blocked}));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  let server: RunningServer | undefined;
  const messages = () => warn.mock.calls.filter(call => String(call[0]).includes('trash cleanup: blocked'));
  try {
    server = await startServer({dataDir: dir, host: '127.0.0.1', port: 0, trashCleanupIntervalMs: 50, maintenanceIntervalMs: 0, backupCatchUpDelayMs: 60000});
    await vi.waitFor(() => expect(purge.mock.calls.length).toBeGreaterThanOrEqual(3));
    expect(messages()).toHaveLength(1);
    blocked.push({id: 'another', name: 'Another'});
    await vi.waitFor(() => expect(messages()).toHaveLength(2));
  } finally {await server?.close(); vi.restoreAllMocks(); await rm(dir, {recursive: true, force: true});}
});
