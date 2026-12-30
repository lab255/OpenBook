import {createContext, forwardRef, useContext, useLayoutEffect, useRef, type ComponentType, type ForwardedRef, type ForwardRefRenderFunction, type PointerEventHandler, type PropsWithoutRef} from 'react';
import {withCursorReturn} from './cursor-return';

type Handler = (event: Event) => void;
type Action = () => void;
const Pending = /* @__PURE__ */ createContext<{current: Action | null} | null>(null);
/** The last press on the menu's own button. */
const Pressed = /* @__PURE__ */ createContext<{current: Event | null} | null>(null);

// A reopen can interrupt the exit animation without unmounting the focus
// scope. Cancel the old selection even if the new menu just closes on Escape.
export function withMenuRoot<P extends {open?: boolean; onOpenChange?: (open: boolean) => void}>(Root: ComponentType<P>) {
  return function MenuRoot(props: P) {
    const pending = useRef<Action | null>(null);
    const pressed = useRef<Event | null>(null);
    // Controlled dropdowns can reopen directly through their open prop.
    useLayoutEffect(() => {
      if (props.open) pending.current = null;
    }, [props.open]);
    const change = (open: boolean) => {
      if (open) pending.current = null;
      props.onOpenChange?.(open);
    };
    return (
      <Pending.Provider value={pending}>
        <Pressed.Provider value={pressed}>
          <Root {...props} onOpenChange={change} />
        </Pressed.Provider>
      </Pending.Provider>
    );
  };
}

// A menu that fades out still hears presses outside it. One on its own button opens it
// again, and must not close it as well: the press would be lost.
export function withMenuTrigger<P extends {onPointerDown?: PointerEventHandler<HTMLButtonElement>}>(Trigger: ComponentType<P>) {
  return function MenuTrigger(props: P) {
    const pressed = useContext(Pressed);
    const press: PointerEventHandler<HTMLButtonElement> = (event) => {
      if (pressed) pressed.current = event.nativeEvent;
      props.onPointerDown?.(event);
    };
    return <Trigger {...props} onPointerDown={press} />;
  };
}

type Outside = (event: CustomEvent<{originalEvent: PointerEvent}>) => void;
function withOwnPress<T, P extends {onPointerDownOutside?: Outside}>(render: ForwardRefRenderFunction<T, PropsWithoutRef<P>>) {
  return function MenuContent(props: PropsWithoutRef<P>, ref: ForwardedRef<T>) {
    const pressed = useContext(Pressed);
    const outside: Outside = (event) => {
      if (event.detail.originalEvent === pressed?.current) event.preventDefault();
      props.onPointerDownOutside?.(event);
    };
    return render({...props, onPointerDownOutside: outside}, ref);
  };
}

// Radix fires close autofocus after the exit animation, even with reduced motion.
export function withMenuFocus<T, P extends {onCloseAutoFocus?: Handler; onPointerDownOutside?: Outside}>(
  render: ForwardRefRenderFunction<T, PropsWithoutRef<P>>,
) {
  if (!__OB_SAFE_EXPORT_VIEWER__) render = withOwnPress<T, P>(render);
  let Content = forwardRef<T, P>(function MenuFocus(props, ref) {
    const pending = useContext(Pending);
    const close = (event: Event) => {
      if (!pending?.current) return props.onCloseAutoFocus?.(event);
      const action = pending.current;
      pending.current = null;
      event.preventDefault();
      action();
    };
    return render({...props, onCloseAutoFocus: close}, ref);
  });
  if (!__OB_SAFE_EXPORT_VIEWER__) Content = withCursorReturn(Content as never) as never;
  return Content;
}

export interface MenuSelection {
  onSelect?: Handler;
  onSelectAfterClose?: Action;
}

export function withMenuSelect<T, P extends MenuSelection>(
  render: ForwardRefRenderFunction<T, PropsWithoutRef<P>>,
) {
  return forwardRef<T, P>(function MenuSelect(props, ref) {
    const pending = useContext(Pending);
    const {onSelectAfterClose, ...rest} = props;
    const select = (event: Event) => {
      if (pending) pending.current = null;
      props.onSelect?.(event);
      if (event.defaultPrevented || !onSelectAfterClose) return;
      if (pending) pending.current = onSelectAfterClose;
      else onSelectAfterClose();
    };
    return render({...rest, onSelect: select} as PropsWithoutRef<P>, ref);
  });
}
