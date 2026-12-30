import type {EffectiveVisibility, PageAcl, VisitorShown} from '@book.dev/sdk';
import type {TKey} from '@/i18n';

type Say = (key: TKey, vars?: Record<string, string | number>) => string;

/** What the Share dialog calls somebody the page is shared with. */
export const personName = ({email, subject}: Pick<PageAcl, 'email' | 'subject'>): string => email ?? subject ?? '';

/** The line under the title: who can open the page now. It claims nothing that isn't known. */
export function whoCanOpen(t: Say, {value, usual, people, visitors, admins, you, owned}: {
  value: EffectiveVisibility;
  /** Whether that is only because it is usual for the library. */
  usual: boolean;
  /** How many people it is shared with by name, or null for somebody who isn't told. */
  people: number | null;
  /** What people who aren't signed in can open in this library. */
  visitors: VisitorShown['access'] | 'unread';
  /** Whether anybody but the owner manages the library, if that is known. */
  admins: boolean | null;
  /** Whether you are the owner. */
  you: boolean;
  /** Until the library has an owner, no page setting counts. */
  owned: boolean;
}): string {
  if (!owned) return t('sharePage.noOwner');
  if (value === 'public') {
    return t(visitors === 'unread' ? 'sharePage.isPublicUnread'
      : visitors === 'nothing' || visitors === 'nothingAtAddress' || visitors === 'accounts' ? 'sharePage.isPublicNotYet' : usual ? 'sharePage.isPublicUsual' : 'sharePage.isPublic');
  }
  if (value === 'authenticated') return t('sharePage.isAccounts');
  if (people === null) return t(value === 'members' ? 'sharePage.isMembersNamed' : 'sharePage.isNamed');
  if (value === 'members') return people === 0 ? t('sharePage.isMembers') : t(people === 1 ? 'sharePage.isMembersOne' : 'sharePage.isMembersMany', {n: people});
  if (people > 0) return t(people === 1 ? 'sharePage.isPeopleOne' : 'sharePage.isPeopleMany', {n: people});
  return t(you && admins === false ? 'sharePage.isNobody' : 'sharePage.isManagers');
}
