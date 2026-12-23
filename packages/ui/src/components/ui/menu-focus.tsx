import {createContext, forwardRef, useContext, useRef, type ForwardRefRenderFunction, type PropsWithoutRef} from 'react';

type Handler = (event: Event) => void;
type Action = () => void;
const Pending = /* @__PURE__ */ createContext<{current: Action | null} | null>(null);

// One slot per root content, shared through submenu portals. Radix fires
// close autofocus after the exit animation, even with reduced motion.
export function withMenuFocus<T, P extends {onCloseAutoFocus?: Handler}>(
  render: ForwardRefRenderFunction<T, PropsWithoutRef<P>>,
) {
  return forwardRef<T, P>(function MenuFocus(props, ref) {
    const pending = useRef<Action | null>(null);
    const close = (event: Event) => {
      const action = pending.current;
      if (!action) return props.onCloseAutoFocus?.(event);
      pending.current = null;
      event.preventDefault();
      action();
    };
    return (
      <Pending.Provider value={pending}>
        {render({...props, onCloseAutoFocus: close}, ref)}
      </Pending.Provider>
    );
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
    if (!onSelectAfterClose) return render(props, ref);
    const select = (event: Event) => {
      props.onSelect?.(event);
      if (event.defaultPrevented) return;
      if (pending) pending.current = onSelectAfterClose;
      else onSelectAfterClose();
    };
    return render({...rest, onSelect: select} as PropsWithoutRef<P>, ref);
  });
}
