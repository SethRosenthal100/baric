import type * as maplibregl from 'maplibre-gl';
import { AQI_BANDS, buildAirMonitorsGeoJson, fetchAirMonitors } from '../providers/airQuality';
import type { AirMonitorObservation, ResolvedTheme } from '../types/radar';
import { AIR_MONITORS_DOT, AIR_MONITORS_LABEL, AIR_MONITORS_SOURCE } from './radarMapConstants';

const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

function buildAqiColorExpression(): maplibregl.ExpressionSpecification {
  const [lowest, ...higher] = AQI_BANDS;
  return [
    'step',
    ['get', 'aqi'],
    lowest.color,
    ...higher.flatMap((b) => [b.minAqi, b.color]),
  ] as maplibregl.ExpressionSpecification;
}

export function setupAirMonitorLayers(map: maplibregl.Map, theme: ResolvedTheme): void {
  if (map.getSource(AIR_MONITORS_SOURCE)) return;
  const isDark = theme === 'dark';
  map.addSource(AIR_MONITORS_SOURCE, { type: 'geojson', data: EMPTY_FC });
  map.addLayer({
    id: AIR_MONITORS_DOT,
    type: 'circle',
    source: AIR_MONITORS_SOURCE,
    minzoom: 3.2,
    layout: {
      visibility: 'none',
      // Draw the worst air on top where monitors overlap
      'circle-sort-key': ['get', 'aqi'],
    },
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 3.2, 3, 6, 5, 9, 8],
      'circle-color': buildAqiColorExpression(),
      // Dark outline in both themes keeps EPA yellow legible on the light basemap
      'circle-stroke-color': isDark ? '#06101c' : '#334155',
      'circle-stroke-width': 1.2,
    },
  });
  map.addLayer({
    id: AIR_MONITORS_LABEL,
    type: 'symbol',
    source: AIR_MONITORS_SOURCE,
    minzoom: 6,
    layout: {
      visibility: 'none',
      'text-field': ['get', 'label'],
      'text-size': 11,
      'text-offset': [0, 0.9],
      'text-anchor': 'top',
      'text-font': ['Noto Sans Regular'],
      'text-allow-overlap': false,
      'text-padding': 4,
    },
    paint: {
      'text-color': isDark ? '#f1f5f9' : '#0f172a',
      'text-halo-color': isDark ? 'rgba(6, 13, 26, 0.92)' : 'rgba(255, 255, 255, 0.94)',
      'text-halo-width': 1.4,
    },
  });
}

function applyAirMonitorsToMap(map: maplibregl.Map, monitors: AirMonitorObservation[] | null) {
  const src = map.getSource<maplibregl.GeoJSONSource>(AIR_MONITORS_SOURCE);
  if (src) void src.setData(monitors ? buildAirMonitorsGeoJson(monitors) : EMPTY_FC);
  for (const id of [AIR_MONITORS_DOT, AIR_MONITORS_LABEL]) {
    if (map.getLayer(id)) {
      map.setLayoutProperty(id, 'visibility', monitors ? 'visible' : 'none');
    }
  }
}

/** Loads monitors only while the overlay is on; `isEnabled` is re-read once the fetch settles */
export function syncAirMonitors(map: maplibregl.Map, isEnabled: () => boolean): void {
  if (!isEnabled()) {
    applyAirMonitorsToMap(map, null);
    return;
  }
  void fetchAirMonitors().then((monitors) => {
    if (isEnabled()) applyAirMonitorsToMap(map, monitors);
  });
}
