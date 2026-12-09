import { NavIcon } from '../../navIcons';
import { isMonetaryKpiValue } from '../../utils/formatters.js';

/** Infer a secondary icon from the stat label when none is provided. */
export function resolveStatIcon(label = '', explicitIcon) {
  if (explicitIcon) return explicitIcon;
  const text = String(label).toLowerCase();

  if (/(transfer)/.test(text)) return 'transfer';
  if (/(restock|replenish)/.test(text)) return 'restock';
  if (/(stock|inventory|sku|product|tracked|catalog)/.test(text)) return 'inventory';
  if (/(movement|sales|sold|invoice|order|cart)/.test(text)) return 'shopping-cart';
  if (/(collection|collected|payment|paid|receipt|amount|balance|revenue|₱|php|peso|credit)/.test(text)) return 'philippine-peso';
  if (/(customer|account|user|staff|agent|collector)/.test(text)) return 'users';
  if (/(alert|critical|low|warning|overdue|risk|needs restock)/.test(text)) return 'alert-triangle';
  if (/(pending|await|queue|today|schedule|visit|clock|ready to ship|incoming)/.test(text)) return 'clock';
  if (/(branch|location|territory)/.test(text)) return 'building-2';
  if (/(route|map|distance)/.test(text)) return 'route';
  if (/(performance|score|rank|growth|efficiency)/.test(text)) return 'trending-up';
  if (/(report|audit|log)/.test(text)) return 'file-text';
  if (/(notification|unread)/.test(text)) return 'bell';
  if (/(health|status)/.test(text)) return 'shield-check';
  return 'bar-chart-2';
}

/**
 * Shared CORVEX KPI / summary cards.
 * Layout: label (top-left) · value (monetary: center-right, otherwise centered) · icon (bottom-left)
 * Alignment rules live in `src/styles/kpi-alignment.css`.
 *
 * @param {{
 *   stats: Array<{ label: string, value: any, sub?: string, icon?: string, title?: string, onClick?: () => void }>,
 *   className?: string
 * }} props
 */
export function StatsGrid({ stats, className = '' }) {
  if (!stats?.length) return null;

  return (
    <section className={`stats-grid ${className}`.trim()}>
      {stats.map((stat, index) => {
        const icon = resolveStatIcon(stat.label, stat.icon);
        const valueClass = isMonetaryKpiValue(stat.value) ? 'stat-value kpi-money' : 'stat-value';
        const clickable = typeof stat.onClick === 'function';
        return (
          <article
            key={`${stat.label}-${index}`}
            className={`stat-card${clickable ? ' is-clickable' : ''}`}
            style={{ '--stat-index': index }}
            title={stat.title || (clickable ? `Open ${stat.label}` : undefined)}
            role={clickable ? 'button' : undefined}
            tabIndex={clickable ? 0 : undefined}
            onClick={clickable ? stat.onClick : undefined}
            onKeyDown={clickable ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                stat.onClick();
              }
            } : undefined}
          >
            <div className="stat-card-icon" aria-hidden="true">
              <NavIcon name={icon} />
            </div>
            <strong className={valueClass}>{stat.value ?? '0'}</strong>
            <span className="stat-label">
              {stat.label}
              {stat.sub ? <small className="stat-sub">{stat.sub}</small> : null}
            </span>
          </article>
        );
      })}
    </section>
  );
}

/** Alias used by some modules */
export function Stats(props) {
  return <StatsGrid {...props} />;
}
