import { useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronLeft,
  ChevronRight,
  Pencil,
  Plus,
  X,
} from 'lucide-react';
import { daysSinceLabel, formatShortDate } from '../lib/sorting.ts';
import { bindTelegramBackButton } from '../lib/telegram.ts';
import {
  CATEGORIES,
  CONDITIONS,
  OCCASIONS,
  SEASONS,
  type Category,
  type Condition,
  type Garment,
  type Occasion,
  type Season,
} from '../types/closet.ts';

interface ItemCardModalProps {
  garment: Garment;
  highResOverrideUrl?: string | null;
  inOutfitTray: boolean;
  canPrev: boolean;
  canNext: boolean;
  positionInOrder: number;
  totalInOrder: number;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  onWoreToday: (item: Garment) => void;
  onToggleOutfitTray: (item: Garment) => void;
  onToggleArchive: (item: Garment) => void;
  onSaveEdit: (
    itemId: string,
    patch: Partial<Omit<Garment, 'id' | 'slug' | 'createdAt'>>,
  ) => void;
  onReorder: (itemId: string, direction: -1 | 1) => void;
  onResetOrder: () => void;
  hasManualOrder: boolean;
}

export function ItemCardModal({
  garment,
  highResOverrideUrl,
  inOutfitTray,
  canPrev,
  canNext,
  positionInOrder,
  totalInOrder,
  onPrev,
  onNext,
  onClose,
  onWoreToday,
  onToggleOutfitTray,
  onToggleArchive,
  onSaveEdit,
  onReorder,
  onResetOrder,
  hasManualOrder,
}: ItemCardModalProps) {
  const [editing, setEditing] = useState(false);
  const [justLogged, setJustLogged] = useState(false);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  const [draft, setDraft] = useState({
    name: garment.name,
    description: garment.description,
    brand: garment.brand,
    size: garment.size,
    color: garment.color,
    material: garment.material,
    category: garment.category,
    subcategory: garment.subcategory,
    condition: garment.condition,
    seasons: garment.seasons,
    occasions: garment.occasions,
    notes: garment.notes,
  });

  // Sync draft when switching garments via arrow keys
  useEffect(() => {
    setEditing(false);
    setJustLogged(false);
    setDraft({
      name: garment.name,
      description: garment.description,
      brand: garment.brand,
      size: garment.size,
      color: garment.color,
      material: garment.material,
      category: garment.category,
      subcategory: garment.subcategory,
      condition: garment.condition,
      seasons: garment.seasons,
      occasions: garment.occasions,
      notes: garment.notes,
    });
  }, [garment.id, garment.name, garment.description, garment.brand, garment.size, garment.color, garment.material, garment.category, garment.subcategory, garment.condition, garment.seasons, garment.occasions, garment.notes]);

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.documentElement.classList.add('modal-open');
    document.body.classList.add('modal-open');
    document.body.style.overflow = 'hidden';

    const unbindBack = bindTelegramBackButton(onClose);

    return () => {
      document.documentElement.classList.remove('modal-open');
      document.body.classList.remove('modal-open');
      document.body.style.overflow = prevOverflow;
      unbindBack();
      previouslyFocused?.focus?.();
    };
  }, [onClose]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (editing) {
          setEditing(false);
        } else {
          onClose();
        }
        return;
      }
      if (editing) return;
      if (e.key === 'ArrowLeft' && canPrev) {
        e.preventDefault();
        onPrev();
      } else if (e.key === 'ArrowRight' && canNext) {
        e.preventDefault();
        onNext();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editing, canPrev, canNext, onPrev, onNext, onClose]);

  const toggleSeason = (s: Season) => {
    setDraft((prev) => ({
      ...prev,
      seasons: prev.seasons.includes(s)
        ? prev.seasons.filter((item) => item !== s)
        : [...prev.seasons, s],
    }));
  };

  const toggleOccasion = (o: Occasion) => {
    setDraft((prev) => ({
      ...prev,
      occasions: prev.occasions.includes(o)
        ? prev.occasions.filter((item) => item !== o)
        : [...prev.occasions, o],
    }));
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveEdit(garment.id, {
      ...draft,
      name: draft.name.trim() || garment.name,
      subcategory: draft.subcategory.trim() || garment.subcategory,
    });
    setEditing(false);
  };

  const handleWearClick = () => {
    onWoreToday(garment);
    setJustLogged(true);
    window.setTimeout(() => setJustLogged(false), 1400);
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="item-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="item-dialog-title"
      >
        <div className="item-visual-pane">
          <img
            key={garment.id}
            src={highResOverrideUrl || garment.fullUrl || garment.thumbUrl}
            alt={garment.name}
            className="item-hero-img"
            data-high-lum={garment.dominantLuminance >= 0.72 ? 'true' : undefined}
            decoding="async"
          />

          <div className="visual-readout">
            <span
              className="swatch-chip"
              style={{ backgroundColor: garment.dominantHex }}
              aria-hidden="true"
            />
            <span className="tabular">
              L {garment.dominantLuminance.toFixed(2)}
            </span>
          </div>

          <div className="visual-nav-controls" aria-label="Browse items">
            <button
              type="button"
              className="circle-icon-btn"
              aria-label="Previous piece"
              disabled={!canPrev}
              onClick={onPrev}
            >
              <ChevronLeft size={18} strokeWidth={1.35} />
            </button>
            <button
              type="button"
              className="circle-icon-btn"
              aria-label="Next piece"
              disabled={!canNext}
              onClick={onNext}
            >
              <ChevronRight size={18} strokeWidth={1.35} />
            </button>
          </div>
        </div>

        <div className="item-detail-pane">
          <div className="detail-top-bar">
            <span className="detail-breadcrumb">
              {garment.category} / {garment.subcategory}
            </span>
            <button
              ref={closeBtnRef}
              type="button"
              className="detail-close-btn"
              aria-label="Close item card"
              onClick={onClose}
            >
              <X size={18} strokeWidth={1.4} />
            </button>
          </div>

          {!editing ? (
            <>
              <h2 id="item-dialog-title" className="item-title">
                {garment.name}
              </h2>
              <p className="item-description">{garment.description}</p>

              {garment.archived && (
                <div className="archived-note">
                  <Archive size={12} strokeWidth={1.5} />
                  <span>Archived piece</span>
                </div>
              )}

              <dl className="metadata-ledger">
                <div className="ledger-row">
                  <dt>Brand</dt>
                  <dd>{garment.brand || '—'}</dd>
                </div>
                <div className="ledger-row">
                  <dt>Size</dt>
                  <dd className="tabular">{garment.size || '—'}</dd>
                </div>
                <div className="ledger-row">
                  <dt>Color</dt>
                  <dd>{garment.color || '—'}</dd>
                </div>
                <div className="ledger-row">
                  <dt>Material</dt>
                  <dd>{garment.material || '—'}</dd>
                </div>
                <div className="ledger-row">
                  <dt>Category</dt>
                  <dd>
                    {garment.category} · {garment.subcategory}
                  </dd>
                </div>
                <div className="ledger-row">
                  <dt>Condition</dt>
                  <dd>{garment.condition}</dd>
                </div>
                <div className="ledger-row">
                  <dt>Season</dt>
                  <dd>{garment.seasons.length ? garment.seasons.join(', ') : '—'}</dd>
                </div>
                <div className="ledger-row">
                  <dt>Occasion</dt>
                  <dd>{garment.occasions.length ? garment.occasions.join(', ') : '—'}</dd>
                </div>
                <div className="ledger-row">
                  <dt>Last worn</dt>
                  <dd className="tabular">
                    {formatShortDate(garment.lastWorn)}
                    {garment.lastWorn ? (
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {' '}
                        ({daysSinceLabel(garment.lastWorn)})
                      </span>
                    ) : null}
                    {' · '}
                    {garment.wearCount} {garment.wearCount === 1 ? 'wear' : 'wears'}
                  </dd>
                </div>
                <div className="ledger-row">
                  <dt>Notes</dt>
                  <dd>{garment.notes || '—'}</dd>
                </div>
              </dl>

              {totalInOrder > 1 && (
                <div className="sort-override-row">
                  <span className="tabular">
                    Position {positionInOrder + 1} of {totalInOrder}
                  </span>
                  <div className="order-actions">
                    <button
                      type="button"
                      className="order-link"
                      disabled={positionInOrder <= 0}
                      onClick={() => onReorder(garment.id, -1)}
                    >
                      Earlier
                    </button>
                    <button
                      type="button"
                      className="order-link"
                      disabled={positionInOrder >= totalInOrder - 1}
                      onClick={() => onReorder(garment.id, 1)}
                    >
                      Later
                    </button>
                    {hasManualOrder && (
                      <button
                        type="button"
                        className="order-link"
                        onClick={onResetOrder}
                      >
                        Auto
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="detail-actions">
                <button
                  type="button"
                  className="primary-action-btn"
                  onClick={handleWearClick}
                >
                  {justLogged ? (
                    <>
                      <Check size={15} strokeWidth={1.6} />
                      <span>Logged for today</span>
                    </>
                  ) : (
                    <span>Wore it today</span>
                  )}
                </button>

                <div className="secondary-actions-row">
                  <button
                    type="button"
                    className="secondary-action-btn"
                    data-active={inOutfitTray ? 'true' : 'false'}
                    onClick={() => onToggleOutfitTray(garment)}
                  >
                    {inOutfitTray ? (
                      <>
                        <Check size={13} strokeWidth={1.6} />
                        <span>In look</span>
                      </>
                    ) : (
                      <>
                        <Plus size={13} strokeWidth={1.5} />
                        <span>Outfit</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    className="secondary-action-btn"
                    onClick={() => setEditing(true)}
                  >
                    <Pencil size={12.5} strokeWidth={1.4} />
                    <span>Edit</span>
                  </button>

                  <button
                    type="button"
                    className="secondary-action-btn"
                    onClick={() => onToggleArchive(garment)}
                  >
                    {garment.archived ? (
                      <>
                        <ArchiveRestore size={13} strokeWidth={1.4} />
                        <span>Restore</span>
                      </>
                    ) : (
                      <>
                        <Archive size={13} strokeWidth={1.4} />
                        <span>Archive</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <form className="edit-form" onSubmit={handleSave}>
              <h2 id="item-dialog-title" className="item-title" style={{ fontSize: 26, marginBottom: 4 }}>
                Edit details
              </h2>

              <div className="edit-field">
                <label htmlFor="edit-name">Name</label>
                <input
                  id="edit-name"
                  value={draft.name}
                  onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                  required
                />
              </div>

              <div className="edit-field">
                <label htmlFor="edit-desc">Editorial description</label>
                <textarea
                  id="edit-desc"
                  value={draft.description}
                  onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                />
              </div>

              <div className="edit-grid-2">
                <div className="edit-field">
                  <label htmlFor="edit-brand">Brand</label>
                  <input
                    id="edit-brand"
                    value={draft.brand}
                    onChange={(e) => setDraft((d) => ({ ...d, brand: e.target.value }))}
                    placeholder="Leave blank if unknown"
                  />
                </div>
                <div className="edit-field">
                  <label htmlFor="edit-size">Size</label>
                  <input
                    id="edit-size"
                    value={draft.size}
                    onChange={(e) => setDraft((d) => ({ ...d, size: e.target.value }))}
                  />
                </div>
              </div>

              <div className="edit-grid-2">
                <div className="edit-field">
                  <label htmlFor="edit-color">Color</label>
                  <input
                    id="edit-color"
                    value={draft.color}
                    onChange={(e) => setDraft((d) => ({ ...d, color: e.target.value }))}
                  />
                </div>
                <div className="edit-field">
                  <label htmlFor="edit-condition">Condition</label>
                  <select
                    id="edit-condition"
                    value={draft.condition}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, condition: e.target.value as Condition }))
                    }
                  >
                    {CONDITIONS.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="edit-field">
                <label htmlFor="edit-material">Material</label>
                <input
                  id="edit-material"
                  value={draft.material}
                  onChange={(e) => setDraft((d) => ({ ...d, material: e.target.value }))}
                />
              </div>

              <div className="edit-grid-2">
                <div className="edit-field">
                  <label htmlFor="edit-cat">Category</label>
                  <select
                    id="edit-cat"
                    value={draft.category}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, category: e.target.value as Category }))
                    }
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="edit-field">
                  <label htmlFor="edit-subcat">Section / Type</label>
                  <input
                    id="edit-subcat"
                    value={draft.subcategory}
                    onChange={(e) => setDraft((d) => ({ ...d, subcategory: e.target.value }))}
                  />
                </div>
              </div>

              <div className="edit-field">
                <label>Season</label>
                <div className="chip-picker">
                  {SEASONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      className="chip-option"
                      aria-pressed={draft.seasons.includes(s)}
                      onClick={() => toggleSeason(s)}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>

              <div className="edit-field">
                <label>Occasion</label>
                <div className="chip-picker">
                  {OCCASIONS.map((o) => (
                    <button
                      key={o}
                      type="button"
                      className="chip-option"
                      aria-pressed={draft.occasions.includes(o)}
                      onClick={() => toggleOccasion(o)}
                    >
                      {o}
                    </button>
                  ))}
                </div>
              </div>

              <div className="edit-field">
                <label htmlFor="edit-notes">Notes</label>
                <textarea
                  id="edit-notes"
                  value={draft.notes}
                  onChange={(e) => setDraft((d) => ({ ...d, notes: e.target.value }))}
                />
              </div>

              <div className="edit-footer">
                <button type="submit" className="primary-action-btn" style={{ flex: 1 }}>
                  Save changes
                </button>
                <button
                  type="button"
                  className="secondary-action-btn"
                  style={{ width: 96, height: 44 }}
                  onClick={() => setEditing(false)}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
