import {createContext, forwardRef, useContext, useLayoutEffect, useRef, type ComponentType, type ForwardRefRenderFunction, type PropsWithoutRef} from 'react';

type Handler = (event: Event) => void;
type Action = () => void;
const Pending = /* @__PURE__ */ createContext<{current: Action | null} | null>(null);

// A reopen can interrupt the exit animation without unmounting the focus
// scope. Cancel the old selection even if the new menu just closes on Escape.
export function withMenuRoot<P extends {open?: boolean; onOpenChange?: (open: boolean) => void}>(Root: ComponentType<P>) {
  return function MenuRoot(props: P) {
    const pending = useRef<Action | null>(null);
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
        <Root {...props} onOpenChange={change} />
      </Pending.Provider>
    );
  };
}

// Radix fires close autofocus after the exit animation, even with reduced motion.
export function withMenuFocus<T, P extends {onCloseAutoFocus?: Handler}>(
  render: ForwardRefRenderFunction<T, PropsWithoutRef<P>>,
) {
  return forwardRef<T, P>(function MenuFocus(props, ref) {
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
