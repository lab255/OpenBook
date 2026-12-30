import {describe, expect, it, vi} from 'vitest';
import {HttpDataClient, onAddressRefusal, refusedIdentity} from './index.js';

/** A library whose answers arrive when the test says so. */
function library() {
  const waiting: Array<(res: Response) => void> = [];
  const client = new HttpDataClient('https://books.example', undefined, {
    fetchImpl: () => new Promise<Response>((done) => { waiting.push(done); }),
    getIdentity: () => ({jws: 'a.b.c'}),
  });
  const read = () => {
    const done = client.listPages().catch(() => undefined);
    const answer = waiting[waiting.length - 1];
    return async (res: Response) => { answer(res); await done; };
  };
  return {client, read, waiting};
}
const refusal = (error = 'identity rejected: wrong-audience') => Response.json({error}, {status: 401});

describe('a library that refuses a sign-in for its address', () => {
  it('is known by it until it accepts any later request', async () => {
    const {client, read} = library();
    const told = vi.fn();
    const stop = onAddressRefusal(told);
    await read()(refusal());
    expect(refusedIdentity(client)).toBe('a.b.c');
    await read()(refusal());
    expect(told).toHaveBeenCalledTimes(1);
    await read()(Response.json([]));
    expect(refusedIdentity(client)).toBeNull();
    expect(told).toHaveBeenCalledTimes(2);
    stop();
  });

  it('goes by the later request, in whatever order the answers arrive', async () => {
    const {client, read} = library();
    const before = read();
    const after = read();
    await after(Response.json([]));
    await before(refusal()); // from before it was allowed
    expect(refusedIdentity(client)).toBeNull();
    const old = read();
    await read()(refusal());
    await old(Response.json([])); // from before it was forbidden
    expect(refusedIdentity(client)).toBe('a.b.c');
  });

  it('is not known by a refusal for another reason, nor cleared by its owner’s change alone', async () => {
    const {client, read, waiting} = library();
    await read()(refusal('identity rejected: expired'));
    expect(refusedIdentity(client)).toBeNull();
    await read()(refusal());
    const change = client.setInstancePolicy({requireAudience: false});
    waiting[waiting.length - 1](Response.json({}));
    await change;
    expect(refusedIdentity(client)).toBe('a.b.c');
  });
});
