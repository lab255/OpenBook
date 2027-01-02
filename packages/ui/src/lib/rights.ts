import {useCallback, useMemo} from 'react';
import {useData} from '@/data';
import {isInstanceOwner} from '@/components/settings/adminGate';
import type {SettingsTab} from '@/lib/hud';
import {isDocumentPage} from '@/lib/homePage';
import {useLibraryClosed} from '@/lib/libraryClosed';
import {isOwnLibrary} from '@/lib/networkAudience';
import {useNetworkViewOnly} from '@/lib/networkView';
import {useReviewShown} from '@/lib/reviewAccess';
import {useInstanceAnswer, usePageAccess, useWriteAccess} from '@/lib/useCanWrite';
import {usePlatformCapabilities} from '@/providers/PlatformCapabilitiesProvider';

/**
 * What a control needs from whoever is here. Everything that offers a control asks here: menus,
 * the header, the sidebar, the command palette, the shortcuts and Settings.
 *
 * What somebody can never do in a library isn't offered. The server refuses it by itself; this
 * only keeps it off the screen.
 */
export type Need =
  /** Whoever sees it can do it. */
  | 'read'
  /** The library itself answers: not on the local network, and not when it refuses a sign-in. */
  | 'open'
  /** Changing this page, its settings and its place, and putting it in the trash. */
  | 'edit'
  /** Adding pages. */
  | 'change'
  /** What belongs to the whole library: emptying its trash, importing, settings and backups. */
  | 'manage'
  /** Using AI: for the owner and members, and for nobody on a computer that connects directly. */
  | 'ask'
  /** Being one of the library's people. */
  | 'member'
  /** Having something in the trash: whoever is signed in can have put a page there. */
  | 'person'
  /** Reading the page's comments and suggestions. */
  | 'review';

export interface LibraryRights {
  /** Whether the library has said who is here. Until then only what everybody can do is offered. */
  settled: boolean;
  open: boolean;
  change: boolean;
  /** Changing the library itself, which a computer that connects directly never does. */
  manage: boolean;
  /** Deleting a page for good, which a computer that connects directly never does either. */
  erase: boolean;
  /** Using AI, where the library has it. */
  ask: boolean;
  member: boolean;
  person: boolean;
  /** Whether this is the library's owner. Null until that is known, or when it can't be told. */
  owner: boolean | null;
}

export function useLibraryRights(): LibraryRights {
  const own = isOwnLibrary(useData(), !!usePlatformCapabilities().serverControls);
  const access = useWriteAccess();
  const {info} = useInstanceAnswer(false);
  const viewOnly = useNetworkViewOnly();
  const {refusal} = useLibraryClosed();
  const open = !viewOnly && refusal === null;
  const change = open && access === 'yes';
  const erase = open && !info?.device;
  // A library without an owner has no members yet. Until it has said who is here, this is as
  // for what else belongs to the library.
  const ask = erase && (own || (!info ? change : !(info.claimed ?? info.ownerSubject != null) || !!info.localOwner || info.youRole !== null));
  const manage = change && erase;
  const member = open && (change || info?.youRole === 'viewer' || !!info?.device?.member);
  const person = open && (change || info?.you?.verifiedVia === 'jws' || !!info?.device);
  const owner = own ? true : info && isInstanceOwner(info);
  const settled = !open || access !== 'waiting';
  return useMemo(() => ({settled, open, change, manage, erase, ask, member, person, owner}), [settled, open, change, manage, erase, ask, member, person, owner]);
}

export interface Rights {
  /** Whether everything about this page and the library is known. */
  settled: boolean;
  can: (need: Need) => boolean;
}

/** What whoever is here may do with this page and around it. */
export function useRights(pageId: string | null | undefined): Rights {
  const library = useLibraryRights();
  const id = pageId && isDocumentPage(pageId) ? pageId : null;
  const {access} = usePageAccess(id);
  const edit = library.open && id !== null && access === 'yes';
  const shown = useReviewShown(id);
  const review = library.open && (shown ?? (edit || library.member));
  const settled = library.settled && (id === null || !library.open || access !== 'waiting');
  const can = useCallback((need: Need) => need === 'read' || (need === 'edit' ? edit : need === 'review' ? review : library[need]), [library, edit, review]);
  return useMemo(() => ({settled, can}), [settled, can]);
}

/** What each settings screen is about. */
const TABS: Record<SettingsTab, 'anybody' | 'person' | 'AI' | 'library' | 'computer' | 'updates'> = {
  general: 'anybody', appearance: 'anybody', customisation: 'anybody', libraries: 'anybody', diagnostics: 'anybody',
  // Nobody signs in to a library on the local network.
  profile: 'person', signin: 'person',
  // Whoever can't change the library sets only which AI features show on this device.
  ai: 'AI',
  // Extensions run only for those who can change the library.
  extensions: 'library', admin: 'library', agents: 'library',
  // In the desktop app this is also about the computer's own web address and network.
  access: 'computer',
  // Only an app that updates itself.
  updates: 'updates',
};

/** Whether a settings screen can do anything for whoever is here. */
export function useSettingsTabWorks(): (tab: SettingsTab) => boolean {
  const {manage, person, ask} = useLibraryRights();
  const viewOnly = useNetworkViewOnly();
  const {serverControls, updates} = usePlatformCapabilities();
  const inApp = !!serverControls;
  const canUpdate = !!updates;
  return useCallback((tab) => {
    const about = TABS[tab];
    if (about === 'updates') return canUpdate;
    return about === 'anybody' || (about === 'library' ? manage : about === 'AI' ? ask : about === 'person' ? inApp || !viewOnly : inApp || manage);
  }, [manage, person, ask, viewOnly, inApp, canUpdate]);
}

