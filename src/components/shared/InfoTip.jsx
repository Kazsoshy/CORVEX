import { useId, useState } from 'react';

/**
 * Accessible info icon with tooltip for jargon / helper copy.
 */
export function InfoTip({
  label = 'More information',
  children,
  text = '',
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const body = children || text;

  return (
    <span
      className="info-tip"
      style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', verticalAlign: 'middle' }}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      <button
        type="button"
        className="button ghost"
        aria-label={label}
        aria-describedby={open ? id : undefined}
        style={{
          width: 28,
          height: 28,
          minWidth: 28,
          padding: 0,
          borderRadius: 999,
          fontSize: '0.85rem',
          fontWeight: 700,
          lineHeight: 1,
          color: 'var(--text-secondary)',
        }}
      >
        i
      </button>
      {open ? (
        <span
          id={id}
          role="tooltip"
          className="info-tip__bubble"
          style={{
            position: 'absolute',
            zIndex: 40,
            left: 0,
            top: 'calc(100% + 6px)',
            minWidth: 220,
            maxWidth: 320,
            padding: '10px 12px',
            borderRadius: 8,
            background: 'var(--surface, #fff)',
            border: '1px solid var(--border, #e2e8f0)',
            boxShadow: '0 8px 24px rgba(11, 33, 51, 0.16)',
            color: 'var(--text, #0B2133)',
            fontSize: '0.875rem',
            lineHeight: 1.4,
            fontWeight: 500,
          }}
        >
          {body}
        </span>
      ) : null}
    </span>
  );
}
