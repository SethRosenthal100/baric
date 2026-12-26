import { Haze } from 'lucide-react';
import { POLLUTANT_LABELS, describeAqi, formatConcentration } from '../../providers/airQuality';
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

const AT_MONITOR_MAX_KM = 0.2;

function describeMonitorDistance(distanceKm: number, units: UnitPreferences): string {
  if (distanceKm <= AT_MONITOR_MAX_KM) return 'at this monitor';
  const oneUnitKm = units.distance === 'mi' ? 1.609 : 1;
  return distanceKm < oneUnitKm ? `under 1 ${units.distance}` : fmtDist(distanceKm, units);
}

function describeReadingSource(
  { monitor }: AirPollutantReading,
  units: UnitPreferences,
  nowMs: number,
): string {
  if (!monitor) return 'Regional model estimate';
  return `${monitor.siteName} · ${describeMonitorDistance(monitor.distanceKm, units)} · ${fmtRelativeTime(monitor.timeMs, nowMs)}`;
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

      <table className="air-quality-readings">
        <thead>
          <tr>
            <th scope="col">Pollutant</th>
            <th scope="col">AQI</th>
            <th scope="col">1-hour amount</th>
          </tr>
        </thead>
        <tbody>
          {readings.map((r) => (
            <tr key={r.pollutant}>
              <th scope="row">
                {POLLUTANT_LABELS[r.pollutant]}
                <span className="air-quality-source">{describeReadingSource(r, units, nowMs)}</span>
              </th>
              <td>{r.aqi}</td>
              <td>{formatConcentration(r.pollutant, r.concentration)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <p className="air-quality-note">
        AQI is a 0–500 index averaged over several hours, so it can differ from the 1-hour amount.{' '}
        {modelPeak24hAqi !== null && `Model 24h peak: AQI ${modelPeak24hAqi}. `}
        Monitors: EPA AirNow (preliminary). Model: CAMS via Open-Meteo.
      </p>
    </section>
  );
}
