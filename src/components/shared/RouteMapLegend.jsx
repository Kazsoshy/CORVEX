import { ROUTE_MAP_LEGEND_ITEMS } from '../../utils/routeMapPins.js';

/**
 * Compact pin legend for Collector route map and BM collector dispatch map.
 */
export function RouteMapLegend({
  items = ROUTE_MAP_LEGEND_ITEMS,
  note = null,
  className = '',
}) {
  return (
    <div className={`route-map-legend ${className}`.trim()} aria-label="Map pin legend">
      <div className="route-map-legend__title">Pin legend</div>
      <ul className="route-map-legend__list">
        {items.map((item) => (
          <li key={item.key} className="route-map-legend__item">
            <span
              className="route-map-legend__swatch"
              style={{ background: item.color }}
              aria-hidden="true"
            />
            <span>{item.label}</span>
          </li>
        ))}
      </ul>
      {note ? <p className="route-map-legend__note muted">{note}</p> : null}
    </div>
  );
}
