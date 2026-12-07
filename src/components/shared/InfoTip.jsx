import { useId, useState } from 'react';

/**
 * Accessible info icon with tooltip for jargon / helper copy.
 * Resets table-header uppercase so tip copy stays sentence case.
 * @param {'start'|'end'} [placement='start'] — `end` opens the bubble toward the left (right-aligned columns).
 */
export function InfoTip({
  label = 'More information',
  children,
  text = '',
  placement = 'start',
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const body = children || text;

  return (
    <span
      className={`info-tip info-tip--${placement}`}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      <button
        type="button"
        className="info-tip__button"
        aria-label={label}
        aria-describedby={open ? id : undefined}
      >
        i
      </button>
      {open ? (
        <span
          id={id}
          role="tooltip"
          className="info-tip__bubble"
        >
          {body}
        </span>
      ) : null}
    </span>
  );
}
