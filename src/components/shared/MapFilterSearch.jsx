import { useEffect, useId, useMemo, useRef, useState } from 'react';

/**
 * Search field with a grouped suggestion dropdown for map filters.
 * Used when a native <select> would force long scrolling (staff, branches, etc.).
 *
 * @param {{
 *   id?: string,
 *   value: string,
 *   onChange: (next: string) => void,
 *   placeholder?: string,
 *   ariaLabel?: string,
 *   disabled?: boolean,
 *   groups?: Array<{ key: string, label: string, items: Array<{ id: string, label: string, meta?: string, onSelect: () => void }> }>,
 *   selectedChip?: { label: string, onClear: () => void } | null,
 *   emptyMessage?: string,
 *   maxPerGroup?: number,
 * }} props
 */
export function MapFilterSearch({
  id,
  value,
  onChange,
  placeholder = 'Search',
  ariaLabel,
  disabled = false,
  groups = [],
  selectedChip = null,
  emptyMessage = 'No matches',
  maxPerGroup = 8,
}) {
  const autoId = useId();
  const inputId = id || `map-filter-search-${autoId}`;
  const listId = `${inputId}-list`;
  const rootRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const flatItems = useMemo(() => {
    const rows = [];
    (groups || []).forEach((group) => {
      (group.items || []).slice(0, maxPerGroup).forEach((item) => {
        rows.push({ ...item, groupLabel: group.label, groupKey: group.key });
      });
    });
    return rows;
  }, [groups, maxPerGroup]);

  const hasSuggestions = flatItems.length > 0;
  const query = String(value || '').trim();
  // Only show the panel when there is something useful — never an empty tip that steals layout.
  const showList = open && !disabled && (hasSuggestions || Boolean(query));

  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const safeActiveIndex = flatItems.length
    ? Math.min(Math.max(activeIndex, 0), flatItems.length - 1)
    : -1;

  const pick = (item) => {
    if (!item || typeof item.onSelect !== 'function') return;
    item.onSelect();
    setOpen(false);
  };

  const onKeyDown = (event) => {
    if (disabled) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) setOpen(true);
      setActiveIndex((i) => Math.min(Math.max(flatItems.length - 1, 0), Math.max(0, i) + 1));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((i) => Math.max(0, (i < 0 ? 0 : i) - 1));
      return;
    }
    if (event.key === 'Enter' && showList && safeActiveIndex >= 0 && flatItems[safeActiveIndex]) {
      event.preventDefault();
      pick(flatItems[safeActiveIndex]);
      return;
    }
    if (event.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div className={`map-filter-search${showList ? ' is-open' : ''}`} ref={rootRef}>
      {selectedChip ? (
        <div className="map-filter-search__chip">
          <span className="map-filter-search__chip-text">{selectedChip.label}</span>
          <button
            type="button"
            className="map-filter-search__chip-clear"
            onClick={selectedChip.onClear}
            aria-label={`Clear ${selectedChip.label}`}
          >
            Clear
          </button>
        </div>
      ) : null}
      <div className="map-toolbar-search map-filter-search__field">
        <label className="sr-only" htmlFor={inputId}>{ariaLabel || placeholder}</label>
        <input
          id={inputId}
          className="filter-input"
          type="text"
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          aria-label={ariaLabel || placeholder}
          aria-autocomplete="list"
          aria-expanded={showList}
          aria-controls={showList ? listId : undefined}
          role="combobox"
          autoComplete="off"
          onChange={(event) => {
            onChange(event.target.value);
            setActiveIndex(0);
            setOpen(true);
          }}
          onFocus={() => {
            setActiveIndex(0);
            if (query || hasSuggestions) setOpen(true);
          }}
          onKeyDown={onKeyDown}
        />
        {value ? (
          <button
            type="button"
            className="map-toolbar-search-clear"
            onClick={() => {
              onChange('');
              setOpen(false);
            }}
            aria-label="Clear search"
          >
            Clear
          </button>
        ) : null}
      </div>
      {showList ? (
        <div id={listId} className="map-filter-search__list" role="listbox" aria-label={ariaLabel || placeholder}>
          {hasSuggestions ? (
            groups.map((group) => {
              const items = (group.items || []).slice(0, maxPerGroup);
              if (!items.length) return null;
              return (
                <div key={group.key} className="map-filter-search__group">
                  <p className="map-filter-search__group-label">{group.label}</p>
                  <ul className="map-filter-search__group-list">
                    {items.map((item) => {
                      const flatIndex = flatItems.findIndex(
                        (row) => row.groupKey === group.key && String(row.id) === String(item.id)
                      );
                      const active = flatIndex === safeActiveIndex;
                      return (
                        <li key={`${group.key}-${item.id}`}>
                          <button
                            type="button"
                            role="option"
                            aria-selected={active}
                            className={`map-filter-search__option${active ? ' is-active' : ''}`}
                            onMouseEnter={() => setActiveIndex(flatIndex)}
                            onClick={() => pick(item)}
                          >
                            <span className="map-filter-search__option-label">{item.label}</span>
                            {item.meta ? (
                              <span className="map-filter-search__option-meta">{item.meta}</span>
                            ) : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })
          ) : (
            <p className="map-filter-search__empty">{emptyMessage}</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
