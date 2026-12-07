import { createPortal } from 'react-dom';
import { useEffect, useRef, useState } from 'react';

/**
 * Shared ⋮ overflow menu used across CORVEX list tables.
 * `triggerClassName` / `triggerChildren` / `disabled` let a page use the same keyboard-accessible menu behind a
 * labelled button (for example "Export") instead of the ⋮ icon. Defaults keep the row-menu look unchanged.
 * @param {{ items: Array<{ key: string, label: string, onSelect: () => void, disabled?: boolean, title?: string, danger?: boolean }|null|false>, label?: string, triggerClassName?: string, triggerChildren?: import('react').ReactNode, disabled?: boolean }} props
 */
export function RowActionMenu({ items, label = 'Actions', triggerClassName, triggerChildren, disabled = false }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const buttonRef = useRef(null);
  const menuRef = useRef(null);

  const visible = (items || []).filter(Boolean);

  useEffect(() => {
    if (!open) return undefined;
    const update = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (!rect) return;
      setPos({
        top: rect.bottom + 4,
        right: Math.max(8, window.innerWidth - rect.right),
      });
    };
    update();
    const onDoc = (event) => {
      if (buttonRef.current?.contains(event.target) || menuRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        buttonRef.current?.focus();
        return;
      }
      if (!menuRef.current) return;
      const buttons = [...menuRef.current.querySelectorAll('[role="menuitem"]:not(:disabled)')];
      if (!buttons.length) return;
      const idx = buttons.indexOf(document.activeElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        buttons[(idx + 1 + buttons.length) % buttons.length]?.focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        buttons[(idx - 1 + buttons.length) % buttons.length]?.focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        buttons[0]?.focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        buttons[buttons.length - 1]?.focus();
      }
    };
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    queueMicrotask(() => {
      menuRef.current?.querySelector('[role="menuitem"]:not(:disabled)')?.focus();
    });
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={triggerClassName || 'button ghost user-row-menu-trigger'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        disabled={disabled}
        onClick={(event) => { event.stopPropagation(); setOpen((v) => !v); }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopPropagation();
            setOpen(true);
          }
        }}
      >
        {triggerChildren ?? '⋮'}
      </button>
      {open ? createPortal(
        <div
          ref={menuRef}
          role="menu"
          className="panel user-row-menu"
          style={{ top: pos?.top ?? -9999, right: pos?.right ?? 0 }}
          onClick={(event) => event.stopPropagation()}
        >
          {visible.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              className={`button ghost user-row-menu-item${item.danger ? ' danger-text' : ''}`}
              disabled={item.disabled}
              title={item.title}
              onClick={() => {
                if (item.disabled) return;
                setOpen(false);
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>,
        document.body
      ) : null}
    </>
  );
}
