import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {useEffect, useState} from 'react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {forTitle} from '@/lib/newPage';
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
const open = async (initial: string, options?: {select?: boolean; typed?: string; readOnly?: boolean}) => {
  await forTitle(async () => 'new', options);
  for (const key of options?.typed ?? '') fireEvent.keyDown(document.body, {key});
  render(<Page initial={initial} readOnly={options?.readOnly} />);
  act(() => { vi.runAllTimers(); });
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('has the cursor, after what was typed while it opened', async () => {
  await open('', {typed: 'Plan'});
  expect(document.activeElement).toBe(title());
  expect(title().value).toBe('Plan');
  expect(cursor()).toEqual([4, 4]);
});

it('is not overtaken by the next key', async () => {
  const seen: string[] = [];
  const see = (event: FocusEvent) => seen.push((event.target as HTMLTextAreaElement).value);
  document.addEventListener('focusin', see);
  await open('', {typed: 'Qu'});
  document.removeEventListener('focusin', see);
  expect(seen).toEqual(['Qu']);
});

it('gets the text of somebody who went elsewhere, but not the cursor', async () => {
  const made = forTitle(async () => ({id: 'new', name: 'Recipe'}), {select: true});
  for (const key of 'Quick') fireEvent.keyDown(document.body, {key});
  fireEvent.pointerDown(document.body);
  await made;
  render(<Page initial="Recipe" />);
  act(() => { vi.runAllTimers(); });
  expect(title().value).toBe('Quick');
  expect(document.activeElement).toBe(document.body);
});

it('selects the name that a template brings, so typing replaces it', async () => {
  await open('Recipe', {select: true});
  expect(cursor()).toEqual([0, 6]);
  name('Recipe scaler'); // the name can come in two steps
  expect(cursor()).toEqual([0, 13]);
  cleanup();
  await open('Recipe', {select: true, typed: 'Soup'});
  expect(title().value).toBe('Soup');
});

it('leaves the cursor alone once the person does something', async () => {
  await open('Recipe', {select: true});
  fireEvent.keyDown(title(), {key: 'ArrowLeft'});
  title().setSelectionRange(2, 2);
  name('Recipe scaler');
  expect(cursor()).not.toEqual([0, 13]);
});

it('leaves a page that was there before, or that nobody may change, without the cursor', async () => {
  render(<Page initial="Old" />);
  act(() => { vi.runAllTimers(); });
  expect(document.activeElement).toBe(document.body);
  cleanup();
  await open('Recipe', {readOnly: true});
  expect(document.activeElement).toBe(document.body);
});
