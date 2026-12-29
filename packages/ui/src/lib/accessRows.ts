import type {AccessForm, AccessPageRef, AccessSummary, AgentTokenMeta} from '@book.dev/sdk';

/**
 * Settings → Access as rows. Every grant in the {@link AccessSummary} ends up in
 * exactly one of them, however odd its state: a grant this screen doesn't show is
 * one nobody will think of removing.
 */

export type AccessLevel = 'view' | 'edit' | 'manage';

/** A page in the list behind a row, with what is particular about it there. */
export interface PageEntry {
  key: string;
  page: AccessPageRef;
  level?: AccessLevel;
  form?: Pick<AccessForm, 'kind' | 'accepting'>;
}

export interface PersonRow {
  key: string;
  subject: string | null;
  email: string | null;
  state: 'active' | 'waiting' | 'suspended';
  /** What their role on the whole library lets them do; null without one. */
  library: 'view' | 'manage' | null;
  /** Pages shared with them by name, on top of {@link library}. */
  pages: PageEntry[];
}

export interface AudienceRow {
  who: 'link' | 'signedIn';
  /** True when pages follow a library default that is open; {@link pages} then has the others. */
  library: boolean;
  pages: PageEntry[];
}

export interface AccessRows {
  people: PersonRow[];
  audiences: AudienceRow[];
  forms: PageEntry[];
}

const entry = (page: AccessPageRef, level?: AccessLevel): PageEntry => ({key: page.id, page, level});

function personRows(summary: AccessSummary): PersonRow[] {
  const rows: PersonRow[] = [];
  // A person is known by sign-in, by email, or by both once they accepted.
  const rowFor = (subject: string | null, email: string | null): PersonRow => {
    const known = rows.find((r) => (subject !== null && r.subject === subject)
      || (email !== null && r.email?.toLowerCase() === email.toLowerCase()));
    if (known) {
      known.subject ??= subject;
      known.email ??= email;
      return known;
    }
    const row: PersonRow = {key: subject ?? `mailto:${email}`, subject, email, state: 'active', library: null, pages: []};
    rows.push(row);
    return row;
  };
  for (const member of summary.members) {
    const row = rowFor(member.subject, member.email);
    if (member.status === 'suspended') row.state = 'suspended';
    else {
      row.library = member.role === 'admin' ? 'manage' : 'view';
      if (member.status === 'invited') row.state = 'waiting';
    }
  }
  for (const grant of summary.pageGrants) {
    const row = rowFor(grant.subject, grant.email);
    row.pages.push(entry(grant.page, grant.level === 'write' ? 'edit' : 'view'));
    // Suspending a member leaves the pages shared with them open.
    if (row.state === 'suspended') row.state = 'active';
    if (row.subject === null) row.state = 'waiting';
  }
  return rows.filter((r) => summary.ownerSubject === null || r.subject !== summary.ownerSubject);
}

function audienceRows(summary: AccessSummary): AudienceRow[] {
  // With guests turned off, a public page still opens for everyone who signs in.
  const audience = (visibility: string) => visibility === 'public' && summary.guestAccess !== 'off' ? 'link' : 'signedIn';
  const isOpen = summary.defaultVisibility === 'public' || summary.defaultVisibility === 'authenticated';
  return (['link', 'signedIn'] as const)
    .map((who) => ({
      who,
      library: isOpen && audience(summary.defaultVisibility) === who,
      pages: summary.openPages.filter((o) => audience(o.visibility) === who).map((o) => entry(o.page)),
    }))
    .filter((row) => row.library || row.pages.length > 0);
}

export function accessRows(summary: AccessSummary): AccessRows {
  return {
    people: personRows(summary),
    audiences: audienceRows(summary),
    forms: summary.forms.map(({id, page, kind, accepting}) => ({key: `${page.id}:${id}`, page, form: {kind, accepting}})),
  };
}

/** The highest level a person holds on the pages shared with them. */
export const pagesLevel = (pages: readonly PageEntry[]): AccessLevel =>
  pages.some((p) => p.level === 'edit') ? 'edit' : 'view';

/** Whether a token also works from outside this computer, over the web address. */
export const worksOverWeb = (token: AgentTokenMeta, agents: AccessSummary['agents']): boolean =>
  agents.enabled && agents.remote && token.remote;
