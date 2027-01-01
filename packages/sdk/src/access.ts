/**
 * Everything that lets someone or something open a library, in one read
 * (`GET /api/access`): the facts behind Settings → Access.
 *
 * It holds the grants the library itself knows. Whether the library can be
 * reached at all (its web address, the local network) belongs to the host app
 * and the account.
 */

import type {LibraryDevice} from './devices.js';
import type {AgentTokenMeta} from './identity.js';
import type {GuestAccess} from './provenance.js';
import type {EffectiveVisibility} from './authorize.js';
import type {PageVisibility} from './types.js';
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
  /** How many pages under it are shared along with it, and how many database rows. */
  pages?: number;
  rows?: number;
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
  /** How many database rows it opens as well: those on this page, and on the pages under
   *  it when those are included. */
  rows: number;
  /** How many pages under it it opens as well. */
  pages?: number;
}

/** A page under one that is being shared. */
export interface SharingPage {
  id: string;
  name: string | null;
  row: boolean;
}

/** One left out of a share. */
export interface SharingLeftOut extends SharingPage {
  /** `restricted`: only people added there; `apart`: kept out by hand or by a move; `own`:
   *  it has a setting of its own, which stays. */
  why: 'restricted' | 'apart' | 'own';
  /** How many pages under it are left out with it, not counting database rows. */
  under: number;
}

/** What sharing a page with those under it would take in. You see only what you can open. */
export interface SharingUnder {
  pages: number;
  rows: number;
  /** The first of the pages, in the order of the page tree. Rows are only counted. */
  names: SharingPage[];
  leftOut: SharingLeftOut[];
  /** Whether you may include them: you have to be able to change every one. */
  allowed: boolean;
}

/** How a page is shared through others, and what sharing it would take in. */
export interface PageSharing {
  /** For adding a person. */
  people: SharingUnder;
  /** For the page's general setting. */
  visibility: SharingUnder;
  /** The people who reach this page from pages above that you can change. */
  above: Array<Pick<PageAcl, 'subject' | 'email' | 'level'> & {page: {id: string; name: string | null}}>;
  /** How many others reach it from above. */
  moreAbove: number;
  /** For a page that is kept separate: who would reach it otherwise. */
  apartFrom?: {names: string[]; more: number};
  /** For a page that only people added there can open: who from above could as well, if it
   *  had no setting of its own. */
  wouldReach?: {names: string[]; more: number};
  /**
   * What would keep the pages under it as closed as they are, if you shared this page
   * `only`, or gave it another general setting without the pages under it. Changes that
   * need nothing of the kind are left out.
   */
  keeps?: Partial<Record<'only' | PageVisibility, SharingKept>>;
  /** What is left to the pages under it once this page no longer shares its general setting
   *  with them. Only there while it does. */
  underAfter?: SharingUnderAfter;
  /** What stopping to share the page would end. Left out when nobody was added to it and nobody
   *  would lose anything, and by servers that can't do it in one step. */
  stop?: SharingStop;
  /** For another general setting, without the pages under it: on how many of those somebody
   *  loses access, counted where you can open them, and on how many of these choosing the old
   *  setting again doesn't give it back. Settings where nobody does are left out. */
  othersLose?: Partial<Record<PageVisibility, {pages: number; gone: number}>>;
}

/** Stopping to share a page takes away the people added to it, its general setting where that
 *  opens it to more than usual, all that comes from the pages above it, and what it shares with
 *  the pages under it. It opens nothing to anybody. */
export interface SharingStop {
  /** Who can open the page afterwards, apart from those who manage the library. */
  visibility: EffectiveVisibility;
  /** Whether that is what is usual for the library. */
  usual: boolean;
  /** Who else can open it until then for its general setting. */
  ends: EffectiveVisibility | null;
  /** People added to pages above who can open this one until then. */
  above: {names: string[]; more: number};
  /** Pages and rows under it that somebody can no longer open, where you can open them. */
  under: {pages: number; rows: number};
  /** Pages and rows under it that are shared on their own, and stay so. */
  stay: number;
  /** Forms with a link of their own, which goes on working: of databases on the page, and on
   *  the pages counted in `under`. */
  forms: number;
  /** You could no longer open the page yourself. */
  you?: true;
}

export interface SharingUnderAfter {
  /** Where it comes from: the library's default, or a page above. */
  from: 'library' | 'above';
  /** That page, if you can open it. */
  page: {id: string; name: string | null} | null;
  visibility: EffectiveVisibility;
  /** How open that is next to what they have now. They never get more than that. */
  than: 'narrower' | 'equal' | 'wider';
}

/** Pages and rows, counted where you can open them. */
export interface SharingKept {
  /** Those that would newly be kept separate from the pages above them. */
  separate: number;
  /** Whether everybody can still do exactly what they could before on each of those. */
  same: boolean;
  /** Those that would get the general setting they have now as their own. */
  setting: number;
  /** Whether there are pages under it that you can't open, so there may be more. */
  atLeast: boolean;
  /** How many of all the pages under it that you can open now you could no longer open
   *  yourself, whether or not they are among those. Left out for none. */
  lose?: number;
}

/** Who could newly open a page, and those under it, at the place it would move to. */
export interface PageMoveOpens {
  /** The pages and rows that open to somebody new. */
  pages: number;
  /** The general setting that would then count, when it opens them. */
  visibility: Exclude<EffectiveVisibility, 'restricted'> | null;
  people: number;
  /** Their names or addresses, if you may see who the new place is shared with. */
  names: string[] | null;
  /** Whether you may let them in: you have to be able to change every one of the pages. */
  allowed: boolean;
  /** Pass this to the move to let exactly these people in. Without it, nobody new gets in. */
  confirm: string;
}

export interface PageMoveAccess {
  opens: PageMoveOpens | null;
  /** Whether somebody loses access that the page has only from its place. */
  closes: boolean;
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
  /** Every page and row that isn't in the trash, by who can open it. Those without a setting of
   *  their own or from a page above are `usual`, and follow {@link defaultVisibility}. Absent on
   *  an older server. */
  pagesBy?: Record<'usual' | EffectiveVisibility, {pages: number; rows: number}>;
  /** Of everything that decides who can open the pages and rows: the pages, their settings and the
   *  people they are shared with. Rows that only go with their page, such as an entry in a form,
   *  are not in it. Where it is the same, so is what each page and row in both opens to. Absent on
   *  an older server, and in a browser without a safe connection. */
  accessVersion?: string;
  /** How many pages and rows a visitor who isn't signed in can't open, whatever {@link defaultVisibility} says. */
  closedPages: number;
  /** Other computers that may connect directly, newest first. Absent where that isn't possible. */
  devices?: LibraryDevice[];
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
