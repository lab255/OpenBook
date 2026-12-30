import {describe, it, expect, afterEach, vi} from 'vitest';
import {render, screen, cleanup, fireEvent} from '@testing-library/react';
import type {DataClient} from '@book.dev/sdk';
import {guestPrincipal} from '@book.dev/sdk';
import ShareDialog from '../ShareDialog';
import AccessSettings from '../settings/AccessSettings';
import {DataProvider} from '@/data/DataProvider';
import {ConfirmProvider, I18nProvider, PlatformCapabilitiesProvider, type PlatformCapabilities} from '@/providers';

vi.mock('@/providers', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/providers')>(), useNavigation: () => ({selectPage: () => undefined}),
}));

// P0-4 (sharing audit 2026-07-03): the standalone web app's workspace is an
// in-browser PGlite store — nothing outside the browser can reach it, yet the
// sharing surfaces used to render as if fully wired. The host now declares
// `browserLocalLibrary` on the platform library and every surface annotates
// itself honestly (kept functional, not hidden-and-broken). These tests pin
// both sides: the disclosures under the flag, and the unchanged default.

const instanceInfo = {
  guestAccess: 'write' as const,
  ownerSubject: null,
  trustedIssuers: [],
  audience: null,
  requireAudience: false,
  you: guestPrincipal('Riley'),
  youRole: null,
};

const client: Partial<DataClient> = {
  getInstanceInfo: async () => instanceInfo,
  getPage: async () => null,
  getPageVisibility: async () => null,
  listPageAcl: async () => [],
  getPageSharing: async () => { throw new Error('404'); },
  listMembers: async () => [],
  getAccessSummary: async () => { throw new Error('not here'); },
};

const wrap = (ui: React.ReactElement, platform: PlatformCapabilities = {}, data = client) =>
  render(
    <I18nProvider>
      <PlatformCapabilitiesProvider value={platform}>
        <ConfirmProvider>
          <DataProvider client={data as DataClient}>{ui}</DataProvider>
        </ConfirmProvider>
      </PlatformCapabilitiesProvider>
    </I18nProvider>,
  );

afterEach(() => cleanup());

describe('ShareDialog on a browser-local workspace', () => {
  it('discloses that no one else can reach the workspace and where the link really goes', async () => {
    wrap(<ShareDialog pageId="p1" />, {browserLocalLibrary: true});
    fireEvent.click(screen.getByRole('button', {name: 'Share'}));

    expect(await screen.findByText(/Only this browser can reach this library/)).toBeTruthy();
    // The copy-link hint tells the truth: a recipient opens THEIR workspace.
    expect(await screen.findByText(/opens their own library, not this page/)).toBeTruthy();
    // The unclaimed-instance disclosure presupposes reachability — superseded.
    expect(screen.queryByText(/These choices start to count once this library has an owner/)).toBeNull();
    expect(screen.getByText('Only you can open it.')).toBeTruthy();
    // Still functional, not hidden: the scope picker and invite field render.
    expect(screen.getByRole('radiogroup', {name: 'Who can open this page?'})).toBeTruthy();
    expect(screen.getByLabelText('Add people')).toBeTruthy();
  });

  it('keeps the reachable-instance disclosures without the flag', async () => {
    wrap(<ShareDialog pageId="p1" />);
    fireEvent.click(screen.getByRole('button', {name: 'Share'}));

    expect(await screen.findByText(/These choices start to count once this library has an owner/)).toBeTruthy();
    expect(screen.queryByText(/Only this browser can reach this library/)).toBeNull();
  });
});

describe('Settings → Access for a library in the browser', () => {
  const access: Partial<DataClient> = {
    ...client,
    getAccessSummary: async () => ({
      ownerSubject: null, guestAccess: 'write', defaultVisibility: 'members', trustedIssuers: [], emailAuthority: null, membersFollowLibrary: false,
      members: [], pageGrants: [], openPages: [], closedPages: 0, forms: [], agents: {enabled: false, remote: false, edits: 'suggest', directPages: [], tokens: []},
    }),
  };

  it('says that nobody else can open it, and offers nothing that would open it', async () => {
    wrap(<AccessSettings />, {browserLocalLibrary: true}, access);
    expect(await screen.findByText('Only in this browser')).toBeTruthy();
    expect(screen.queryByText('People who aren’t signed in can open')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('says that people added to it can’t open it yet', async () => {
    wrap(<AccessSettings />, {browserLocalLibrary: true}, access);
    fireEvent.click(await screen.findByRole('button', {name: 'Add a member'}));
    expect(screen.getByText(/people you add here can’t open it yet/)).toBeTruthy();
    expect(screen.getByRole('textbox', {name: 'Add a member'})).toBeTruthy();
  });

  it('doesn’t say so for a library that others reach', async () => {
    wrap(<AccessSettings />, {}, access);
    fireEvent.click(await screen.findByRole('button', {name: 'Add a member'}));
    expect(screen.queryByText(/people you add here can’t open it yet/)).toBeNull();
    expect(screen.getByText('People who aren’t signed in can open', {selector: '[aria-hidden]'})).toBeTruthy();
  });
});
