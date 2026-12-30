import type {ReactNode} from 'react';
import {Bot, CircleDashed, User} from 'lucide-react';
import type {SuggestionAuthorKind} from '@book.dev/sdk';
import {authorLine, authorOf, bareName, isOutsider, needsMark, visitorName, type Author} from '@/lib/authors';
import {useTranslation} from '@/providers';

export const AuthorMark = ({children}: {children: ReactNode}) => (
  <span className="mr-2 inline-block whitespace-nowrap rounded-full border border-border px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground" data-author-mark>{children}</span>
);

/** Who a comment or a suggestion is from: an icon for what they are, their name, and a mark for
 *  whoever isn't signed in or doesn't belong here. A long name wraps, and the mark stays whole.
 *  `children` follow in the same line, or the next. */
export function AuthorLabel({author, kind, children}: {author: Author; kind?: SuggestionAuthorKind; children?: ReactNode}) {
  const {t} = useTranslation();
  const visitor = visitorName(authorOf(author)) !== undefined;
  const icon = 'absolute left-0 top-1 size-3.5 text-muted-foreground';
  return (
    <span className="relative min-w-0 break-words pl-6 text-xs" style={{lineHeight: '20px'}}>
      {kind === 'ai' && (author.askedBy || !visitor) ? <Bot className={icon} role="img" aria-label={t('review.agent')} data-author-icon="agent" />
        // Anybody or anything can come in without signing in.
        : visitor ? <CircleDashed className={icon} aria-hidden data-author-icon="visitor" />
          : <User className={icon} aria-hidden data-author-icon="person" />}
      <span className="mr-2 font-medium">{authorLine(t, author, bareName)}</span>
      {needsMark(authorOf(author)) && <AuthorMark>{t('review.visitorMark')}</AuthorMark>}
      {isOutsider(author) && <AuthorMark>{t('review.notMember')}</AuthorMark>}
      {children}
    </span>
  );
}
