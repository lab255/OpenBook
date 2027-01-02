import {useLayoutEffect, useRef, type KeyboardEvent, type ReactNode} from 'react';
import {cn} from '@/lib/utils';

export interface Choice<T extends string> {
  value: T;
  label: string;
  hint?: ReactNode;
  /** A word beside the label, such as what is usual. */
  mark?: string;
  disabled?: boolean;
  /** What else can be set for it, inside it and below its line. */
  more?: ReactNode;
}

/** What else a choice has to set. If it goes away while it has the keyboard, the choice gets it. */
function More({children}: {children: ReactNode}) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const own = box.current;
    const choice = own?.previousElementSibling;
    return () => {
      // A switch that was turned off in the meantime has let go of it.
      const here = document.activeElement === document.body || own?.contains(document.activeElement);
      if (here && choice instanceof HTMLElement) choice.focus({preventScroll: true});
    };
  }, []);
  return <div ref={box} className="pb-2 pl-8.5 pr-2">{children}</div>;
}

/**
 * A few choices of which one holds. Each of them takes effect at once and can let people in,
 * so the arrow keys only move, and Space or Enter chooses.
 */
export function ChoiceList<T extends string>({label, choices, value, busy, onChoose}: {
  label: string;
  choices: Array<Choice<T>>;
  value: T | null;
  busy: boolean;
  onChoose: (value: T) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent) => {
    const step = {ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1}[event.key];
    if (!step || (event.target as HTMLElement).getAttribute('role') !== 'radio') return;
    event.preventDefault();
    const all = [...list.current!.querySelectorAll<HTMLElement>('[role=radio]:not([aria-disabled=true])')];
    const at = all.indexOf(document.activeElement as HTMLElement);
    all[(at + step + all.length) % all.length]?.focus();
  };
  const tabStop = choices.some((one) => one.value === value) ? value : choices[0]?.value;
  return (
    <div className="flex flex-col gap-1.5">
      <span aria-hidden className="text-sm font-medium">{label}</span>
      <div ref={list} role="radiogroup" aria-label={label} aria-busy={busy} onKeyDown={move} className="ob-ring-inside -mx-2 flex flex-col gap-0.5">
        {choices.map(({value: one, label: name, hint, mark, disabled, more}) => {
          const on = one === value;
          const fill = on ? 'bg-primary/10 forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]' : !disabled && 'hover:bg-muted';
          return (
            // The same element with and without `more`, so that the keyboard stays on it.
            <div key={one} className={cn('rounded-md transition-colors', fill)}>
              <button
                type="button"
                role="radio"
                data-value={one}
                aria-checked={on}
                aria-disabled={disabled || undefined}
                tabIndex={one === tabStop ? 0 : -1}
                onClick={() => {if (!disabled && !busy) onChoose(one);}}
                className="flex min-h-control-lg w-full cursor-pointer items-start gap-2.5 rounded-md px-2 py-2 text-left text-sm leading-5 outline-hidden focus-visible:shadow-[var(--ring-control)] aria-disabled:cursor-default aria-disabled:opacity-50"
              >
                <span aria-hidden className={cn('mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border', on ? 'border-primary bg-primary' : 'border-muted-foreground')}>
                  {on && <span className="h-1.5 w-1.5 rounded-full bg-primary-foreground" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2">
                    <span className="min-w-0 break-words">{name}</span>
                    {mark && <span className="min-w-0 break-words rounded-full border border-border px-2 text-xs text-muted-foreground">{mark}</span>}
                  </span>
                  {hint && <span className="block break-words text-xs text-muted-foreground">{hint}</span>}
                </span>
              </button>
              {more && <More>{more}</More>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
