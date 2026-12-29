import {describe, expect, it, vi} from 'vitest';
import type {DataClient} from '@book.dev/sdk';
import {latestClient} from './latestClient';

/** A `create` whose builds finish when, and in the order, the test says. */
function builds() {
  const waiting: Array<(client: DataClient) => void> = [];
  const used: string[] = [];
  const disposed: string[] = [];
  const client = (name: string) => ({name, dispose: () => disposed.push(name)}) as unknown as DataClient;
  const clients = latestClient(
    () => new Promise((resolve) => waiting.push(resolve)),
    (next) => used.push((next as unknown as {name: string}).name),
  );
  const finish = async (index: number, name: string) => {
    waiting[index](client(name));
    await Promise.resolve();
    await Promise.resolve();
  };
  return {clients, finish, used, disposed};
}

describe('latestClient', () => {
  it('ignores a client that is ready only after the window moved to another library', async () => {
    const {clients, finish, used, disposed} = builds();
    clients.build(); // a remote library
    await finish(0, 'remote');
    clients.build(); // the local one, slow to answer
    clients.build(); // and back
    await finish(2, 'remote again');
    await finish(1, 'late local');
    expect(used).toEqual(['remote', 'remote again']);
    expect(disposed).toEqual(['remote', 'late local']);
  });

  it('keeps the client in use until the next one is ready', async () => {
    const {clients, finish, disposed} = builds();
    clients.build();
    await finish(0, 'first');
    clients.build();
    expect(disposed).toEqual([]);
    await finish(1, 'second');
    expect(disposed).toEqual(['first']);
  });

  it('discards everything once stopped', async () => {
    const {clients, finish, used, disposed} = builds();
    clients.build();
    await finish(0, 'open');
    clients.build();
    clients.stop();
    await finish(1, 'too late');
    expect(used).toEqual(['open']);
    expect(disposed).toEqual(['open', 'too late']);
  });

  it('works for clients with nothing to dispose', async () => {
    const use = vi.fn();
    const clients = latestClient(async () => ({}) as DataClient, use);
    clients.build();
    clients.build();
    await vi.waitFor(() => expect(use).toHaveBeenCalledTimes(1));
    clients.stop();
  });
});
