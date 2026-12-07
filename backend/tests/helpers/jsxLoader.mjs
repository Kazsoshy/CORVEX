/**
 * Lets node:test import Vite JSX. Resolves extensionless relative imports and
 * transforms .jsx with esbuild's automatic JSX runtime.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

const EXTS = ['.js', '.jsx', '.mjs'];

const EMPTY_MODULE = 'data:text/javascript,export default ""';
const LEAFLET_MODULE = `data:text/javascript,${encodeURIComponent(`
  function Icon() {}
  Icon.Default = function Default() {};
  Icon.Default.prototype = { _getIconUrl: null };
  Icon.Default.mergeOptions = function mergeOptions() {};
  const L = { Icon };
  export default L;
`)}`;
const REACT_LEAFLET_MODULE = `data:text/javascript,${encodeURIComponent(`
  const noop = () => null;
  export const MapContainer = noop;
  export const TileLayer = noop;
  export const Marker = noop;
  export const Popup = noop;
  export const Polyline = noop;
  export const Circle = noop;
  export const Polygon = noop;
  export const useMap = () => ({});
  export const useMapEvents = () => ({});
`)}`;

export async function resolve(specifier, context, next) {
  if (specifier === 'leaflet') return { url: LEAFLET_MODULE, shortCircuit: true };
  if (specifier === 'react-leaflet') return { url: REACT_LEAFLET_MODULE, shortCircuit: true };
  if (specifier.startsWith('leaflet/')) return { url: EMPTY_MODULE, shortCircuit: true };
  if (specifier.startsWith('.')) {
    for (const suffix of EXTS) {
      try {
        return await next(`${specifier}${suffix}`, context);
      } catch { /* try the next extension */ }
    }
    for (const suffix of EXTS) {
      try {
        return await next(`${specifier}/index${suffix}`, context);
      } catch { /* try the next extension */ }
    }
  }
  return next(specifier, context);
}

export async function load(url, context, next) {
  if (/\.(png|jpe?g|gif|svg|webp|css)(\?|$)/.test(url)) {
    return { format: 'module', source: 'export default "";', shortCircuit: true };
  }
  if (!url.endsWith('.jsx')) return next(url, context);
  const source = readFileSync(fileURLToPath(url), 'utf8');
  const { code } = transformSync(source, {
    loader: 'jsx',
    format: 'esm',
    jsx: 'automatic',
    sourcefile: url,
  });
  return { format: 'module', source: code, shortCircuit: true };
}
