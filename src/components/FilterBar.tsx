import {
  OCCASIONS,
  SEASONS,
  type ClosetFilters,
  type Occasion,
  type Season,
} from '../types/closet.ts';

interface FilterBarProps {
  open: boolean;
  filters: ClosetFilters;
  colors: string[];
  brands: string[];
  unwornCount: number;
  archivedCount: number;
  activeFilterCount: number;
  onChange: (patch: Partial<ClosetFilters>) => void;
  onClearAll: () => void;
}

export function FilterBar({
  open,
  filters,
  colors,
  brands,
  unwornCount,
  archivedCount,
  activeFilterCount,
  onChange,
  onClearAll,
}: FilterBarProps) {
  return (
    <div
      id="closet-filter-bar"
      className="filter-drawer"
      data-open={open ? 'true' : 'false'}
      aria-hidden={!open}
    >
      <div className="filter-drawer-inner">
        <div className="closet-container filter-bar">
          <div className="filter-field">
            <label className="filter-label" htmlFor="filter-color">
              Color
            </label>
            <select
              id="filter-color"
              className="filter-select"
              tabIndex={open ? 0 : -1}
              value={filters.color}
              onChange={(e) => onChange({ color: e.target.value })}
            >
              <option value="">All</option>
              {colors.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="filter-brand">
              Brand
            </label>
            <select
              id="filter-brand"
              className="filter-select"
              tabIndex={open ? 0 : -1}
              value={filters.brand}
              onChange={(e) => onChange({ brand: e.target.value })}
            >
              <option value="">All</option>
              {brands.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="filter-season">
              Season
            </label>
            <select
              id="filter-season"
              className="filter-select"
              tabIndex={open ? 0 : -1}
              value={filters.season}
              onChange={(e) => onChange({ season: e.target.value as Season | '' })}
            >
              <option value="">All</option>
              {SEASONS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="filter-occasion">
              Occasion
            </label>
            <select
              id="filter-occasion"
              className="filter-select"
              tabIndex={open ? 0 : -1}
              value={filters.occasion}
              onChange={(e) => onChange({ occasion: e.target.value as Occasion | '' })}
            >
              <option value="">All</option>
              {OCCASIONS.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-pill-group">
            <button
              type="button"
              className="filter-pill"
              tabIndex={open ? 0 : -1}
              aria-pressed={filters.unwornSixMonths}
              onClick={() =>
                onChange({
                  unwornSixMonths: !filters.unwornSixMonths,
                  showArchived: false,
                })
              }
            >
              Unworn 6+ mo <span className="tabular">({unwornCount})</span>
            </button>

            <button
              type="button"
              className="filter-pill"
              tabIndex={open ? 0 : -1}
              aria-pressed={filters.showArchived}
              onClick={() =>
                onChange({
                  showArchived: !filters.showArchived,
                  unwornSixMonths: false,
                })
              }
            >
              Archived <span className="tabular">({archivedCount})</span>
            </button>

            {activeFilterCount > 0 && (
              <button
                type="button"
                className="clear-filters-link"
                tabIndex={open ? 0 : -1}
                onClick={onClearAll}
              >
                Clear all
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
