import {describe, expect, it} from 'vitest';
import type {AccessSummary} from '@book.dev/sdk';
import {accessRows, pagesLevel} from '../accessRows';

const page = (id: string, trashed = false) => ({id, name: id, trashed});
const OWNER = 'iss#owner';

/** Every combination of the states a grant can be in, each on its own page or person. */
function everything(guestAccess: AccessSummary['guestAccess'], defaultVisibility: AccessSummary['defaultVisibility']): AccessSummary {
  const who = [
    {subject: 'iss#a', email: null}, {subject: null, email: 'b@example.com'}, {subject: 'iss#c', email: 'c@example.com'},
    // The same person, in another spelling.
    {subject: null, email: 'C@Example.com'},
  ];
  const statuses = ['active', 'invited', 'suspended'] as const;
  return {
    ownerSubject: OWNER, guestAccess, defaultVisibility,
    members: statuses.flatMap((status) => (['viewer', 'admin'] as const).map((role) => ({
      id: `${status}-${role}`, subject: status === 'invited' ? null : `iss#${status}-${role}`, email: `${status}-${role}@example.com`,
      issuer: 'iss', role, status, invitedBy: null, createdAt: '',
    }))),
    pageGrants: [
      ...who,
      ...statuses.map((status) => ({subject: null, email: `${status}-viewer@example.com`})),
      {subject: 'iss#suspended-admin', email: null},
    ].flatMap((person, i) => (['read', 'write'] as const).flatMap((level) => [false, true].map((trashed) => ({
      ...person, pageId: `g${i}-${level}-${trashed}`, issuer: 'iss', level, invitedBy: null, createdAt: '', page: page(`g${i}-${level}-${trashed}`, trashed),
    })))),
    openPages: (['public', 'authenticated'] as const).flatMap((visibility) => [true, false].flatMap((listed) => [true, false].map((trashed) => ({
      page: page(`o-${visibility}-${listed}-${trashed}`, trashed), visibility, listed,
    })))),
    forms: (['database', 'page'] as const).flatMap((kind) => [true, false].map((accepting) => ({
      id: 'form', page: page(`f-${kind}-${accepting}`), kind, accepting,
    }))),
    agents: {enabled: true, remote: true, edits: 'suggest', directPages: [], tokens: []},
  };
}

describe('accessRows', () => {
  it.each((['off', 'read', 'write'] as const).flatMap((guests) => (['public', 'authenticated', 'members', 'restricted'] as const).map((d) => [guests, d] as const)),
  )('shows every grant once (guests %s, library default %s)', (guests, defaultVisibility) => {
    const summary = everything(guests, defaultVisibility as AccessSummary['defaultVisibility']);
    const {people, audiences, forms} = accessRows(summary);

    const shown = people.flatMap((p) => p.pages.map((e) => ({p, e})));
    expect(shown).toHaveLength(summary.pageGrants.length);
    for (const grant of summary.pageGrants) {
      const {p, e} = shown.find((s) => s.e.page.id === grant.pageId)!;
      expect(grant.subject === null || p.subject === grant.subject).toBe(true);
      expect(grant.email === null || p.email?.toLowerCase() === grant.email.toLowerCase()).toBe(true);
      expect(e.level).toBe(grant.level === 'write' ? 'edit' : 'view');
      // Nobody who can open a page is called suspended.
      expect(p.state).not.toBe('suspended');
    }
    for (const member of summary.members) {
      const [row, ...others] = people.filter((p) => p.email === member.email);
      expect(others).toEqual([]);
      expect(row.library).toBe(member.status === 'suspended' ? null : member.role === 'admin' ? 'manage' : 'view');
    }
    expect(new Set(people.map((p) => p.key)).size).toBe(people.length);

    expect(audiences.flatMap((a) => a.pages.map((e) => e.page.id)).sort()).toEqual(summary.openPages.map((o) => o.page.id).sort());
    const open = defaultVisibility === 'public' || defaultVisibility === 'authenticated';
    expect(audiences.filter((a) => a.library)).toHaveLength(open ? 1 : 0);
    // A public page needs a sign-in while guests are off, and only then.
    expect(audiences.some((a) => a.who === 'link')).toBe(guests !== 'off');

    expect(forms.map((f) => f.page.id)).toEqual(summary.forms.map((f) => f.page.id));
    expect(new Set(forms.map((f) => f.key)).size).toBe(forms.length);
  });

  it('leaves the owner to their own row', () => {
    const summary = everything('read', 'members');
    const owner = {...summary.members[0], id: 'o', subject: OWNER, email: 'o@example.com'};
    expect(accessRows({...summary, members: [owner]}).people.some((p) => p.subject === OWNER)).toBe(false);
    // Without an owner, nobody is left out.
    expect(accessRows({...summary, ownerSubject: null, members: [owner]}).people.some((p) => p.subject === OWNER)).toBe(true);
  });

  it('names the highest level of a list of pages', () => {
    const at = (level: 'view' | 'edit') => ({key: level, page: page(level), level});
    expect(pagesLevel([at('view'), at('edit')])).toBe('edit');
    expect(pagesLevel([at('view')])).toBe('view');
  });
});
