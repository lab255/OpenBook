import {afterEach, describe, expect, it} from 'vitest';
import {forgetReturnPlace, isSignInResult, rememberReturnPlace, returnUrl, safeReturnUrl} from '../signInReturn';

const APP = 'https://app.example.test';

describe('safeReturnUrl', () => {
  it.each([
    ['/', '/'],
    ['/?page=p1&view=v2#block-3', '/?page=p1&view=v2#block-3'],
    ['/accounts-2026', '/accounts-2026'],
  ])('goes back to %s', (place, expected) => {
    expect(safeReturnUrl(place, APP)).toBe(`${APP}${expected}`);
  });

  it.each([
    [null], [undefined], [''], [42], [{}],
    ['https://evil.test/'], ['//evil.test'], ['/\\evil.test'], ['/\t/evil.test'], ['\\\\evil.test'],
    ['javascript:alert(1)'], ['data:text/html,x'], [' /page'],
    ['/account/callback#token=t&state=s'], ['/account'], ['/api/instance'], ['/x/../api/export'],
  ])('opens the start page instead of %j', (place) => {
    expect(safeReturnUrl(place, APP)).toBe(`${APP}/`);
  });

  it('keeps a path that only looks like another site on this one', () => {
    expect(safeReturnUrl('/.//evil.test/x', APP)).toBe(`${APP}//evil.test/x`);
    expect(new URL(safeReturnUrl('/.//evil.test/x', APP)).origin).toBe(APP);
  });
});

describe('the remembered place', () => {
  afterEach(() => {
    sessionStorage.clear();
    history.replaceState(null, '', '/');
  });

  it('is this tab\'s last page, until it is forgotten', () => {
    history.replaceState(null, '', '/?page=p1#b2');
    rememberReturnPlace();
    history.replaceState(null, '', '/account/callback?return=https://evil.test');
    expect(returnUrl()).toBe(`${window.location.origin}/?page=p1#b2`);
    forgetReturnPlace();
    expect(returnUrl()).toBe(`${window.location.origin}/`);
  });
});

it('takes an answer only for its own sign-in', () => {
  const answer = {type: 'openbook-account-result', state: 's1', ok: true, name: 'Mira'};
  expect(isSignInResult(answer, 's1')).toBe(true);
  expect(isSignInResult(answer, 's2')).toBe(false);
  expect(isSignInResult({...answer, state: ''}, '')).toBe(false);
  expect(isSignInResult({type: 'openbook-account-token', state: 's1'}, 's1')).toBe(false);
  expect(isSignInResult(null, 's1')).toBe(false);
});
