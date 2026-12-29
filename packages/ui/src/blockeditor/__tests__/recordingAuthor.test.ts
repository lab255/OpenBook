import '@/i18n/__tests__/loadCatalogs';
import {setIdentityToken, type DataClient} from '@book.dev/sdk';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {setAssetBridge} from '@/lib/assetBridge';
import {holdDoc, registerOpenDoc} from '@/lib/openDocs';
import {personLeft, present} from '@/lib/person';
import {registerBlockEditorDoc} from '@/lib/aiBridge';
import {discardRecordings, hasRecording, meetingRecorder, meetingSessions, meetingSessionsStoring, setMeetingSessionClient, waitsForAuthor} from '../meetingSessions';
import {blockProp, createDoc, decodeSnapshot, encodeSnapshot, findBlock, type BlockDocSnapshot} from '../model';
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
  const before = {upload: async () => {}, transcript: async () => {}, read: async () => {}};
  const store = {
    getPage: async () => { sent.push(['read', present()]); await before.read(); return page; },
    savePage: async (next: typeof page) => { sent.push(['page', present()]); page = next; },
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
