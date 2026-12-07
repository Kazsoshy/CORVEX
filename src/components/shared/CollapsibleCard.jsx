import { NavIcon } from '../../navIcons';

/**
 * Panel card with a collapsible body. Controlled: parent owns `open`.
 * Header uses existing `list-section-header` / `panel content-panel` classes.
 */
export function CollapsibleCard({
  title,
  subtitle = null,
  summary = null,
  actions = null,
  open,
  onToggle,
  children,
  className = '',
}) {
  return (
    <section className={`panel content-panel relative overflow-hidden mb-4 ${className}`.trim()}>
      <div className="list-section-header" style={{ alignItems: 'flex-start', marginBottom: open ? undefined : 0 }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <button
            type="button"
            className="button ghost"
            aria-expanded={open}
            onClick={onToggle}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              padding: 0,
              background: 'none',
              border: 'none',
              textAlign: 'left',
              font: 'inherit',
            }}
          >
            <span
              aria-hidden="true"
              style={{
                display: 'inline-flex',
                width: 16,
                height: 16,
                transform: open ? 'none' : 'rotate(-90deg)',
                transition: 'transform 0.15s ease',
              }}
            >
              <NavIcon name="chevron-down" className="nav-svg" />
            </span>
            <h3 style={{ margin: 0 }}>{title}</h3>
          </button>
          {subtitle ? (
            <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>{subtitle}</p>
          ) : null}
          {summary ? <div style={{ marginTop: 10 }}>{summary}</div> : null}
        </div>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
      {open ? children : null}
    </section>
  );
}
