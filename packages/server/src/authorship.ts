/**
 * Who something is from, in one place: comments and suggestions, the edit log, old versions and
 * who is on a page now. It is always whoever is asking, never who a request says it is.
 *
 * Anybody can give any name, so somebody who isn't signed in never appears without a mark. The
 * name that goes out already has it, "Eliot (visitor)", for whoever knows nothing of the mark:
 * older apps, MCP clients, exports. `visitor` is the bare name, for an app that sets the mark
 * itself, in the reader's language.
 */
import {isBlank, UNNAMED_AUTHOR, VISITOR_NAME, visitorText, type Principal, type SuggestedFor, type SuggestionAuthorKind, type VerifiedVia, type VisitorMark} from '@book.dev/sdk';

/** Neither signed in, nor on the device that holds the library, nor an agent with a token. With
 *  the `subject`, also an agent whose token a visitor made, where the library has no owner yet. */
export const isVisitor = (via: string | null | undefined, subject?: string | null): boolean =>
  via === 'guest' || via === 'unverified' || (via === 'pat' && !!subject?.startsWith('guest:'));

const given = (name: unknown): string => (typeof name === 'string' && !isBlank(name) ? name.trim() : '');

/** The name as it goes out. `name` is as stored: what a visitor calls themselves stays as it is
 *  in there, so this also marks what was stored before there was a mark. */
export function namedAs(name: string | null | undefined, via: string | null | undefined, subject?: string | null): {authorName: string} & VisitorMark {
  if (!isVisitor(via, subject)) return {authorName: name ?? ''};
  const own = given(name);
  const visitor = own === VISITOR_NAME ? '' : own;
  return {authorName: visitorText(visitor), visitor};
}

/**
 * What is stored of whoever writes a comment or a suggestion. Only an agent's token makes it an
 * agent's. The server itself, for its assistant, asks as nobody, and says for whom apart from
 * that ({@link askerOf}). The owner on their own device has no name here but their own word.
 */
export function reviewAuthor(
  author: Principal | undefined,
  said: {authorKind?: SuggestionAuthorKind; authorName?: unknown},
): {authorKind: SuggestionAuthorKind; authorName: string} {
  if (!author) return {authorKind: said.authorKind ?? 'human', authorName: given(said.authorName) || UNNAMED_AUTHOR};
  const name = given(author.name);
  if (author.verifiedVia === 'pat') return {authorKind: 'ai', authorName: name || 'Agent token'};
  if (author.verifiedVia === 'jws' || author.verifiedVia === 'device') return {authorKind: 'human', authorName: name || UNNAMED_AUTHOR};
  if (author.verifiedVia === 'local') return {authorKind: 'human', authorName: given(said.authorName) || name || UNNAMED_AUTHOR};
  return {authorKind: 'human', authorName: name || VISITOR_NAME};
}

/** An account as an entry keeps it, to tell later what it has to do with the library. */
export interface Account {
  subject: string;
  issuer: string;
  via: VerifiedVia;
  /** Stands for the account's email address ({@link emailKeyOf}); `''`: it had none. Absent for
   *  entries from before, and for agent tokens: it isn't known. */
  emailKey?: string | null;
}

/** Whom the assistant wrote for, as stored with its suggestion. */
export type Asker = Account & {name: string};

export const askerOf = (principal: Principal, emailKey: string | null): Asker => ({
  name: reviewAuthor(principal, {}).authorName, subject: principal.subject, issuer: principal.issuer, via: principal.verifiedVia, emailKey,
});

/** The assistant's suggestion as it goes out: with whom it was for, also in its name. */
export function assistantFor(assistant: string, asker: Asker, member: boolean | undefined): {authorName: string; askedBy: SuggestedFor} {
  const {authorName: name, visitor} = namedAs(asker.name, asker.via, asker.subject);
  const askedBy: SuggestedFor = {name, via: asker.via, ...(visitor === undefined ? {} : {visitor}), ...(member === undefined ? {} : {member})};
  const who = asker.via === 'local' ? 'the owner' : visitor === '' ? 'a visitor' : name;
  return {authorName: `${assistant}, asked by ${who}`, askedBy};
}

/** Pages are shared with email addresses. So that nobody's address has to be kept with what they
 *  write, only this is, which an address can be compared with. */
export async function emailKeyOf(email: string, issuer: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${issuer}\n${email.trim().toLowerCase()}`));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** {@link Account.emailKey} for whoever is asking now. */
export async function emailKeyFor(principal: Principal): Promise<string | null> {
  if (principal.verifiedVia !== 'jws' && principal.verifiedVia !== 'device') return null;
  return principal.email ? emailKeyOf(principal.email, principal.issuer) : '';
}
