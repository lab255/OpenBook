import '@/i18n/__tests__/loadCatalogs';
import {setIdentityToken, type DataClient} from '@book.dev/sdk';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {setAssetBridge} from '@/lib/assetBridge';
import {holdDoc, registerOpenDoc} from '@/lib/openDocs';
import {personLeft, present} from '@/lib/person';
import {registerBlockEditorDoc} from '@/lib/aiBridge';
import {discardRecordings, hasRecording, meetingRecorder, meetingSessions, meetingSessionsStoring, setMeetingSessionClient, waitsForAuthor} from '../meetingSessions';
import {blockProp, createDoc, decodeSnapshot, encodeSnapshot, findBlock, setBlockProp, type BlockDocSnapshot} from '../model';
import type {BlockEditorController} from '../useBlockEditor';

const identity = (sub: string) => `${btoa('{}')}.${btoa(JSON.stringify({iss: 'i', sub}))}.s`;
const signIn = (who: string | null) => { setIdentityToken(null); personLeft(); if (who) setIdentityToken(identity(who)); };
const soon = (ms = 10) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const track = {stop: vi.fn(), enabled: true};
const stream = {getTracks: () => [track], getAudioTracks: () => [track]};
const getUserMedia = vi.fn(async () => stream as unknown as MediaStream);
class Microphone {
  static isTypeSupported = () => true;
  state = 'inactive'; mimeType = 'audio/webm';
  ondataavailable?: (event: {data: Blob}) => void; onstop?: () => void;
  start() { this.state = 'recording'; }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({data: Object.assign(new Blob(['sound'], {type: 'audio/webm'}), {arrayBuffer: async () => new ArrayBuffer(5)})});
    this.onstop?.();
  }
}

const opened: (() => void)[] = [];

/** A library with one meeting page. It writes down who sent what. */
function library() {
  let page = {id: 'page', name: 'Meeting', data: {blockdoc: encodeSnapshot(createDoc([{id: 'm', type: 'meeting', props: {}, children: []}]))}};
  const sent: [string, string | null][] = [];
  let sounds = 0;
  const before = {upload: async () => {}, transcript: async () => {}, read: async () => {}, save: async () => {}};
  const store = {
    getPage: async () => { sent.push(['read', present()]); await before.read(); return page; },
    savePage: async (next: typeof page) => { sent.push(['page', present()]); await before.save(); page = next; },
  } as unknown as DataClient;
  setMeetingSessionClient(store);
  setAssetBridge({
    putAsset: async () => { sent.push(['sound', present()]); await before.upload(); return {id: `sound-${++sounds}`}; },
    getAsset: async () => null,
    transcribeAsset: async () => { sent.push(['transcript', present()]); await before.transcript(); return {text: `said ${sounds}`, durationMs: 1000}; },
  });
  const open = () => {
    const doc = decodeSnapshot(page.data.blockdoc as BlockDocSnapshot);
    const editor = {doc, readOnly: false} as BlockEditorController;
    const close = registerBlockEditorDoc('page', doc);
    const session = meetingRecorder(editor, findBlock(doc, 'm')!.block, 'page');
    session.attach(editor, findBlock(doc, 'm')!.block);
    opened.push(() => { session.detach(editor); close(); });
    return {doc, editor, session, close: () => { page = {...page, data: {blockdoc: encodeSnapshot(doc)}}; session.detach(editor); close(); }}; // its saver has stored it
  };
  const stored = () => { const block = findBlock(decodeSnapshot(page.data.blockdoc as BlockDocSnapshot), 'm')!.block; return {sounds: (blockProp<unknown[]>(block, 'audioChunks') ?? []).length, transcript: (blockProp<{text: string}[]>(block, 'transcript') ?? []).map(({text}) => text), status: blockProp(block, 'status')}; };
  return {store, sent, before, open, stored, by: () => [...new Set(sent.map(([, who]) => who))]};
}

beforeEach(() => {
  vi.stubGlobal('MediaRecorder', Microphone);
  Object.defineProperty(navigator, 'mediaDevices', {configurable: true, value: {getUserMedia}});
  getUserMedia.mockReset().mockResolvedValue(stream as unknown as MediaStream);
  track.stop.mockClear();
});
afterEach(async () => {
  signIn('mira'); // nothing waits for her into the next test
  opened.splice(0).forEach((close) => close());
  meetingSessions().forEach((session) => session.discard());
  await soon();
  setMeetingSessionClient(null); setAssetBridge(null); signIn(null); vi.unstubAllGlobals();
});

describe('a recording stays with whoever started it', () => {
  it('on a page that is no longer open: it stops, nothing is sent, and it goes on when they are back', async () => {
    signIn('mira');
    const {open, sent, stored, by} = library(), page = open();
    await page.session.start(); page.close(); await soon();
    sent.length = 0; track.stop.mockClear();
    signIn('noor');
    expect(track.stop).toHaveBeenCalled(); // at once, before anything else learns of it
    expect(page.session.active).toBe(false);
    await soon(50);
    expect(sent).toEqual([]);
    expect(waitsForAuthor(page.session)).toBe(true);
    expect(meetingSessionsStoring()).toBe(true);
    const close = new Event('beforeunload', {cancelable: true}); window.dispatchEvent(close);
    expect(close.defaultPrevented).toBe(true);
    signIn(null); await soon(50);
    expect(sent).toEqual([]);
    signIn('mira'); await soon(50);
    expect(by()).toEqual(['i#mira']);
    expect(stored()).toEqual({sounds: 1, transcript: ['said 1'], status: 'done'});
    expect(meetingSessions()).toEqual([]);
  });

  it('a transcript that was asked for before comes back with them', async () => {
    signIn('mira');
    const {open, before, sent, stored, by} = library(), page = open();
    let heard = () => {}; before.transcript = () => new Promise<void>((resolve) => { heard = resolve; });
    await page.session.start(); page.close(); page.session.stop(); await soon(50);
    expect(stored()).toMatchObject({sounds: 1, transcript: []});
    signIn('noor'); heard(); await soon(50);
    expect(stored().transcript).toEqual([]);
    signIn('mira'); await soon(50);
    expect(stored()).toEqual({sounds: 1, transcript: ['said 1'], status: 'done'});
    expect(by()).toEqual(['i#mira']);
    expect(sent.filter(([what]) => what === 'transcript')).toHaveLength(1);
  });

  it('also if they leave while the page is being changed', async () => {
    signIn('mira');
    const {open, before, sent, stored, by} = library(), page = open();
    await page.session.start(); page.close(); await soon();
    let read = () => {}; before.read = () => new Promise<void>((resolve) => { read = resolve; });
    page.session.stop(); await soon();
    signIn('noor'); before.read = async () => {}; read(); await soon(50);
    expect(sent.filter(([, who]) => who !== 'i#mira')).toEqual([]);
    expect(stored().sounds).toBe(0);
    signIn('mira'); await soon(50);
    expect(by()).toEqual(['i#mira']);
    expect(stored()).toEqual({sounds: 1, transcript: ['said 1'], status: 'done'});
  });

  it('the microphone doesn’t start for the next person after a late permission', async () => {
    signIn('mira');
    const {open, sent} = library(), page = open();
    let allow: (stream: MediaStream) => void = () => {};
    getUserMedia.mockImplementationOnce(() => new Promise((resolve) => { allow = resolve; }));
    const starting = page.session.start();
    signIn('noor'); allow(stream as unknown as MediaStream); await starting; await soon();
    expect(track.stop).toHaveBeenCalled();
    expect(page.session.mode).toBe('idle');
    expect(hasRecording('page', 'i#mira')).toBe(false); // nothing was recorded
    expect(sent).toEqual([]);
  });

  it('the next person has their own in the same block, and neither gets into the other’s', async () => {
    signIn('mira');
    const {open, sent, stored} = library(), first = open();
    await first.session.start(); first.close(); await soon();
    sent.length = 0;
    signIn('noor');
    const second = open();
    expect(second.session).not.toBe(first.session);
    expect(second.session.chunks).toEqual([]); // not the sound of somebody else
    await second.session.start();
    // The library still says that the first one runs.
    expect(second.session.active).toBe(false);
    second.close();
    signIn('mira'); await soon(50);
    const again = open(); expect(again.session).not.toBe(second.session); again.close();
    signIn('noor');
    const third = open(); await third.session.start(); third.close(); third.session.stop(); await soon(50);
    expect(stored()).toEqual({sounds: 2, transcript: ['said 1', 'said 2'], status: 'done'});
    expect(sent.filter(([what]) => what === 'sound')).toEqual([['sound', 'i#mira'], ['sound', 'i#noor']]);
  });

  it('goes into the page held for them, and into nobody else’s', async () => {
    signIn('mira');
    const {open, before, sent, stored} = library(), page = open();
    let heard = () => {}; before.transcript = () => new Promise<void>((resolve) => { heard = resolve; });
    await page.session.start(); page.session.stop(); await soon(50);
    signIn('noor'); sent.length = 0;
    const theirs = createDoc([{id: 'm', type: 'meeting', props: {}, children: []}]);
    const copy = createDoc([{id: 'm', type: 'meeting', props: {}, children: []}]);
    const stops = [holdDoc('page', theirs, 'i#somebody'), registerOpenDoc('page', copy)];
    heard(); await soon();
    expect([theirs, copy].map((doc) => blockProp(findBlock(doc, 'm')!.block, 'transcript'))).toEqual([undefined, undefined]);
    stops.forEach((stop) => stop());
    const release = holdDoc('page', page.doc, 'i#mira');
    page.session.setReadOnly(true); await soon();
    expect(blockProp<{text: string}[]>(findBlock(page.doc, 'm')!.block, 'transcript')).toMatchObject([{text: 'said 1'}]);
    expect(meetingRecorder(page.editor, findBlock(page.doc, 'm')!.block, 'page')).toBe(page.session);
    expect(sent).toEqual([]);
    expect(stored().transcript).toEqual([]);
    release(); page.close();
  });

  it('doesn’t come up on the page while the next person has it open', async () => {
    signIn('mira');
    const {open, before, stored} = library(), page = open();
    let heard = () => {}; before.transcript = () => new Promise<void>((resolve) => { heard = resolve; });
    await page.session.start(); page.close(); page.session.stop(); await soon(50);
    signIn('noor');
    const theirs = open();
    heard(); await soon(50);
    expect(blockProp(findBlock(theirs.doc, 'm')!.block, 'transcript')).toBeUndefined();
    theirs.close(); signIn('mira'); await soon(50);
    expect(stored()).toEqual({sounds: 1, transcript: ['said 1'], status: 'done'});
  });

  it('is finished once it is, whatever was still waiting to be noted before', async () => {
    let stopped = () => {};
    vi.stubGlobal('MediaRecorder', class extends Microphone {
      stop() { this.state = 'inactive'; stopped = () => this.onstop?.(); } // it answers later, and heard nothing
    });
    signIn('mira');
    const page = library().open();
    await page.session.start();
    signIn('noor'); // stops, which can't be noted before the page is held
    const release = holdDoc('page', page.doc, 'i#mira');
    stopped(); await soon();
    const status = () => blockProp(findBlock(page.doc, 'm')!.block, 'status');
    expect(status()).toBe('done');
    signIn('mira'); await soon();
    expect(status()).toBe('done');
    release();
  });

  it('can be discarded, and then nothing of it is sent any more', async () => {
    signIn('mira');
    const {open, sent, stored} = library(), page = open();
    await page.session.start(); page.close(); await soon();
    signIn('noor'); sent.length = 0;
    discardRecordings('page', 'i#noor'); expect(hasRecording('page', 'i#mira')).toBe(true);
    discardRecordings('page', 'i#mira'); expect(hasRecording('page', 'i#mira')).toBe(false);
    expect(meetingSessions()).toEqual([]);
    await soon();
    expect(meetingSessionsStoring()).toBe(false);
    signIn(null); await soon();
    expect(sent).toEqual([]);
    signIn('mira'); await soon(50);
    expect([...new Set(sent.map((one) => one.join(' as ')))]).toEqual(['read as i#mira', 'page as i#mira']);
    expect(stored()).toEqual({sounds: 0, transcript: [], status: 'done'}); // so they can record here again
    const again = open(); await again.session.start();
    expect(again.session.active).toBe(true);
  });

  it('warns before closing also when only its end is still to be noted', async () => {
    signIn('mira');
    const page = library().open();
    await page.session.start(); page.session.pause(); page.close(); await soon(50);
    expect(page.session.unsaved).toBe(false);
    signIn('noor'); await soon();
    expect(waitsForAuthor(page.session)).toBe(true);
    const close = new Event('beforeunload', {cancelable: true}); window.dispatchEvent(close);
    expect(close.defaultPrevented).toBe(true);
  });

  it('is asked about once on the way out', async () => {
    signIn('mira');
    const page = library().open();
    await page.session.start(); page.close(); signIn('noor'); await soon();
    expect(meetingSessionsStoring(new Set())).toBe(true);
    expect(meetingSessionsStoring(new Set(['page']))).toBe(false);
  });

  it('goes on while their sign-in is only away for a moment, and is sent once it is there', async () => {
    signIn('mira');
    const {open, sent, stored, by} = library(), page = open();
    await page.session.start(); page.close(); await soon(); sent.length = 0;
    setIdentityToken(null);
    expect(page.session.active).toBe(true);
    page.session.pause(); await soon(50);
    expect(sent).toEqual([]);
    setIdentityToken(identity('mira')); await soon(50);
    expect(page.session.active).toBe(true);
    page.session.stop(); await soon(50);
    expect(by()).toEqual(['i#mira']);
    expect(stored()).toEqual({sounds: 1, transcript: ['said 1'], status: 'done'});
  });

  it('started with nobody signed in, it goes on with whoever signs in, and then stays theirs', async () => {
    signIn(null);
    const {open, sent} = library(), page = open();
    await page.session.start(); page.close(); await soon();
    signIn('mira');
    expect(page.session.active).toBe(true);
    sent.length = 0;
    signIn('noor'); await soon(50);
    expect(page.session.active).toBe(false);
    expect(sent).toEqual([]);
  });

  it.each([
    ['nobody leaves', []],
    ['the account changes many times', Array(12).fill(() => signIn('noor'))],
    ['the sign-in is gone for a moment, many times', Array(12).fill(() => setIdentityToken(null))],
  ] as [string, (() => void)[]][])('is saved as few times when %s', async (_, leave) => {
    signIn('mira');
    const {open, before, sent, stored} = library(), page = open();
    before.read = () => soon(15);
    await page.session.start(); page.close(); page.session.stop();
    for (const each of leave) { await soon(5); each(); await soon(5); setIdentityToken(identity('mira')); }
    await vi.waitFor(() => expect(stored()).toEqual({sounds: 1, transcript: ['said 1'], status: 'done'}), {timeout: 3000});
    await soon(100);
    expect(sent.filter(([what]) => what === 'page').length).toBeLessThanOrEqual(5);
    expect(sent.filter(([what]) => what === 'sound')).toHaveLength(1);
    expect(meetingSessions()).toEqual([]);
  });

  describe('after it was discarded, nothing of it is written any more', () => {
    it.each(['sound', 'transcript'] as const)('when they are back before the %s has arrived', async (what) => {
      signIn('mira');
      const {open, before, sent, stored} = library(), page = open();
      let answer = () => {}; before[what === 'sound' ? 'upload' : 'transcript'] = () => new Promise<void>((resolve) => { answer = resolve; });
      await page.session.start(); page.close(); page.session.stop(); await soon(50);
      signIn('noor'); page.session.discard(); await soon();
      signIn('mira'); await soon(50);
      answer(); await soon(50);
      expect(stored()).toEqual({sounds: what === 'sound' ? 0 : 1, transcript: [], status: 'done'});
      expect(sent.filter(([each]) => each === 'transcript')).toHaveLength(what === 'sound' ? 0 : 1);
      expect(page.session.error).toBe('');
      expect(meetingSessions()).toEqual([]);
    });

    it('when the last piece only comes in after they are back', async () => {
      let late = () => {};
      vi.stubGlobal('MediaRecorder', class extends Microphone { stop() { late = () => super.stop(); } });
      signIn('mira');
      const {open, sent, stored} = library(), page = open();
      await page.session.start(); page.close();
      signIn('noor'); page.session.discard();
      signIn('mira'); await soon(50);
      expect(page.session.discarded).toBe(false); // its end is noted
      late(); await soon(50);
      expect(sent.filter(([what]) => what === 'sound')).toEqual([]);
      expect(stored()).toEqual({sounds: 0, transcript: [], status: 'done'});
      expect(meetingSessions()).toEqual([]);
    });

    it.each([
      ['sound', 'is about to be sent again', new Error('no network')],
      ['transcript', 'is about to be asked for again', new Error('no network')],
      ['transcript', 'is refused', Object.assign(new Error('no'), {status: 403})],
    ] as const)('when the %s %s', async (what, _, error) => {
      signIn('mira');
      const {open, before, sent, stored} = library(), page = open();
      let answer = () => {}; const refused = new Promise<void>((_resolve, reject) => { answer = () => reject(error); });
      before[what === 'sound' ? 'upload' : 'transcript'] = () => refused;
      await page.session.start(); page.close(); page.session.stop(); await soon(50);
      if (!('status' in error)) { answer(); await soon(); }
      signIn('noor'); page.session.discard();
      expect(page.session.chunks).toEqual([]);
      await soon();
      const errors = new Set<string>(); page.session.subscribe(() => errors.add(page.session.error));
      signIn('mira'); answer(); await soon(1100);
      expect(sent.filter(([each]) => each === what)).toHaveLength(1);
      expect([...errors]).toEqual(['']); // it isn't theirs to worry about any more
      expect(stored()).toEqual({sounds: what === 'sound' ? 0 : 1, transcript: [], status: 'done'});
      expect(meetingSessions()).toEqual([]);
    });
  });

  it('started with nobody signed in, the next person doesn’t see it once somebody signed in', async () => {
    signIn(null);
    const {open, before} = library(), page = open();
    before.upload = () => Promise.reject(Object.assign(new Error('no'), {status: 403}));
    await page.session.start(); page.session.stop(); await soon(50); page.close();
    signIn('mira');
    const theirs = open(); expect(theirs.session).toBe(page.session); theirs.close();
    signIn('noor');
    const next = open();
    expect(next.session).not.toBe(page.session);
    expect(next.session.chunks).toEqual([]);
    expect(meetingSessions()).toContain(page.session);
  });

  it('started with nobody signed in, it stays in the block while it runs, beside one that failed', async () => {
    signIn('mira');
    const {open, before} = library(), first = open();
    before.upload = () => Promise.reject(Object.assign(new Error('no'), {status: 403}));
    await first.session.start(); first.session.stop(); await soon(50); first.close();
    signIn(null);
    const second = open(); await second.session.start();
    signIn('mira');
    const shown = () => meetingRecorder(second.editor, findBlock(second.doc, 'm')!.block, 'page');
    expect(shown()).toBe(second.session);
    expect(second.session.active).toBe(true);
    expect(meetingSessions()).toContain(first.session);
    before.upload = async () => {}; second.session.stop(); await soon(50); second.close();
    expect(shown()).toBe(first.session); // and then the block shows that one again
  });

  describe('one that failed is not lost when the page still shows another', () => {
    /** Mira's upload failed. The page shows one made with nobody signed in when she comes back. */
    const shown = async () => {
      signIn('mira');
      const lib = library(), first = lib.open();
      lib.before.upload = () => Promise.reject(Object.assign(new Error('no'), {status: 403}));
      await first.session.start(); first.session.stop(); await soon(50);
      expect(first.session.unsaved).toBe(true);
      first.close(); signIn(null);
      const second = lib.open();
      expect(second.session).not.toBe(first.session);
      return {...lib, failed: first.session, second};
    };

    it('recording goes on in the failed one', async () => {
      const {before, failed, second, stored} = await shown();
      before.upload = async () => {};
      await second.session.start(); second.session.stop(); await soon(50);
      signIn('mira');
      failed.setReadOnly(true); // as on a page that was held for her
      const drawn = vi.fn(); second.session.subscribe(drawn);
      await second.session.start();
      expect(drawn).toHaveBeenCalled();
      expect([second.session.active, failed.active, failed.visible]).toEqual([false, true, true]);
      expect(meetingRecorder(second.editor, findBlock(second.doc, 'm')!.block, 'page')).toBe(failed);
      expect(meetingSessions()).toContain(failed);
      failed.stop(); await failed.upload(failed.chunks[0]); await soon(50);
      second.close(); failed.detach(second.editor);
      expect(stored()).toMatchObject({sounds: 3, status: 'done'});
      expect(meetingSessions()).toEqual([]);
    });

    it('the page is drawn again when they sign in, and then shows the failed one', async () => {
      const {failed, second} = await shown();
      const drawn = vi.fn(); await second.session.start(); second.session.stop(); await soon(50);
      second.session.subscribe(drawn);
      signIn('mira');
      expect(drawn).toHaveBeenCalled();
      expect(meetingRecorder(second.editor, findBlock(second.doc, 'm')!.block, 'page')).toBe(failed);
    });

    it('also if only its transcript failed', async () => {
      signIn('mira');
      const {open, before} = library(), first = open();
      before.transcript = () => Promise.reject(Object.assign(new Error('no'), {status: 403}));
      await first.session.start(); first.session.stop(); await soon(50); first.close();
      expect(first.session.unsaved).toBe(false);
      signIn(null);
      const second = open(); before.transcript = async () => {};
      await second.session.start(); second.session.stop(); await soon(50);
      signIn('mira');
      expect(meetingSessions()).toContain(first.session);
    });

    it('and if both failed, both stay', async () => {
      const {failed, second} = await shown();
      await second.session.start(); second.session.stop(); await soon(50);
      signIn('mira');
      second.session.attach(second.editor, findBlock(second.doc, 'm')!.block);
      expect(meetingSessions()).toEqual(expect.arrayContaining([failed, second.session]));
      expect(hasRecording('page', 'i#mira')).toBe(true);
      expect(meetingSessionsStoring()).toBe(true);
      failed.discard();
      expect(meetingSessionsStoring()).toBe(true); // the other one still is
    });
  });

  it('in the library kept on this device it doesn’t matter who is signed in', async () => {
    signIn('mira');
    const {store, open, stored} = library();
    setMeetingSessionClient(store, true);
    const page = open();
    await page.session.start(); page.close(); await soon();
    signIn('noor'); await soon();
    expect(page.session.active).toBe(true);
    page.session.stop(); await soon(50);
    expect(stored()).toEqual({sounds: 1, transcript: ['said 1'], status: 'done'});
  });
});

describe('after a discard the block can record again', () => {
  const never = () => new Promise<void>(() => {});
  const refused = (status?: number) => () => Promise.reject(Object.assign(new Error('no'), {status}));
  type Page = ReturnType<ReturnType<typeof library>['open']>;
  type Before = ReturnType<typeof library>['before'];
  const cases: [string, (page: Page, before: Before) => Promise<unknown> | void][] = [
    ['while the microphone is asked for', (page) => { getUserMedia.mockImplementationOnce(() => new Promise(() => {})); void page.session.start(); }],
    ['while it records', (page) => page.session.start()],
    ['while it is paused', async (page) => { await page.session.start(); page.session.pause(); }],
    ['before the microphone has given its last piece', async (page) => {
      vi.stubGlobal('MediaRecorder', class extends Microphone { stop() { this.state = 'inactive'; setTimeout(() => super.stop(), 40); } });
      await page.session.start(); page.session.stop();
    }],
    ['while sound is sent', async (page, before) => { before.upload = never; await page.session.start(); page.session.stop(); }],
    ['while sound is sent that arrives later', async (page, before) => { before.upload = () => soon(60); await page.session.start(); page.session.stop(); }],
    ['before sound is sent again', async (page, before) => { before.upload = refused(); await page.session.start(); page.session.stop(); }],
    ['after sound was refused', async (page, before) => { before.upload = refused(403); await page.session.start(); page.session.stop(); }],
    ['while it is transcribed', async (page, before) => { before.transcript = never; await page.session.start(); page.session.stop(); }],
    ['after the transcript was refused', async (page, before) => { before.transcript = refused(403); await page.session.start(); page.session.stop(); }],
  ];
  const places: [string, (lib: ReturnType<typeof library>, page: Page) => void][] = [
    ['on the open page', () => {}],
    ['from the bubble, with the page closed', (_lib, page) => page.close()],
  ];
  const people: [string, (lib: ReturnType<typeof library>) => void][] = [
    ['signed in', () => signIn('mira')],
    ['signed out', () => signIn(null)],
    ['in the library kept on this device', (lib) => { signIn('mira'); setMeetingSessionClient(lib.store, true); }],
  ];
  describe.each(people)('%s', (_, who) => describe.each(places)('%s', (_place, leave) => {
    it.each(cases)('%s', async (_case, until) => {
      signIn('mira');
      const lib = library(); who(lib);
      const {open, before, stored} = lib, page = open();
      await until(page, before); await soon();
      leave(lib, page); await soon(20);
      const kept = stored().sounds;
      page.session.discard(); await soon(20);
      before.upload = async () => {}; before.transcript = async () => {};
      const again = page.session.visible ? page : open();
      expect(blockProp(findBlock(again.doc, 'm')!.block, 'status') ?? 'idle').toMatch(/idle|done/);
      await again.session.start();
      expect(again.session.active).toBe(true);
      await soon(50); // whatever was still on its way
      expect(again.session.active).toBe(true);
      again.session.stop(); await soon(80);
      again.close(); await soon(20);
      expect(stored()).toMatchObject({status: 'done'});
      expect(stored().sounds).toBeGreaterThan(kept);
      expect(again.session.error).toBe('');
      expect(meetingSessions()).toEqual([]);
    });
  }));

  const status = (doc: Page['doc']) => blockProp(findBlock(doc, 'm')!.block, 'status');
  /** Recorded on a page that is closed by now. The piece is in the copy that is about to be saved. */
  const halfSaved = async () => {
    signIn('mira');
    const lib = library(), page = lib.open();
    await page.session.start(); page.close(); await soon(50);
    let reads = 0, go = () => {}; const wait = new Promise<void>((resolve) => { go = resolve; });
    // The page is read a second time right before it is saved whole.
    lib.before.read = () => { reads += 1; return reads === 2 ? wait : Promise.resolve(); };
    page.session.pause(); await vi.waitFor(() => expect(reads).toBe(2));
    return {...lib, page, go: () => { lib.before.read = async () => {}; go(); }};
  };
  it.each([
    ['with its author here', () => {}, () => {}],
    ['with its author away', () => signIn('noor'), () => signIn('mira')],
  ])('a piece that was just being saved with the page is not stored, %s', async (_, leave, back) => {
    const {page, stored, go} = await halfSaved();
    await soon(20); leave(); page.session.discard(); await soon(); back(); await soon(); go(); await soon(80);
    expect(stored()).toEqual({sounds: 0, transcript: [], status: 'done'});
    expect(page.session.error).toBe('');
    expect(meetingSessions()).toEqual([]);
  });

  it('also at once, while its end is still being saved', async () => {
    signIn('mira');
    const {open, before} = library(), page = open();
    await page.session.start(); page.close(); await soon(50);
    let saved = () => {}; before.save = () => new Promise<void>((resolve) => { saved = resolve; });
    page.session.discard(); await soon();
    const again = open(); expect(status(again.doc)).toBe('recording'); // as the library still has it
    await again.session.start();
    expect(again.session.active).toBe(true);
    before.save = async () => {}; saved(); await soon(50);
    expect(again.session.active).toBe(true);
    expect(status(again.doc)).toBe('recording');
  });

  it('without a connection its end is noted later, and nobody is bothered with it', async () => {
    signIn('mira');
    const {open, before, stored} = library(), page = open();
    await page.session.start(); page.close(); await soon(50);
    before.save = refused();
    const errors = new Set<string>(); page.session.subscribe(() => errors.add(page.session.error));
    page.session.discard(); await soon(50);
    expect([...errors]).toEqual(['']);
    expect(stored().status).toBe('recording');
    expect(hasRecording('page', 'i#mira')).toBe(false);
    before.save = async () => {};
    const again = open(); expect(status(again.doc)).toBe('done');
    await again.session.start(); expect(again.session.active).toBe(true);
  });

  it('nothing is left of it when the page can’t be written any more', async () => {
    signIn('mira');
    const {open, before} = library(), page = open();
    await page.session.start(); page.close(); await soon(50);
    before.save = refused(403);
    page.session.discard(); await soon(50);
    expect(page.session.error).toBe('');
    expect(meetingSessions()).toEqual([]);
  });

  it('a late refusal of something from before it is not shown', async () => {
    signIn('mira');
    const {open, before, stored} = library(), page = open();
    await page.session.start(); page.close(); await soon(50);
    let refuse = () => {}; before.save = () => new Promise<void>((_resolve, reject) => { refuse = () => { before.save = async () => {}; reject(Object.assign(new Error('no'), {status: 403})); }; });
    page.session.pause(); await soon(50);
    page.session.discard();
    const errors = new Set<string>(); page.session.subscribe(() => errors.add(page.session.error));
    refuse(); await soon(50);
    expect([...errors]).toEqual(['']);
    expect(stored()).toEqual({sounds: 0, transcript: [], status: 'done'}); // which was saved all the same
  });

  it.each(['pause', 'stop'] as const)('and a late refusal doesn’t stop the next recording either (%s)', async (how) => {
    signIn('mira');
    const {open, before} = library(), page = open();
    await page.session.start(); page.close(); await soon(50);
    let refuse = () => {}; before.save = () => new Promise<void>((_resolve, reject) => { refuse = () => { before.save = async () => {}; reject(Object.assign(new Error('no'), {status: 403})); }; });
    page.session[how](); await soon(50); // saves the piece, or first that it stopped
    page.session.discard();
    const again = open(); await again.session.start();
    expect(again.session.active).toBe(true);
    refuse(); await soon(50);
    expect([again.session.active, again.session.error]).toEqual([true, '']);
    before.upload = refused(403); again.session.stop(); await soon(50);
    expect(again.session.error).not.toBe(''); // what goes wrong from now on is shown
  });

  it('a late answer doesn’t hide what went wrong with the next recording', async () => {
    signIn('mira');
    const {open, before} = library(), page = open();
    let answer = () => {}; before.upload = () => new Promise<void>((resolve) => { answer = resolve; });
    await page.session.start(); page.session.stop(); await soon(20);
    page.session.discard(); before.upload = refused(403);
    await page.session.start(); page.session.stop(); await soon(20);
    expect(page.session.error).not.toBe('');
    answer(); await soon(20);
    expect(page.session.error).not.toBe('');
  });

  it('it doesn’t end what somebody records there meanwhile', async () => {
    signIn('mira');
    const {open, before} = library(), page = open();
    before.upload = refused(403);
    await page.session.start(); page.session.stop(); await soon(50);
    expect(status(page.doc)).toBe('done');
    setBlockProp(findBlock(page.doc, 'm')!.block, 'status', 'recording'); // on another device
    page.session.discard(); await soon(50);
    expect(status(page.doc)).toBe('recording');
  });

  it('nothing shows for the next person if its author leaves right after', async () => {
    signIn('mira');
    const {open, before, stored} = library(), page = open();
    await page.session.start(); page.close(); await soon(50);
    before.read = () => soon(30);
    page.session.discard(); signIn('noor'); await soon(80);
    expect(waitsForAuthor(page.session)).toBe(false);
    expect(hasRecording('page', 'i#mira')).toBe(false);
    signIn('mira'); await soon(120);
    expect(stored().status).toBe('done');
    expect(meetingSessions()).toEqual([]);
  });
});
