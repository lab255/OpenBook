import {render} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import type {StoredComment, StoredSuggestion} from '@book.dev/sdk';
import {LOCALES, loadLocale, setLocale, t} from '@/i18n';
import {authorLine, markedName, type Author} from '@/lib/authors';
import {I18nProvider} from '@/providers';
import {CommentThread} from '../CommentThread';
import {SuggestionWords} from '../SuggestionChange';
vi.mock('@/lib/useCanWrite', async (original) => ({...await original<object>(), useInstanceAnswer: () => ({info: null, said: true})}));

const plain = (text: string | null | undefined) => (text ?? '').replace(/[\u2068\u2069]/g, '');
const comment = (over: Partial<StoredComment>): StoredComment => ({id: 'c', pageId: 'p', authorName: 'Eva', body: [{t: 'Hi'}], createdAt: '', ...over});
const shown = (over: Partial<StoredComment> & Author) => {
  const {container, unmount} = render(<I18nProvider><CommentThread comments={[comment(over)]} newComment={{pageId: 'p'}} authorName="Me" onPost={vi.fn()} onDelete={vi.fn()} /></I18nProvider>);
  const line = container.querySelector('li > div')!;
  const told = {
    icon: line.querySelector('[data-author-icon]')?.getAttribute('data-author-icon'),
    name: plain(line.querySelector('[data-author-icon] + span')?.textContent),
    marks: [...line.querySelectorAll('[data-author-mark]')].map((mark) => mark.textContent),
  };
  unmount();
  return told;
};

afterEach(() => setLocale('en'));

describe('who a comment or suggestion is from', () => {
  it('is told by an icon, a name, and a mark for who isn’t signed in or doesn’t belong here', () => {
    expect(shown({authorName: 'Eva', authorVerified: 'jws', authorMember: true})).toEqual({icon: 'person', name: 'Eva', marks: []});
    expect(shown({authorName: 'ChatGPT', authorVerified: 'jws', authorMember: false})).toEqual({icon: 'person', name: 'ChatGPT', marks: ['not a member']});
    expect(shown({authorName: 'Claude (agent)', authorKind: 'ai', authorVerified: 'pat', authorMember: true})).toEqual({icon: 'agent', name: 'Claude (agent)', marks: []});
    expect(shown({authorName: 'Eliot (visitor)', visitor: 'Eliot', authorVerified: 'guest', authorMember: false})).toEqual({icon: 'visitor', name: 'Eliot', marks: ['visitor']});
    expect(shown({authorName: 'Visitor', visitor: '', authorVerified: 'guest', authorMember: false})).toEqual({icon: 'visitor', name: 'Visitor', marks: []});
    // What isn't known isn't said, as with an older server, which also doesn't mark a visitor.
    expect(shown({authorName: 'Eva', authorVerified: 'jws'})).toEqual({icon: 'person', name: 'Eva', marks: []});
    expect(shown({authorName: 'ChatGPT', authorKind: 'ai', authorVerified: 'guest'})).toEqual({icon: 'visitor', name: 'ChatGPT', marks: ['visitor']});
    expect(shown({authorName: '\u2800', authorVerified: 'jws'}).name).toBe('Someone');
  });

  it('is the assistant, for whoever asked it', () => {
    const asked = (askedBy: Author['askedBy']) => shown({authorName: 'Assistant, asked by x', authorKind: 'ai', askedBy} as never);
    expect(asked({name: 'ChatGPT', via: 'jws', member: false})).toEqual({icon: 'agent', name: 'Assistant, asked by ChatGPT', marks: ['not a member']});
    expect(asked({name: 'Eva', via: 'jws', member: true})).toEqual({icon: 'agent', name: 'Assistant, asked by Eva', marks: []});
    expect(asked({name: 'Eliot (visitor)', visitor: 'Eliot', via: 'guest', member: false})).toEqual({icon: 'agent', name: 'Assistant, asked by Eliot', marks: ['visitor']});
    expect(asked({name: 'Visitor', visitor: '', via: 'guest', member: false})).toEqual({icon: 'agent', name: 'Assistant, asked by a visitor', marks: []});
    expect(asked({name: 'Local', via: 'local', member: true})).toEqual({icon: 'agent', name: 'Assistant, asked by the owner', marks: []});
  });

  it('keeps the mark of a visitor whole, in every language, however long the name', async () => {
    const long = {name: 'x', via: 'guest', visitor: `Eliot\u202E ${'Lim '.repeat(200)}`} as const;
    for (const {code: one} of LOCALES) {
      await loadLocale(one);
      setLocale(one);
      const mark = t('review.visitorMark');
      const line = plain(markedName(t, long));
      expect(line, one).toMatch(new RegExp(`^Eliot� Lim.*…[Lim ]+[(（]${mark}[)）]$`));
      expect(line.length, one).toBeLessThan(110);
      const asked = authorLine(t, {authorName: 'x', askedBy: {name: 'x', via: 'guest', visitor: 'Eliot'}});
      expect(asked, one).toContain(plain(t('review.visitorNamed', {name: '\u2068Eliot\u2069'})).slice(5));
    }
  });

  it('is said the same way above the words of a settled suggestion', () => {
    const {container} = render(<I18nProvider><SuggestionWords suggestion={{after: 'Hi', before: '', payload: {}, authorName: 'Eliot (visitor)', visitor: 'Eliot', authorVerified: 'guest'} as unknown as StoredSuggestion} /></I18nProvider>);
    expect(plain(container.querySelector('p')?.textContent)).toBe('Eliot (visitor) wrote:');
  });
});
