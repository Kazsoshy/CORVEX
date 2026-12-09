import { useEffect, useRef } from 'react';

const FOCUSABLE = [
  'a[href]',
  'button:not(:disabled)',
  'input:not(:disabled)',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Keyboard behavior for a modal panel (drawer or dialog): focus moves inside when it opens, Tab stays inside,
 * Escape closes it, and focus goes back to whatever opened it. The panel element needs `tabIndex={-1}`.
 * @param {{
 *   active: boolean,
 *   containerRef: { current: HTMLElement|null },
 *   onClose: () => void,
 *   returnFocus?: HTMLElement|null,
 * }} opts
 */
export function useDialogA11y({ active, containerRef, onClose, returnFocus = null }) {
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    if (!active) return undefined;
    const previous = returnFocus
      || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const node = containerRef.current;
    if (node && !node.contains(document.activeElement)) {
      (node.querySelector(FOCUSABLE) || node).focus();
    }
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeRef.current?.();
        return;
      }
      if (event.key !== 'Tab' || !node) return;
      const items = [...node.querySelectorAll(FOCUSABLE)];
      if (!items.length) {
        event.preventDefault();
        node.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement;
      if (event.shiftKey && (current === first || current === node)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (previous && typeof previous.focus === 'function') {
        try {
          previous.focus();
        } catch {
          /* element may have unmounted */
        }
      }
    };
  }, [active, containerRef, returnFocus]);
}
