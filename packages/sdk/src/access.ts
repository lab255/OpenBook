/**
 * Everything that lets someone or something open a library, in one read
 * (`GET /api/access`): the facts behind Settings → Access.
 *
 * It holds the grants the library itself knows. Whether the library can be
 * reached at all (its web address, the local network) belongs to the host app
 * and the account.
 */

import type {AgentTokenMeta} from './identity.js';
import type {GuestAccess} from './provenance.js';
import type {EffectiveVisibility} from './authorize.js';
import type {AgentEditsMode, Member, PageAcl} from './types.js';

/** A page named in the summary. A grant outlives a trip to the trash. */
export interface AccessPageRef {
  id: string;
  /** `null` for a page without a title. */
  name: string | null;
  trashed: boolean;
}

/** One page shared with one person. */
export interface AccessPageGrant extends PageAcl {
  page: AccessPageRef;
}

/**
 * A page whose own setting opens it beyond the member list. While it is in the trash, the
 * setting opens it to nobody else. Rows without a
 * setting of their own follow their database's page: they are counted there, not listed.
 */
export interface AccessOpenPage {
  page: AccessPageRef;
  visibility: Extract<EffectiveVisibility, 'public' | 'authenticated'>;
  listed: boolean;
  /** How many rows of a database on this page it opens as well. */
  rows: number;
}

/** A form that can add entries to a database without write access to it. */
export interface AccessForm {
  /** The view (`database`) or block (`page`) id, unique on its page. */
  id: string;
  /** The page that holds the form's database. */
  page: AccessPageRef;
  /**
   * Who can send it: `database` is anyone who has the form's link, whatever the
   * page's own access and guest access; `page` is everyone who can open the page.
   */
  kind: 'database' | 'page';
  /** False while the form is published but closed for answers. */
  accepting: boolean;
}

export interface AccessSummary {
  /** `null` until somebody owns the library; {@link guestAccess} then applies to everyone. */
  ownerSubject: string | null;
  guestAccess: GuestAccess;
  /** Applies to every page without a setting of its own. */
  defaultVisibility: EffectiveVisibility;
  /** Whose sign-ins count here: the audience of an `authenticated` page, and of a library without an owner. */
  trustedIssuers: string[];
  /** The one of {@link trustedIssuers} that says who owns an email address, and so who can accept an email invitation. */
  emailAuthority: string | null;
  members: Member[];
  /** Whether {@link members} also follow the members of a linked account library. */
  membersFollowLibrary: boolean;
  pageGrants: AccessPageGrant[];
  openPages: AccessOpenPage[];
  /** How many pages and rows a visitor who isn't signed in can't open, whatever {@link defaultVisibility} says. */
  closedPages: number;
  forms: AccessForm[];
  agents: {
    /** Whether tokens work at all. */
    enabled: boolean;
    /** Whether tokens that allow it also work over the web address. */
    remote: boolean;
    edits: AgentEditsMode;
    /** Pages where agents change content right away, whatever {@link edits} says. */
    directPages: AccessPageRef[];
    /** Tokens that still work, newest first: neither revoked nor expired. */
    tokens: AgentTokenMeta[];
  };
}

/**
 * What whoever asks may do with one page (`GET /api/pages/:id/access`). The server answers from
 * the decision it refuses writes by, so an app has no need to guess from somebody's role. It is
 * for showing the right controls: each write is still checked by itself.
 */
export interface MyPageAccess {
  /** Change the page: its text, title and properties, and the rows of a database on it. */
  edit: boolean;
}
