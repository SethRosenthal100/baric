import { Haze, X } from 'lucide-react';
import { AQI_BANDS } from '../providers/airQuality';

/** On-map legend for the AirNow monitor overlay: one equal-width swatch per EPA AQI category */
export function AirQualityPill({ onHide }: { onHide: () => void }) {
  return (
    <div
      className="active-overlay-pill glass-pill is-air-quality"
      aria-label="US Air Quality Index color scale"
    >
      <Haze size={12} aria-hidden="true" />
      <span className="wave-legend-title">AQI</span>
      <div className="wave-legend-scale">
        <span className="wave-legend-bar air-quality-legend-bar" aria-hidden="true">
          {AQI_BANDS.map((b) => (
            <span key={b.tier} style={{ background: b.color }} />
          ))}
        </span>
        <span className="wave-legend-ticks air-quality-legend-ticks">
          {AQI_BANDS.map((b) => (
            <span key={b.tier}>{b.minAqi}</span>
          ))}
        </span>
      </div>
      <button
        type="button"
        className="overlay-pill-close"
        onClick={onHide}
        aria-label="Hide Air Quality monitors overlay"
        title="Hide Air Quality (Q)"
      >
        <X size={11} aria-hidden="true" />
      </button>
    </div>
  );
}
