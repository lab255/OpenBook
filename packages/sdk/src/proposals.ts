/**
 * New pages, rows and databases that wait for a person.
 *
 * An app that may only suggest sends what it would like to make. Nothing exists until
 * somebody who may add there accepts it, and what they were shown is what is made. All that
 * a card says comes from the server, which reads it out of the content: nothing an app says
 * about its own proposal is passed on.
 */

import type {AppendBlock, ProjectedBlock} from './content.js';
import type {Run} from './richTextInput.js';
import type {DatabasePropertyType} from './database.js';
import type {VisitorMark} from './provenance.js';
import type {StoredComment} from './suggestions.js';

export type ProposalKind = 'page' | 'row' | 'database';
export type ProposalStatus = 'open' | 'accepted' | 'rejected';

/** The most text one proposal can hold, and how many of one sender can wait at a time. */
export const PROPOSAL_MAX_BYTES = 1024 * 1024;
export const PROPOSALS_WAITING_MAX = 50;

/** What to make. It goes under the page it is sent to; a row into the database of that page. */
export type ProposalInput =
  | {kind: 'page'; name: string; blocks?: AppendBlock[]}
  | {kind: 'row'; name?: string | null; properties?: Record<string, unknown>; blocks?: AppendBlock[]}
  | {kind: 'database'; name: string; properties?: Array<{name: string; type: string; options?: string[]}>};

/** All the sender gets back. Only people who can edit the page it waits on can read it. */
export interface ProposalReceipt {
  id: string;
  kind: ProposalKind;
  pageId: string;
}

/** What a proposal can hold beside the lines on its card. */
export type ProposalPart = 'text' | 'formula' | 'embed' | 'image' | 'table' | 'link' | 'other' | 'file';

/** Everything that accepting makes, and who could open it then. */
export interface ProposalShown {
  name: string;
  /** The first lines of the text. */
  lines: string[];
  /** What it has beside them, so that a card never leaves something out in silence. */
  also: Array<{part: ProposalPart; count: number}>;
  /** The whole text. Left out of lists. */
  blocks?: ProjectedBlock[];
  /** For a row: its database, and the values it comes with. */
  database?: string;
  values?: Array<{name: string; type: DatabasePropertyType; value: string}>;
  /** For a database: its columns. */
  columns?: Array<{name: string; type: DatabasePropertyType; options?: string[]}>;
  /** Who could open it, as things are now. */
  opensTo: 'members' | 'invited';
  /** The page it waits on is open to more people than the members, or shares what is under it. */
  sharedAround: boolean;
  /** Not when the database has changed so that the row no longer goes into it. */
  fits: boolean;
}

export interface StoredProposal {
  id: string;
  /** The page it would go under, or the page of the database it would go into. */
  pageId: string;
  kind: ProposalKind;
  status: ProposalStatus;
  sender: VisitorMark & {name: string; app: boolean; /** The app or its key has been removed since. */ removed: boolean};
  createdAt: string;
  decidedAt: string | null;
  /** The page that accepting made, as it is now. Not when the reader can't open it, or when
   *  it is in the trash or gone. */
  made?: {pageId: string; name: string};
  /** What people wrote about it while it was a suggestion. */
  comments?: StoredComment[];
  /** Only while it waits: deciding deletes the text. */
  shown?: ProposalShown;
  /** Stands for exactly what `shown` says. Accepting has to name it. */
  fingerprint?: string;
  /** Only while it waits: whether the caller may accept it. A new page or database takes the
   *  right to add pages to the library. */
  canAccept?: boolean;
}

export interface ProposalList {
  /** Whether the caller decides here. If not, `proposals` is empty whether or not any wait. */
  canDecide: boolean;
  proposals: StoredProposal[];
}

/** The page that accepting made. */
export interface AcceptedProposal {
  pageId: string;
}

const runsText = (runs: readonly Run[] | undefined): string => (runs ?? []).map((run) => run.t).join('');

/** Whether a suggestion asks for a new page with a database, not for one on a page there is. */
export const asksForNewDatabase = (payload: Record<string, unknown> | null | undefined): boolean =>
  payload?.applyKind === 'create_database' && (typeof payload.pageId !== 'string' || payload.pageId === '');

/** The first lines of text in some blocks, in reading order, and whether that is all of it. */
export function firstLines(blocks: readonly ProjectedBlock[], most = 3, longest = 160): {lines: string[]; all: boolean} {
  const lines: string[] = [];
  let all = true;
  const walk = (list: readonly ProjectedBlock[]): void => {
    for (const block of list) {
      for (const raw of runsText(block.text).split('\n')) {
        const line = raw.replace(/\s+/g, ' ').trim();
        if (!line) continue;
        if (lines.length >= most || line.length > longest) all = false;
        if (lines.length >= most) return;
        lines.push(line.length > longest ? `${line.slice(0, longest)}…` : line);
      }
      walk(block.children ?? []);
    }
  };
  walk(blocks);
  return {lines, all};
}
