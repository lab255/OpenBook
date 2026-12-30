import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {useEffect, useState} from 'react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {selectTitleOf} from '@/lib/pageActions';
import {PageHeader} from '../pageChrome';

vi.mock('@/providers', () => ({useTranslation: () => ({t: (key: string) => key})}));

let name: (title: string) => void;
/** Like the page: it sets its own title up after the header is there. */
function Page({initial, readOnly}: {initial: string; readOnly?: boolean}) {
  const [title, setTitle] = useState('');
  name = (now) => act(() => setTitle(now));
  useEffect(() => setTitle(initial), [initial]);
  return <PageHeader pageId="new" icon="" title={title} onTitleChange={setTitle} readOnly={readOnly} />;
}
const title = () => screen.getByRole<HTMLTextAreaElement>('textbox');
const cursor = () => [title().selectionStart, title().selectionEnd];
const open = (initial: string, readOnly?: boolean) => {
  render(<Page initial={initial} readOnly={readOnly} />);
  act(() => { vi.runAllTimers(); });
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('selects the name that a template brings, so typing replaces it', () => {
  selectTitleOf('new');
  open('Recipe');
  expect(document.activeElement).toBe(title());
  expect(cursor()).toEqual([0, 6]);
  name('Recipe scaler'); // the name can come in two steps
  expect(cursor()).toEqual([0, 13]);
});

it('leaves the cursor alone once the person does something', () => {
  selectTitleOf('new');
  open('Recipe');
  fireEvent.keyDown(title(), {key: 'ArrowLeft'});
  title().setSelectionRange(2, 2);
  name('Recipe scaler');
  expect(cursor()).not.toEqual([0, 13]);
});

it('leaves a page that was there before, or that nobody may change, without the cursor', () => {
  open('Old');
  expect(document.activeElement).toBe(document.body);
  cleanup();
  selectTitleOf('new');
  open('Recipe', true);
  expect(document.activeElement).toBe(document.body);
});
