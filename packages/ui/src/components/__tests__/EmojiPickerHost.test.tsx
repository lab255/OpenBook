import {useState} from 'react';
import {preloadEmojiGrid} from '../emojiGridLoader';
import {afterEach, beforeAll, describe, expect, it} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import EmojiPickerHost from '../EmojiPickerHost';
import {IconPicker} from '../IconPicker';
import {Popover, PopoverContent, PopoverTrigger} from '../ui/popover';
import {I18nProvider} from '@/providers';
import {emojiPicker} from '@/lib/emojiPicker';

beforeAll(() => {
  if (!('ResizeObserver' in globalThis)) {
    (globalThis as unknown as {ResizeObserver: unknown}).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

afterEach(() => {
  emojiPicker.close();
  cleanup();
});

describe('EmojiPickerHost in a parent popover', () => {
  it('keeps the parent open while opening and interacting with the portaled picker', async () => {
    const tree = () => (
      <I18nProvider>
        <Popover defaultOpen>
          <PopoverTrigger>Settings</PopoverTrigger>
          <PopoverContent>
            <div>Page settings</div>
            <IconPicker value="📄" onPick={() => {}} ariaLabel="Change icon" />
          </PopoverContent>
        </Popover>
        <EmojiPickerHost />
      </I18nProvider>
    );
    const {rerender} = render(tree());

    expect(screen.getByText('Page settings')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', {name: 'Change icon'})));

    const search = await screen.findByRole('textbox', {name: 'Search emoji'});
    expect(screen.getByText('Page settings')).toBeTruthy();

    fireEvent.pointerDown(search);
    fireEvent.click(search);
    fireEvent.change(search, {target: {value: 'rocket'}});
    await preloadEmojiGrid();
    rerender(tree());
    expect(screen.getByDisplayValue('rocket')).toBe(search);
    fireEvent.keyDown(search, {key: 'Escape'});
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Change icon'})));
    await waitFor(() => expect(screen.getByText('Page settings')).toBeTruthy());
  });
});

it('returns to a replacement icon button but leaves a later focus choice alone', async () => {
  function Header() {
    const [icon, setIcon] = useState('');
    return (
      <IconPicker key={icon} id="page-icon" value={icon} onPick={setIcon}
        ariaLabel={icon ? 'Change page icon' : 'Add icon'} />
    );
  }
  render(
    <I18nProvider>
      <Header />
      <button>Next</button>
      <EmojiPickerHost />
    </I18nProvider>,
  );

  const add = screen.getByLabelText('Add icon');
  fireEvent.click(add);
  const search = await screen.findByLabelText('Search emoji');
  fireEvent.change(search, {target: {value: 'rocket'}});
  fireEvent.click(screen.getByTitle('🚀'));
  const change = screen.getByLabelText('Change page icon');
  expect(add.isConnected).toBe(false);
  await waitFor(() => expect(document.activeElement).toBe(change));

  fireEvent.click(change);
  const panel = await screen.findByRole('dialog');
  const closed = new Promise<void>((resolve) => {
    panel.addEventListener('focusScope.autoFocusOnUnmount', () => resolve(), {once: true});
  });
  fireEvent.keyDown(panel, {key: 'Escape'});
  const next = screen.getByText('Next');
  next.focus();
  await closed;
  expect(document.activeElement).toBe(next);
});
