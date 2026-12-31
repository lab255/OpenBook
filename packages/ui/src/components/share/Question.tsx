import {useId, useLayoutEffect, useRef, useState} from 'react';
import {Button} from '@/components/ui/button';
import {useTranslation} from '@/providers';

/** What a choice would do, before it is made. The safe answer has the keyboard first, and
 *  afterwards the keyboard is back where it was. */
export function Question({title, lines, action, busy, onCancel, onGo}: {title?: string; lines: string[]; action: string; busy: boolean; onCancel: () => void; onGo: () => void}) {
  const {t} = useTranslation();
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [from] = useState(() => document.activeElement);
  useLayoutEffect(() => {
    const own = box.current;
    return () => {
      // A button that was turned off in the meantime has let go of the keyboard.
      const here = document.activeElement === document.body || own?.contains(document.activeElement);
      if (!here || !(from instanceof HTMLElement)) return;
      from.focus();
      // What asked can still be turned off right now, and is back a moment later.
      if (document.activeElement !== from) queueMicrotask(() => {if (document.activeElement?.contains(from)) from.focus();});
    };
  }, [from]);
  return (
    <div ref={box} role="group" aria-labelledby={id} className="flex flex-col gap-2.5 rounded-md bg-muted px-3 py-2.5 text-sm">
      <div id={id} className="flex flex-col gap-1.5 break-words">
        {title && <p className="font-medium">{title}</p>}
        {lines.map((line) => <p key={line}>{line}</p>)}
      </div>
      <span className="flex flex-wrap justify-end gap-2">
        <Button autoFocus variant="outline" size="sm" onClick={onCancel}>{t('common.cancel')}</Button>
        <Button size="sm" disabled={busy} onClick={onGo}>{action}</Button>
      </span>
    </div>
  );
}
