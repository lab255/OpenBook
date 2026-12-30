import type {AccessForm, AccessPageRef, AccessSummary, AgentTokenMeta, Member} from '@book.dev/sdk';

/**
 * Settings → Access as rows. Every grant in the {@link AccessSummary} ends up in
 * one of them, however odd its state: a grant this screen doesn't show is one
 * nobody will think of removing. The line at the top is made from the same rows,
 * so it can't say less than the list.
 */

/** Reading as a signed-in person includes commenting; a guest needs guest access to write for that. */
export type AccessLevel = 'view' | 'comment' | 'edit' | 'manage' | 'answer';

/** A page in the list behind a row, with what is particular about it there. */
export interface PageEntry {
  key: string;
  page: AccessPageRef;
  level?: AccessLevel;
  form?: Pick<AccessForm, 'kind' | 'accepting'>;
  /** Database rows, and pages under it, that open with it. */
  rows?: number;
  under?: number;
  /** An invitation that can't be accepted any more. It opens nothing. */
  invalid?: boolean;
}

export interface PersonRow {
  key: string;
  subject: string | null;
  emails: string[];
  /** Nobody has signed in as this person yet. */
  waiting: boolean;
  /** Every membership of theirs is suspended. Pages shared with them stay open. */
  suspended: boolean;
  /** Has an invitation that names another email service than the library uses now. */
  invalid: boolean;
  /** What membership gives: `manage` is every page, `comment` the pages open to members. */
  library: 'comment' | 'manage' | null;
  /** Pages shared with them by name, on top of {@link library}. */
  pages: PageEntry[];
  /** Their entries among the members, whatever became of those. */
  members: Member[];
}

export interface AudienceRow {
  /** `reach` is everyone who gets as far as the server, `formLink` and `formPage` are people sending a form. */
  who: 'reach' | 'link' | 'signedIn' | 'formLink' | 'formPage';
  level: AccessLevel;
  /** `all` pages, or those that follow an open library default; {@link pages} has the others. */
  library: 'all' | 'default' | null;
  pages: PageEntry[];
}

export interface AccessRows {
  /** Those who can open something first. */
  people: PersonRow[];
  /** Widest first. */
  audiences: AudienceRow[];
}

const entry = (page: AccessPageRef, level?: AccessLevel): PageEntry => ({key: page.id, page, level});

/** Whether a person can open anything as themselves, beyond what is open to everyone. */
export const hasAccess = (person: PersonRow): boolean => person.library !== null || person.pages.some((p) => !p.invalid);

/**
 * An invitation by email counts only while the service it was made for says who owns an
 * email address. Once an account took it, the account is what counts.
 */
const isInvalid = ({emailAuthority}: AccessSummary, {subject, issuer}: {subject: string | null; issuer: string | null}): boolean =>
  subject === null && emailAuthority !== null && issuer !== emailAuthority;

interface Identity {
  subject: string | null;
  emails: string[];
  members: Member[];
  pages: PageEntry[];
}

/**
 * One person can have several entries: a membership by account, others by each of
 * their emails, and pages shared with any of those. Entries belong together when
 * they name the same account, or the same email and no two different accounts.
 */
function identities(summary: AccessSummary): Identity[] {
  let known: Identity[] = [];
  const add = (one: Identity) => {
    // Someone with several entries keeps the place of the first.
    let place = known.length;
    const merged = new Set<Identity>();
    for (const [i, other] of known.entries()) {
      const sameAccount = one.subject !== null && other.subject === one.subject;
      const sameEmail = (one.subject === null || other.subject === null) && other.emails.some((e) => one.emails.includes(e));
      if (!sameAccount && !sameEmail) continue;
      place = Math.min(place, i);
      merged.add(other);
      one = {
        subject: other.subject ?? one.subject,
        emails: [...new Set([...other.emails, ...one.emails])],
        members: [...other.members, ...one.members],
        pages: [...other.pages, ...one.pages],
      };
    }
    known[place] = one;
    known = known.filter((k) => !merged.has(k));
  };
  const emails = (email: string | null) => (email === null ? [] : [email.toLowerCase()]);
  for (const m of summary.members) add({subject: m.subject, emails: emails(m.email), members: [m], pages: []});
  for (const g of summary.pageGrants) {
    const page: PageEntry = {...entry(g.page, g.level === 'write' ? 'edit' : 'comment'), ...(g.rows ? {rows: g.rows} : {}), ...(g.pages ? {under: g.pages} : {})};
    add({subject: g.subject, emails: emails(g.email), members: [], pages: [isInvalid(summary, g) ? {...page, invalid: true} : page]});
  }
  return known;
}

function personRows(summary: AccessSummary): PersonRow[] {
  const highest = (members: Member[]): PersonRow['library'] =>
    members.length === 0 ? null : members.some((m) => m.role === 'admin') ? 'manage' : 'comment';
  const rows = identities(summary)
    .filter(({subject}) => summary.ownerSubject === null || subject !== summary.ownerSubject)
    .map(({subject, emails, members, pages}): PersonRow => {
      const active = members.filter((m) => m.status === 'active');
      const invited = members.filter((m) => m.status === 'invited' && !isInvalid(summary, m));
      return {
        key: subject ?? `mailto:${emails[0]}`,
        subject,
        emails,
        waiting: subject === null && members.every((m) => m.status !== 'suspended'),
        suspended: members.length > 0 && members.every((m) => m.status === 'suspended'),
        invalid: members.some((m) => m.status === 'invited' && isInvalid(summary, m)) || pages.some((p) => p.invalid),
        // An invitation counts as soon as they sign in, so a higher one is already theirs to take.
        library: highest([...active, ...invited]),
        pages,
        members,
      };
    });
  return [...rows.filter(hasAccess), ...rows.filter((r) => !hasAccess(r))];
}

function audienceRows(summary: AccessSummary, reachable: boolean): AudienceRow[] {
  const {guestAccess, defaultVisibility} = summary;
  const forms = (kind: AccessForm['kind']) => summary.forms
    .filter((f) => f.kind === kind)
    .map(({id, page, accepting}): PageEntry => ({key: `${page.id}:${id}`, page, form: {kind, accepting}}));
  const formRows: AudienceRow[] = [
    {who: 'formLink', level: 'answer', library: null, pages: forms('database')},
    {who: 'formPage', level: 'answer', library: null, pages: forms('page')},
  ];
  const pageRows = (): AudienceRow[] => {
    if (summary.ownerSubject === null && reachable) {
      // Without an owner, page settings don't apply yet: guest access decides for every page.
      const everyone: AudienceRow = {who: 'reach', level: guestAccess === 'write' ? 'edit' : 'view', library: 'all', pages: []};
      const signedIn: AudienceRow = {who: 'signedIn', level: 'edit', library: 'all', pages: []};
      return guestAccess === 'write' ? [everyone] : guestAccess === 'read' ? [everyone, signedIn] : [signedIn];
    }
    // With guests turned off, a public page still opens for everyone who signs in.
    const audience = (visibility: string) => visibility === 'public' && guestAccess !== 'off' ? 'link' : 'signedIn';
    const isOpen = defaultVisibility === 'public' || defaultVisibility === 'authenticated';
    return (['link', 'signedIn'] as const).map((who) => ({
      who,
      level: who === 'signedIn' || guestAccess === 'write' ? 'comment' : 'view',
      library: isOpen && audience(defaultVisibility) === who ? 'default' : null,
      // A page in the trash is open only to members and people it is shared with, until it is restored.
      pages: summary.openPages.filter((o) => !o.page.trashed && audience(o.visibility) === who).map((o) => ({...entry(o.page), rows: o.rows, ...(o.pages ? {under: o.pages} : {})})),
    }));
  };
  return [...pageRows(), ...formRows].filter((row) => row.library !== null || row.pages.length > 0);
}

/** @param reachable Whether others get as far as the library; it only matters while nobody owns it. */
export const accessRows = (summary: AccessSummary, reachable: boolean): AccessRows => ({
  people: personRows(summary),
  audiences: audienceRows(summary, reachable),
});

/** The highest level a person holds on the pages shared with them. */
export const pagesLevel = (pages: readonly PageEntry[]): AccessLevel =>
  pages.some((p) => p.level === 'edit' && !p.invalid) ? 'edit' : 'comment';

/** Whether a token is allowed over the web address, once that is on. */
export const worksOverWeb = (token: AgentTokenMeta, agents: AccessSummary['agents']): boolean =>
  agents.enabled && agents.remote && token.remote;
