import { isMonetaryKpiValue } from '../../utils/formatters.js';

/**
 * Shared 4-column KPI strip used by BM Reports and BM Dashboard.
 * Keep styling aligned with `.ci-summary-strip` / `.ci-summary-item`.
 */
export function KpiStrip({ items }) {
  const visible = (items || []).slice(0, 4);
  return (
    <div className="ci-summary-strip kpi-strip">
      {visible.map((item, idx) => (
        <div
          key={item.label}
          className={`ci-summary-item kpi-strip__item${idx === 0 ? ' is-first' : ''}`}
        >
          <span className="muted kpi-strip__label">
            {item.label}
            {item.info || null}
          </span>
          <strong className={isMonetaryKpiValue(item.value) ? 'kpi-strip__value kpi-money' : 'kpi-strip__value'}>{item.value}</strong>
          {item.sub ? <div className="kpi-strip__sub">{item.sub}</div> : null}
        </div>
      ))}
    </div>
  );
}
