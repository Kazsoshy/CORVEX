/**
 * Shared 4-column KPI strip used by BM Reports and BM Dashboard.
 * Keep styling aligned with `.ci-summary-strip` / `.ci-summary-item`.
 */
export function KpiStrip({ items }) {
  const visible = (items || []).slice(0, 4);
  return (
    <div
      className="ci-summary-strip"
      style={{
        marginTop: 0,
        marginBottom: 0,
        paddingTop: 0,
        borderTop: 'none',
        display: 'flex',
        flexWrap: 'wrap',
        gap: 0,
        alignItems: 'stretch',
      }}
    >
      {visible.map((item, idx) => (
        <div
          key={item.label}
          className="ci-summary-item"
          style={{
            flex: '1 1 140px',
            display: 'flex',
            flexDirection: 'column',
            padding: '10px 16px',
            borderLeft: idx === 0 ? 'none' : '1px solid rgba(21, 52, 80, 0.12)',
            minWidth: 0,
          }}
        >
          <span className="muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            {item.label}
            {item.info || null}
          </span>
          <strong style={{ display: 'block' }}>{item.value}</strong>
          {item.sub ? <div style={{ marginTop: 4 }}>{item.sub}</div> : null}
        </div>
      ))}
    </div>
  );
}
