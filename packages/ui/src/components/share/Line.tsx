import type {ReactNode} from 'react';
import {initialsOf} from '@/components/ProfileAvatar';

/** Somebody, or something, that a page is shared with. */
export function Line({mark, name, note, children}: {
  /** An icon or a number. Without it, the initials of the name. */
  mark?: ReactNode;
  name: string;
  note?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="flex min-h-control-lg flex-wrap items-center gap-x-3 gap-y-1 py-1">
      <span aria-hidden className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground">{mark ?? initialsOf(name)}</span>
      <span className="min-w-0 flex-1 basis-28">
        <span className="block truncate text-sm" title={name}>{name}</span>
        {note && <span className="block break-words text-xs text-muted-foreground">{note}</span>}
      </span>
      {children && <span className="ml-auto shrink-0 text-xs text-muted-foreground">{children}</span>}
    </li>
  );
}
