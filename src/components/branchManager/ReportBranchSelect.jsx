import { useEffect, useId, useMemo, useRef, useState } from 'react';

/**
 * Branch selector for Reports & Analytics.
 * Only OM / Super Admin get it. A branch manager is pinned to their own branch (the server
 * enforces that), so for them this renders nothing at all.
 */
export function canPickReportBranch(user) {
  return ['operating_manager', 'super_admin'].includes(user?.role?.slug);
}

/**
 * Visible Branch control with label, border, chevron, and a list that stacks above sticky headers.
 * Keyboard: Enter/Space open, arrows move, Enter/Space select, Escape/Tab close.
 */
export function ReportBranchSelect({ currentUser, value, options, disabled, onChange }) {
  const canPick = canPickReportBranch(currentUser);
  const listId = useId();
  const rootRef = useRef(null);
  const listRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [query, setQuery] = useState('');

  const items = useMemo(() => {
    const all = [{ id: '', name: 'All branches' }, ...(options || [])];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter((b) => String(b.name || '').toLowerCase().includes(q) || String(b.id) === '');
  }, [options, query]);
  const selected = [{ id: '', name: 'All branches' }, ...(options || [])]
    .find((b) => String(b.id) === String(value || '')) || { id: '', name: 'All branches' };

  useEffect(() => {
    if (!open || !canPick) return undefined;
    const onDoc = (e) => {
      if (!rootRef.current?.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, canPick]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const el = listRef.current?.querySelector(`[data-index="${activeIndex}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeIndex]);

  if (!canPick) return null;

  const pick = (id) => {
    onChange(id == null ? '' : String(id));
    setOpen(false);
  };

  const openList = () => {
    if (disabled) return;
    const idx = items.findIndex((b) => String(b.id) === String(value || ''));
    setActiveIndex(idx >= 0 ? idx : 0);
    setQuery('');
    setOpen(true);
  };

  const onTriggerKeyDown = (e) => {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!open) openList();
      else if (e.key === 'ArrowDown') setActiveIndex((i) => Math.min(items.length - 1, Math.max(0, i) + 1));
      else if (e.key === 'ArrowUp') setActiveIndex((i) => Math.max(0, (i < 0 ? 0 : i) - 1));
      else if ((e.key === 'Enter' || e.key === ' ') && activeIndex >= 0) pick(items[activeIndex].id);
    }
  };

  const onListKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(items.length - 1, Math.max(0, i) + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, (i < 0 ? 0 : i) - 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActiveIndex(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setActiveIndex(items.length - 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (activeIndex >= 0) pick(items[activeIndex].id);
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <div className="report-branch-select" ref={rootRef}>
      <span className="report-branch-select__label" id={`${listId}-label`}>Branch:</span>
      <div className="report-branch-select__control">
        <button
          type="button"
          className="report-branch-select__trigger"
          aria-labelledby={`${listId}-label`}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          disabled={disabled}
          onClick={() => (open ? setOpen(false) : openList())}
          onKeyDown={onTriggerKeyDown}
        >
          <span className="report-branch-select__value">{selected?.name || 'All branches'}</span>
          <span className="report-branch-select__chevron" aria-hidden="true" />
        </button>
        {open ? (
          <div className="report-branch-select__popover">
            <label className="sr-only" htmlFor={`${listId}-filter`}>Search branches</label>
            <input
              id={`${listId}-filter`}
              className="filter-input report-branch-select__filter"
              type="search"
              value={query}
              placeholder="Search branches"
              autoComplete="off"
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={onListKeyDown}
            />
            <ul
              id={listId}
              ref={listRef}
              className="report-branch-select__list"
              role="listbox"
              tabIndex={-1}
              aria-labelledby={`${listId}-label`}
              onKeyDown={onListKeyDown}
            >
              {items.length ? items.map((b, index) => {
                const selectedItem = String(b.id) === String(value || '');
                const active = index === activeIndex;
                const noData = Boolean(b.noData);
                return (
                  <li
                    key={b.id === '' ? 'all' : b.id}
                    id={`${listId}-opt-${index}`}
                    role="option"
                    data-index={index}
                    aria-selected={selectedItem}
                    className={[
                      'report-branch-select__option',
                      selectedItem ? 'is-selected' : '',
                      active ? 'is-active' : '',
                      noData ? 'is-no-data' : '',
                    ].filter(Boolean).join(' ')}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => pick(b.id)}
                  >
                    <span>{b.name}</span>
                    {noData ? <span className="report-branch-select__no-data">No data</span> : null}
                  </li>
                );
              }) : (
                <li className="report-branch-select__option is-empty" role="presentation">
                  No branches match
                </li>
              )}
            </ul>
          </div>
        ) : null}
      </div>
    </div>
  );
}
