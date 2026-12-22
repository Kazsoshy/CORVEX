import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  Polyline,
  Circle,
  Polygon,
  useMap,
  useMapEvents,
} from 'react-leaflet';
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

const DEFAULT_FIT_PADDING = [40, 40];
const DEFAULT_MAX_FIT_ZOOM = 15;
const SINGLE_POINT_ZOOM = 14;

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

function prefersReducedMotion() {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function FitBounds({
  bounds,
  padding = DEFAULT_FIT_PADDING,
  revision = 0,
  maxZoom = DEFAULT_MAX_FIT_ZOOM,
}) {
  const map = useMap();
  const signature = boundsSignature(bounds);
  useEffect(() => {
    if (!bounds?.length || !signature) return;
    try {
      const animate = !prefersReducedMotion();
      if (bounds.length === 1) {
        const [lat, lng] = bounds[0];
        map.setView([lat, lng], SINGLE_POINT_ZOOM, { animate });
        return;
      }
      map.fitBounds(bounds, { padding, maxZoom, animate });
    } catch {
      /* ignore invalid bounds */
    }
    // signature + revision capture coordinate changes and explicit Reset View
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, revision, map, maxZoom]);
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
      map.setView(
        [lat, lng],
        Number.isFinite(Number(zoom)) ? Number(zoom) : map.getZoom(),
        { animate: !prefersReducedMotion() }
      );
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

/** Wheel zooms only after the map has focus/click; one-finger pan stays off so page can scroll. */
function InteractionGate({ hintId }) {
  const map = useMap();
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    map.scrollWheelZoom.disable();
    if (L.Browser.mobile || L.Browser.touch) {
      map.dragging.disable();
    }
  }, [map]);

  useEffect(() => {
    const container = map.getContainer();
    const arm = () => {
      setArmed(true);
      map.scrollWheelZoom.enable();
      map.dragging.enable();
      container.classList.add('is-map-armed');
    };
    const onFocus = () => arm();
    const onBlur = () => {
      setArmed(false);
      map.scrollWheelZoom.disable();
      if (L.Browser.mobile || L.Browser.touch) {
        map.dragging.disable();
      }
      container.classList.remove('is-map-armed');
    };
    const onTouchStart = (event) => {
      if (event.touches && event.touches.length >= 2) {
        arm();
      }
    };
    container.addEventListener('focus', onFocus);
    container.addEventListener('blur', onBlur);
    container.addEventListener('touchstart', onTouchStart, { passive: true });
    container.addEventListener('click', arm);
    return () => {
      container.removeEventListener('focus', onFocus);
      container.removeEventListener('blur', onBlur);
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('click', arm);
    };
  }, [map]);

  if (armed) return null;
  return (
    <div className="leaflet-map-interaction-hint" id={hintId} aria-hidden="true">
      Click map to zoom · two fingers to pan
    </div>
  );
}

function OverlayPopup({ overlay }) {
  if (!overlay?.popupContent && !overlay?.popup) return null;
  return (
    <Popup>
      <div className="leaflet-overlay-popup">
        {overlay.popupContent || overlay.popup}
      </div>
    </Popup>
  );
}

function resolveMarkerIcon(marker) {
  if (marker.icon) return marker.icon;
  if (marker.color) {
    return createCustomIcon(marker.color, marker.label, {
      selected: Boolean(marker.selected),
      size: marker.iconSize,
      overdue: Boolean(marker.overdue),
      plainDot: Boolean(marker.plainDot),
      unverified: Boolean(marker.unverified),
    });
  }
  return new L.Icon.Default();
}

function bindMarkerEvents(leafletMarker, marker) {
  if (typeof marker.onDragEnd === 'function') {
    leafletMarker.on('dragend', (event) => {
      const next = event.target.getLatLng();
      marker.onDragEnd({ lat: next.lat, lng: next.lng });
    });
  }
  if (typeof marker.onClick === 'function') {
    leafletMarker.on('click', () => marker.onClick(marker));
  }
}

function MarkerClusterLayer({ markers, clusterRadius = 48 }) {
  const map = useMap();
  const groupRef = useRef(null);

  const signature = useMemo(
    () => markers.map((m) => `${m.id}:${m.position?.[0]}:${m.position?.[1]}:${m.label || ''}:${m.color || ''}:${m.selected ? 1 : 0}`).join('|'),
    [markers]
  );

  useEffect(() => {
    if (!map) return undefined;
    let cancelled = false;
    let group = null;

    (async () => {
      // Load only in the browser so Node unit tests that import LeafletMap stay clean.
      await import('leaflet.markercluster');
      if (cancelled || !L.markerClusterGroup) return;
      group = L.markerClusterGroup({
        maxClusterRadius: clusterRadius,
        spiderfyOnMaxZoom: true,
        showCoverageOnHover: false,
        zoomToBoundsOnClick: true,
        disableClusteringAtZoom: 18,
        animate: !prefersReducedMotion(),
      });
      markers.forEach((marker) => {
        if (!Array.isArray(marker.position) || marker.position.length < 2) return;
        const leafletMarker = L.marker(marker.position, {
          icon: resolveMarkerIcon(marker),
          draggable: Boolean(marker.draggable),
          keyboard: true,
          title: marker.title || marker.ariaLabel || '',
          zIndexOffset: Number(marker.zIndexOffset) || 0,
        });
        bindMarkerEvents(leafletMarker, marker);
        if (marker.popupHtml || marker.popup || typeof marker.popupContent === 'string') {
          const content = document.createElement('div');
          content.style.padding = '4px';
          content.style.minWidth = '160px';
          if (marker.popupHtml) {
            content.innerHTML = marker.popupHtml;
          } else {
            content.textContent = typeof marker.popupContent === 'string'
              ? marker.popupContent
              : (marker.popup || marker.title || '');
          }
          leafletMarker.bindPopup(content);
        }
        group.addLayer(leafletMarker);
      });
      map.addLayer(group);
      groupRef.current = group;
    })();

    return () => {
      cancelled = true;
      if (groupRef.current) {
        try {
          map.removeLayer(groupRef.current);
        } catch {
          /* map gone */
        }
        groupRef.current = null;
      } else if (group) {
        try {
          map.removeLayer(group);
        } catch {
          /* map gone */
        }
      }
    };
  }, [map, signature, clusterRadius, markers]);

  return null;
}

function StandaloneMarkers({ markers }) {
  return markers.map((marker) => (
    <Marker
      key={marker.id}
      position={marker.position}
      draggable={Boolean(marker.draggable)}
      zIndexOffset={Number(marker.zIndexOffset) || 0}
      keyboard
      title={marker.title || marker.ariaLabel || ''}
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
      icon={resolveMarkerIcon(marker)}
    >
      {(marker.popupContent || marker.popup) && (
        <Popup>
          <div style={{ padding: '4px', minWidth: 160 }}>
            {marker.popupContent || marker.popup}
          </div>
        </Popup>
      )}
    </Marker>
  ));
}

// A custom DivIcon creator for numbered / status markers
export const createCustomIcon = (color = brand, label = '', options = {}) => {
  const selected = Boolean(options.selected);
  const plainDot = Boolean(options.plainDot);
  const overdue = Boolean(options.overdue);
  const unverified = Boolean(options.unverified);
  const size = Number(options.size) || (plainDot ? 14 : (selected ? 32 : (label ? 28 : 22)));
  const hit = Math.max(44, size + 16);
  const border = plainDot
    ? '2px solid #fff'
    : (selected
      ? '3px solid #fbbf24'
      : (unverified ? '3px dashed #f8fafc' : '3px solid white'));
  const fontSize = size >= 30 ? '12px' : '11px';
  const ring = overdue
    ? 'box-shadow: 0 0 0 3px rgba(220,38,38,0.55), 0 2px 6px rgba(0,0,0,0.35);'
    : (unverified
      ? 'box-shadow: 0 0 0 2px rgba(148,163,184,0.65), 0 2px 6px rgba(0,0,0,0.35);'
      : 'box-shadow: 0 2px 6px rgba(0,0,0,0.35);');
  const glyph = overdue && plainDot
    ? '<span style="display:block;width:4px;height:4px;border-radius:50%;background:#fff;"></span>'
    : (label || '');
  const fill = unverified ? 'transparent' : color;
  const textColor = unverified ? color : 'white';
  return L.divIcon({
    className: 'custom-leaflet-marker',
    html: `<div style="
      width: ${hit}px;
      height: ${hit}px;
      display: flex;
      align-items: center;
      justify-content: center;
    "><div style="
      background-color: ${fill};
      width: ${size}px;
      height: ${size}px;
      border-radius: 50%;
      border: ${border};
      ${unverified ? `outline: 2px solid ${color}; outline-offset: -5px;` : ''}
      ${ring}
      display: flex;
      align-items: center;
      justify-content: center;
      color: ${textColor};
      font-size: ${fontSize};
      font-weight: 700;
      line-height: 1;
    ">${glyph}</div></div>`,
    iconSize: [hit, hit],
    iconAnchor: [hit / 2, hit / 2],
    popupAnchor: [0, -size / 2],
  });
};

/**
 * Reusable LeafletMap Component
 * @param {Array} markers - Array of { id, position, popup, icon, color, label, cluster?, zIndexOffset? }
 */
export default function LeafletMap({
  markers = [],
  polylines = [],
  circles = [],
  polygons = [],
  center = [12.8797, 121.7740],
  zoom = 5,
  height = 560,
  fitBounds = null,
  fitBoundsPadding = DEFAULT_FIT_PADDING,
  fitRevision = 0,
  fitMaxZoom = DEFAULT_MAX_FIT_ZOOM,
  showFullscreen = true,
  showResetView = false,
  onResetView = null,
  onMapClick = null,
  pinStatusLabel = null,
  clusterMarkers = false,
  clusterRadius = 48,
  emptyMessage = null,
  ariaLabel = 'Map',
}) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [sizeRevision, setSizeRevision] = useState(0);
  const resolvedHeight = typeof height === 'number' ? `${height}px` : height;
  const hintId = 'leaflet-map-interaction-hint';

  const clustered = useMemo(
    () => (clusterMarkers ? markers.filter((m) => m.cluster !== false) : []),
    [markers, clusterMarkers]
  );
  const standalone = useMemo(
    () => (clusterMarkers ? markers.filter((m) => m.cluster === false) : markers),
    [markers, clusterMarkers]
  );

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
        <div className="leaflet-map-pin-status" role="status">
          {pinStatusLabel}
        </div>
      ) : null}

      {emptyMessage ? (
        <div className="leaflet-map-empty-overlay" role="status">
          {emptyMessage}
        </div>
      ) : null}

      <MapContainer
        center={center}
        zoom={zoom}
        style={{ height: '100%', width: '100%' }}
        scrollWheelZoom={false}
        attributionControl
        keyboard
        aria-label={ariaLabel}
        aria-describedby={hintId}
        whenReady={(event) => {
          try {
            const container = event.target.getContainer();
            container.setAttribute('tabindex', '0');
            container.setAttribute('role', 'application');
            container.setAttribute('aria-label', ariaLabel);
          } catch {
            /* ignore */
          }
        }}
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          className="leaflet-tile-pane-fix"
        />
        <InvalidateSize revision={sizeRevision} />
        <InteractionGate hintId={hintId} />
        <Recenter center={center} zoom={zoom} enabled={!fitBounds?.length} />
        {typeof onMapClick === 'function' ? <MapClickHandler onMapClick={onMapClick} /> : null}
        {fitBounds?.length ? (
          <FitBounds
            bounds={fitBounds}
            padding={fitBoundsPadding}
            revision={fitRevision}
            maxZoom={fitMaxZoom}
          />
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
              dashArray: circle.dashArray,
            }}
          >
            <OverlayPopup overlay={circle} />
          </Circle>
        ))}

        {clusterMarkers && clustered.length ? (
          <MarkerClusterLayer markers={clustered} clusterRadius={clusterRadius} />
        ) : null}
        <StandaloneMarkers markers={standalone} />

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
      role="region"
      aria-label={ariaLabel}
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
