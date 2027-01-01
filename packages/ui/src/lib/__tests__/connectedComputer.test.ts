import {describe, expect, it} from 'vitest';
import type {InstanceInfo} from '@book.dev/sdk';
import {isAdminRole, isInstanceOwner} from '@/components/settings/adminGate';
import {de} from '@/i18n/messages/de';
import {en} from '@/i18n/messages/en';
import {ja} from '@/i18n/messages/ja';
import {zh} from '@/i18n/messages/zh';
import {markedName} from '../authors';

describe('a computer that connects directly', () => {
  it('manages nothing, also when it is the owner\'s', () => {
    const info: InstanceInfo = {
      guestAccess: 'read', claimed: true, ownerSubject: 'iss#o', trustedIssuers: [], audience: null, youRole: null, device: {everyPage: true, member: true},
      you: {kind: 'user', subject: 'iss#o', issuer: '', name: '', verifiedVia: 'device'},
    };
    expect([isAdminRole(info), isInstanceOwner(info)]).toEqual([false, false]);
  });

  it('of somebody without a name is "someone", in the reader\'s language', () => {
    const said = [en, de, ja, zh].map(({review}) => ['', 'Someone'].map((name) => markedName((key) => (review as unknown as Record<string, string>)[key.replace('review.', '')], {name, via: 'device'})));
    expect(said).toEqual([['Someone', 'Someone'], ['Jemand', 'Jemand'], ['名前なし', '名前なし'], ['未命名用户', '未命名用户']]);
  });
});
