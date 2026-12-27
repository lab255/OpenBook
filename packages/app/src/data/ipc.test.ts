import {expect, it, vi} from 'vitest';
import {API} from '@book.dev/sdk';
import {tauriFetch} from './ipc';

const invoke = vi.hoisted(() => vi.fn<(command: string, args: {streamId: string}) => Promise<void>>().mockResolvedValue(undefined));
vi.mock('@tauri-apps/api/core', () => ({Channel: class {}, invoke}));

it('desktop chat stops its own socket before the first token', async () => {
  const cancel = new AbortController();
  const pending = tauriFetch(API.agentChat, {method: 'POST', signal: cancel.signal});
  const [command, {streamId}] = invoke.mock.calls[0];
  expect(command).toBe('api_request_stream');
  cancel.abort();
  await expect(pending).rejects.toMatchObject({name: 'AbortError'});
  expect(invoke).toHaveBeenLastCalledWith('api_request_abort', {streamId});
});

it('forwards a tunnel disconnect as a cancel with the original remote credentials', async () => {
  const cancel = new AbortController();
  const replyId = 'c'.repeat(64);
  const headers = {'x-openbook-forwarded': '1', 'x-openbook-identity': 'original'};
  const pending = tauriFetch(API.agentChat, {
    method: 'POST', signal: cancel.signal, headers, body: JSON.stringify({replyId, provider: 'mock'}),
  });
  cancel.abort();
  await expect(pending).rejects.toMatchObject({name: 'AbortError'});
  expect(invoke).toHaveBeenCalledWith('api_request', {
    method: 'POST', path: API.agentChat, headers: Object.entries(headers),
    body: JSON.stringify({cancelReplyId: replyId, provider: 'mock'}),
  });
});
