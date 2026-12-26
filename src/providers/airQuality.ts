import { fetchWithTimeout, safeParseJson } from '../utils/fetchWithTimeout';
import { haversineKm } from '../utils/geoMeasure';
import type {
  AirMonitorObservation,
  AirPollutant,
  AirPollutantReading,
  PointAirQualitySummary,
} from '../types/radar';

const AIRNOW_QUERY_URL =
  'https://services.arcgis.com/cJ9YHowT8TU7DUyn/arcgis/rest/services/Air_Now_Monitor_Data_Public/FeatureServer/0/query';
const AIR_MODEL_API_BASE = 'https://air-quality-api.open-meteo.com/v1/air-quality';

const MONITORS_CACHE_TTL_MS = 10 * 60 * 1000; // AirNow publishes hourly
const POINT_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_POINT_CACHE = 48;
/** AirNow posts each hour ~30-60 min late, so 3 h always spans the newest complete hour */
const MONITOR_WINDOW_HOURS = 3;
const MONITOR_MAX_AGE_MS = 4 * 60 * 60 * 1000;
/** Beyond this distance a monitor no longer represents the air at the inspected point */
const NEAREST_MONITOR_MAX_KM = 40;

const POLLUTANTS: readonly AirPollutant[] = ['pm25', 'ozone', 'pm10'];

export const POLLUTANT_LABELS: Record<AirPollutant, string> = {
  pm25: 'PM2.5',
  ozone: 'Ozone',
  pm10: 'PM10',
};

const POLLUTANT_UNITS: Record<AirPollutant, string> = {
  pm25: 'µg/m³',
  ozone: 'ppb',
  pm10: 'µg/m³',
};

/** EPA reference conversion for ozone at 25 °C and 1 atm */
const OZONE_UGM3_PER_PPB = 1.96;

type AqiTier = 'good' | 'moderate' | 'sensitive' | 'unhealthy' | 'very-unhealthy' | 'hazardous';

interface AqiBand {
  tier: AqiTier;
  label: string;
  minAqi: number;
  color: string;
}

/** Official US EPA AQI category breakpoints and colors, in ascending order */
export const AQI_BANDS: readonly AqiBand[] = [
  { tier: 'good', label: 'Good', minAqi: 0, color: '#00e400' },
  { tier: 'moderate', label: 'Moderate', minAqi: 51, color: '#ffff00' },
  { tier: 'sensitive', label: 'Unhealthy for Sensitive Groups', minAqi: 101, color: '#ff7e00' },
  { tier: 'unhealthy', label: 'Unhealthy', minAqi: 151, color: '#ff0000' },
  { tier: 'very-unhealthy', label: 'Very Unhealthy', minAqi: 201, color: '#8f3f97' },
  { tier: 'hazardous', label: 'Hazardous', minAqi: 301, color: '#7e0023' },
];

export function describeAqi(aqi: number): AqiBand {
  let band = AQI_BANDS[0];
  for (const candidate of AQI_BANDS) {
    if (aqi >= candidate.minAqi) band = candidate;
  }
  return band;
}

function aqiOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
}

/** Clean-air sensor noise can dip slightly below zero; anything lower is a fault or sentinel */
function concentrationOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > -15 ? Math.max(0, v) : null;
}

export function formatConcentration(pollutant: AirPollutant, value: number | null): string {
  if (value === null) return '—';
  // Monitors cannot resolve near-zero values, so avoid implying a precise 0.0
  if (value < 1) return `Under 1 ${POLLUTANT_UNITS[pollutant]}`;
  const digits = pollutant === 'pm25' && value < 100 ? 1 : 0;
  return `${value.toFixed(digits)} ${POLLUTANT_UNITS[pollutant]}`;
}

// =========================================================================
// Measured EPA AirNow monitors
// =========================================================================

interface AirNowQueryResponse {
  features?: Array<{ attributes?: Record<string, unknown> }>;
}

let cachedMonitors: { fetchedAtMs: number; byId: Map<string, AirMonitorObservation> } | null = null;
let inflightMonitors: Promise<AirMonitorObservation[]> | null = null;

function parseMonitor(raw: Record<string, unknown> | undefined): AirMonitorObservation | null {
  if (!raw || typeof raw.AQSID !== 'string' || !raw.AQSID) return null;
  const { Latitude: lat, Longitude: lon, ValidTime: timeMs } = raw;
  if (typeof lat !== 'number' || typeof lon !== 'number' || typeof timeMs !== 'number') return null;
  if (!(Math.abs(lat) <= 85) || !(Math.abs(lon) <= 180)) return null;
  const aqi = aqiOrNull(raw.OZONEPM_AQI);
  if (aqi === null) return null;
  return {
    id: raw.AQSID,
    siteName: typeof raw.SiteName === 'string' && raw.SiteName ? raw.SiteName : raw.AQSID,
    lat,
    lon,
    timeMs,
    aqi,
    pollutantAqi: {
      pm25: aqiOrNull(raw.PM25_AQI),
      ozone: aqiOrNull(raw.OZONE_AQI),
      pm10: aqiOrNull(raw.PM10_AQI),
    },
    concentrations: {
      pm25: concentrationOrNull(raw.PM25),
      ozone: concentrationOrNull(raw.OZONE),
      pm10: concentrationOrNull(raw.PM10),
    },
  };
}

/** Collapses AirNow's hourly rows to the newest valid observation per monitoring site */
export function parseAirNowMonitors(json: AirNowQueryResponse | null): AirMonitorObservation[] {
  const newest = new Map<string, AirMonitorObservation>();
  for (const feature of Array.isArray(json?.features) ? json.features : []) {
    const monitor = parseMonitor(feature?.attributes);
    if (!monitor) continue;
    const existing = newest.get(monitor.id);
    if (!existing || monitor.timeMs > existing.timeMs) newest.set(monitor.id, monitor);
  }
  return [...newest.values()];
}

function buildAirNowUrl(bounds?: [west: number, south: number, east: number, north: number]) {
  const params = new URLSearchParams({
    where: `OZONEPM_AQI IS NOT NULL AND ValidTime >= CURRENT_TIMESTAMP - INTERVAL '${MONITOR_WINDOW_HOURS}' HOUR`,
    outFields:
      'AQSID,SiteName,Latitude,Longitude,ValidTime,OZONEPM_AQI,PM25_AQI,OZONE_AQI,PM10_AQI,PM25,OZONE,PM10',
    returnGeometry: 'false',
    orderByFields: 'ValidTime DESC',
    f: 'json',
  });
  if (bounds) {
    params.set('geometry', bounds.map((v) => v.toFixed(3)).join(','));
    params.set('geometryType', 'esriGeometryEnvelope');
    params.set('inSR', '4326');
    params.set('spatialRel', 'esriSpatialRelIntersects');
  }
  return `${AIRNOW_QUERY_URL}?${params.toString()}`;
}

async function queryAirNow(url: string, signal?: AbortSignal): Promise<AirMonitorObservation[]> {
  const res = await fetchWithTimeout(url, { signal }, 9_000);
  if (!res.ok) throw new Error(`AirNow HTTP ${res.status}`);
  const json = await safeParseJson<AirNowQueryResponse>(res);
  // ArcGIS reports query failures as HTTP 200 with an `error` body and no `features`
  if (!Array.isArray(json?.features)) throw new Error('AirNow returned no features');
  return parseAirNowMonitors(json);
}

function getFreshMonitors(): AirMonitorObservation[] | null {
  if (!cachedMonitors || Date.now() - cachedMonitors.fetchedAtMs > MONITORS_CACHE_TTL_MS) {
    return null;
  }
  return [...cachedMonitors.byId.values()];
}

export function getCachedAirMonitorById(id: string): AirMonitorObservation | undefined {
  return cachedMonitors?.byId.get(id);
}

/** Lazily fetches every current AirNow monitor in one request, shared by all callers for 10 min */
export async function fetchAirMonitors(): Promise<AirMonitorObservation[]> {
  const fresh = getFreshMonitors();
  if (fresh) return fresh;
  if (inflightMonitors) return inflightMonitors;

  inflightMonitors = queryAirNow(buildAirNowUrl())
    .then((monitors) => {
      cachedMonitors = { fetchedAtMs: Date.now(), byId: new Map(monitors.map((m) => [m.id, m])) };
      return monitors;
    })
    .catch(() => [...(cachedMonitors?.byId.values() ?? [])])
    .finally(() => {
      inflightMonitors = null;
    });
  return inflightMonitors;
}

export function buildAirMonitorsGeoJson(
  monitors: AirMonitorObservation[],
  nowMs = Date.now(),
): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: monitors
      .filter((m) => nowMs - m.timeMs <= MONITOR_MAX_AGE_MS)
      .map((m) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [m.lon, m.lat] },
        properties: { id: m.id, aqi: m.aqi, label: String(m.aqi) },
      })),
  };
}

// =========================================================================
// Point summary: nearest measurement per pollutant, model only where none exists
// =========================================================================

interface ModelAirQuality {
  pollutantAqi: Record<AirPollutant, number | null>;
  concentrations: Record<AirPollutant, number | null>;
  peak24hAqi: number | null;
}

interface RawAirModelResponse {
  current?: Record<string, unknown>;
  hourly?: { us_aqi?: unknown };
}

function findNearestReading(
  pollutant: AirPollutant,
  lat: number,
  lon: number,
  monitors: AirMonitorObservation[],
  nowMs: number,
): AirPollutantReading | null {
  let best: AirPollutantReading | null = null;
  let bestKm = NEAREST_MONITOR_MAX_KM;
  for (const m of monitors) {
    const aqi = m.pollutantAqi[pollutant];
    if (aqi === null || nowMs - m.timeMs > MONITOR_MAX_AGE_MS) continue;
    const km = haversineKm({ lat, lon }, m);
    if (km > bestKm) continue;
    bestKm = km;
    best = {
      pollutant,
      aqi,
      concentration: m.concentrations[pollutant],
      monitor: { siteName: m.siteName, distanceKm: km, timeMs: m.timeMs },
    };
  }
  return best;
}

/**
 * Many monitors measure a single pollutant, so the nearest site alone can hide the worst one.
 * Each pollutant uses its own nearest measurement, falling back to the regional model, and the
 * headline is the highest of them (the same rule EPA uses to report an area's AQI).
 */
export function summarizePointAirQuality(
  lat: number,
  lon: number,
  monitors: AirMonitorObservation[],
  model: ModelAirQuality | null,
  nowMs = Date.now(),
): PointAirQualitySummary | null {
  const readings: AirPollutantReading[] = [];
  for (const pollutant of POLLUTANTS) {
    const measured = findNearestReading(pollutant, lat, lon, monitors, nowMs);
    const modeledAqi = model?.pollutantAqi[pollutant] ?? null;
    if (measured) readings.push(measured);
    else if (model && modeledAqi !== null) {
      const concentration = model.concentrations[pollutant];
      readings.push({ pollutant, aqi: modeledAqi, concentration, monitor: null });
    }
  }
  if (readings.length === 0) return null;
  const dominant = readings.reduce((worst, r) => (r.aqi > worst.aqi ? r : worst));
  const hasMeasurement = readings.some((r) => r.monitor !== null);
  return {
    dominant,
    readings,
    modelPeak24hAqi: hasMeasurement ? null : (model?.peak24hAqi ?? null),
  };
}

async function fetchModelAirQuality(
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<ModelAirQuality | null> {
  const url =
    `${AIR_MODEL_API_BASE}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&current=us_aqi_pm2_5,us_aqi_ozone,us_aqi_pm10,pm2_5,ozone,pm10&hourly=us_aqi&forecast_hours=24`;
  const res = await fetchWithTimeout(url, { signal }, 6_500);
  if (!res.ok) return null;
  const json = await safeParseJson<RawAirModelResponse>(res);
  if (!json?.current) return null;
  const hourly = Array.isArray(json.hourly?.us_aqi) ? json.hourly.us_aqi : [];
  const ozoneUgM3 = concentrationOrNull(json.current.ozone);
  const hourlyAqi = hourly.map(aqiOrNull).filter((v): v is number => v !== null);
  return {
    pollutantAqi: {
      pm25: aqiOrNull(json.current.us_aqi_pm2_5),
      ozone: aqiOrNull(json.current.us_aqi_ozone),
      pm10: aqiOrNull(json.current.us_aqi_pm10),
    },
    concentrations: {
      pm25: concentrationOrNull(json.current.pm2_5),
      ozone: ozoneUgM3 === null ? null : ozoneUgM3 / OZONE_UGM3_PER_PPB,
      pm10: concentrationOrNull(json.current.pm10),
    },
    peak24hAqi: hourlyAqi.length > 0 ? Math.max(...hourlyAqi) : null,
  };
}

/** AirNow covers the US, Canada & Mexico; skip the request entirely elsewhere */
function isInAirNowCoverage(lat: number, lon: number): boolean {
  return lat >= 14 && lat <= 72 && lon >= -180 && lon <= -52;
}

async function fetchMonitorsNear(
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<AirMonitorObservation[]> {
  if (!isInAirNowCoverage(lat, lon)) return [];
  const fresh = getFreshMonitors();
  if (fresh) return fresh;
  const dLat = NEAREST_MONITOR_MAX_KM / 110;
  const dLon = dLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  return queryAirNow(buildAirNowUrl([lon - dLon, lat - dLat, lon + dLon, lat + dLat]), signal);
}

const pointCache = new Map<string, { fetchedAtMs: number; data: PointAirQualitySummary }>();

/** Fetches the LocationDrawer air quality summary, returning `null` when neither source answers */
export async function fetchPointAirQuality(
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<PointAirQualitySummary | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) > 180) {
    return null;
  }
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const cached = pointCache.get(key);
  if (cached && Date.now() - cached.fetchedAtMs <= POINT_CACHE_TTL_MS) return cached.data;

  const [monitors, model] = await Promise.all([
    fetchMonitorsNear(lat, lon, signal).catch(() => null),
    fetchModelAirQuality(lat, lon, signal).catch(() => null),
  ]);
  const summary = summarizePointAirQuality(lat, lon, monitors ?? [], model);
  // Only cache complete answers so a brief outage never pins a model-only result for 15 min
  if (summary && monitors && model) {
    if (pointCache.size >= MAX_POINT_CACHE) {
      const firstKey = pointCache.keys().next().value;
      if (firstKey !== undefined) pointCache.delete(firstKey);
    }
    pointCache.set(key, { fetchedAtMs: Date.now(), data: summary });
  }
  return summary;
}
