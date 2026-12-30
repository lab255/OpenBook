import {describe, it, expect, afterEach} from 'vitest';
import {render, screen, cleanup} from '@testing-library/react';
import type {DataClient, StoredEdit} from '@book.dev/sdk';
import {LastEditedBy} from '../LastEditedBy';
import {DataProvider} from '@/data/DataProvider';
import {I18nProvider} from '@/providers';

const edit = (over: Partial<StoredEdit> = {}): StoredEdit => ({
  id: 'e1',
  pageId: 'p1',
  authorSubject: 'guest:Caryl',
  authorIssuer: '',
  authorName: 'Caryl',
  verifiedVia: 'jws',
  kind: 'page.save',
  assertionKid: null,
  assertionJti: null,
  summary: '',
  createdAt: new Date().toISOString(),
  ...over,
});

const wrap = (client: Partial<DataClient>) =>
  render(
    <I18nProvider>
      <DataProvider client={client as DataClient}>
        <LastEditedBy pageId="p1" />
      </DataProvider>
    </I18nProvider>,
  );

afterEach(() => cleanup());

describe('LastEditedBy', () => {
  it('shows the latest editor from the provenance log', async () => {
    const client: Partial<DataClient> = {
      listPageEdits: async () => [edit({authorName: 'Caryl'})],
      subscribePage: () => () => {},
    };
    wrap(client);
    expect(await screen.findByText(/Edited by \u2068Caryl\u2069/)).toBeTruthy();
  });

  it.each([
    ['a visitor by the name they gave', {authorName: 'Eliot (visitor)', visitor: 'Eliot', verifiedVia: 'guest'}, 'Edited by Eliot', '(visitor)', 'Edited by Eliot (visitor) · '],
    ['a visitor without a name', {authorName: 'Visitor', visitor: '', verifiedVia: 'guest'}, 'Edited by a visitor', undefined, 'Edited by a visitor · '],
    ['a visitor, as an older server names them', {authorName: 'Eliot', verifiedVia: 'unverified'}, 'Edited by Eliot', '(visitor)', 'Edited by Eliot (visitor) · '],
    ['a name that would hide something', {authorName: '\u202EtoilE'}, 'Edited by �toilE', undefined, 'Edited by �toilE · '],
    ['somebody without a name', {authorName: ''}, 'Edited by someone', undefined, 'Edited by someone · '],
  ] as const)('names %s, and never cuts the mark', async (_, over, name, mark, full) => {
    const {container} = wrap({listPageEdits: async () => [edit(over)], subscribePage: () => () => {}});
    await screen.findByText(/Edited by/);
    const plain = (text: string | null | undefined) => (text ?? '').replace(/[\u2068\u2069]/g, '');
    const cut = container.querySelector('.truncate')!;
    expect(plain(cut.textContent)).toBe(name);
    const after = container.querySelector('[data-visitor-mark]');
    expect(after?.textContent).toBe(mark);
    if (after) expect([after.className, cut.contains(after)]).toEqual(['shrink-0', false]);
    expect(plain(container.querySelector('[title]')!.getAttribute('title'))).toMatch(new RegExp(`^${full.replace(/[()]/g, '\\$&')}`));
  });

  it('renders nothing when the server has no edit log', async () => {
    const client: Partial<DataClient> = {
      listPageEdits: async () => {
        throw new Error('404');
      },
      subscribePage: () => () => {},
    };
    const {container} = wrap(client);
    await new Promise((r) => setTimeout(r, 10));
    expect(container.textContent).toBe('');
  });

  it('renders nothing when the page has no recorded edits', async () => {
    const client: Partial<DataClient> = {
      listPageEdits: async () => [],
      subscribePage: () => () => {},
    };
    const {container} = wrap(client);
    await new Promise((r) => setTimeout(r, 10));
    expect(container.textContent).toBe('');
  });
});
