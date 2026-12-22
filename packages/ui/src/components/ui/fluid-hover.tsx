import * as React from 'react';
import {LazyMotion, domAnimation, animate, useMotionValue, useReducedMotion} from 'motion/react';
import * as m from 'motion/react-m';
import {spring} from '@/lib/springs-lane';
import {APP_FILL} from './menu-app-classes';

/** Fill for menus, selects and the palette (lib/menuInk.css); the viewer keeps the plain hover. */
export const MENU_FILL = __OB_SAFE_EXPORT_VIEWER__ ? undefined : APP_FILL;

/** One persistent object per surface; native focus/cmdk remain navigation owners. */
export function FluidHover({surface, selector, selected, className = "bg-hover"}: {
  surface: string; selector: string; selected?: string; className?: string;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const [radius, setRadius] = React.useState<string>();
  const [fill, setFill] = React.useState<string>();
  const [aside, setAside] = React.useState(false);
  const [rect, setRect] = React.useState<{x: number; y: number; width: number; height: number} | null>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const width = useMotionValue(0);
  const height = useMotionValue(0);
  const positioned = React.useRef(false);
  React.useLayoutEffect(() => {
    if (!rect) return;
    const values = {x, y, width, height};
    const controls = Object.entries(values).map(([key, value]) => {
      const next = rect[key as keyof typeof rect];
      if (!positioned.current || reduced) { value.jump(next); return; }
      return animate(value, next, spring.moderate);
    });
    positioned.current = true;
    return () => controls.forEach((control) => control?.stop());
  }, [rect, reduced, x, y, width, height]);
  React.useLayoutEffect(() => {
    const parent = ref.current?.parentElement;
    if (!parent) return;
    let target: HTMLElement | null = null;
    let settle = 0;
    const measure = () => {
      if (!target?.isConnected || !parent.contains(target)) { setRect(null); return; }
      const style = getComputedStyle(target);
      setRadius(style.borderRadius);
      if (!__OB_SAFE_EXPORT_VIEWER__) {
        // A row may rebind the one travelling fill (destructive actions do).
        const own = style.getPropertyValue('--menu-fill');
        setFill(own === getComputedStyle(parent).getPropertyValue('--menu-fill') ? undefined : own);
        // Enter acts in the submenu once focus is there, so its parent row steps back.
        const focused = document.activeElement?.closest('[role="menu"]');
        setAside(!!focused && focused !== parent && parent.contains(focused));
      }
      const r = target.getBoundingClientRect();
      const p = parent.getBoundingClientRect();
      // Popup entry scales an ancestor. Convert viewport rects back into
      // local coordinates so the first keyboard highlight isn't undersized.
      const scaleX = parent.offsetWidth ? p.width / parent.offsetWidth : 1;
      const scaleY = parent.offsetHeight ? p.height / parent.offsetHeight : 1;
      const next = {x: (r.left - p.left) / scaleX + parent.scrollLeft - parent.clientLeft,
        y: (r.top - p.top) / scaleY + parent.scrollTop - parent.clientTop,
        width: r.width / scaleX, height: r.height / scaleY};
      setRect((previous) => previous && Object.entries(next).every(([key, value]) => previous[key as keyof typeof next] === value) ? previous : next);
    };
    const openTrigger = () => __OB_SAFE_EXPORT_VIEWER__ ? null : parent.querySelector<HTMLElement>(':scope [aria-haspopup="menu"][data-state="open"]');
    // Radix renders a submenu inside its parent's element, so the parent hears
    // the submenu's events too. Those rows belong to the submenu's own fill.
    const rowAt = (element: Element | null) => {
      const row = element?.closest<HTMLElement>(selector) ?? null;
      if (__OB_SAFE_EXPORT_VIEWER__) return row;
      const menu = row?.closest('[role="menu"]');
      return menu && menu !== parent && parent.contains(menu) ? openTrigger() : row;
    };
    const move = (event: Event) => {
      const row = rowAt(event.target as Element);
      if (!row || !parent.contains(row) || row.matches(':disabled,[aria-disabled="true"],[data-disabled="true"]') || row.hasAttribute('data-disabled') && row.dataset.disabled !== 'false') return;
      // While a submenu is open its trigger stays lit: the pointer may cut
      // across other rows on the way there. Focus moves it once Radix agrees.
      const open = event.type === 'pointermove' ? openTrigger() : null;
      target = open ?? row; measure();
    };
    const sync = () => {
      if (selected) {
        const next = parent.querySelector<HTMLElement>(selected);
        // cmdk may clear selection before assigning the next row. Preserve the
        // traveling object through that intermediate mutation batch.
        if (__OB_SAFE_EXPORT_VIEWER__) { if (!next && parent.querySelector(selector)) return; }
        else {
          // If no row is lit a frame later either, the fill goes out.
          cancelAnimationFrame(settle);
          if (!next) { settle = requestAnimationFrame(leave); return; }
        }
        target = next; measure();
      }
      else if (target && !target.isConnected) { target = null; setRect(null); }
      else { const open = openTrigger(); if (open && open !== target) { target = open; measure(); } }
    };
    const leave = () => {
      target = selected ? parent.querySelector<HTMLElement>(selected) : (parent.contains(document.activeElement) ? rowAt(document.activeElement) : null) ?? openTrigger();
      // Coming back after no row was lit, the fill appears on its row, not in transit.
      if (!__OB_SAFE_EXPORT_VIEWER__ && selected && !target) positioned.current = false;
      if (target) measure(); else setRect(null);
    };
    parent.addEventListener('pointermove', move);
    parent.addEventListener('focusin', move);
    parent.addEventListener('pointerleave', leave);
    parent.addEventListener('focusout', leave);
    parent.addEventListener('scroll', measure);
    const observer = new MutationObserver(sync);
    observer.observe(parent, {subtree: true, childList: true, attributes: true, attributeFilter: ['aria-selected', 'hidden', 'data-state']});
    const resize = new ResizeObserver(measure);
    resize.observe(parent);
    sync();
    if (!selected && parent.contains(document.activeElement)) {
      target = rowAt(document.activeElement); measure();
    }
    return () => {
      if (!__OB_SAFE_EXPORT_VIEWER__) cancelAnimationFrame(settle);
      observer.disconnect(); resize.disconnect();
      parent.removeEventListener('pointermove', move);
      parent.removeEventListener('focusin', move);
      parent.removeEventListener('pointerleave', leave);
      parent.removeEventListener('focusout', leave);
      parent.removeEventListener('scroll', measure);
    };
  }, [selector, selected]);
  // Bare m.* cannot drive MotionValues without LazyContext.renderer. The app
  // has no global provider; this non-strict leaf provider supplies the renderer
  // without changing the app's provider architecture or registry components.
  return <LazyMotion features={domAnimation}><m.div ref={ref} aria-hidden data-fluid-hover={surface} data-fluid-hover-ready={rect ? '' : undefined} {...(__OB_SAFE_EXPORT_VIEWER__ ? {} : {'data-aside': aside ? '' : undefined})}
    className={`pointer-events-none absolute left-0 top-0 ${className}`}
    style={{borderRadius: radius, ...(__OB_SAFE_EXPORT_VIEWER__ ? {} : {backgroundColor: fill}), zIndex: -1, x, y, width, height, opacity: rect ? 1 : 0}}
    initial={false} /></LazyMotion>;
}
