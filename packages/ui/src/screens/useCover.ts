import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {useData} from '@/data';
import {isSignedOut} from '@/components/settings/adminGate';
import {present, useLastPerson} from '@/lib/person';

/** How long to wait before asking a library again that didn't answer. */
const AGAIN_MS = 4_000;

/** Whether a page has to stay covered: it has, or had, unsaved text of `heldFor`, and the
 *  library hasn't said yet that who is here now can open it. Once nothing is held any more
 *  and it says that they can't, `onClosed` closes the page. */
export function useCover(pageId: string | undefined, heldFor: string | undefined, onClosed: () => void): boolean {
  const client = useData();
  const person = useLastPerson();
  const [author, setAuthor] = useState<string | undefined>(undefined);
  /** For whom the library opened the page last. */
  const [opened, setOpened] = useState<{by: string | null} | undefined>(undefined);
  const from = heldFor ?? author;
  const covered = from !== undefined && from !== person && !(opened && opened.by === person);
  const held = heldFor !== undefined;

  useLayoutEffect(() => {
    if (heldFor !== undefined) setAuthor(heldFor);
    else if (!covered) setAuthor(undefined);
  }, [heldFor, covered]);
  useLayoutEffect(() => () => setOpened(undefined), [person]);

  const close = useRef(onClosed);
  close.current = onClosed;
  useEffect(() => {
    // While nobody is signed in, held text stays covered on every page.
    if (!covered || !pageId || (held && person === null)) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      const page = await client.getPage(pageId).catch((error: unknown) => isSignedOut(error) && person === null ? null : undefined);
      if (!live) return;
      if (page && present() === person) setOpened({by: person});
      else if (page === null && present() === person) { if (!held) close.current(); }
      else timer = setTimeout(() => void ask(), AGAIN_MS);
    };
    void ask();
    return () => { live = false; clearTimeout(timer); };
  }, [client, covered, held, pageId, person]);

  return covered;
}
