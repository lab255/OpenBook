import {dismissToast, isToastOpen, showToast} from '@/components/ui/toast';

const FOR_MS = 4_000;

/** Says in one line why a press did nothing. It leaves by itself, or as soon as a dialog opens,
 *  so that it never stands over what somebody does next. */
export function sayRefused(message: string): void {
  const id = showToast({message, durationMs: FOR_MS});
  // Dialogs are added to the end of the body.
  const watch = new MutationObserver((changes) => {
    const opened = changes.some(({addedNodes}) => [...addedNodes].some((node) => node instanceof Element && node.matches('[data-slot="dialog-overlay"]')));
    if (opened) dismissToast(id);
    if (!isToastOpen(id)) watch.disconnect();
  });
  watch.observe(document.body, {childList: true});
}
