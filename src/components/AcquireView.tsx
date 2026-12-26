import { useMemo, useState } from 'react';
import {
  Archive,
  Bookmark,
  Check,
  ChevronDown,
  ExternalLink,
  Eye,
  EyeOff,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { analyzeWardrobeGaps, isSafeHttpUrl } from '../lib/gapEngine.ts';
import { formatShortDate } from '../lib/sorting.ts';
import {
  CATEGORIES,
  type AcquisitionItem,
  type AcquisitionStatus,
  type Category,
  type Garment,
  type ManualWant,
  type WardrobePreferences,
  type WearLogEntry,
} from '../types/closet.ts';

interface AcquireViewProps {
  garments: Garment[];
  wearLogs: WearLogEntry[];
  acquisitions: AcquisitionItem[];
  preferences: WardrobePreferences;
  onSetStatus: (item: AcquisitionItem, status: AcquisitionStatus) => void;
  onBuy: (item: AcquisitionItem) => void;
  onOpenArchiveItem: (itemId: string) => void;
  onToggleMuteGap: (gapKey: string) => void;
  onAddManualWant: (want: { text: string; category?: Category | ''; maxBudget?: number | null }) => void;
  onRemoveManualWant: (wantId: string) => void;
  onSavePreferences: (prefs: WardrobePreferences) => void;
}

const STATUS_TABS: { id: AcquisitionStatus; label: string }[] = [
  { id: 'suggested', label: 'Suggested' },
  { id: 'saved', label: 'Saved' },
  { id: 'bought', label: 'Bought' },
  { id: 'dismissed', label: 'Dismissed' },
];

function formatPrice(amount: number | null, currency: string): string {
  if (amount === null || !Number.isFinite(amount)) return '';
  const rounded = Math.round(amount).toLocaleString('en-US').replace(/,/g, ' ');
  const cur = (currency || 'KZT').toUpperCase();
  if (cur === 'KZT' || cur === '₸') return `${rounded} ₸`;
  if (cur === 'USD') return `$${rounded}`;
  if (cur === 'EUR') return `€${rounded}`;
  return `${rounded} ${cur}`;
}

function monogramFor(item: AcquisitionItem): string {
  const base = (item.brand || item.name || item.category || '?').trim();
  return base.slice(0, 2).toUpperCase();
}

export function AcquireView({
  garments,
  wearLogs,
  acquisitions,
  preferences,
  onSetStatus,
  onBuy,
  onOpenArchiveItem,
  onToggleMuteGap,
  onAddManualWant,
  onRemoveManualWant,
  onSavePreferences,
}: AcquireViewProps) {
  const [statusFilter, setStatusFilter] = useState<AcquisitionStatus>('suggested');
  const [showMuted, setShowMuted] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  // Manual "Looking for..." form
  const [wantText, setWantText] = useState('');
  const [wantCategory, setWantCategory] = useState<Category | ''>('');
  const [wantBudget, setWantBudget] = useState('');

  // Editable Shopping Profile draft (resets when opened)
  const [city, setCity] = useState(preferences.city);
  const [currency, setCurrency] = useState(preferences.currency);
  const [qualityPriority, setQualityPriority] = useState(preferences.qualityPriority);
  const [budgetNotes, setBudgetNotes] = useState(preferences.budgetNotes);
  const [shopsText, setShopsText] = useState(preferences.preferredShops.join(', '));
  const [sizes, setSizes] = useState<Partial<Record<Category, string>>>(
    preferences.sizesByCategory,
  );

  const openProfile = () => {
    if (!profileOpen) {
      setCity(preferences.city);
      setCurrency(preferences.currency);
      setQualityPriority(preferences.qualityPriority);
      setBudgetNotes(preferences.budgetNotes);
      setShopsText(preferences.preferredShops.join(', '));
      setSizes(preferences.sizesByCategory);
    }
    setProfileOpen((o) => !o);
  };

  const { activeGaps, mutedGaps } = useMemo(
    () =>
      analyzeWardrobeGaps(garments, wearLogs, {
        mutedGapKeys: preferences.mutedGapKeys,
      }),
    [garments, wearLogs, preferences.mutedGapKeys],
  );

  const countsByStatus = useMemo(() => {
    const map: Record<AcquisitionStatus, number> = {
      suggested: 0,
      saved: 0,
      bought: 0,
      dismissed: 0,
    };
    for (const a of acquisitions) {
      if (a.status in map) map[a.status]++;
    }
    return map;
  }, [acquisitions]);

  const visiblePicks = useMemo(
    () =>
      acquisitions
        .filter((a) => a.status === statusFilter)
        .sort((a, b) => (b.checkedAt || b.updatedAt).localeCompare(a.checkedAt || a.updatedAt)),
    [acquisitions, statusFilter],
  );

  const archiveIds = useMemo(
    () => new Set(garments.filter((g) => !g.deletedAt).map((g) => g.id)),
    [garments],
  );

  const handleSubmitWant = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = wantText.trim();
    if (!trimmed) return;
    const parsedBudget = wantBudget.trim() ? Number(wantBudget.replace(/[\s,]/g, '')) : null;
    onAddManualWant({
      text: trimmed,
      category: wantCategory,
      maxBudget: parsedBudget && Number.isFinite(parsedBudget) && parsedBudget > 0 ? parsedBudget : null,
    });
    setWantText('');
    setWantCategory('');
    setWantBudget('');
  };

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    onSavePreferences({
      ...preferences,
      city: city.trim(),
      currency: currency.trim().toUpperCase() || 'KZT',
      qualityPriority: qualityPriority.trim(),
      budgetNotes: budgetNotes.trim(),
      preferredShops: shopsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      sizesByCategory: sizes,
    });
    setProfileOpen(false);
  };

  const currencyLabel = preferences.currency || 'KZT';

  return (
    <main className="closet-container gallery-main acquire-view" aria-label="Acquire">
      <header className="acquire-intro">
        <div>
          <h2 className="acquire-title">Acquire</h2>
          <p className="view-subtitle tabular">
            {activeGaps.length} open {activeGaps.length === 1 ? 'gap' : 'gaps'} ·{' '}
            {countsByStatus.suggested} suggested · {countsByStatus.saved} saved
          </p>
        </div>
        <p className="acquire-hint">
          Ask in chat to audit your closet &amp; hunt real listings.
        </p>
      </header>

      {/* Section 1: Live Gaps & Looking For */}
      <section className="archive-section" aria-labelledby="gaps-heading">
        <header className="section-header">
          <h3 id="gaps-heading" className="section-title">
            Live gaps
          </h3>
          <span className="section-count tabular">{activeGaps.length}</span>
          <div className="section-rule" aria-hidden="true" />
          {mutedGaps.length > 0 && (
            <button
              type="button"
              className="acquire-inline-toggle tabular"
              onClick={() => setShowMuted((s) => !s)}
              aria-expanded={showMuted}
            >
              {showMuted ? <EyeOff size={12} strokeWidth={1.5} /> : <Eye size={12} strokeWidth={1.5} />}
              <span>Muted · {mutedGaps.length}</span>
            </button>
          )}
        </header>

        {activeGaps.length === 0 ? (
          <p className="acquire-empty-line">
            No open structural or rotation gaps right now.
          </p>
        ) : (
          <ul className="gap-list">
            {activeGaps.map((gap) => (
              <li key={gap.key} className="gap-row" data-priority={gap.priority}>
                <div className="gap-main">
                  <div className="gap-title-line">
                    <span className="gap-title">{gap.title}</span>
                    <span className="gap-pill">{gap.suggestedCategory}</span>
                    {gap.kind === 'backup' && (
                      <span className="gap-pill is-accent">Backup</span>
                    )}
                  </div>
                  <p className="gap-reason">{gap.reason}</p>
                  <span className="gap-evidence tabular">{gap.evidence}</span>
                </div>
                <button
                  type="button"
                  className="acquire-ghost-btn"
                  onClick={() => onToggleMuteGap(gap.key)}
                  title="Mute this gap"
                >
                  Mute
                </button>
              </li>
            ))}
          </ul>
        )}

        {showMuted && mutedGaps.length > 0 && (
          <ul className="gap-list is-muted" aria-label="Muted gaps">
            {mutedGaps.map((gap) => (
              <li key={gap.key} className="gap-row">
                <div className="gap-main">
                  <span className="gap-title">{gap.title}</span>
                  <span className="gap-evidence tabular">{gap.evidence}</span>
                </div>
                <button
                  type="button"
                  className="acquire-ghost-btn"
                  onClick={() => onToggleMuteGap(gap.key)}
                >
                  Unmute
                </button>
              </li>
            ))}
          </ul>
        )}

        {/* Inline "Looking for..." manual wants */}
        <div className="wants-block">
          <form className="wants-form" onSubmit={handleSubmitWant}>
            <label htmlFor="manual-want-input" className="sr-only">
              Looking for a specific piece
            </label>
            <input
              id="manual-want-input"
              type="text"
              className="acquire-input wants-text-input"
              placeholder="Looking for… (e.g., charcoal wool overcoat)"
              value={wantText}
              onChange={(e) => setWantText(e.target.value)}
            />
            <select
              aria-label="Category (optional)"
              className="acquire-input wants-cat-select"
              value={wantCategory}
              onChange={(e) => setWantCategory(e.target.value as Category | '')}
            >
              <option value="">Any category</option>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input
              type="number"
              inputMode="numeric"
              min="0"
              aria-label={`Max budget in ${currencyLabel} (optional)`}
              className="acquire-input wants-budget-input tabular"
              placeholder={`Max ${currencyLabel === 'KZT' ? '₸' : currencyLabel}`}
              value={wantBudget}
              onChange={(e) => setWantBudget(e.target.value)}
            />
            <button
              type="submit"
              className="acquire-add-btn"
              disabled={!wantText.trim()}
            >
              <Plus size={14} strokeWidth={1.6} />
              <span>Add</span>
            </button>
          </form>

          {preferences.manualWants.length > 0 && (
            <ul className="wants-list" aria-label="Looking for list">
              {preferences.manualWants.map((want: ManualWant) => (
                <li key={want.id} className="want-chip">
                  <span className="want-text">{want.text}</span>
                  {want.category && <span className="want-meta">{want.category}</span>}
                  {want.maxBudget ? (
                    <span className="want-meta tabular">
                      ≤ {formatPrice(want.maxBudget, currencyLabel)}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="want-remove-btn"
                    aria-label={`Remove ${want.text}`}
                    onClick={() => onRemoveManualWant(want.id)}
                  >
                    <X size={12} strokeWidth={1.6} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Section 2: Shortlist Picks */}
      <section className="archive-section" aria-labelledby="picks-heading">
        <header className="section-header">
          <h3 id="picks-heading" className="section-title">
            Picks
          </h3>
          <span className="section-count tabular">{visiblePicks.length}</span>
          <div className="section-rule" aria-hidden="true" />
        </header>

        <div className="acquire-status-tabs" role="tablist" aria-label="Shortlist status">
          {STATUS_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={statusFilter === t.id}
              className="acquire-status-tab"
              onClick={() => setStatusFilter(t.id)}
            >
              <span>{t.label}</span>
              <span className="tabular acquire-status-count">{countsByStatus[t.id]}</span>
            </button>
          ))}
        </div>

        {visiblePicks.length === 0 ? (
          <div className="acquire-empty-picks">
            <p className="empty-title" style={{ fontSize: 24 }}>
              {statusFilter === 'suggested'
                ? 'No suggested picks yet.'
                : `No ${statusFilter} items.`}
            </p>
            <p className="empty-body">
              {statusFilter === 'suggested'
                ? 'Ask in chat to audit your closet and hunt quality-first pieces from local stores and trusted online shops.'
                : 'Items you move to this list appear here automatically.'}
            </p>
          </div>
        ) : (
          <div className="picks-grid">
            {visiblePicks.map((item) => {
              const safeProductUrl = isSafeHttpUrl(item.productUrl) ? item.productUrl : '';
              const showImg =
                isSafeHttpUrl(item.imageUrl) && !failedImages[item.id];
              const priceLabel = formatPrice(item.price, item.currency || currencyLabel);
              const origLabel =
                item.originalPrice && item.price && item.originalPrice > item.price
                  ? formatPrice(item.originalPrice, item.currency || currencyLabel)
                  : '';
              const hasArchiveLink =
                item.status === 'bought' &&
                Boolean(item.boughtItemId) &&
                archiveIds.has(item.boughtItemId!);

              return (
                <article key={item.id} className="pick-card">
                  <div className="pick-media">
                    {showImg ? (
                      <img
                        src={item.imageUrl}
                        alt={item.name}
                        className="pick-img"
                        referrerPolicy="no-referrer"
                        loading="lazy"
                        decoding="async"
                        onError={() =>
                          setFailedImages((prev) => ({ ...prev, [item.id]: true }))
                        }
                      />
                    ) : (
                      <div className="pick-fallback" aria-hidden="true">
                        <span className="pick-monogram">{monogramFor(item)}</span>
                        <span className="pick-fallback-cat">
                          {item.subcategory || item.category}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="pick-body">
                    <div className="pick-tags">
                      {item.gapReason && (
                        <span className="pick-tag">{item.gapReason}</span>
                      )}
                      {item.marketplaceTier === 'marketplace' && (
                        <span className="pick-tag is-marketplace">Marketplace</span>
                      )}
                      {item.marketplaceTier === 'brand' && (
                        <span className="pick-tag">Brand direct</span>
                      )}
                    </div>

                    <div className="pick-heading">
                      {item.brand && <span className="pick-brand">{item.brand}</span>}
                      <h4 className="pick-name">{item.name}</h4>
                    </div>

                    {(item.material || item.qualityNote) && (
                      <p className="pick-quality">
                        {item.material ? <strong>{item.material}</strong> : null}
                        {item.material && item.qualityNote ? ' — ' : ''}
                        {item.qualityNote}
                      </p>
                    )}

                    <div className="pick-price-row tabular">
                      {priceLabel ? (
                        <span className="pick-price">{priceLabel}</span>
                      ) : (
                        <span className="pick-price-muted">Check shop price</span>
                      )}
                      {origLabel && <span className="pick-orig-price">{origLabel}</span>}
                      {item.discountNote && (
                        <span className="pick-discount">{item.discountNote}</span>
                      )}
                    </div>

                    <div className="pick-meta tabular">
                      <span>{item.shopName || 'Online shop'}</span>
                      {item.sizesAvailable ? (
                        <span> · Sizes {item.sizesAvailable}</span>
                      ) : null}
                      {item.checkedAt ? (
                        <span> · Checked {formatShortDate(item.checkedAt)}</span>
                      ) : null}
                    </div>

                    <div className="pick-actions">
                      {safeProductUrl && (
                        <a
                          href={safeProductUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="acquire-action-btn is-primary"
                        >
                          <ExternalLink size={13} strokeWidth={1.5} />
                          <span>Open shop</span>
                        </a>
                      )}

                      {item.status !== 'bought' && (
                        <button
                          type="button"
                          className="acquire-action-btn"
                          onClick={() => onBuy(item)}
                        >
                          <Check size={13} strokeWidth={1.6} />
                          <span>Bought</span>
                        </button>
                      )}

                      {hasArchiveLink && (
                        <button
                          type="button"
                          className="acquire-action-btn"
                          onClick={() => onOpenArchiveItem(item.boughtItemId!)}
                        >
                          <Archive size={13} strokeWidth={1.5} />
                          <span>View in Archive</span>
                        </button>
                      )}

                      {(item.status === 'suggested' || item.status === 'dismissed') && (
                        <button
                          type="button"
                          className="acquire-action-btn"
                          onClick={() => onSetStatus(item, 'saved')}
                        >
                          <Bookmark size={13} strokeWidth={1.5} />
                          <span>Save</span>
                        </button>
                      )}

                      {item.status === 'saved' && (
                        <button
                          type="button"
                          className="acquire-action-btn"
                          onClick={() => onSetStatus(item, 'suggested')}
                        >
                          <Bookmark size={13} strokeWidth={1.5} fill="currentColor" />
                          <span>Saved</span>
                        </button>
                      )}

                      {item.status !== 'dismissed' && item.status !== 'bought' && (
                        <button
                          type="button"
                          className="acquire-action-btn is-subtle"
                          onClick={() => onSetStatus(item, 'dismissed')}
                          aria-label={`Dismiss ${item.name}`}
                        >
                          <Trash2 size={13} strokeWidth={1.5} />
                          <span>Dismiss</span>
                        </button>
                      )}

                      {item.status === 'dismissed' && (
                        <button
                          type="button"
                          className="acquire-action-btn is-subtle"
                          onClick={() => onSetStatus(item, 'suggested')}
                        >
                          <RotateCcw size={13} strokeWidth={1.5} />
                          <span>Restore</span>
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 3: Collapsible Shopping Profile */}
      <section className="archive-section acquire-profile-section" aria-labelledby="profile-heading">
        <button
          type="button"
          className="acquire-profile-toggle"
          aria-expanded={profileOpen}
          onClick={openProfile}
        >
          <span id="profile-heading" className="section-title">
            Shopping profile
          </span>
          <span className="acquire-profile-summary tabular">
            {[preferences.city, preferences.currency, `${preferences.preferredShops.length} shops`]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <ChevronDown
            size={16}
            strokeWidth={1.5}
            className="acquire-chevron"
            data-open={profileOpen ? 'true' : 'false'}
          />
        </button>

        {profileOpen && (
          <form className="acquire-profile-form" onSubmit={handleSaveProfile}>
            <div className="acquire-profile-grid">
              <label className="acquire-field">
                <span>City</span>
                <input
                  type="text"
                  className="acquire-input"
                  placeholder="Your city"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                />
              </label>
              <label className="acquire-field">
                <span>Currency</span>
                <input
                  type="text"
                  className="acquire-input"
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                />
              </label>
            </div>

            <div className="acquire-sizes-grid">
              {CATEGORIES.map((cat) => (
                <label key={cat} className="acquire-field">
                  <span>{cat} size</span>
                  <input
                    type="text"
                    className="acquire-input"
                    placeholder="—"
                    value={sizes[cat] ?? ''}
                    onChange={(e) =>
                      setSizes((prev) => ({ ...prev, [cat]: e.target.value }))
                    }
                  />
                </label>
              ))}
            </div>

            <label className="acquire-field">
              <span>Preferred shops &amp; platforms (comma-separated)</span>
              <input
                type="text"
                className="acquire-input"
                value={shopsText}
                onChange={(e) => setShopsText(e.target.value)}
              />
            </label>

            <label className="acquire-field">
              <span>Quality priority</span>
              <textarea
                rows={2}
                className="acquire-input acquire-textarea"
                value={qualityPriority}
                onChange={(e) => setQualityPriority(e.target.value)}
              />
            </label>

            <label className="acquire-field">
              <span>Budget notes</span>
              <input
                type="text"
                className="acquire-input"
                value={budgetNotes}
                onChange={(e) => setBudgetNotes(e.target.value)}
              />
            </label>

            <div className="acquire-profile-actions">
              <button type="submit" className="acquire-action-btn is-primary">
                Save profile
              </button>
              <button
                type="button"
                className="acquire-ghost-btn"
                onClick={() => setProfileOpen(false)}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </section>
    </main>
  );
}
