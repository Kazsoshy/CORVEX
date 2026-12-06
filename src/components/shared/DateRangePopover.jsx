import { useEffect, useRef, useState } from 'react';
import { getPresetDateRange } from '../../utils/analyticsDateRange.js';

/** Presets for BM Reports (shared). */
export const REPORTS_RANGE_PRESETS = [
  { key: 'last_7_days', label: 'Last 7 Days' },
  { key: 'this_week', label: 'This Week' },
  { key: 'this_month', label: 'This Month' },
  { key: 'last_month', label: 'Last Month' },
  { key: 'this_quarter', label: 'This Quarter' },
  { key: 'custom', label: 'Custom' },
];

export const STAFF_PERF_RANGE_PRESETS = [
  { key: 'today', label: 'Today' },
  { key: 'this_week', label: 'This Week' },
  { key: 'this_month', label: 'This Month' },
  { key: 'last_month', label: 'Last Month' },
  { key: 'this_quarter', label: 'This Quarter' },
  { key: 'custom', label: 'Custom' },
];

/**
 * Shared range button + popover (presets left, From/To right).
 * Used by Staff Performance and Reports — do not duplicate.
 */
export function DateRangePopover({
  buttonLabel,
  preset,
  from,
  to,
  presets = REPORTS_RANGE_PRESETS,
  onApply,
  open: openProp,
  onOpenChange,
  align = 'right',
  buttonClassName = 'button secondary',
}) {
  const unmanaged = openProp === undefined;
  const [internalOpen, setInternalOpen] = useState(false);
  const open = unmanaged ? internalOpen : openProp;
  const setOpen = (next) => {
    if (unmanaged) setInternalOpen(next);
    onOpenChange?.(typeof next === 'function' ? next(open) : next);
  };

  const [draftPreset, setDraftPreset] = useState(preset);
  const [draftFrom, setDraftFrom] = useState(from);
  const [draftTo, setDraftTo] = useState(to);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    setDraftPreset(preset);
    setDraftFrom(from);
    setDraftTo(to);
    const onDoc = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open, preset, from, to]);

  const apply = () => {
    let nextPreset = draftPreset;
    let nextFrom = draftFrom;
    let nextTo = draftTo;
    if (nextPreset !== 'custom') {
      const r = getPresetDateRange(nextPreset);
      nextFrom = r.startDate;
      nextTo = r.endDate;
    }
    if (!nextFrom || !nextTo || nextFrom > nextTo) return;
    onApply?.({ preset: nextPreset, from: nextFrom, to: nextTo });
    setOpen(false);
  };

  return (
    <div ref={rootRef} style={{ position: 'relative' }}>
      <button
        className={buttonClassName}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen(!open)}
      >
        {buttonLabel}
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label="Choose date range"
          style={{
            position: 'absolute',
            [align === 'left' ? 'left' : 'right']: 0,
            top: 'calc(100% + 6px)',
            zIndex: 50,
            display: 'grid',
            gridTemplateColumns: '140px 1fr',
            gap: 12,
            width: 420,
            maxWidth: '90vw',
            padding: 12,
            background: 'var(--surface, #fff)',
            border: '1px solid var(--border, #e2e8f0)',
            borderRadius: 10,
            boxShadow: '0 12px 32px rgba(11,33,51,0.16)',
          }}
        >
          <div style={{ display: 'grid', gap: 4 }}>
            {presets.map((p) => (
              <button
                key={p.key}
                type="button"
                className={draftPreset === p.key ? 'button' : 'button ghost'}
                style={{ justifyContent: 'flex-start' }}
                onClick={() => {
                  setDraftPreset(p.key);
                  if (p.key !== 'custom') {
                    const r = getPresetDateRange(p.key);
                    setDraftFrom(r.startDate);
                    setDraftTo(r.endDate);
                  }
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div style={{ display: 'grid', gap: 8, alignContent: 'start' }}>
            <label className="form-group">
              <span className="muted">From</span>
              <input
                className="filter-select"
                type="date"
                value={draftFrom || ''}
                max={draftTo || undefined}
                onChange={(e) => {
                  setDraftPreset('custom');
                  setDraftFrom(e.target.value);
                }}
              />
            </label>
            <label className="form-group">
              <span className="muted">To</span>
              <input
                className="filter-select"
                type="date"
                value={draftTo || ''}
                min={draftFrom || undefined}
                onChange={(e) => {
                  setDraftPreset('custom');
                  setDraftTo(e.target.value);
                }}
              />
            </label>
            <button className="button" type="button" onClick={apply}>
              Apply range
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
