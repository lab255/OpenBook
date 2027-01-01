import {PassThrough} from 'node:stream';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {deviceMark, doorCall, isDoorCall, isPlainTarget, readDeviceMark, readDoorLine} from './doorMark';
import {watchParentDeath} from './parentDeath';

const secret = Uint8Array.from({length: 32}, (_, i) => i);
const key = '8a4c2b328607a89ae4540a52e8865a421b2f74ac83e7ff3c96055e757c4f17be';
const at = 1798761600;
afterEach(() => { vi.useRealTimers(); });

describe('marks', () => {
  // The door in the desktop app is tested against the same values.
  it('are made the same way on both sides', () => {
    expect(deviceMark(secret, key, at, 'GET', '/api/pages?limit=5')).toBe(`v1.${key}.${at}.cb52ef1b8b8ad31bde1b66549b35646c31b95bcce1f2a1fa63f0a0ef52642217`);
    expect(doorCall(secret, at, 'POST', '/api/devices', '{"state":"test"}')).toBe(`v1.${at}.747b3d8f756e4bc6ab95112bdc642ca69c4ad9cbee7816ba6df983945f45e058`);
  });

  it('count for the request they were made for, and for half a minute', () => {
    const mark = deviceMark(secret, key, at, 'GET', '/api/pages');
    const read = (seconds: number, presented = mark, by = secret, method = 'GET', target = '/api/pages') => {
      vi.useFakeTimers({now: seconds * 1000});
      return readDeviceMark(presented, by, method, target);
    };
    for (const seconds of [at - 30, at, at + 30]) expect(read(seconds)).toBe(key);
    for (const seconds of [at - 31, at + 31]) expect(read(seconds)).toBeNull();
    expect(read(at, mark, secret, 'DELETE')).toBeNull();
    expect(read(at, mark, secret, 'GET', '/api/pages?limit=1')).toBeNull();
    expect(read(at, mark, new Uint8Array(32))).toBeNull();
    for (const wrong of ['', 'v1', `${mark}, ${mark}`, `${mark} `, mark.replace('v1', 'v2'), mark.toUpperCase(), mark.replace(key, key.replace('8', '9')), mark.slice(0, -1)]) {
      expect(read(at, wrong), wrong).toBeNull();
    }
  });

  it('of the door itself also cover what it sends', () => {
    vi.useFakeTimers({now: at * 1000});
    const call = doorCall(secret, at, 'POST', '/api/door/start', 'one');
    const right = (body: string, presented = call) => isDoorCall(presented, secret, 'POST', '/api/door/start', Buffer.from(body));
    expect(right('one')).toBe(true);
    expect(right('two')).toBe(false);
    expect(right('one', deviceMark(secret, key, at, 'POST', '/api/door/start'))).toBe(false);
  });

  it('are only for an address that reads one way', () => {
    const plain = (target: string) => isPlainTarget(target, new URL(`http://localhost${target}`));
    for (const target of ['/', '/api/pages', '/api/pages/p%20q?limit=5&q=a%2Fb..', '/api/a.b/..c']) expect(plain(target), target).toBe(true);
    for (const target of ['/api/a/../b', '/api/./b', '/api/..', '/api/%2e%2e/b', '/api/a%2Fb', '/api/a%5cb', '/api//b', '/api\\b', '/api/b#c', '/api/é', '/api/b?', '/api/a b']) {
      expect(plain(target), target).toBe(false);
    }
  });
});

describe('the line with the secret', () => {
  const hex = Buffer.from(secret).toString('hex');
  const line = `OPENBOOK_DOOR {"v":1,"secret":"${hex}"}\n`;

  it('is read in pieces, and the end of the input still means that the app has gone', async () => {
    const input = new PassThrough();
    const read = readDoorLine(input);
    input.write(line.slice(0, 20));
    await new Promise((resolve) => setTimeout(resolve, 5));
    input.write(`${line.slice(20)}more that nobody reads`);
    expect(await read).toEqual(secret);
    expect(input.isPaused()).toBe(true);
    input.end();
    const gone = vi.fn();
    const stop = watchParentDeath(gone, {stdin: input});
    await vi.waitFor(() => expect(gone).toHaveBeenCalled());
    stop();
  });

  it('opens no door when it is late, too long or wrong, and says nothing of it', async () => {
    const said = vi.spyOn(console, 'error');
    for (const wrong of ['\n', 'OPENBOOK_DOOR {}\n', line.replace('"v":1', '"v":2'), line.replace(hex, hex.slice(2)), line.replace(hex, hex.toUpperCase().replace('0', 'G')), ` ${line}`, `${'x'.repeat(300)}`, line.replace('{', `{"x":"${'y'.repeat(200)}",`)]) {
      const input = new PassThrough();
      const read = readDoorLine(input);
      input.write(wrong);
      expect(await read, wrong).toBeNull();
    }
    expect(await readDoorLine(new PassThrough(), 10)).toBeNull();
    expect(said).not.toHaveBeenCalled();
    said.mockRestore();
  });

  it('that never comes because the input ended says so', async () => {
    const input = new PassThrough();
    const read = readDoorLine(input);
    input.end(line.slice(0, 30));
    expect(await read).toBe('gone');
  });
});
