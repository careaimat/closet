import { useMemo } from 'react';
import { resolveGarmentImage } from '../lib/gapEngine.ts';
import { sortWearLogs, wearLogDay } from '../lib/closetStore.ts';
import { daysSinceLabel, formatShortDate, isUnwornSixMonths } from '../lib/sorting.ts';
import type { Garment, WearLogEntry } from '../types/closet.ts';

interface WearHistoryViewProps {
  garments: Garment[];
  wearLogs: WearLogEntry[];
  onInspectGarment: (garment: Garment) => void;
}

export function WearHistoryView({
  garments,
  wearLogs,
  onInspectGarment,
}: WearHistoryViewProps) {
  const active = useMemo(() => garments.filter((g) => !g.archived), [garments]);
  const garmentMap = useMemo(
    () => new Map(garments.map((g) => [g.id, g])),
    [garments],
  );

  const unworn = useMemo(
    () =>
      active
        .filter((g) => isUnwornSixMonths(g))
        .sort((a, b) => (a.lastWorn ?? '').localeCompare(b.lastWorn ?? '')),
    [active],
  );

  const mostWorn = useMemo(
    () =>
      [...active]
        .filter((g) => g.wearCount > 0)
        .sort((a, b) => b.wearCount - a.wearCount)
        .slice(0, 6),
    [active],
  );

  const totalWears = useMemo(
    () => garments.reduce((sum, g) => sum + g.wearCount, 0),
    [garments],
  );

  const sortedLogs = useMemo(() => sortWearLogs(wearLogs), [wearLogs]);

  return (
    <main className="closet-container gallery-main" aria-label="Wear history">
      <div className="history-stats-row">
        <div className="history-stat">
          <span className="history-stat-value tabular">{totalWears}</span>
          <span className="history-stat-label">Total wears</span>
        </div>
        <div className="history-stat">
          <span className="history-stat-value tabular">{active.length}</span>
          <span className="history-stat-label">Active pieces</span>
        </div>
        <div className="history-stat">
          <span className="history-stat-value tabular">{unworn.length}</span>
          <span className="history-stat-label">Unworn 6+ mo</span>
        </div>
      </div>

      {/* Unworn 6+ months shelf */}
      <section className="archive-section" aria-labelledby="unworn-heading">
        <header className="section-header">
          <h2 id="unworn-heading" className="section-title">
            Unworn 6+ months
          </h2>
          <span className="section-count tabular">{unworn.length}</span>
          <div className="section-rule" aria-hidden="true" />
        </header>

        {unworn.length === 0 ? (
          <p className="view-subtitle">Every active piece has been worn within the past six months.</p>
        ) : (
          <div className="garment-grid unworn-grid">
            {unworn.map((g) => (
              <button
                key={g.id}
                type="button"
                className="garment-tile"
                onClick={() => onInspectGarment(g)}
              >
                <div className="garment-stage">
                  <img
                    src={resolveGarmentImage(g).src || undefined}
                    alt={g.name}
                    className="garment-img"
                    referrerPolicy={resolveGarmentImage(g).isExternal ? 'no-referrer' : undefined}
                    style={{ maxHeight: '84%', maxWidth: '88%' }}
                    data-high-lum={g.dominantLuminance >= 0.72 ? 'true' : undefined}
                  />
                </div>
                <span className="unworn-meta tabular">
                  {daysSinceLabel(g.lastWorn)}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Most-worn staples */}
      {mostWorn.length > 0 && (
        <section className="archive-section" aria-labelledby="staples-heading">
          <header className="section-header">
            <h2 id="staples-heading" className="section-title">
              Most-worn staples
            </h2>
            <span className="section-count tabular">{mostWorn.length}</span>
            <div className="section-rule" aria-hidden="true" />
          </header>
          <div className="history-list">
            {mostWorn.map((g) => (
              <button
                key={g.id}
                type="button"
                className="history-row history-row-btn"
                onClick={() => onInspectGarment(g)}
              >
                <span className="history-row-left">
                  <img
                    src={resolveGarmentImage(g).src || undefined}
                    alt=""
                    className="history-mini-thumb"
                    referrerPolicy={resolveGarmentImage(g).isExternal ? 'no-referrer' : undefined}
                    data-high-lum={g.dominantLuminance >= 0.72 ? 'true' : undefined}
                  />
                  <span className="history-main-text">
                    {g.name}
                    <span className="history-sub-brand"> · {g.brand || g.color}</span>
                  </span>
                </span>
                <span className="history-meta tabular">
                  {g.wearCount} {g.wearCount === 1 ? 'wear' : 'wears'}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Chronological timeline */}
      <section className="archive-section" aria-labelledby="log-heading">
        <header className="section-header">
          <h2 id="log-heading" className="section-title">
            Wear log
          </h2>
          <span className="section-count tabular">{sortedLogs.length}</span>
          <div className="section-rule" aria-hidden="true" />
        </header>

        {sortedLogs.length === 0 ? (
          <p className="view-subtitle">
            Tap “Wore it today” on any Item Card or saved outfit to start building your history.
          </p>
        ) : (
          <div className="history-list">
            {sortedLogs.map((log) => {
              const g = garmentMap.get(log.itemId);
              return (
                <button
                  key={log.id}
                  type="button"
                  className="history-row history-row-btn"
                  disabled={!g}
                  onClick={() => g && onInspectGarment(g)}
                >
                  <span className="history-row-left">
                    {g && (
                      <img
                        src={resolveGarmentImage(g).src || undefined}
                        alt=""
                        className="history-mini-thumb"
                        referrerPolicy={resolveGarmentImage(g).isExternal ? 'no-referrer' : undefined}
                        data-high-lum={g.dominantLuminance >= 0.72 ? 'true' : undefined}
                      />
                    )}
                    <span className="history-main-text">
                      {g?.name ?? 'Removed piece'}
                      {log.note ? (
                        <span className="history-sub-brand"> · {log.note}</span>
                      ) : null}
                    </span>
                  </span>
                  <span className="history-meta tabular">
                    {formatShortDate(wearLogDay(log) || log.wornAt)}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </main>
  );
}
