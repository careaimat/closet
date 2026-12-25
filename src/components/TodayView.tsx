import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, MapPin } from 'lucide-react';
import { isLoggedOnDay } from '../lib/closetStore.ts';
import { toLocalDateString, yesterdayLocalDateString } from '../lib/sorting.ts';
import {
  autoArrangeCanvas,
  fetchCityDailyWeather,
  generateLocalStyleOutfits,
  pickTodayQuietNudge,
} from '../lib/styleEngine.ts';
import { FlatLayPreview } from './OutfitStudioView.tsx';
import type {
  Garment,
  StyleOutfitSuggestion,
  WearLogEntry,
  WeatherSnapshot,
} from '../types/closet.ts';

const CITY_STORAGE_KEY = 'pjs-closet-city-v1';

interface TodayViewProps {
  garments: Garment[];
  wearLogs: WearLogEntry[];
  onWearLook: (suggestion: StyleOutfitSuggestion, wornOn: string) => void;
  onSaveLook: (suggestion: StyleOutfitSuggestion) => void;
  onInspectGarment: (garment: Garment) => void;
}

export function TodayView({
  garments,
  wearLogs,
  onWearLook,
  onSaveLook,
  onInspectGarment,
}: TodayViewProps) {
  const [city, setCity] = useState<string>(() => {
    try {
      return localStorage.getItem(CITY_STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [editingCity, setEditingCity] = useState(false);
  const [cityDraft, setCityDraft] = useState(city);
  const [weather, setWeather] = useState<WeatherSnapshot | null>(null);
  const [weatherErr, setWeatherErr] = useState<string | null>(null);
  const [loadingWeather, setLoadingWeather] = useState(false);
  const [index, setIndex] = useState(0);
  const swipeStartX = useRef<number | null>(null);

  const now = useMemo(() => new Date(), []);
  const todayStr = toLocalDateString(now);
  const yesterdayStr = yesterdayLocalDateString(now);
  const showYesterday = now.getHours() < 12;

  const dateLabel = now.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

  useEffect(() => {
    if (!city.trim()) return;
    let cancelled = false;
    setLoadingWeather(true);
    setWeatherErr(null);
    void fetchCityDailyWeather(city)
      .then((snap) => {
        if (!cancelled) setWeather(snap);
      })
      .catch((err) => {
        if (!cancelled) {
          setWeatherErr(err instanceof Error ? err.message : 'Forecast unavailable');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingWeather(false);
      });
    return () => {
      cancelled = true;
    };
  }, [city]);

  const activeGarments = useMemo(
    () => garments.filter((g) => !g.archived && !g.deletedAt),
    [garments],
  );
  const garmentMap = useMemo(
    () => new Map(activeGarments.map((g) => [g.id, g])),
    [activeGarments],
  );

  const suggestions = useMemo(() => {
    if (activeGarments.length === 0) return [];
    return generateLocalStyleOutfits('Everyday, clean understated look', weather, activeGarments);
  }, [activeGarments, weather]);

  const safeIdx = suggestions.length ? index % suggestions.length : 0;
  const current = suggestions[safeIdx] ?? null;

  const currentItems = useMemo(
    () =>
      current
        ? current.itemIds
            .map((id) => garmentMap.get(id))
            .filter((g): g is Garment => Boolean(g))
        : [],
    [current, garmentMap],
  );

  const allLoggedToday = useMemo(
    () =>
      currentItems.length > 0 &&
      currentItems.every((g) => isLoggedOnDay(wearLogs, g.id, todayStr)),
    [currentItems, wearLogs, todayStr],
  );

  const nudge = useMemo(
    () => (current ? pickTodayQuietNudge(activeGarments, current.itemIds, now) : null),
    [activeGarments, current, now],
  );

  const handleSaveCity = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = cityDraft.trim();
    setCity(trimmed);
    try {
      if (trimmed) localStorage.setItem(CITY_STORAGE_KEY, trimmed);
      else localStorage.removeItem(CITY_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    setEditingCity(false);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    swipeStartX.current = e.clientX;
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (swipeStartX.current === null || suggestions.length < 2) return;
    const dx = e.clientX - swipeStartX.current;
    swipeStartX.current = null;
    if (dx < -48) setIndex((i) => (i + 1) % suggestions.length);
    else if (dx > 48) setIndex((i) => (i - 1 + suggestions.length) % suggestions.length);
  };

  return (
    <main className="closet-container gallery-main" aria-label="Today's look">
      <div className="today-wrap">
        <header className="today-header">
          <div>
            <p className="today-date">{dateLabel}</p>
            <h2 className="section-title" style={{ fontSize: 'clamp(30px, 3vw, 40px)' }}>
              Today
            </h2>
          </div>

          <div className="today-weather-area">
            {!editingCity ? (
              <button
                type="button"
                className="today-city-btn"
                onClick={() => {
                  setCityDraft(city);
                  setEditingCity(true);
                }}
              >
                <MapPin size={12} strokeWidth={1.5} />
                <span>
                  {loadingWeather
                    ? `Checking ${city}…`
                    : weather
                      ? `${weather.city ?? city} · ${weather.summary}`
                      : city
                        ? `${city} · Tap to change`
                        : 'Set city for daily forecast'}
                </span>
              </button>
            ) : (
              <form className="today-city-form" onSubmit={handleSaveCity}>
                <label htmlFor="today-city-input" className="sr-only">
                  City
                </label>
                <input
                  id="today-city-input"
                  autoFocus
                  value={cityDraft}
                  onChange={(e) => setCityDraft(e.target.value)}
                  placeholder="e.g. Almaty"
                  className="today-city-input"
                />
                <button type="submit" className="editorial-link-btn">
                  Save
                </button>
              </form>
            )}
            {weatherErr && <span className="cloud-error">{weatherErr}</span>}
          </div>
        </header>

        {!current ? (
          <div className="empty-state">
            <h3 className="empty-title">No active pieces yet.</h3>
            <p className="empty-body">
              Once your wardrobe has active pieces, Today suggests one look and two alternatives based on your forecast.
            </p>
          </div>
        ) : (
          <article className="today-card">
            <div
              className="today-stage"
              onPointerDown={handlePointerDown}
              onPointerUp={handlePointerUp}
            >
              <FlatLayPreview
                canvas={autoArrangeCanvas(currentItems)}
                garmentMap={garmentMap}
                onClickItem={onInspectGarment}
              />

              {suggestions.length > 1 && (
                <div className="today-pager">
                  <button
                    type="button"
                    className="circle-icon-btn"
                    aria-label="Previous look"
                    onClick={() =>
                      setIndex((i) => (i - 1 + suggestions.length) % suggestions.length)
                    }
                  >
                    <ChevronLeft size={16} strokeWidth={1.4} />
                  </button>
                  <span className="tabular today-pager-label">
                    {safeIdx + 1} / {suggestions.length}
                  </span>
                  <button
                    type="button"
                    className="circle-icon-btn"
                    aria-label="Next look"
                    onClick={() => setIndex((i) => (i + 1) % suggestions.length)}
                  >
                    <ChevronRight size={16} strokeWidth={1.4} />
                  </button>
                </div>
              )}
            </div>

            <div className="today-body">
              <div className="outfit-card-head">
                <h3 className="outfit-card-title" style={{ fontSize: 28 }}>
                  {current.title}
                </h3>
                <span className="section-count tabular">
                  {currentItems.length} pieces
                </span>
              </div>

              <p className="outfit-card-notes">{current.reason}</p>
              {nudge && <p className="today-nudge">{nudge}</p>}

              <div className="suggestion-piece-links">
                {currentItems.map((g) => (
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

              <div className="today-actions">
                <button
                  type="button"
                  className="primary-action-btn"
                  style={{ flex: 1 }}
                  disabled={allLoggedToday}
                  onClick={() => onWearLook(current, todayStr)}
                >
                  {allLoggedToday ? (
                    <>
                      <Check size={15} strokeWidth={1.6} />
                      <span>Wearing today</span>
                    </>
                  ) : (
                    <span>Wearing this</span>
                  )}
                </button>
                <button
                  type="button"
                  className="secondary-action-btn"
                  style={{ paddingInline: 18, height: 44 }}
                  onClick={() => onSaveLook(current)}
                >
                  Save look
                </button>
              </div>

              {showYesterday && (
                <div className="today-yesterday-line">
                  <span>Missed logging last night?</span>
                  <button
                    type="button"
                    className="piece-text-link"
                    onClick={() => onWearLook(current, yesterdayStr)}
                  >
                    Log this for yesterday
                  </button>
                </div>
              )}
            </div>
          </article>
        )}
      </div>
    </main>
  );
}
