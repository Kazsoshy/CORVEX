import { ROUTE_MAP_LEGEND_ITEMS } from '../../utils/routeMapPins.js';
import { brand } from '../../theme/palette.js';

export const COLLECTION_AREA_LEGEND_ITEM = {
  key: 'collection-area',
  label: 'Your collection area',
  color: brand,
  variant: 'ring',
};

/**
 * Compact pin legend for Collector route map and BM collector dispatch map.
 */
export function RouteMapLegend({
  items = ROUTE_MAP_LEGEND_ITEMS,
  areaItems = null,
  note = null,
  className = '',
  title = 'Map legend',
}) {
  const areas = Array.isArray(areaItems) ? areaItems : [];
  return (
    <div className={`route-map-legend ${className}`.trim()} aria-label={title}>
      <div className="route-map-legend__title">{title}</div>
      <ul className="route-map-legend__list">
        {areas.map((item) => (
          <li key={item.key} className="route-map-legend__item">
            <span
              className="route-map-legend__swatch route-map-legend__swatch--ring"
              style={{ borderColor: item.color }}
              aria-hidden="true"
            />
            <span>{item.label}</span>
          </li>
        ))}
        {items.map((item) => (
          <li key={item.key} className="route-map-legend__item">
            <span
              className={`route-map-legend__swatch${item.variant === 'dashed' ? ' route-map-legend__swatch--dashed' : ''}`}
              style={item.variant === 'dashed'
                ? { borderColor: item.color, background: 'transparent' }
                : { background: item.color }}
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
