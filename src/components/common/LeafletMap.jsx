import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { MapContainer, TileLayer, Marker, Popup, Polyline, Circle, Polygon, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';
import { brand } from '../../theme/palette.js';
import { NavIcon } from '../../navIcons';

delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
});

const DEFAULT_FIT_PADDING = [36, 36];

function boundsSignature(bounds) {
  if (!Array.isArray(bounds) || !bounds.length) return '';
  return bounds
    .map((point) => {
      const lat = Number(point?.[0]);
      const lng = Number(point?.[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return '';
      return `${lat.toFixed(5)},${lng.toFixed(5)}`;
    })
    .join('|');
}

function FitBounds({ bounds, padding = DEFAULT_FIT_PADDING, revision = 0 }) {
  const map = useMap();
  const signature = boundsSignature(bounds);
  useEffect(() => {
    if (!bounds?.length || !signature) return;
    try {
      map.fitBounds(bounds, { padding });
    } catch {
      /* ignore invalid bounds */
    }
    // signature + revision capture coordinate changes and explicit Reset View
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, revision, map]);
  return null;
}

function Recenter({ center, zoom, enabled = true }) {
  const map = useMap();
  useEffect(() => {
    if (!enabled) return;
    if (!Array.isArray(center) || center.length < 2) return;
    const lat = Number(center[0]);
    const lng = Number(center[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    try {
      map.setView([lat, lng], Number.isFinite(Number(zoom)) ? Number(zoom) : map.getZoom(), { animate: false });
    } catch {
      /* map may be unmounted */
    }
  }, [center, zoom, map, enabled]);
  return null;
}

function MapClickHandler({ onMapClick }) {
  useMapEvents({
    click(event) {
      if (typeof onMapClick !== 'function') return;
      onMapClick({
        lat: event.latlng.lat,
        lng: event.latlng.lng,
      });
    },
  });
  return null;
}

function InvalidateSize({ revision = 0 }) {
  const map = useMap();
  useEffect(() => {
    const timers = [0, 80, 200, 400].map((ms) =>
      window.setTimeout(() => {
        try {
          map.invalidateSize({ animate: false });
        } catch {
          /* map may be unmounted */
        }
      }, ms)
    );
    const onResize = () => {
      try {
        map.invalidateSize({ animate: false });
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('resize', onResize);
    return () => {
      timers.forEach((id) => window.clearTimeout(id));
      window.removeEventListener('resize', onResize);
    };
  }, [map, revision]);
  return null;
}

function OverlayPopup({ overlay }) {
  if (!overlay?.popupContent && !overlay?.popup) return null;
  return (
    <Popup>
      <div style={{ padding: '4px', minWidth: 160 }}>
        {overlay.popupContent || overlay.popup}
      </div>
    </Popup>
  );
}

// A custom DivIcon creator for numbered / status markers
export const createCustomIcon = (color = brand, label = '', options = {}) => {
  const selected = Boolean(options.selected);
  const size = Number(options.size) || (selected ? 32 : (label ? 28 : 22));
  const border = selected ? '3px solid #fbbf24' : '3px solid white';
  const fontSize = size >= 30 ? '12px' : '11px';
  return L.divIcon({
    className: 'custom-leaflet-marker',
    html: `<div style="
      background-color: ${color};
      width: ${size}px;
      height: ${size}px;
      border-radius: 50%;
      border: ${border};
      box-shadow: 0 2px 6px rgba(0,0,0,0.35);
      display: flex;
      align-items: center;
      justify-content: center;
      color: white;
      font-size: ${fontSize};
      font-weight: 700;
      line-height: 1;
    ">${label || ''}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -size / 2],
  });
};

/**
 * Reusable LeafletMap Component
 * @param {Array} markers - Array of { id, position: [lat, lng], popup, icon, color, label }
 * @param {Array} polylines - Array of { id, positions: [[lat, lng], ...], color }
 * @param {Array} center - [lat, lng]
 * @param {Number} zoom - Zoom level
 * @param {String|Number} height - Map height
 * @param {Boolean} showFullscreen - Show fullscreen control (default true)
 */
export default function LeafletMap({
  markers = [],
  polylines = [],
  circles = [],
  polygons = [],
  center = [12.8797, 121.7740], // Default center: Philippines
  zoom = 5,
  height = 560,
  fitBounds = null,
  fitBoundsPadding = DEFAULT_FIT_PADDING,
  fitRevision = 0,
  showFullscreen = true,
  showResetView = false,
  onResetView = null,
  onMapClick = null,
  pinStatusLabel = null,
}) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [sizeRevision, setSizeRevision] = useState(0);
  const resolvedHeight = typeof height === 'number' ? `${height}px` : height;

  useEffect(() => {
    if (!isFullscreen) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isFullscreen]);

  useEffect(() => {
    setSizeRevision((current) => current + 1);
  }, [isFullscreen, height, center, zoom]);

  const mapBody = (
    <>
      {(showFullscreen || showResetView) ? (
        <div className="leaflet-map-controls" role="toolbar" aria-label="Map view controls">
          {showResetView ? (
            <button
              type="button"
              className="leaflet-map-control-btn leaflet-map-reset-btn"
              onClick={() => onResetView?.()}
              aria-label="Reset view"
              title="Reset view"
            >
              Reset View
            </button>
          ) : null}
          {showFullscreen ? (
            <button
              type="button"
              className="leaflet-map-control-btn"
              onClick={() => setIsFullscreen((current) => !current)}
              aria-pressed={isFullscreen}
              aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'}
              title={isFullscreen ? 'Exit full screen (Esc)' : 'Full screen'}
            >
              <NavIcon name={isFullscreen ? 'minimize' : 'maximize'} className="nav-svg" />
            </button>
          ) : null}
        </div>
      ) : null}

      {pinStatusLabel ? (
        <div
          className="leaflet-map-pin-status"
          style={{
            position: 'absolute',
            left: 12,
            bottom: 12,
            zIndex: 1000,
            maxWidth: '70%',
            padding: '8px 10px',
            borderRadius: 8,
            background: 'rgba(255,255,255,0.94)',
            border: '1px solid var(--border, #e2e8f0)',
            boxShadow: '0 2px 8px rgba(0,0,0,0.12)',
            fontSize: '0.85rem',
            color: 'var(--text, #0B2133)',
          }}
        >
          {pinStatusLabel}
        </div>
      ) : null}

      <MapContainer center={center} zoom={zoom} style={{ height: '100%', width: '100%' }}>
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <InvalidateSize revision={sizeRevision} />
        {/* When fitBounds is active, skip setView — fighting the two makes the road line flicker away. */}
        <Recenter center={center} zoom={zoom} enabled={!fitBounds?.length} />
        {typeof onMapClick === 'function' ? <MapClickHandler onMapClick={onMapClick} /> : null}
        {fitBounds?.length ? (
          <FitBounds bounds={fitBounds} padding={fitBoundsPadding} revision={fitRevision} />
        ) : null}

        {polygons.map((polygon) => (
          <Polygon
            key={polygon.id}
            positions={polygon.positions}
            pathOptions={{
              color: polygon.color || brand,
              weight: polygon.weight ?? 2,
              fillColor: polygon.fillColor || polygon.color || brand,
              fillOpacity: polygon.fillOpacity ?? 0.18,
              opacity: polygon.opacity ?? 0.85,
              dashArray: polygon.dashArray,
            }}
          >
            <OverlayPopup overlay={polygon} />
          </Polygon>
        ))}

        {circles.map((circle) => (
          <Circle
            key={circle.id}
            center={circle.center}
            radius={circle.radius ?? 400}
            pathOptions={{
              color: circle.color || brand,
              weight: circle.weight ?? 1,
              fillColor: circle.fillColor || circle.color || brand,
              fillOpacity: circle.fillOpacity ?? 0.22,
              opacity: circle.opacity ?? 0.8,
            }}
          >
            <OverlayPopup overlay={circle} />
          </Circle>
        ))}

        {markers.map((marker) => (
          <Marker
            key={marker.id}
            position={marker.position}
            draggable={Boolean(marker.draggable)}
            eventHandlers={{
              ...(typeof marker.onDragEnd === 'function'
                ? {
                    dragend: (event) => {
                      const next = event.target.getLatLng();
                      marker.onDragEnd({ lat: next.lat, lng: next.lng });
                    },
                  }
                : {}),
              ...(typeof marker.onClick === 'function'
                ? {
                    click: () => marker.onClick(marker),
                  }
                : {}),
            }}
            icon={marker.icon || (marker.color
              ? createCustomIcon(marker.color, marker.label, {
                selected: Boolean(marker.selected),
                size: marker.iconSize,
              })
              : new L.Icon.Default())}
          >
            {(marker.popupContent || marker.popup) && (
              <Popup>
                <div style={{ padding: '4px', minWidth: 160 }}>
                  {marker.popupContent || marker.popup}
                </div>
              </Popup>
            )}
          </Marker>
        ))}

        {polylines.map((line) => {
          const positions = Array.isArray(line.positions) ? line.positions.filter((point) => (
            Array.isArray(point)
            && Number.isFinite(Number(point[0]))
            && Number.isFinite(Number(point[1]))
          )) : [];
          if (positions.length < 2) return null;
          return (
            <Polyline
              key={line.id || boundsSignature(positions)}
              positions={positions}
              pathOptions={{
                color: line.color || '#1d4ed8',
                weight: line.weight ?? 5,
                opacity: line.opacity ?? 0.9,
                dashArray: line.dashArray,
                lineJoin: 'round',
                lineCap: 'round',
              }}
            >
              <OverlayPopup overlay={line} />
            </Polyline>
          );
        })}
      </MapContainer>
    </>
  );

  // Portal fullscreen shell to body so modal overflow/stacking cannot trap the exit control.
  const fullscreenShell = isFullscreen && typeof document !== 'undefined'
    ? createPortal(
      <div className="leaflet-map-shell is-fullscreen" role="dialog" aria-modal="true" aria-label="Map full screen">
        {mapBody}
      </div>,
      document.body
    )
    : null;

  return (
    <div
      className={`leaflet-map-root${isFullscreen ? ' is-fullscreen-active' : ''}`}
      style={{ height: resolvedHeight, width: '100%' }}
    >
      {!isFullscreen ? (
        <div
          className="leaflet-map-shell"
          style={{
            height: '100%',
            width: '100%',
            borderRadius: '8px',
            overflow: 'hidden',
            border: '1px solid var(--surface-3)',
          }}
        >
          {mapBody}
        </div>
      ) : (
        <div
          className="leaflet-map-shell"
          style={{
            height: '100%',
            width: '100%',
            borderRadius: '8px',
            overflow: 'hidden',
            border: '1px solid var(--surface-3)',
            background: 'var(--surface-2)',
          }}
          aria-hidden="true"
        />
      )}
      {fullscreenShell}
    </div>
  );
}
