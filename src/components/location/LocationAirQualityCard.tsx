import { Haze } from 'lucide-react';
import { POLLUTANT_LABELS, describeAqi } from '../../providers/airQuality';
import type {
  AirPollutantReading,
  PointAirQualitySummary,
  UnitPreferences,
} from '../../types/radar';
import { fmtRelativeTime } from '../alerts/alertFormatters';
import { fmtDist } from './locationFormatters';

interface LocationAirQualityCardProps {
  airQuality: PointAirQualitySummary | undefined;
  units: UnitPreferences;
  nowMs: number;
}

function describeReadingSource(
  { monitor }: AirPollutantReading,
  units: UnitPreferences,
  nowMs: number,
): string {
  if (!monitor) return 'Regional model estimate';
  return `${monitor.siteName} · ${fmtDist(monitor.distanceKm, units)} · ${fmtRelativeTime(monitor.timeMs, nowMs)}`;
}

export function LocationAirQualityCard(props: LocationAirQualityCardProps) {
  const { airQuality, units, nowMs } = props;
  if (!airQuality) return null;

  const { dominant, readings, modelPeak24hAqi } = airQuality;
  const band = describeAqi(dominant.aqi);

  return (
    <section className="air-quality-card" aria-label="Air quality">
      <div className="marine-sea-head">
        <span className="marine-sea-title">
          <Haze size={14} className="marine-sea-icon" aria-hidden="true" />
          <span>Air Quality</span>
        </span>
        <span className={`air-quality-badge is-${band.tier}`}>{band.label}</span>
      </div>

      <div className="marine-sea-hero">
        <strong className="marine-sea-height">{dominant.aqi}</strong>
        <span className="marine-sea-sub">
          US AQI · {POLLUTANT_LABELS[dominant.pollutant]} ·{' '}
          {dominant.monitor ? 'measured' : 'modeled'}
        </span>
      </div>

      <ul className="air-quality-readings">
        {readings.map((r) => (
          <li key={r.pollutant}>
            <span className="air-quality-pollutant">{POLLUTANT_LABELS[r.pollutant]}</span>
            <strong>{r.aqi}</strong>
            <span className="air-quality-source">{describeReadingSource(r, units, nowMs)}</span>
          </li>
        ))}
      </ul>

      <p className="air-quality-note">
        {modelPeak24hAqi !== null && `Model 24h peak: AQI ${modelPeak24hAqi}. `}
        Monitors: EPA AirNow (preliminary). Model: CAMS via Open-Meteo.
      </p>
    </section>
  );
}
