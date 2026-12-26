/** OpenBook's segmented control, radio cards and checkbox. Able draws them, and loads
 *  the first time one is needed: most sessions never open a screen that has one. Until
 *  it arrives, or if it can't be fetched, a native control does the same job. */
import {useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ComponentType, type ReactNode, type RefObject} from 'react';
import {cn} from '@/lib/utils';
import {SEGMENT, SEGMENT_OFF, SEGMENT_ON, SEGMENT_TRACK} from '@/components/settings/settings-app-classes';

export interface SegmentedProps<T extends string | number> {
  /** Names the group for screen readers. Repeat the visible label. */
  label: string;
  options: Array<{value: T; label: string; icon?: ComponentType<{className?: string}>}>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
  /** Stay with the native control, for a place that can open before Able has loaded. */
  native?: boolean;
}

export interface RadioCardsProps<T extends string> {
  label: string;
  options: Array<{value: T; label: string; hint?: string}>;
  value: T;
  onChange: (value: T) => void;
  /** A save is running. The cards stay enabled, so the keyboard keeps its place. */
  busy?: boolean;
}

export interface CheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  description?: ReactNode;
  /** The checkbox is a whole list row, with a row's padding and hover. */
  row?: boolean;
}

type AbleControls = typeof import('./able/controls');

let controls: AbleControls | undefined;
let pending: Promise<void> | undefined;
const listeners = new Set<() => void>();

/** Follows the pointer from now on. The result waits for a press to end, click included:
 *  swapping a control in the middle of one would lose the click. */
function watchPointer(): () => Promise<void> {
  let held = false;
  let onRelease = () => {};
  const watching = new AbortController();
  const options = {capture: true, signal: watching.signal};
  let timer: ReturnType<typeof setTimeout>;
  const release = () => { timer = setTimeout(() => { held = false; onRelease(); }, 50); };
  window.addEventListener('pointerdown', () => { clearTimeout(timer); held = true; }, options);
  window.addEventListener('pointerup', release, options);
  window.addEventListener('pointercancel', release, options);
  return async () => {
    if (held) await new Promise<void>((resolve) => { onRelease = resolve; });
    watching.abort();
  };
}

/** Fetch the controls ahead of the screen that shows them. */
export function loadChoiceControls(): Promise<void> {
  if (pending) return pending;
  const released = watchPointer();
  pending = import('./able/controls').then(
    async (loaded) => {
      await released();
      controls = loaded;
      listeners.forEach((notify) => notify());
    },
    // Offline, or a new version was deployed. Try again the next time one mounts.
    () => { pending = undefined; void released(); },
  );
  return pending;
}

const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};

function useControls(native = false): AbleControls | undefined {
  useEffect(() => { if (!native) void loadChoiceControls(); }, [native]);
  const loaded = useSyncExternalStore(subscribe, () => controls, () => undefined);
  return native ? undefined : loaded;
}

/** Holds a control in place while the native one is swapped out, keeping focus in it. */
function Swap({ready, native, able}: {ready: boolean; native: ReactNode; able: () => ReactNode}) {
  const root = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  useLayoutEffect(() => {
    if (!ready || !focused.current) return;
    focused.current = false;
    const inputs = [...root.current!.querySelectorAll('input')];
    (inputs.find((input) => input.checked) ?? inputs[0])?.focus();
  }, [ready]);
  return <div ref={root}>{ready ? able() : <Native root={root} focused={focused}>{native}</Native>}</div>;
}

function Native({root, focused, children}: {root: RefObject<HTMLDivElement | null>; focused: RefObject<boolean>; children: ReactNode}) {
  // Runs before the old control leaves the document, while it still has focus.
  useLayoutEffect(() => () => {
    focused.current = root.current?.contains(document.activeElement) ?? false;
  }, [root, focused]);
  return children;
}

/** A short row of options where one is always chosen. */
export function Segmented<T extends string | number>(props: SegmentedProps<T>) {
  const able = useControls(props.native);
  const {label, options, value, onChange, className} = props;
  return (
    <Swap
      ready={!!able}
      able={() => able && <able.AbleSegmented {...props} />}
      native={(
        <div role="group" aria-label={label} className={cn(SEGMENT_TRACK, className)}>
          {options.map(({value: v, label: text, icon: Icon}) => (
            <button
              key={String(v)}
              type="button"
              onClick={() => onChange(v)}
              aria-pressed={v === value}
              title={text}
              className={cn(SEGMENT, v === value ? SEGMENT_ON : SEGMENT_OFF)}
            >
              {Icon && <Icon className="h-4 w-4 shrink-0" />}
              <span className="truncate">{text}</span>
            </button>
          ))}
        </div>
      )}
    />
  );
}

/** One choice from a few options that each need a line of explanation. */
export function RadioCards<T extends string>(props: RadioCardsProps<T>) {
  const able = useControls();
  const {label, options, value, onChange, busy} = props;
  return (
    <Swap
      ready={!!able}
      able={() => able && <able.AbleRadioCards {...props} />}
      native={(
        <div className="flex flex-col gap-1.5" role="radiogroup" aria-label={label} aria-busy={busy}>
          {options.map((o) => (
            <label
              key={o.value}
              className={cn(
                'flex cursor-pointer items-center justify-between gap-6 rounded-md border px-3.5 py-3',
                value === o.value ? 'border-ring bg-accent/40' : 'border-border hover:bg-hover',
              )}
            >
              <span className="flex min-w-0 flex-col">
                <span className="text-sm font-medium">{o.label}</span>
                <span className="text-xs text-muted-foreground">{o.hint}</span>
              </span>
              <input
                type="radio"
                name={label}
                className="h-4 w-4 accent-primary"
                checked={value === o.value}
                onChange={() => onChange(o.value)}
              />
            </label>
          ))}
        </div>
      )}
    />
  );
}

/** On or off, confirmed later by the button beside it. For a setting that applies at
 *  once, use Switch. Database rows and to-dos keep their own native boxes. */
export function Checkbox(props: CheckboxProps) {
  const able = useControls();
  const {checked, onChange, children, description, row} = props;
  return (
    <Swap
      ready={!!able}
      able={() => able && <able.AbleCheckbox {...props} />}
      native={(
        <label className={cn('flex cursor-pointer items-start gap-2 py-1 text-sm', row && 'px-3 hover:bg-hover')}>
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-primary"
            checked={checked}
            onChange={(e) => onChange(e.target.checked)}
          />
          <span className="min-w-0 flex-1">
            {children}
            {description && <span className="block text-xs text-muted-foreground">{description}</span>}
          </span>
        </label>
      )}
    />
  );
}
