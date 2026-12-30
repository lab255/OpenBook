import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import type {AgentTokenMeta, AgentWebEntry, DataClient, SiteVisibility} from '@book.dev/sdk';
import AgentTokensSettings from '../settings/AgentTokensSettings';
import {HELP_AFTER_MS, POLL_MS, SLOW_POLL_MS, claudeCodeCommand} from '../settings/AgentTokenSetup';
import {DataProvider} from '@/data/DataProvider';
import {
  ConfirmProvider,
  I18nProvider,
  PlatformCapabilitiesProvider,
  type PlatformCapabilities,
} from '@/providers';

const {copyTextMock, forwarding} = vi.hoisted(() => ({
  copyTextMock: vi.fn<(text: string) => Promise<boolean>>(async () => true),
  forwarding: {
    enabled: false, host: null as string | null, publishedHost: null as string | null,
    siteVisibility: null as string | null, siteVisibilityUnread: false,
  },
}));

vi.mock('@/lib/pageActions', () => ({copyText: copyTextMock}));
vi.mock('@/providers/ForwardingProvider', async (original) => ({
  ...(await original<object>()),
  useForwarding: () => forwarding,
}));
vi.mock('@/lib/rights', () => ({useLibraryRights: () => ({settled: true, open: true, change: true, member: true, owner: true})}));
vi.mock('@/components/settings/McpSettings', () => ({default: () => null}));
vi.mock('@/components/settings/AiUsageSettings', () => ({default: () => null}));
vi.mock('@/components/settings/AgentEditsSettings', () => ({default: () => null}));

const TOKEN = 'obat_test-token';
const LOCAL = 'http://127.0.0.1:4319/api/mcp';

/** The library's web address, answering. */
const goOnline = (visibility: SiteVisibility | null = 'public') =>
  Object.assign(forwarding, {enabled: true, host: 'mine.example', publishedHost: 'mine.example', siteVisibility: visibility});

/** The settings screen over a library whose tokens the test can change. */
async function open({enabled = true, remote = false, desktop = true, library = '', existing = [] as AgentTokenMeta[], webPages = undefined as boolean | undefined, asked = [] as AgentWebEntry[] | Error} = {}) {
  const calls: string[] = [];
  const setAgentLocalTcp = vi.fn(async () => { calls.push('open port'); });
  let tokens: AgentTokenMeta[] = existing;
  const revoke = () => { tokens = tokens.map((token) => ({...token, revoked: true})); };
  const client = {
    connectionBaseUrl: library,
    setAgentApiEnabled: vi.fn(async (on: boolean, overWeb: boolean) => {
      enabled = on;
      remote = overWeb;
      return {enabled, remote};
    }),
    revokeAgentToken: vi.fn(async () => { revoke(); return true; }),
    listAgentTokens: vi.fn(async () => ({enabled, remote, webPages, tokens})),
    setAgentTokenWebPages: vi.fn(async (id: string, on: boolean) => {
      tokens = tokens.map((one) => (one.id === id ? {...one, webPages: on} : one));
      return tokens.find((one) => one.id === id)!;
    }),
    listAgentWebPages: vi.fn(async ({before, limit = 50}: {before?: string; limit?: number} = {}) => {
      if (asked instanceof Error) throw asked;
      const from = before ? asked.findIndex(({id}) => id === before) + 1 : 0;
      return {entries: asked.slice(from, from + limit), more: asked.length > from + limit};
    }),
    createAgentToken: vi.fn(async (input: {name: string; scope: 'read' | 'write'; remote: boolean}) => {
      calls.push('create');
      const meta = {
        id: 'agent-1', name: input.name, scope: input.scope, remote: input.remote, preview: 'obat_test…', revoked: false,
        expiresAt: null, lastUsedAt: null, createdAt: '2026-01-01T00:00:00Z',
      } as unknown as AgentTokenMeta;
      tokens = [meta, ...existing];
      return {token: TOKEN, meta};
    }),
  };
  const platform = (desktop ? {serverControls: {setAgentLocalTcp}} : {}) as unknown as PlatformCapabilities;
  const view = render(
    <I18nProvider>
      <ConfirmProvider>
        <PlatformCapabilitiesProvider value={platform}>
          <DataProvider client={client as unknown as DataClient}>
            <AgentTokensSettings />
          </DataProvider>
        </PlatformCapabilitiesProvider>
      </ConfirmProvider>
    </I18nProvider>,
  );
  await settle();
  return {
    ...view, client, calls, setAgentLocalTcp, revoke,
    firstRequest: () => { tokens = tokens.map((token) => ({...token, lastUsedAt: '2026-01-01T00:01:00Z'})); },
  };
}

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const click = async (name: string) => {
  fireEvent.click(screen.getByRole('button', {name}));
  await settle();
};
const createRemote = async () => {
  fireEvent.click(screen.getByRole('combobox', {name: 'Remote access'}));
  await settle();
  fireEvent.click(screen.getByRole('option', {name: 'Remote (over the web)'}));
  await settle();
  await click(screen.queryByRole('button', {name: 'Create command'}) ? 'Create command' : 'Create token');
};
const primary = (name: string) => screen.getByRole('button', {name}).className.includes('bg-primary');
const token = (over: Partial<AgentTokenMeta>) => ({
  id: 'earlier', name: 'Claude Code', scope: 'read', remote: false, preview: 'obat_old…', revoked: false,
  expiresAt: null, lastUsedAt: null, createdAt: '2025-12-01T00:00:00Z', ...over,
}) as unknown as AgentTokenMeta;
const status = () => screen.getByRole('status').textContent ?? '';

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(forwarding, {enabled: false, host: null, publishedHost: null, siteVisibility: null, siteVisibilityUnread: false});
});
afterEach(() => {
  cleanup();
  copyTextMock.mockClear();
  vi.useRealTimers();
});

describe('connecting Claude Code on this computer', () => {
  it('shows no command before there is a token to put in it', async () => {
    const {container} = await open();
    expect(container.querySelector('code')).toBeNull();
    expect(container.textContent).not.toContain('<token>');
  });

  it('gives one finished command that works from every folder', async () => {
    const {container, calls} = await open();
    await click('Create command');
    const command = `claude mcp add --transport http --scope user openbook ${LOCAL} --header "Authorization: Bearer ${TOKEN}"`;
    expect(container.querySelector('code')?.textContent).toBe(command);
    // The address answers before the command is handed out.
    expect(calls).toEqual(['open port', 'create']);

    await click('Copy command');
    expect(copyTextMock).toHaveBeenCalledWith(command);
  });

  it('hides the token once it is copied, and can still copy it until the panel is closed', async () => {
    const {container} = await open();
    await click('Create command');
    await click('Copy command');
    expect(container.textContent).not.toContain(TOKEN);
    await wait(2_000);
    await click('Copy command');
    expect(copyTextMock.mock.calls[1]![0]).toContain(TOKEN);
    await click('Done');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('waits for the first request, says how to make one, and confirms it', async () => {
    const {firstRequest} = await open();
    await click('Create command');
    expect(status()).toBe('');
    await click('Copy command');
    expect(status()).toContain('Waiting for the first request from Claude Code…');
    expect(status()).toContain('Start a new Claude Code session');
    firstRequest();
    await wait(POLL_MS);
    expect(status()).toContain('Claude Code made its first request.');
  });

  it('offers help when no request comes, keeps looking, and still confirms a late one', async () => {
    const {firstRequest, client} = await open();
    await click('Create command');
    await click('Copy command');
    await wait(HELP_AFTER_MS);
    expect(status()).toContain('No request from Claude Code yet.');
    expect(status()).toContain('claude mcp remove --scope user openbook');
    expect(screen.getByRole('button', {name: 'Done'})).toBeTruthy();
    const looks = client.listAgentTokens.mock.calls.length;
    firstRequest();
    await wait(SLOW_POLL_MS);
    expect(client.listAgentTokens.mock.calls.length).toBe(looks + 1);
    expect(status()).toContain('Claude Code made its first request.');
  });

  it('stops looking once the panel is closed, and after the first request', async () => {
    const {client, firstRequest} = await open();
    await click('Create command');
    await click('Done');
    let looks = client.listAgentTokens.mock.calls.length;
    await wait(POLL_MS * 5);
    expect(client.listAgentTokens.mock.calls.length).toBe(looks);

    await click('Create command');
    firstRequest();
    await wait(POLL_MS);
    looks = client.listAgentTokens.mock.calls.length;
    await wait(POLL_MS * 5);
    expect(client.listAgentTokens.mock.calls.length).toBe(looks);
  });

  it('survives a restart of the server while it waits', async () => {
    const {client, firstRequest} = await open();
    await click('Create command');
    await click('Copy command');
    client.listAgentTokens.mockRejectedValueOnce(new Error('offline'));
    await wait(POLL_MS);
    expect(status()).toContain('Waiting');
    firstRequest();
    await wait(POLL_MS);
    expect(status()).toContain('made its first request');
  });

  it('gives the address and the token on their own for another app', async () => {
    const {container} = await open();
    await click('Create command');
    await click('Another app');
    expect([...container.querySelectorAll('code')].slice(1).map((code) => code.textContent)).toEqual([LOCAL, TOKEN]);
    await click('Copy token');
    expect(copyTextMock).toHaveBeenCalledWith(TOKEN);
    // An app can't connect with half of it.
    expect(status()).toBe('');
    await click('Copy address');
    expect(status()).toContain('Restart the app');
  });

  it('says that the command holds the token, and who keeps it', async () => {
    const {container} = await open();
    await click('Create command');
    expect(container.textContent).toContain('The command contains the token. Claude Code keeps it in its settings');
    await click('Copy command');
    expect(container.textContent).toContain('The command contains the token.');
  });

  it('keeps a hidden token hidden after the agent API was off for a while', async () => {
    const {container} = await open();
    await click('Create command');
    await click('Copy command');
    const toggle = () => screen.getAllByRole('switch')[0]!;
    fireEvent.click(toggle());
    await settle();
    expect(container.textContent).not.toContain('claude mcp add');
    fireEvent.click(toggle());
    await settle();
    expect(container.textContent).toContain('claude mcp add');
    expect(container.textContent).not.toContain(TOKEN);
    expect(status()).toContain('Waiting');
  });

  it('hides the token after a first request, even if nothing was copied', async () => {
    const {container, firstRequest} = await open();
    await click('Create command');
    firstRequest();
    await wait(POLL_MS);
    expect(container.textContent).not.toContain(TOKEN);
  });

  it('stops waiting, and takes the command away, once the token is revoked', async () => {
    const {container, client, revoke} = await open();
    await click('Create command');
    await click('Copy command');
    revoke();
    await wait(POLL_MS);
    expect(status()).toContain('The token for Claude Code was revoked.');
    expect(container.textContent).not.toContain('claude mcp add');
    const looks = client.listAgentTokens.mock.calls.length;
    await wait(HELP_AFTER_MS);
    expect(client.listAgentTokens.mock.calls.length).toBe(looks);
    await click('Done');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('takes focus to the new command, and back to the form when the panel closes', async () => {
    await open();
    await click('Create command');
    expect(document.activeElement?.textContent).toBe('Paste this in Terminal to connect Claude Code');
    await click('Done');
    expect(document.activeElement?.textContent).toBe('Create command');
  });

  it.each([
    ['read', 'It can read your pages.'],
    ['write', 'It can read and change pages.'],
  ])('confirms what the app can do (%s), and leaves one filled button', async (scope, can) => {
    const {firstRequest} = await open();
    if (scope === 'write') {
      fireEvent.click(screen.getByRole('combobox', {name: 'Scope'}));
      await settle();
      fireEvent.click(screen.getByRole('option', {name: 'Read & write'}));
      await settle();
    }
    await click('Create command');
    expect(primary('Copy command')).toBe(true);
    firstRequest();
    await wait(POLL_MS);
    expect(status()).toContain(can);
    expect(primary('Copy command')).toBe(false);
    expect(primary('Done')).toBe(true);
  });

  it.each([false, true])('says beforehand that Claude Code may still have OpenBook (earlier token revoked: %s)', async (revoked) => {
    const {container} = await open({existing: [token({revoked})]});
    expect(container.textContent).toContain('You already created a token for Claude Code.');
    expect(container.textContent).toContain('claude mcp remove --scope user openbook');
    fireEvent.change(screen.getByPlaceholderText('e.g. Claude Desktop'), {target: {value: 'Another'}});
    expect(container.textContent).not.toContain('You already created a token');
  });

  it('doesn’t mistake the token it just made for an earlier one', async () => {
    const {container} = await open();
    await click('Create command');
    expect(container.textContent).not.toContain('You already created a token');
  });

  it('doesn’t create a token when the address can’t be opened', async () => {
    const {client, setAgentLocalTcp} = await open();
    setAgentLocalTcp.mockRejectedValueOnce(new Error('no port'));
    await click('Create command');
    expect(client.createAgentToken).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('no port');
  });

  it('says to turn the agent API on while it is off', async () => {
    const {container} = await open({enabled: false});
    expect(screen.getByText('Turn on “Enable agent API” first.')).toBeTruthy();
    expect(container.querySelector('code')).toBeNull();
  });
});

describe('connecting an app over the web', () => {
  it('shows the address, and puts it in the command', async () => {
    goOnline();
    const {container, setAgentLocalTcp} = await open({remote: true});
    expect(container.querySelector('code')?.textContent).toBe('https://mine.example/api/mcp');
    await createRemote();
    expect([...container.querySelectorAll('code')].map((code) => code.textContent))
      .toContain(claudeCodeCommand('https://mine.example/api/mcp', TOKEN));
    expect(setAgentLocalTcp).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('Remote apps can’t use this address');
  });

  it('says what is missing when the library has no address, and still hands over the token', async () => {
    const {container} = await open({remote: true});
    expect(container.textContent).toContain('Remote apps need your library’s web address, and it’s off.');
    await createRemote();
    expect(container.textContent).not.toContain('claude mcp add');
    expect(container.textContent).toContain(TOKEN);
  });

  it.each([
    ['off', {enabled: false}, 'and it’s off'],
    ['offline', {enabled: true}, 'is offline right now'],
  ])('gives no address or command while the web address is %s', async (_state, now, notice) => {
    goOnline();
    Object.assign(forwarding, {...now, publishedHost: null});
    const {container} = await open({remote: true});
    expect(container.textContent).toContain(notice);
    await createRemote();
    expect(container.textContent).not.toContain('mine.example');
    expect(container.textContent).not.toContain('claude mcp add');
    expect(container.textContent).toContain(TOKEN);
  });

  it('says when it can’t tell who the address lets in', async () => {
    goOnline(null);
    forwarding.siteVisibilityUnread = true;
    const {container} = await open({remote: true});
    expect(container.textContent).toContain('OpenBook couldn’t check who can open this address.');
  });

  it.each<SiteVisibility>(['restricted', 'authenticated', 'members'])('says when the address turns apps away (%s)', async (visibility) => {
    goOnline(visibility);
    const {container} = await open({remote: true});
    expect(container.textContent).toContain('Remote apps can’t use this address while');
  });
});

describe('with another library open', () => {
  const library = 'https://other.example';

  it('gives only the token, says where it works, and leaves this computer’s endpoint alone', async () => {
    const {container, setAgentLocalTcp} = await open({library});
    fireEvent.change(screen.getByPlaceholderText('e.g. Claude Desktop'), {target: {value: 'My app'}});
    await click('Create token');
    expect([...container.querySelectorAll('code')].map((code) => code.textContent)).toEqual([TOKEN]);
    expect(container.textContent).not.toContain('one finished command');
    expect(container.textContent).toContain(`works only for the library you have open, at ${library}`);
    fireEvent.click(screen.getAllByRole('switch')[0]!);
    await settle();
    fireEvent.click(screen.getAllByRole('switch')[0]!);
    await settle();
    expect(setAgentLocalTcp).not.toHaveBeenCalled();
  });

  it('never offers this computer’s web address for it', async () => {
    goOnline();
    const {container} = await open({library, remote: true});
    fireEvent.change(screen.getByPlaceholderText('e.g. Claude Desktop'), {target: {value: 'My app'}});
    await createRemote();
    expect(container.textContent).not.toContain('mine.example');
    expect(container.textContent).not.toContain('claude mcp add');
    expect(container.textContent).toContain(TOKEN);
  });
});

describe('in the browser', () => {
  it('hands over the token without a command for an address it doesn’t have', async () => {
    const {container} = await open({desktop: false});
    fireEvent.change(screen.getByPlaceholderText('e.g. Claude Desktop'), {target: {value: 'My app'}});
    await click('Create token');
    expect(container.textContent).not.toContain('claude mcp add');
    expect(container.querySelector('code')?.textContent).toBe(TOKEN);
  });
});

describe('saving web pages', () => {
  const title = () => screen.queryByRole('heading', {name: 'Save web pages'});
  const app = (over: Partial<AgentTokenMeta> = {}) => token({id: 'web', name: 'Claude', scope: 'write', remote: true, preview: 'obat_web…', webPages: false, ...over});
  const switches = () => screen.queryAllByRole('switch', {name: /^Save web pages: /});
  const entry = (at: number, over: Partial<AgentWebEntry> = {}): AgentWebEntry => ({
    id: `e${at}`, at: '2026-01-01T00:00:00Z', kind: 'address', address: `https://example.org/${at}`, tokenId: 'web', tokenName: 'Claude', by: '', ...over});

  it('has a switch, off, for each app that connects over the web and can write', async () => {
    await open({remote: true, webPages: true, existing: [
      app(), app({id: 'b', preview: 'obat_b…', webPages: true}), app({id: 'c', scope: 'read'}), app({id: 'd', remote: false}), app({id: 'e', revoked: true}), app({id: 'f', expiresAt: '2020-01-01T00:00:00Z'})]});
    expect(switches().map((one) => one.getAttribute('aria-checked'))).toEqual(['false', 'true']);
    // A name that says what it switches. The two tokens are both called Claude, so what tells them apart is read too.
    expect(screen.getAllByRole('switch', {name: 'Save web pages: Claude'})).toEqual(switches());
    expect(screen.getByRole('switch', {description: 'obat_b…'})).toBe(switches()[1]);
  });

  it('says what a tricked app could do with it, and how much an app may ask for', async () => {
    const {container} = await open({remote: true, webPages: true});
    expect(container.textContent).toContain('an app that was tricked, for example by something it read, can use this to send text from your library to any website');
    expect(container.textContent).toContain('30 pages an hour and 100 a day');
    expect(container.textContent).toContain('There is no token with “Remote (over the web)” and “Read & write” yet.');
  });

  it('is turned on for one app, as the server confirms it', async () => {
    const {client} = await open({remote: true, webPages: true, existing: [app(), app({id: 'b', preview: 'obat_b…'})]});
    client.setAgentTokenWebPages.mockRejectedValueOnce(new Error('OpenBook request failed (409): not now'));
    fireEvent.click(switches()[0]!);
    await settle();
    expect(screen.getByRole('alert').textContent).toBe('not now');
    expect(switches()[0]!.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(switches()[0]!);
    await settle();
    expect(client.setAgentTokenWebPages).toHaveBeenLastCalledWith('web', true);
    expect(switches().map((one) => one.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(client.listAgentWebPages).toHaveBeenCalledTimes(2);
  });

  it('can only be turned off where the server doesn’t save web pages', async () => {
    const {client, container} = await open({remote: true, webPages: false, existing: [app(), app({id: 'b', webPages: true})]});
    expect(container.textContent).toContain('Saving web pages is turned off on this server. Switches that are on do nothing until it is turned on there.');
    expect(switches().map((one) => (one as HTMLButtonElement).disabled)).toEqual([true, false]);
    // Neither looks as if it worked.
    for (const one of switches()) expect(one.closest('label')!.className).toContain('opacity-60');
    fireEvent.click(switches()[1]!);
    await settle();
    expect(client.setAgentTokenWebPages).toHaveBeenCalledWith('b', false);
  });

  it('isn’t there with a server that doesn’t know it, or without apps over the web', async () => {
    const old = await open({remote: true, existing: [app()]});
    expect(title()).toBeNull();
    expect(old.client.listAgentWebPages).not.toHaveBeenCalled();
    cleanup();
    await open({webPages: true});
    expect(title()).toBeNull();
  });

  it('lists the addresses as plain text, also those of apps on this computer', async () => {
    const {container} = await open({webPages: true, asked: [
      entry(1, {kind: 'redirect', address: 'https://example.org/?d=a+long+text…', cut: true}), entry(2), entry(3, {kind: 'off', address: '', by: 'Ada'}), entry(4, {kind: 'on', address: '', by: 'Ada'})]});
    const lines = [...container.querySelectorAll('li')].map((line) => [...line.children].map((part) => part.textContent));
    expect(lines.map(([first]) => first)).toEqual(['https://example.org/?d=a+long+text…', 'https://example.org/2', 'Turned off for Claude', 'Turned on for Claude']);
    expect(lines.map(([, second]) => second!.split(' · ').slice(0, -1))).toEqual([['Redirected here', 'Claude', 'Shortened: the address was longer'], ['Claude'], ['Ada'], ['Ada']]);
    expect(container.querySelector('a[href*="example.org"]')).toBeNull();
    // Nothing to switch while remote access is off.
    expect(switches()).toEqual([]);
  });

  it('keeps the list when agents are turned off, and says so when it can’t be loaded', async () => {
    await open({enabled: false, remote: true, webPages: true, existing: [app()], asked: [entry(1)]});
    expect(title()).not.toBeNull();
    expect(screen.getByText('https://example.org/1')).toBeTruthy();
    expect(switches()).toEqual([]);
    cleanup();
    await open({enabled: false, webPages: true, asked: new Error('OpenBook request failed (500): no')});
    expect(screen.getByRole('alert').textContent).toBe('The list couldn’t be loaded: no');
  });

  it('writes dates the way the language of the app does, not that of the browser', async () => {
    localStorage.setItem('openbook.locale', 'de');
    try {
      const {container} = await open({webPages: true, asked: [entry(1, {at: new Date(2026, 11, 29, 20, 22, 7).toISOString()})]});
      expect(container.textContent).toContain('29.12.2026, 20:22');
      expect(container.textContent).not.toContain('20:22:07');
    } finally {
      localStorage.removeItem('openbook.locale');
    }
  });

  it('shows more when asked', async () => {
    const {container} = await open({webPages: true, asked: Array.from({length: 23}, (_, at) => entry(at))});
    const shown = () => [...container.querySelectorAll('li')].filter((line) => line.textContent!.includes('example.org')).length;
    expect(shown()).toBe(10);
    await click('Show more');
    expect(shown()).toBe(20);
    await click('Show more');
    expect(shown()).toBe(23);
    expect(screen.queryByRole('button', {name: 'Show more'})).toBeNull();
  });
});
