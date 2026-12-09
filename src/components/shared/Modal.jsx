import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';

/**
 * Reusable CORVEX dialog / bottom-sheet.
 * Desktop (≥900px): centered card. Mobile: bottom sheet with drag handle.
 */
export function Modal({
  open,
  onClose,
  title = 'Dialog',
  labelledBy,
  headerExtra = null,
  stickyExtra = null,
  returnFocus = null,
  children,
  className = '',
}) {
  const generatedId = useId();
  const headingId = generatedId;
  const labelId = labelledBy || headingId;
  const panelRef = useRef(null);

  useDialogA11y({
    active: open,
    containerRef: panelRef,
    onClose,
    returnFocus,
  });

  useEffect(() => {
    if (!open) return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="cx-modal-overlay"
      role="presentation"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        className={`cx-modal ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelId}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="cx-modal__handle" aria-hidden="true" />
        <header className="cx-modal__header">
          <div className="cx-modal__header-main">
            <h2
              id={labelledBy ? undefined : headingId}
              className="cx-modal__title"
            >
              {title}
            </h2>
            {headerExtra}
          </div>
          <button
            type="button"
            className="cx-modal__close"
            aria-label="Close"
            onClick={onClose}
          >
            ×
          </button>
        </header>
        {stickyExtra ? (
          <div className="cx-modal__sticky">{stickyExtra}</div>
        ) : null}
        <div className="cx-modal__body">
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default Modal;
