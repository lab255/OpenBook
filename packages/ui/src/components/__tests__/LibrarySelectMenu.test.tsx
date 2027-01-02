import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {act, cleanup, createEvent, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {getServerUrlOverride, setServerUrlOverride} from '@book.dev/sdk';
import {ROW_BUTTON_ON_TOUCH} from '@/components/ui/menu-app-classes';
import type {LibraryOpening, LibraryWindowsPlatform, WindowLibrary} from '@/providers';
import LibrarySelectMenu from '../LibrarySelectMenu';

const library = {id: 'local', name: 'My Library', serverUrl: null, icon: '📚'};
const remoteLibrary = {id: 'remote', name: 'Remote Library', serverUrl: 'https://example.com', icon: '🌐'};
const removeLibrary = vi.fn(), addLibrary = vi.fn(), selectLibrary = vi.fn();
let libraries = [library, remoteLibrary];
let syncedLibraries: Array<typeof remoteLibrary> = [];
const openSignIn = vi.fn();
let libraryWindows: Partial<LibraryWindowsPlatform> | undefined;

vi.mock('@/providers', () => ({
  useLibrary: () => ({
    libraries,
    library,
    selectLibrary,
    addLibrary,
    removeLibrary,
  }),
  useHud: () => ({setHud: vi.fn()}),
  useTranslation: () => ({
    t: (key: string, values?: {name?: string}) =>
      ({
        'library.connectAction': 'Connect to a library…',
        'library.manage': 'Manage libraries',
        'library.removeLibrary': `Remove ${values?.name ?? 'library'}`,
      })[key] ?? key,
  }),
  useOptionalAccount: () => ({syncedLibraries}),
  usePlatformCapabilities: () => ({account: {openSignIn}, libraryWindows}),
  isSafeServerUrl: (url: string) => /^https?:/.test(url),
  libraryHostLabel: (url: string | null) => (url ? new URL(url).host : 'This device'),
}));

vi.mock('../LibraryStatusDot', () => ({LibraryStatusDot: () => null}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  setServerUrlOverride(null);
  libraries = [library, remoteLibrary];
  syncedLibraries = [];
  libraryWindows = undefined;
});

describe('LibrarySelectMenu titlebar trigger', () => {
  it('opens the existing switcher dropdown on right-click', () => {
    render(<LibrarySelectMenu variant="titlebar" />);
    const trigger = screen.getByRole('button', {name: /My Library/});
    const event = createEvent.contextMenu(trigger);

    fireEvent(trigger, event);

    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByText('example.com')).toBeTruthy();
    expect(screen.getByText('Manage libraries')).toBeTruthy();
  });

  it('closes before Connect opens, and gets focus back when Connect closes', async () => {
    render(<LibrarySelectMenu variant="titlebar" />);
    const trigger = screen.getByRole('button', {name: /My Library/});
    fireEvent.contextMenu(trigger);
    fireEvent.click(screen.getByRole('menuitem', {name: 'Connect to a library…'}));
    const dialog = await screen.findByRole('dialog');
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.keyDown(dialog, {key: 'Escape'});
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('removes the focused row with Delete and reveals its reserved action on row focus', () => {
    render(<LibrarySelectMenu variant="titlebar" />);
    fireEvent.contextMenu(screen.getByRole('button', {name: /My Library/}));

    const remove = screen.getByRole('button', {name: 'Remove Remote Library'});
    const row = remove.closest('[role="menuitem"]') as HTMLElement;
    const reservation = remove.parentElement as HTMLElement;
    for (const className of [
      'flex',
      'absolute',
      'inset-0',
      'border',
      'border-transparent',
      'opacity-0',
      'pointer-events-none',
      'group-hover:opacity-100',
      'group-hover:pointer-events-auto',
      'group-focus-within:opacity-100',
      'group-focus-within:pointer-events-auto',
    ]) {
      expect(remove.classList.contains(className)).toBe(true);
    }
    for (const className of ['relative', 'h-6', 'w-6', 'shrink-0']) {
      expect(reservation.classList.contains(className)).toBe(true);
    }
    expect(row.classList.contains('group')).toBe(true);
    expect(remove.classList.contains('hidden')).toBe(false);
    expect(remove.classList.contains('group-hover:flex')).toBe(false);

    row.focus();
    expect(document.activeElement).toBe(row);
    fireEvent.keyDown(row, {key: 'Delete'});
    expect(removeLibrary).toHaveBeenCalledWith(remoteLibrary.id);
  });
});

/** What a browser sends for a press that is released on the same element. */
const pressOn = (target: Element, pointerType: string): void => {
  fireEvent.pointerDown(target, {pointerType, button: 0});
  if (pointerType === 'mouse') fireEvent.mouseDown(target);
  fireEvent.pointerUp(target, {pointerType, button: 0});
  if (pointerType === 'mouse') fireEvent.mouseUp(target);
  fireEvent.click(target);
};

const openMenu = (): void => {
  render(<LibrarySelectMenu variant="titlebar" />);
  fireEvent.contextMenu(screen.getByRole('button', {name: /My Library/}));
};

describe('the button that removes a library', () => {
  const removeButton = (): HTMLElement => {
    openMenu();
    return screen.getByRole('button', {name: 'Remove Remote Library'});
  };
  beforeEach(() => vi.stubGlobal('fetch', async () => new Response('ok')));
  /** A library that answers would be open by now. */
  const answered = () => act(() => new Promise<void>((done) => void setTimeout(done, 20)));
  const removedOnly = async (): Promise<void> => {
    await answered();
    expect(removeLibrary.mock.calls).toEqual([[remoteLibrary.id]]);
    expect(selectLibrary).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeTruthy();
  };

  it.each(['mouse', 'touch'])('removes it and doesn’t open it when pressed (%s)', async (pointerType) => {
    pressOn(removeButton(), pointerType);
    await removedOnly();
  });

  it.each(['Enter', ' '])('does the same with the key “%s”', async (key) => {
    const button = removeButton();
    button.focus();
    // The browser clicks a button unless somebody has taken the key.
    if (fireEvent.keyDown(button, {key})) fireEvent.click(button);
    await removedOnly();
  });

  it('does nothing when a press that began elsewhere ends on it', async () => {
    fireEvent.pointerUp(removeButton(), {pointerType: 'mouse', button: 0});
    await answered();
    expect(removeLibrary).not.toHaveBeenCalled();
    expect(selectLibrary).not.toHaveBeenCalled();
  });

  it('leaves both alone when the press ends beside it', async () => {
    const button = removeButton();
    const row = button.closest('[role="menuitem"]')!;
    fireEvent.pointerDown(button, {pointerType: 'mouse', button: 0});
    fireEvent.pointerUp(row, {pointerType: 'mouse', button: 0});
    fireEvent.click(row); // the browser clicks what holds both places
    await answered();
    expect(removeLibrary).not.toHaveBeenCalled();
    expect(selectLibrary).not.toHaveBeenCalled();
    pressOn(row, 'mouse');
    await waitFor(() => expect(selectLibrary).toHaveBeenCalledTimes(1));
  });

  it('can be pressed where nothing hovers', () => {
    expect(removeButton().className).toContain(ROW_BUTTON_ON_TOUCH);
  });

  it('leaves the rest of the row to open it', async () => {
    vi.stubGlobal('fetch', async () => new Response('ok'));
    openMenu();
    pressOn(screen.getByText('Remote Library'), 'mouse');
    await waitFor(() => expect(selectLibrary.mock.calls).toEqual([[remoteLibrary.id]]));
    expect(removeLibrary).not.toHaveBeenCalled();
  });
});

describe('LibrarySelectMenu rows', () => {
  it('says nothing beside the name while there is only one library', () => {
    libraries = [library];
    openMenu();
    expect(screen.queryByText('This device')).toBeNull();
    expect(screen.queryByText('library.onThisDevice')).toBeNull();
  });

  it('names the groups once there are two', () => {
    syncedLibraries = [remoteLibrary];
    openMenu();
    expect(screen.getByText('library.onThisDevice')).toBeTruthy();
    expect(screen.getByText('library.fromAccount')).toBeTruthy();
  });

  it('opens nothing but http and https in the browser', () => {
    libraries = [library, {...remoteLibrary, serverUrl: 'javascript://x.book.cloud/%0aalert(1)'}];
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', {name: /Remote Library/}));
    expect(openSignIn).not.toHaveBeenCalled();
    expect(selectLibrary).not.toHaveBeenCalled();
  });

  it('says which web address is the person’s own', () => {
    libraries = [{...library, ownAddresses: ['recipes']}, {...remoteLibrary, serverUrl: 'https://recipes.book.cloud'}, {...remoteLibrary, id: 'r2', serverUrl: 'https://other.book.cloud'}] as typeof libraries;
    openMenu();
    expect(screen.getAllByText(/InBrowser/).map((line) => line.textContent)).toEqual(['library.yoursInBrowser', 'library.opensInBrowser']);
  });

  it('opens a web address in the browser and stays here', () => {
    libraries = [library, {...remoteLibrary, serverUrl: 'https://recipes.book.cloud'}];
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', {name: /library\.opensInBrowser/}));
    expect(openSignIn).toHaveBeenCalledWith('https://recipes.book.cloud');
    expect(selectLibrary).not.toHaveBeenCalled();
    expect(getServerUrlOverride()).toBeNull();
  });
});

describe('a library that is chosen in the menu', () => {
  const choose = (): void => {
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', {name: /Remote Library/}));
  };

  it('opens only if it answers; else the menu stays and says so', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });
    choose();
    expect(screen.getByRole('status').textContent).toBe('library.status.checking');
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('library.noAnswerFrom'));
    expect(screen.getByRole('menuitem', {name: /Remote Library.*library\.noAnswerFrom/})).toBeTruthy();
    expect(selectLibrary).not.toHaveBeenCalled();
  });

  it('doesn’t open any more once the menu was closed', async () => {
    let respond: (answer: Response) => void = () => undefined;
    vi.stubGlobal('fetch', () => new Promise((resolve) => { respond = resolve; }));
    choose();
    fireEvent.keyDown(screen.getByRole('menu'), {key: 'Escape'});
    respond(new Response('ok'));
    await new Promise((done) => void setTimeout(done));
    expect(selectLibrary).not.toHaveBeenCalled();
  });

  it('shows the name it gave itself until somebody gave it another one here', () => {
    libraries = [library, {...remoteLibrary, name: 'example.com', ownName: 'Recipes'}, {...remoteLibrary, id: 'r2', ownName: 'Recipes'}] as typeof libraries;
    openMenu();
    expect(screen.getAllByRole('menuitem').slice(1, 3).map((row) => row.textContent)).toEqual([expect.stringContaining('Recipes'), expect.stringContaining('Remote Library')]);
  });
});

describe('connecting to a library', () => {
  const answer = (respond: () => Promise<Response>) => {
    const asked = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(respond);
    vi.stubGlobal('fetch', asked);
    return asked;
  };
  const type = async (address: string, name = ''): Promise<void> => {
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', {name: 'Connect to a library…'}));
    fireEvent.change(await screen.findByLabelText('library.serverUrl'), {target: {value: address}});
    if (name) fireEvent.change(screen.getByLabelText('library.nameOptional'), {target: {value: name}});
  };
  const press = (name: string): void => void fireEvent.click(screen.getByRole('button', {name}));

  it('asks for the address first', async () => {
    await type('');
    expect([...screen.getByRole('dialog').querySelectorAll('input')].map((input) => input.id)).toEqual(['ws-url', 'ws-name']);
  });

  it('adds and opens it once a library answers, and tells the address nothing', async () => {
    const asked = answer(async () => new Response('ok'));
    await type(' http://192.168.1.20:4319/ ', 'Recipes');
    press('library.connectButton');
    await waitFor(() => expect(getServerUrlOverride()).toBe('http://192.168.1.20:4319'));
    expect(addLibrary).toHaveBeenCalledWith({name: 'Recipes', icon: '', serverUrl: 'http://192.168.1.20:4319'});
    expect(asked).toHaveBeenCalledTimes(1);
    const [url, init] = asked.mock.calls[0];
    expect(url).toBe('http://192.168.1.20:4319/health');
    expect(init).toMatchObject({credentials: 'omit', redirect: 'manual', referrerPolicy: 'no-referrer'});
    expect(init.headers).toBeUndefined();
  });

  it.each([
    ['nobody answers', async () => { throw new TypeError('Failed to fetch'); }],
    ['something else answers', async () => new Response('<h1>Printer</h1>')],
    ['it answers with an error', async () => new Response('ok', {status: 502})],
  ])('stays here and says so at the address when %s', async (_name, respond) => {
    answer(respond);
    await type('http://192.168.1.20:4319');
    press('library.connectButton');
    expect(await screen.findByText('library.noAnswer')).toBeTruthy();
    expect(screen.getByLabelText('library.serverUrl').getAttribute('aria-invalid')).toBe('true');
    expect(addLibrary).not.toHaveBeenCalled();
    expect(getServerUrlOverride()).toBeNull();
  });

  it('offers the browser where this page cannot tell who answers', async () => {
    vi.stubGlobal('location', {...window.location, protocol: 'https:', hostname: 'app.example'});
    answer(async () => { throw new TypeError('Failed to fetch'); });
    await type('https://library.example');
    press('library.connectButton');
    expect(await screen.findByText('library.cantTell')).toBeTruthy();
    expect(screen.queryByText('library.noAnswer')).toBeNull();
    press('library.openInBrowser');
    expect(openSignIn).toHaveBeenCalledWith('https://library.example');
    expect(addLibrary).not.toHaveBeenCalled();
    expect(getServerUrlOverride()).toBeNull();
  });

  it('offers the browser, too, where the address sends us on', async () => {
    const asked = answer(async () => ({type: 'opaqueredirect', ok: false}) as Response);
    await type('http://library.example');
    press('library.connectButton');
    expect(await screen.findByText('library.cantTell')).toBeTruthy();
    expect(asked).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText('library.serverUrl'), {target: {value: 'http://other.example'}});
    expect(screen.queryByText('library.cantTell')).toBeNull();
  });

  it('does not switch when the answer comes after Cancel', async () => {
    let respond: (answer: Response) => void = () => undefined;
    answer(() => new Promise((resolve) => { respond = resolve; }));
    await type('http://192.168.1.20:4319');
    press('library.connectButton');
    expect(await screen.findByText('library.status.checking')).toBeTruthy();
    press('common.cancel');
    respond(new Response('ok'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(addLibrary).not.toHaveBeenCalled();
    expect(getServerUrlOverride()).toBeNull();
  });

  it('opens a web address in the browser, and says so before', async () => {
    const asked = answer(async () => new Response('ok'));
    await type('https://recipes.book.cloud');
    expect(screen.getByText('library.webAddress')).toBeTruthy();
    press('library.openInBrowser');
    expect(openSignIn).toHaveBeenCalledWith('https://recipes.book.cloud');
    expect(addLibrary).toHaveBeenCalledTimes(1);
    expect(asked).not.toHaveBeenCalled();
    expect(getServerUrlOverride()).toBeNull();
  });
});

describe('a library from the web, where the app has windows for them', () => {
  const address = 'https://recipes.book.cloud';
  const row = {address, name: 'Recipes', account: null, open: true, again: false, cantReach: false};
  const open = vi.fn<(opening: LibraryOpening) => Promise<void>>(async () => undefined);
  let tell: (all: WindowLibrary[]) => void = () => undefined;
  beforeEach(() => {
    libraries = [library, {...remoteLibrary, name: 'Recipes', serverUrl: address}];
    libraryWindows = {open, list: async () => [], onChange: (told) => { tell = told; return () => undefined; }};
  });
  const recipes = () => screen.getByRole('menuitem', {name: /Recipes/});
  const openMenu = () => fireEvent.contextMenu(screen.getByRole('button', {name: /My Library/}));

  it('opens there, and the library here stays', async () => {
    render(<LibrarySelectMenu variant="titlebar" />);
    openMenu();
    expect(recipes().textContent).toContain('recipes.book.cloud');
    fireEvent.click(recipes());
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(open.mock.calls[0][0]).toMatchObject({address, name: 'Recipes', behind: false, account: null});
    expect(openSignIn).not.toHaveBeenCalled();
    expect(selectLibrary).not.toHaveBeenCalled();
  });

  it('says that it is open, and when it can’t be reached', async () => {
    render(<LibrarySelectMenu variant="titlebar" />);
    openMenu();
    await act(async () => tell([row]));
    expect(screen.getByRole('img', {name: 'libraryWindow.isOpen'})).toBeTruthy();
    await act(async () => tell([{...row, cantReach: true}]));
    expect(recipes().textContent).toContain('libraryWindow.cantReachShort');
    await act(async () => tell([{...row, open: false, again: true}]));
    expect(screen.queryByRole('img', {name: 'libraryWindow.isOpen'})).toBeNull();
  });

  it('opens in the browser if the app can’t', async () => {
    open.mockRejectedValueOnce(new Error('no'));
    render(<LibrarySelectMenu variant="titlebar" />);
    openMenu();
    fireEvent.click(recipes());
    await waitFor(() => expect(openSignIn).toHaveBeenCalledWith(address));
  });
});

it('is only a name in a window that shows one library', () => {
  sessionStorage.setItem('openbook.window', '1');
  const {container} = render(<LibrarySelectMenu />);
  expect(container.textContent).toContain('My Library');
  expect(screen.queryByRole('button')).toBeNull();
  sessionStorage.clear();
});
