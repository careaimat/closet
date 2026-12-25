import { getScalePreset, type GarmentSection } from '../lib/sorting.ts';
import type { Garment } from '../types/closet.ts';

interface GarmentGridProps {
  sections: GarmentSection[];
  showSectionHeaders: boolean;
  onSelect: (garment: Garment) => void;
  totalGarmentsInStore: number;
  hasActiveFilters: boolean;
  showArchived: boolean;
  onClearFilters: () => void;
  onRestoreDemo: () => void;
}

export function GarmentGrid({
  sections,
  showSectionHeaders,
  onSelect,
  totalGarmentsInStore,
  hasActiveFilters,
  showArchived,
  onClearFilters,
  onRestoreDemo,
}: GarmentGridProps) {
  const totalVisible = sections.reduce((sum, s) => sum + s.items.length, 0);

  if (totalGarmentsInStore === 0) {
    return (
      <main className="closet-container gallery-main">
        <div className="empty-state">
          <h2 className="empty-title">The archive is empty.</h2>
          <p className="empty-body">
            Your demo pieces have been cleared. Phase 2 connects the Antigravity ingestion skill to publish your real wardrobe straight into this gallery.
          </p>
          <button
            type="button"
            className="editorial-link-btn"
            onClick={onRestoreDemo}
          >
            Restore demo pieces
          </button>
        </div>
      </main>
    );
  }

  if (totalVisible === 0) {
    return (
      <main className="closet-container gallery-main">
        <div className="empty-state">
          <h2 className="empty-title">
            {showArchived ? 'No archived pieces.' : 'No matching pieces.'}
          </h2>
          <p className="empty-body">
            {showArchived
              ? 'Items you archive from the Item Card appear here without cluttering your active wardrobe.'
              : 'Nothing in the current view matches your active search or filters.'}
          </p>
          {(hasActiveFilters || showArchived) && (
            <button
              type="button"
              className="editorial-link-btn"
              onClick={onClearFilters}
            >
              Reset filters
            </button>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="closet-container gallery-main" aria-label="Garment archive">
      {sections.map((section) => (
        <section
          key={section.key}
          className="archive-section"
          aria-labelledby={showSectionHeaders ? `section-${section.key}` : undefined}
        >
          {showSectionHeaders && (
            <header className="section-header">
              <h2 id={`section-${section.key}`} className="section-title">
                {section.title}
              </h2>
              <span className="section-count tabular">
                {section.items.length}
              </span>
              <div className="section-rule" aria-hidden="true" />
            </header>
          )}

          <div className="garment-grid">
            {section.items.map((item) => (
              <button
                key={item.id}
                type="button"
                className="garment-tile"
                onClick={() => onSelect(item)}
                aria-label={`${item.name} — ${item.brand}, ${item.color}`}
              >
                <div className="garment-stage" data-scale={getScalePreset(item)}>
                  <img
                    src={item.thumbUrl}
                    alt={item.name}
                    className="garment-img"
                    data-high-lum={item.dominantLuminance >= 0.72 ? 'true' : undefined}
                    loading="lazy"
                    decoding="async"
                  />
                </div>
                <span className="garment-caption" aria-hidden="true">
                  {item.name}
                </span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </main>
  );
}
