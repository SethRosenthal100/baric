import { describe, expect, it } from 'vitest';
import {
  buildAirMonitorsGeoJson,
  describeAqi,
  parseAirNowMonitors,
  summarizePointAirQuality,
} from '../src/providers/airQuality';
import type { AirMonitorObservation } from '../src/types/radar';

const NOW = Date.parse('2026-12-26T21:30:00Z');
const HOUR = 60 * 60 * 1000;
const LA = { lat: 34.05, lon: -118.24 };

function makeMonitor(overrides: Partial<AirMonitorObservation> = {}): AirMonitorObservation {
  return {
    id: '060371103',
    siteName: 'Los Angeles - N. Main Street',
    lat: 34.066,
    lon: -118.227,
    timeMs: NOW - HOUR,
    aqi: 26,
    pollutantAqi: { pm25: 21, ozone: 26, pm10: 12 },
    ...overrides,
  };
}

const MODEL = { pollutantAqi: { pm25: 69, ozone: 6, pm10: 18 }, peak24hAqi: 77 };

describe('AQI categories', () => {
  it('switches category exactly at the official EPA breakpoints', () => {
    const cases: Array<[number, string]> = [
      [0, 'good'],
      [50, 'good'],
      [51, 'moderate'],
      [100, 'moderate'],
      [101, 'sensitive'],
      [151, 'unhealthy'],
      [201, 'very-unhealthy'],
      [301, 'hazardous'],
      [700, 'hazardous'],
    ];
    for (const [aqi, tier] of cases) expect(describeAqi(aqi).tier).toBe(tier);
  });
});

describe('AirNow monitor parser', () => {
  const row = (attributes: Record<string, unknown>) => ({
    attributes: {
      AQSID: 'A',
      SiteName: 'Reseda',
      Latitude: 34.2,
      Longitude: -118.5,
      ValidTime: NOW,
      OZONEPM_AQI: 22,
      PM25_AQI: 9,
      OZONE_AQI: 22,
      PM10_AQI: null,
      ...attributes,
    },
  });

  it('keeps only the newest row per site regardless of order', () => {
    const monitors = parseAirNowMonitors({
      features: [
        row({ ValidTime: NOW - HOUR, OZONEPM_AQI: 19 }),
        row({}),
        row({ ValidTime: NOW - 2 * HOUR, OZONEPM_AQI: 16 }),
      ],
    });
    expect(monitors).toHaveLength(1);
    expect(monitors[0].aqi).toBe(22);
    expect(monitors[0].pollutantAqi).toEqual({ pm25: 9, ozone: 22, pm10: null });
  });

  it('rejects missing AQI, sentinel values, and invalid coordinates', () => {
    const monitors = parseAirNowMonitors({
      features: [
        row({ AQSID: 'no-data', OZONEPM_AQI: null }),
        row({ AQSID: 'sentinel', OZONEPM_AQI: -999 }),
        row({ AQSID: 'bad-lat', Latitude: 120 }),
        row({ AQSID: '' }),
        {},
      ],
    });
    expect(monitors).toEqual([]);
    expect(parseAirNowMonitors(null)).toEqual([]);
  });
});

describe('point air quality summary', () => {
  it('prefers nearby measurements over a disagreeing model', () => {
    const s = summarizePointAirQuality(LA.lat, LA.lon, [makeMonitor()], MODEL, NOW);
    expect(s?.dominant).toMatchObject({ pollutant: 'ozone', aqi: 26 });
    expect(s?.readings.every((r) => r.monitor !== null)).toBe(true);
    expect(s?.modelPeak24hAqi).toBe(77);
  });

  it('does not let a nearer single-pollutant monitor hide worse air measured further away', () => {
    const ozoneOnly = makeMonitor({
      id: 'near',
      lat: LA.lat,
      lon: LA.lon,
      pollutantAqi: { pm25: null, ozone: 30, pm10: null },
    });
    const smoky = makeMonitor({ id: 'far', pollutantAqi: { pm25: 160, ozone: 40, pm10: null } });
    const s = summarizePointAirQuality(LA.lat, LA.lon, [ozoneOnly, smoky], null, NOW);
    expect(s?.dominant).toMatchObject({ pollutant: 'pm25', aqi: 160 });
    expect(s?.readings.find((r) => r.pollutant === 'ozone')?.aqi).toBe(30);
  });

  it('fills only unmeasured pollutants from the model and marks them as modeled', () => {
    const ozoneOnly = makeMonitor({ pollutantAqi: { pm25: null, ozone: 26, pm10: null } });
    const s = summarizePointAirQuality(LA.lat, LA.lon, [ozoneOnly], MODEL, NOW);
    expect(s?.dominant).toEqual({ pollutant: 'pm25', aqi: 69, monitor: null });
    expect(s?.readings.find((r) => r.pollutant === 'ozone')?.monitor).not.toBeNull();
  });

  it('ignores stale and distant monitors, and returns null with no data at all', () => {
    const unusable = [makeMonitor({ timeMs: NOW - 5 * HOUR }), makeMonitor({ lat: 35.5 })];
    const s = summarizePointAirQuality(LA.lat, LA.lon, unusable, MODEL, NOW);
    expect(s?.readings.every((r) => r.monitor === null)).toBe(true);
    expect(summarizePointAirQuality(LA.lat, LA.lon, unusable, null, NOW)).toBeNull();
  });
});

describe('monitor map features', () => {
  it('emits labeled points and drops stale monitors', () => {
    const fc = buildAirMonitorsGeoJson(
      [makeMonitor(), makeMonitor({ id: 'old', timeMs: NOW - 5 * HOUR })],
      NOW,
    );
    expect(fc.features).toHaveLength(1);
    expect(fc.features[0].properties).toEqual({ id: '060371103', aqi: 26, label: '26' });
  });
});
