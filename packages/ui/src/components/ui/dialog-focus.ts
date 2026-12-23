// Controlled dialogs mounted at the app root have no Radix DialogTrigger.
// Keep the actual launcher per dialog, outside persisted HUD state.
function dialogFocus() {
  let opener: HTMLElement | null = null;
  return {
    remember(element: HTMLElement | null) {
      opener = element;
    },
    restore(event: Event) {
      const target = opener;
      opener = null;
      if (!target?.isConnected) return;
      event.preventDefault();
      target.focus({preventScroll: true});
    },
  };
}

export const templatesFocus = dialogFocus();
export const settingsFocus = dialogFocus();

export const touchPointer = () => typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

// Keep keyboard navigation inside the surface without raising a soft keyboard.
export function focusPanelOnTouch(event: Event) {
  if (!touchPointer() || !(event.target instanceof HTMLElement)) return;
  event.preventDefault();
  event.target.focus({preventScroll: true});
}
