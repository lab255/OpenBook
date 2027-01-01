import {isBlank, UNNAMED_AUTHOR, VISITOR_NAME, type SuggestedFor, type VerifiedVia, type VisitorMark} from '@book.dev/sdk';
import type {TKey} from '@/i18n';
import {shownName} from '@/lib/shownName';

/** Somebody the server names, wherever that is. */
export interface Someone extends VisitorMark {
  name: string;
  via?: VerifiedVia | null;
}

type Translate = (key: TKey, params?: Record<string, string | number>) => string;

/** What somebody who isn't signed in calls themselves, `''` for nothing; `undefined` for anybody
 *  else. An older server says how they came in, but doesn't mark them itself. */
export function visitorName({visitor, via, name}: Someone): string | undefined {
  const own = visitor ?? (via === 'guest' || via === 'unverified' ? name : undefined);
  return own !== undefined && (isBlank(own) || own.trim() === VISITOR_NAME) ? '' : own;
}

/** Whether a mark has to stand next to {@link bareName}: a name that a visitor gave themselves. */
export const needsMark = (who: Someone): boolean => !!visitorName(who);

/** The name alone. Only for where the mark of a visitor is shown next to it. */
export function bareName(t: Translate, who: Someone): string {
  const visitor = visitorName(who);
  if (visitor !== undefined) return visitor ? shownName(visitor) : t('review.visitor');
  if (isBlank(who.name) || ((who.via === 'jws' || who.via === 'device') && who.name === UNNAMED_AUTHOR)) return t('review.unnamed');
  return shownName(who.name);
}

/** The name for a line of text, with its mark. */
export const markedName = (t: Translate, who: Someone): string =>
  (needsMark(who) ? t('review.visitorNamed', {name: bareName(t, who)}) : bareName(t, who));

/** The mark alone, for right after {@link bareName}, where a long name is cut. */
export const markAfter = (t: Translate, who: Someone): string => (needsMark(who) ? t('review.visitorNamed', {name: ''}).trim() : '');

/** What a comment or a suggestion says of its author. */
export interface Author extends VisitorMark {
  authorName: string;
  authorVerified?: VerifiedVia;
  authorMember?: boolean;
  askedBy?: SuggestedFor;
}

/** Whom to name as the author: for the assistant, whoever asked it. */
export const authorOf = ({authorName, authorVerified, visitor, askedBy}: Author): Someone => askedBy ?? {name: authorName, via: authorVerified, visitor};

/** The author in one line, as `name` gives whoever it is. */
export function authorLine(t: Translate, author: Author, name: (t: Translate, who: Someone) => string = markedName): string {
  const who = authorOf(author);
  if (!author.askedBy) return name(t, who);
  if (who.via === 'local') return t('review.askedByOwner');
  return visitorName(who) === '' ? t('review.askedByVisitor') : t('review.askedBy', {name: name(t, who)});
}

/** Whether the author is signed in, but nobody who belongs here. */
export const isOutsider = (author: Author): boolean =>
  visitorName(authorOf(author)) === undefined && (author.askedBy ? author.askedBy.member : author.authorMember) === false;
