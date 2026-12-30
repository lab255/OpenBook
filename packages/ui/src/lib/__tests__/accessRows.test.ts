import {describe, expect, it} from 'vitest';
import type {AccessSummary} from '@book.dev/sdk';
import {accessRows, hasAccess, pagesLevel} from '../accessRows';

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
    ownerSubject: OWNER, guestAccess, defaultVisibility, trustedIssuers: ['iss'], emailAuthority: 'iss', membersFollowLibrary: false,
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
      page: page(`o-${visibility}-${listed}-${trashed}`, trashed), visibility, listed, rows: 0,
    })))),
    closedPages: 0,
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
    const {people, audiences} = accessRows(summary, false);
    const audience = (who: string) => audiences.find((a) => a.who === who);

    const shown = people.flatMap((p) => p.pages.map((e) => ({p, e})));
    expect(shown).toHaveLength(summary.pageGrants.length);
    for (const grant of summary.pageGrants) {
      const {p, e} = shown.find((s) => s.e.page.id === grant.pageId)!;
      expect(grant.subject === null || p.subject === grant.subject).toBe(true);
      expect(grant.email === null || p.emails.includes(grant.email.toLowerCase())).toBe(true);
      expect(e.level).toBe(grant.level === 'write' ? 'edit' : 'comment');
      expect(hasAccess(p)).toBe(true);
    }
    for (const member of summary.members) {
      const [row, ...others] = people.filter((p) => p.emails.includes(member.email!));
      expect(others).toEqual([]);
      expect(row.library).toBe(member.status === 'suspended' ? null : member.role === 'admin' ? 'manage' : 'comment');
      expect(row.suspended).toBe(member.status === 'suspended');
    }
    expect(new Set(people.map((p) => p.key)).size).toBe(people.length);

    const pages = [...audience('link')?.pages ?? [], ...audience('signedIn')?.pages ?? []];
    // In the trash, a page is open to nobody by its setting. Those it is shared with keep it.
    expect(pages.map((e) => e.page.id).sort()).toEqual(summary.openPages.filter((o) => !o.page.trashed).map((o) => o.page.id).sort());
    const open = defaultVisibility === 'public' || defaultVisibility === 'authenticated';
    expect(audiences.filter((a) => a.library)).toHaveLength(open ? 1 : 0);
    // A public page needs a sign-in while guests are off, and only then.
    expect(audience('link') !== undefined).toBe(guests !== 'off');
    // Signed-in people can comment on what they can read; guests only with guest access to write.
    expect(audience('signedIn')!.level).toBe('comment');
    if (guests !== 'off') expect(audience('link')!.level).toBe(guests === 'write' ? 'comment' : 'view');

    const forms = [...audience('formLink')!.pages, ...audience('formPage')!.pages];
    expect(forms.map((f) => f.page.id)).toEqual(summary.forms.map((f) => f.page.id));
    expect(new Set(forms.map((f) => f.key)).size).toBe(forms.length);
  });

  it('leaves the owner to their own row', () => {
    const summary = everything('read', 'members');
    const owner = {...summary.members[0], id: 'o', subject: OWNER, email: 'o@example.com'};
    const shows = (s: AccessSummary) => accessRows(s, false).people.some((p) => p.subject === OWNER);
    expect(shows({...summary, members: [owner]})).toBe(false);
    // Without an owner, nobody is left out.
    expect(shows({...summary, ownerSubject: null, members: [owner]})).toBe(true);
  });

  it.each([
    ['off', ['signedIn edit']],
    ['read', ['reach view', 'signedIn edit']],
    ['write', ['reach edit']],
  ] as const)('starts with everyone when nobody owns the library (guests %s)', (guests, expected) => {
    const {audiences} = accessRows({...everything(guests, 'restricted'), ownerSubject: null}, true);
    expect(audiences.map((a) => `${a.who} ${a.level}`)).toEqual([...expected, 'formLink answer', 'formPage answer']);
    expect(audiences[0].library).toBe('all');
  });

  describe('one person with several entries', () => {
    const base = everything('read', 'members');
    type Entry = [subject: string | null, email: string | null, role: 'viewer' | 'admin', status: 'active' | 'invited' | 'suspended'];
    const rows = (entries: Entry[], grants: AccessSummary['pageGrants'] = []) => accessRows({
      ...base, pageGrants: grants,
      members: entries.map(([subject, email, role, status], i) => ({id: `${i}`, subject, email, issuer: 'iss', role, status, invitedBy: null, createdAt: ''})),
    }, false).people;
    const grant = (subject: string | null, email: string | null, id: string) =>
      ({pageId: id, subject, email, issuer: 'iss', level: 'read' as const, invitedBy: null, createdAt: '', page: page(id)});

    it.each<[string, Entry, Entry, 'comment' | 'manage' | null, boolean]>([
      ['admin by email, viewer by account', ['iss#a', 'a@example.com', 'admin', 'active'], ['iss#a', null, 'viewer', 'active'], 'manage', false],
      ['active admin, suspended viewer', ['iss#a', 'a@example.com', 'admin', 'active'], ['iss#a', null, 'viewer', 'suspended'], 'manage', false],
      ['active viewer, suspended admin', ['iss#a', 'a@example.com', 'viewer', 'active'], ['iss#a', null, 'admin', 'suspended'], 'comment', false],
      ['suspended twice', ['iss#a', 'a@example.com', 'admin', 'suspended'], ['iss#a', null, 'viewer', 'suspended'], null, true],
    ])('%s, in either order', (_, one, two, library, suspended) => {
      for (const entries of [[one, two], [two, one]]) {
        expect(rows(entries)).toMatchObject([{subject: 'iss#a', emails: ['a@example.com'], library, suspended}]);
      }
    });

    it('joins entries that only a later one connects', () => {
      const people = rows(
        [['iss#a', null, 'viewer', 'active'], [null, 'a@example.com', 'admin', 'invited']],
        [grant('iss#a', 'A@example.com', 'p')],
      );
      expect(people).toMatchObject([{subject: 'iss#a', library: 'manage', pages: [{key: 'p'}]}]);
    });

    it('keeps two accounts apart that share an email', () => {
      const people = rows([['iss#a', 'a@example.com', 'admin', 'active']], [grant('other#a', 'a@example.com', 'p')]);
      expect(people.map((p) => [p.subject, p.library, p.pages.length])).toEqual([['iss#a', 'manage', 0], ['other#a', null, 1]]);
    });

    it('puts people who can open something first', () => {
      const people = rows([['iss#s', null, 'viewer', 'suspended'], ['iss#a', null, 'viewer', 'active']], [grant('iss#z', null, 'p')]);
      expect(people.map((p) => p.subject)).toEqual(['iss#a', 'iss#z', 'iss#s']);
    });
  });

  it('says how many pages open with a shared one', () => {
    const base = everything('read', 'members');
    const {people, audiences} = accessRows({
      ...base, members: [], openPages: [{page: page('open'), visibility: 'public', listed: true, rows: 1, pages: 4}, {page: page('one'), visibility: 'public', listed: true, rows: 0}],
      pageGrants: [{pageId: 'p', subject: 'iss#z', email: null, issuer: 'iss', level: 'read', under: true, invitedBy: null, createdAt: '', page: page('p'), pages: 2, rows: 3}],
    }, false);
    expect(people[0].pages).toMatchObject([{under: 2, rows: 3}]);
    const [open, one] = audiences.find((a) => a.who === 'link' && a.level !== 'answer')!.pages;
    expect(open).toMatchObject({under: 4, rows: 1});
    expect(one).not.toHaveProperty('under');
  });

  it('names the highest level of a list of pages', () => {
    const at = (level: 'comment' | 'edit') => ({key: level, page: page(level), level});
    expect(pagesLevel([at('comment'), at('edit')])).toBe('edit');
    expect(pagesLevel([at('comment')])).toBe('comment');
  });

  it('keeps a person with several entries where the first one is', () => {
    const base = everything('read', 'members');
    const issuer = 'iss';
    const invited = (email: string) => ({id: email, subject: null, email, issuer, role: 'viewer' as const, status: 'invited' as const, invitedBy: null, createdAt: ''});
    const shared = (id: string, email: string) => ({pageId: id, subject: null, email, issuer, level: 'read' as const, invitedBy: null, createdAt: '', page: page(id)});
    const {people} = accessRows({...base, members: [invited('a@x.example'), invited('b@x.example'), invited('c@x.example')],
      pageGrants: [shared('1', 'B@x.example'), shared('2', 'a@x.example')]}, false);
    expect(people.map((p) => p.emails[0])).toEqual(['a@x.example', 'b@x.example', 'c@x.example']);
  });

  it('takes no level from an invitation that is no longer valid, next to one that is', () => {
    const base = everything('read', 'members');
    const grant = (id: string, issuer: string, level: 'read' | 'write') => (
      {pageId: id, subject: null, email: 'a@x.example', issuer, level, invitedBy: null, createdAt: '', page: page(id)});
    const [person] = accessRows({...base, members: [], pageGrants: [grant('1', 'old', 'write'), grant('2', 'iss', 'read')]}, false).people;
    expect([person.invalid, hasAccess(person), pagesLevel(person.pages)]).toEqual([true, true, 'comment']);
  });
});
