import {act, cleanup, renderHook} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {setIdentityToken, type DataClient, type InstanceInfo} from '@book.dev/sdk';
import {personLeft, signInStarts} from '@/lib/person';
import {useSharingCapability} from '../ShareDialog';

let client: DataClient;
vi.mock('@/data', async (original) => ({...await original<typeof import('@/data')>(), useData: () => client}));

const jws = (sub: string) => `${btoa('{}')}.${btoa(JSON.stringify({iss: 'i', sub}))}.s`;
let who: string | null = null;
const signIn = (sub: string | null) => act(async () => { who = sub; setIdentityToken(null); personLeft(); if (sub) setIdentityToken(jws(sub)); });
/** Mira's library; it says who asks. */
const library = () => ({
  connectionBaseUrl: 'https://books.example',
  getInstanceInfo: vi.fn(async () => ({
    ownerSubject: 'i#mira', guestAccess: 'read', youRole: who === 'mira' ? 'owner' : null,
    you: who ? {verifiedVia: 'jws', subject: `i#${who}`} : {verifiedVia: 'guest'},
  } as unknown as InstanceInfo)),
} as unknown as DataClient);
const open = async () => {
  const seen: Array<ReturnType<typeof useSharingCapability>> = [];
  const view = renderHook(() => {
    const now = useSharingCapability();
    const last = seen[seen.length - 1];
    if (last?.supported !== now.supported || last?.canManage !== now.canManage) seen.push(now);
  });
  await act(async () => undefined);
  return {seen, view};
};
const unknown = {supported: null, canManage: false}, manages = {supported: true, canManage: true}, looks = {supported: true, canManage: false};
afterEach(async () => { cleanup(); await signIn(null); });

it('offers sharing to the owner once their sign-in arrives, and says nothing before', async () => {
  client = library();
  const ready = signInStarts();
  const {seen} = await open();
  expect(seen).toEqual([unknown]);
  await signIn('mira');
  await act(async () => ready());
  expect(seen).toEqual([unknown, manages]);
});

it('follows a change of account', async () => {
  client = library();
  await signIn('mira');
  const {seen} = await open();
  await signIn('noor');
  await signIn('mira');
  expect(seen).toEqual([unknown, manages, unknown, looks, unknown, manages]);
});

it('stays away where the library knows nothing about sharing', async () => {
  client = {...library(), getInstanceInfo: async () => { throw new Error('404'); }} as unknown as DataClient;
  const {seen} = await open();
  expect(seen).toEqual([unknown, {supported: false, canManage: false}]);
});

it('asks anew when it is shown again', async () => {
  client = library();
  await signIn('mira');
  const {view} = await open();
  const asked = vi.mocked(client.getInstanceInfo).mock.calls.length;
  view.unmount();
  await open();
  expect(client.getInstanceInfo).toHaveBeenCalledTimes(asked + 1);
});
