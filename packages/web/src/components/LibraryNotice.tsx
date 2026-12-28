import {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Button, useTranslation} from '@book.dev/ui';
import type {LibraryProblem} from '@book.dev/server/browser';
import {LIBRARY_COPY} from './libraryCopy';

// The web app has only the utility classes that `@book.dev/ui` itself uses, so
// anything else here is an inline style.

interface NoticeProps {
  problem: LibraryProblem | null;
  /** Pages are already showing. */
  mounted: boolean;
}

/**
 * Fills the window while there is no library to show. Over open pages it is a
 * card in the toast stack, unless the library is lost: then nothing typed would
 * be saved, so it covers them.
 */
export default function LibraryNotice({problem, mounted}: NoticeProps) {
  if (mounted && problem !== 'failed') return <Card problem={problem} />;
  if (!problem) return null;
  const notice = <FullNotice problem={problem} mounted={mounted} />;
  return mounted ? <Cover>{notice}</Cover> : notice;
}

function FullNotice({problem, mounted}: NoticeProps & {problem: LibraryProblem}) {
  const copy = LIBRARY_COPY[useTranslation().locale];
  const {title, body, mounted: whileOpen} = copy.problems[problem];
  return (
    <div role="alert" data-library-notice className="flex h-screen flex-col items-center justify-center px-6 text-center text-foreground">
      <p className="text-sm font-medium">{title}</p>
      <p className="mt-1 max-w-sm text-sm text-muted-foreground" style={{textWrap: 'balance'}}>{(mounted && whileOpen) || body}</p>
      {problem === 'failed' && <Button className="mt-4" onClick={() => window.location.reload()}>{copy.reload}</Button>}
    </div>
  );
}

/** A modal dialog, so neither focus nor typing reaches the pages underneath. */
function Cover({children}: {children: React.ReactNode}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog
      ref={dialog}
      className="bg-background"
      style={{width: '100vw', height: '100dvh', maxWidth: 'none', maxHeight: 'none', padding: 0, border: 0}}
      onCancel={(event) => event.preventDefault()}
    >
      {children}
    </dialog>
  );
}

/** The toast's exit on the moderate tier. */
const LEAVE_MS = 120;

function Card({problem}: {problem: LibraryProblem | null}) {
  const {locale} = useTranslation();
  const [shown, setShown] = useState(problem);
  if (problem && problem !== shown) setShown(problem);
  useEffect(() => {
    if (problem) return;
    const timer = setTimeout(() => setShown(null), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [problem]);
  if (!shown) return null;
  const {title, body, mounted} = LIBRARY_COPY[locale].problems[shown];
  // Stacked with the toasts, above them, instead of underneath. Their container
  // is a live region that announces this too.
  return createPortal(
    <div
      data-library-notice
      className={`pointer-events-auto rounded-lg border border-border bg-popover p-4 text-sm text-popover-foreground shadow-overlay ${problem
        ? 'animate-in fade-in-0 slide-in-from-bottom-1 duration-(--motion-base) ease-out-soft'
        : 'animate-out fade-out-0 fill-mode-forwards ease-in-out-soft'}`}
      style={{
        order: -1,
        width: 'min(20rem, 100vw - 2rem)',
        marginBottom: 'env(safe-area-inset-bottom)',
        animationDuration: problem ? undefined : `${LEAVE_MS}ms`,
      }}
    >
      <p className="font-medium">{title}</p>
      <p className="mt-1 text-muted-foreground">{mounted ?? body}</p>
    </div>,
    document.querySelector('[data-toast-host]') ?? document.body,
  );
}
