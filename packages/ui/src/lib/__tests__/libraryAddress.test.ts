import {afterEach, describe, expect, it, vi} from 'vitest';
import {opensInBrowser} from '../libraryAddress';

const pageAt = (protocol: string): void => void vi.stubGlobal('location', {...window.location, protocol});

describe('which addresses open in the browser', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('opens an http address in the app, but not where the app runs on an https page', () => {
    pageAt('tauri:');
    expect(opensInBrowser('http://192.168.1.20:4319')).toBe(false);
    pageAt('https:'); // the Windows app, too
    expect(opensInBrowser('http://192.168.1.20:4319')).toBe(true);
    expect(opensInBrowser('http://127.0.0.1:4319')).toBe(false);
    expect(opensInBrowser('https://library.example')).toBe(false);
  });

  it('opens every web address in the browser', () => {
    pageAt('tauri:');
    expect(opensInBrowser('https://recipes.book.cloud')).toBe(true);
    expect(opensInBrowser('https://recipes.book.pub')).toBe(true);
  });
});
