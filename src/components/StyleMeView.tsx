import { useEffect, useMemo, useState } from 'react';
import { CloudRain, RefreshCw, Sparkles, X } from 'lucide-react';
import { autoArrangeCanvas, fetchCurrentWeather } from '../lib/styleEngine.ts';
import { FlatLayPreview } from './OutfitStudioView.tsx';
import type {
  Garment,
  StyleOutfitSuggestion,
  StyleRequest,
  WeatherSnapshot,
} from '../types/closet.ts';

interface StyleMeViewProps {
  garments: Garment[];
  requests: StyleRequest[];
  isCloudConnected: boolean;
  onSubmitRequest: (
    prompt: string,
    weather: WeatherSnapshot | null,
    forceLocal?: boolean,
    skipAi?: boolean,
  ) => Promise<void>;
  onRefreshQueue: () => Promise<void>;
  onSaveSuggestion: (suggestion: StyleOutfitSuggestion) => void;
  onWearSuggestion: (suggestion: StyleOutfitSuggestion) => void;
  onInspectGarment: (garment: Garment) => void;
}

const OCCASION_CHIPS = ['Everyday', 'Work', 'Dinner', 'Travel', 'Formal'];
const WEATHER_CHIPS: { label: string; tempC: number; condition: string }[] = [
  { label: 'Cold · 4°C', tempC: 4, condition: 'Cold' },
  { label: 'Rain · 8°C', tempC: 8, condition: 'Light rain' },
  { label: 'Mild · 16°C', tempC: 16, condition: 'Mild' },
  { label: 'Warm · 24°C', tempC: 24, condition: 'Warm' },
];

export function StyleMeView({
  garments,
  requests,
  isCloudConnected,
  onSubmitRequest,
  onRefreshQueue,
  onSaveSuggestion,
  onWearSuggestion,
  onInspectGarment,
}: StyleMeViewProps) {
  const [prompt, setPrompt] = useState('');
  const [weather, setWeather] = useState<WeatherSnapshot | null>(null);
  const [loadingWeather, setLoadingWeather] = useState(false);
  const [weatherErr, setWeatherErr] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [selectedReqId, setSelectedReqId] = useState<string | null>(
    requests[0]?.id ?? null,
  );

  const garmentMap = useMemo(
    () => new Map(garments.filter((g) => !g.archived).map((g) => [g.id, g])),
    [garments],
  );

  const activeRequest = useMemo(() => {
    if (selectedReqId) {
      const hit = requests.find((r) => r.id === selectedReqId);
      if (hit) return hit;
    }
    return requests[0] ?? null;
  }, [requests, selectedReqId]);

  useEffect(() => {
    if (requests[0] && !selectedReqId) {
      setSelectedReqId(requests[0].id);
    }
  }, [requests, selectedReqId]);

  // Gently poll Sheets queue while a cloud request is pending
  useEffect(() => {
    if (!isCloudConnected || activeRequest?.status !== 'pending') return;
    const t = window.setInterval(() => {
      void onRefreshQueue();
    }, 15000);
    return () => window.clearInterval(t);
  }, [isCloudConnected, activeRequest?.status, onRefreshQueue]);

  const handleFetchWeather = async () => {
    setLoadingWeather(true);
    setWeatherErr(null);
    try {
      const snap = await fetchCurrentWeather();
      setWeather(snap);
    } catch (err) {
      setWeatherErr(
        err instanceof Error ? err.message : 'Unable to fetch weather',
      );
    } finally {
      setLoadingWeather(false);
    }
  };

  const handleSubmit = async (
    e: React.FormEvent,
    forceLocal = false,
    skipAi = false,
  ) => {
    e.preventDefault();
    const trimmed = prompt.trim() || 'Clean, understated outfit for today';
    setSubmitting(true);
    try {
      await onSubmitRequest(trimmed, weather, forceLocal, skipAi);
      setSelectedReqId(null); // jumps to newest request
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="closet-container gallery-main" aria-label="Style me">
      <div className="style-composer-wrap">
        <h2 className="section-title" style={{ fontSize: 34, marginBottom: 6 }}>
          Style me
        </h2>
        <p className="view-subtitle" style={{ marginBottom: 22 }}>
          Describe your occasion, weather, or mood. Every suggestion draws strictly from non-archived pieces currently in your closet.
        </p>

        <form className="style-form" onSubmit={(e) => void handleSubmit(e, false)}>
          <div className="style-input-row">
            <label htmlFor="style-prompt" className="sr-only">
              Occasion, weather, or styling note
            </label>
            <input
              id="style-prompt"
              type="text"
              className="style-prompt-input"
              placeholder='e.g. "Dinner tonight, 6°C and light rain, understated"'
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
            <button
              type="submit"
              className="primary-action-btn style-submit-btn"
              disabled={submitting || garmentMap.size === 0}
            >
              <Sparkles size={14} strokeWidth={1.5} />
              <span>{submitting ? 'Styling…' : 'Style 3 looks'}</span>
            </button>
          </div>

          <div className="style-chips-row">
            <div className="style-chip-group">
              {OCCASION_CHIPS.map((occ) => (
                <button
                  key={occ}
                  type="button"
                  className="chip-option"
                  onClick={() =>
                    setPrompt((p) =>
                      p.toLowerCase().includes(occ.toLowerCase())
                        ? p
                        : `${p ? `${p.trim()}, ` : ''}${occ.toLowerCase()}`,
                    )
                  }
                >
                  {occ}
                </button>
              ))}
            </div>

            <div className="style-chip-group">
              {WEATHER_CHIPS.map((w) => {
                const selected = weather?.summary === w.label;
                return (
                  <button
                    key={w.label}
                    type="button"
                    className="chip-option"
                    aria-pressed={selected}
                    onClick={() =>
                      setWeather(
                        selected
                          ? null
                          : {
                              summary: w.label,
                              tempC: w.tempC,
                              condition: w.condition,
                              source: 'manual',
                            },
                      )
                    }
                  >
                    {w.label}
                  </button>
                );
              })}

              <button
                type="button"
                className="chip-option"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                onClick={() => void handleFetchWeather()}
                disabled={loadingWeather}
              >
                <CloudRain size={12} strokeWidth={1.5} />
                <span>{loadingWeather ? 'Locating…' : 'Use current weather'}</span>
              </button>
            </div>
          </div>

          {weather?.source === 'open-meteo' && (
            <div className="weather-pill-line">
              <span>Current weather: {weather.summary}</span>
              <button
                type="button"
                className="circle-icon-btn"
                style={{ width: 22, height: 22 }}
                aria-label="Clear weather"
                onClick={() => setWeather(null)}
              >
                <X size={12} strokeWidth={1.5} />
              </button>
            </div>
          )}

          {weatherErr && <p className="cloud-error">{weatherErr}</p>}

          {isCloudConnected && (
            <div>
              <button
                type="button"
                className="piece-text-link"
                disabled={submitting || garmentMap.size === 0}
                onClick={(e) => void handleSubmit(e, false, true)}
              >
                Queue for Antigravity instead
              </button>
            </div>
          )}
        </form>
      </div>

      {activeRequest && (
        <section className="style-results-section" aria-live="polite">
          <header className="section-header">
            <h3 className="section-title" style={{ fontSize: 22 }}>
              “{activeRequest.prompt}”
            </h3>
            {activeRequest.weather && (
              <span className="section-count">{activeRequest.weather.summary}</span>
            )}
            <div className="section-rule" aria-hidden="true" />
          </header>

          {activeRequest.status === 'pending' ? (
            <div className="pending-queue-card">
              <p className="empty-title" style={{ fontSize: 24, marginBottom: 6 }}>
                Queued in StyleRequests.
              </p>
              <p className="empty-body" style={{ marginBottom: 18 }}>
                Your prompt is saved in Google Sheets for Antigravity to answer with 3 curated looks (or set an optional AI key in Apps Script for instant 3-second replies).
              </p>
              <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', justifyContent: 'center' }}>
                <button
                  type="button"
                  className="secondary-action-btn"
                  style={{ paddingInline: 16 }}
                  onClick={() => void onRefreshQueue()}
                >
                  <RefreshCw size={13} strokeWidth={1.5} />
                  <span>Check reply</span>
                </button>
                <button
                  type="button"
                  className="editorial-link-btn"
                  onClick={(e) => {
                    e.preventDefault();
                    void onSubmitRequest(
                      activeRequest.prompt,
                      activeRequest.weather,
                      true,
                    );
                  }}
                >
                  Preview locally now
                </button>
              </div>
            </div>
          ) : (
            <div className="outfits-grid style-grid-3">
              {activeRequest.outfits.map((s, idx) => {
                const items = s.itemIds
                  .map((id) => garmentMap.get(id))
                  .filter((g): g is Garment => Boolean(g));
                return (
                  <article key={`${activeRequest.id}-${idx}`} className="outfit-card">
                    <div className="outfit-card-visual">
                      <FlatLayPreview
                        canvas={autoArrangeCanvas(items)}
                        garmentMap={garmentMap}
                        onClickItem={onInspectGarment}
                      />
                    </div>
                    <div className="outfit-card-body">
                      <div className="outfit-card-head">
                        <h4 className="outfit-card-title">{s.title}</h4>
                        <span className="section-count tabular">
                          {items.length} pcs
                        </span>
                      </div>
                      <p className="outfit-card-notes">{s.reason}</p>
                      <div className="suggestion-piece-links">
                        {items.map((g) => (
                          <button
                            key={g.id}
                            type="button"
                            className="piece-text-link"
                            onClick={() => onInspectGarment(g)}
                          >
                            {g.name}
                          </button>
                        ))}
                      </div>
                      <div className="outfit-card-actions">
                        <button
                          type="button"
                          className="primary-action-btn"
                          style={{ height: 38, flex: 1 }}
                          onClick={() => onWearSuggestion(s)}
                        >
                          Wore this look
                        </button>
                        <button
                          type="button"
                          className="secondary-action-btn"
                          style={{ height: 38, paddingInline: 14 }}
                          onClick={() => onSaveSuggestion(s)}
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {requests.length > 1 && (
        <section style={{ marginTop: 42 }}>
          <header className="section-header">
            <h3 className="section-title" style={{ fontSize: 20 }}>
              Recent requests
            </h3>
            <span className="section-count tabular">{requests.length}</span>
            <div className="section-rule" aria-hidden="true" />
          </header>
          <div className="history-list">
            {requests.map((r) => (
              <button
                key={r.id}
                type="button"
                className="history-row history-row-btn"
                data-active={activeRequest?.id === r.id ? 'true' : 'false'}
                onClick={() => setSelectedReqId(r.id)}
              >
                <span className="history-main-text">“{r.prompt}”</span>
                <span className="history-meta tabular">
                  {r.status === 'pending' ? 'Pending · ' : ''}
                  {new Date(r.createdAt).toLocaleDateString('en-US', {
                    month: 'short',
                    day: 'numeric',
                  })}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </main>
  );
}
