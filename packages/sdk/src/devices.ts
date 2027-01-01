/**
 * Other computers that the owner of a library let connect to it directly.
 *
 * A device is a kind of visitor of its own: it isn't signed in, and holds no more than the page
 * rights of whoever the owner said uses it. Managing the library stays on the computer that
 * keeps it, also for the owner's own devices.
 */

/**
 * Who uses a device, as the owner chose:
 * - `me`: the owner. It can open and change every page.
 * - `person`: somebody who has access already. It can open what they can open.
 * - `new`: somebody who had none. It sees public pages, and what is shared with it later.
 */
export type DeviceUse = 'me' | 'person' | 'new';
export const DEVICE_USES: readonly DeviceUse[] = ['me', 'person', 'new'];

/** Why a device gets no answer. A refusal never says more about the library than this. */
export type DeviceRefusal =
  /** Not a computer that was allowed here. */
  | 'device-unknown'
  /** It was, until the owner removed it. */
  | 'device-removed'
  /** Whoever uses it has no access of their own any more. */
  | 'device-person-gone'
  /** The library got another owner. */
  | 'device-owner-changed'
  /** The owner signed out on the computer that keeps the library. */
  | 'device-owner-signed-out'
  | 'device-no-owner'
  /** Something that is only done on the computer that keeps the library. */
  | 'device-not-here';

/** What the door of the desktop app puts on a request from another computer. Counts only where
 *  that app is the one asking; taken off everything that comes in any other way. */
export const DEVICE_MARK_HEADER = 'X-OpenBook-Device';
/** The same for the few things the door itself asks the library. */
export const DOOR_CALL_HEADER = 'X-OpenBook-Door';

/** One in Settings → Access → Computers. */
export interface LibraryDevice {
  id: string;
  /** What the other computer calls itself. Show it as plain text, and decide nothing by it. */
  name: string;
  use: DeviceUse;
  /** The account its rights come from, if that is known. For `new` it stands for the device itself. */
  subject: string;
  email: string | null;
  /** What the owner called somebody new. Empty for anybody else. */
  personName: string;
  addedAt: string;
  lastSeenAt: string | null;
  /** It was here within the last minutes. */
  active: boolean;
  /** Why it can't open the library at the moment, or null if it can. */
  refused: Exclude<DeviceRefusal, 'device-unknown' | 'device-not-here'> | null;
}

/** The computers let in by the app that answers. `door` is false where no app lets any in. */
export type LibraryDevices = {door: false} | {door: true; devices: LibraryDevice[]};
