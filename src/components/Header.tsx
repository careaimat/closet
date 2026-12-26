import { useEffect, useRef, useState } from 'react';
import { Cloud, Download, MoreHorizontal, Search, SlidersHorizontal, X } from 'lucide-react';
import type { SyncStatus, WorkspaceView } from '../types/closet.ts';

const WORKSPACE_VIEWS: { id: WorkspaceView; label: string }[] = [
  { id: 'archive', label: 'Archive' },
  { id: 'today', label: 'Today' },
  { id: 'outfits', label: 'Outfits' },
  { id: 'style', label: 'Style me' },
  { id: 'history', label: 'History' },
  { id: 'acquisitions', label: 'Acquire' },
];

interface HeaderProps {
  activeView: WorkspaceView;
  onSelectView: (view: WorkspaceView) => void;
  visibleCount: number;
  totalActiveCount: number;
  query: string;
  onQueryChange: (q: string) => void;
  filtersOpen: boolean;
  activeFilterCount: number;
  onToggleFilters: () => void;
  outfitTrayCount: number;
  hasDemoItems: boolean;
  syncStatus: SyncStatus;
  pendingCount: number;
  exportLabel: string | null;
  onOpenCloud: () => void;
  onExportBackup: () => void;
  onWipeDemo: () => void;
  onRestoreDemo: () => void;
  searchOpen: boolean;
  onSearchOpenChange: (open: boolean) => void;
}

export function Header({
  activeView,
  onSelectView,
  visibleCount,
  totalActiveCount,
  query,
  onQueryChange,
  filtersOpen,
  activeFilterCount,
  onToggleFilters,
  outfitTrayCount,
  hasDemoItems,
  syncStatus,
  pendingCount,
  exportLabel,
  onOpenCloud,
  onExportBackup,
  onWipeDemo,
  onRestoreDemo,
  searchOpen,
  onSearchOpenChange,
}: HeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuAnchorRef = useRef<HTMLDivElement>(null);
  const holdFillRef = useRef<HTMLSpanElement>(null);
  const holdBtnRef = useRef<HTMLButtonElement>(null);
  const holdStateRef = useRef({ progress: 0, holding: false, last: 0, raf: 0 });

  useEffect(() => {
    if (searchOpen) inputRef.current?.focus();
  }, [searchOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (activeView !== 'archive') return;
      const target = e.target as HTMLElement | null;
      const inField =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (e.key === '/' && !inField && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        onSearchOpenChange(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeView, onSearchOpenChange]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuAnchorRef.current && !menuAnchorRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const renderHold = () => {
    if (holdFillRef.current) {
      holdFillRef.current.style.transform = `scaleX(${holdStateRef.current.progress})`;
    }
    if (holdBtnRef.current) {
      holdBtnRef.current.setAttribute(
        'aria-valuenow',
        String(Math.round(holdStateRef.current.progress * 100)),
      );
    }
  };

  const stepHold = (now: number) => {
    const s = holdStateRef.current;
    const dt = s.last ? now - s.last : 16;
    s.last = now;
    if (s.holding) {
      s.progress = Math.min(1, s.progress + dt / 1100);
      renderHold();
      if (s.progress >= 1) {
        s.holding = false;
        s.raf = 0;
        s.last = 0;
        s.progress = 0;
        renderHold();
        setMenuOpen(false);
        onWipeDemo();
        return;
      }
    } else {
      s.progress = Math.max(0, s.progress - dt / 300);
      renderHold();
      if (s.progress <= 0) {
        s.raf = 0;
        s.last = 0;
        return;
      }
    }
    s.raf = requestAnimationFrame(stepHold);
  };

  const startHold = () => {
    const s = holdStateRef.current;
    s.holding = true;
    if (!s.raf) s.raf = requestAnimationFrame(stepHold);
  };

  const stopHold = () => {
    const s = holdStateRef.current;
    s.holding = false;
    if (!s.raf && s.progress > 0) s.raf = requestAnimationFrame(stepHold);
  };

  useEffect(() => {
    return () => {
      if (holdStateRef.current.raf) cancelAnimationFrame(holdStateRef.current.raf);
    };
  }, []);

  const countLabel =
    visibleCount === totalActiveCount
      ? `${totalActiveCount} ${totalActiveCount === 1 ? 'piece' : 'pieces'}`
      : `${visibleCount} of ${totalActiveCount}`;

  const syncLabel =
    syncStatus === 'syncing'
      ? 'Syncing…'
      : syncStatus === 'synced'
        ? pendingCount > 0
          ? `Synced · ${pendingCount} queued`
          : 'Synced'
        : syncStatus === 'offline'
          ? pendingCount > 0
            ? `Offline · ${pendingCount} queued`
            : 'Offline'
          : syncStatus === 'error'
            ? 'Sync paused'
            : hasDemoItems
              ? 'Demo'
              : 'Local';

  const syncDotClass =
    syncStatus === 'syncing'
      ? 'sync-dot is-syncing'
      : syncStatus === 'offline' || syncStatus === 'error'
        ? 'sync-dot is-warning'
        : 'sync-dot';

  return (
    <header className="site-header">
      <div className="closet-container header-inner">
        <div className="brand-group">
          <button
            type="button"
            className="brand-title-btn"
            onClick={() => onSelectView('archive')}
          >
            <h1 className="brand-title">PJ’s Closet</h1>
          </button>
          <div
            className="brand-meta"
            data-attention={syncStatus === 'offline' || syncStatus === 'error' ? 'true' : undefined}
          >
            <span className="tabular brand-count">{countLabel}</span>
            <span className="brand-count" aria-hidden="true">·</span>
            <button
              type="button"
              className="sync-status-btn"
              onClick={onOpenCloud}
              title="Open private cloud sync settings"
            >
              <span className={syncDotClass} aria-hidden="true" />
              <span>{syncLabel}</span>
            </button>
          </div>
        </div>

        <nav className="workspace-nav workspace-nav-desktop" aria-label="Workspace">
          {WORKSPACE_VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              className="workspace-link"
              aria-current={activeView === v.id ? 'page' : undefined}
              onClick={() => onSelectView(v.id)}
            >
              {v.label}
            </button>
          ))}
        </nav>

        <div className="header-actions">
          {outfitTrayCount > 0 && (
            <button
              type="button"
              className="tray-indicator tabular"
              onClick={() => onSelectView('outfits')}
              title="Open Outfit Canvas with staged items"
            >
              Look · {outfitTrayCount}
            </button>
          )}

          {activeView === 'archive' && (
            <>
              <div className="search-shell" data-open={searchOpen ? 'true' : 'false'}>
                <button
                  type="button"
                  className="search-toggle"
                  aria-label={searchOpen ? 'Close search' : 'Search archive (/)'}
                  aria-expanded={searchOpen}
                  onClick={() => {
                    if (searchOpen && !query) {
                      onSearchOpenChange(false);
                    } else {
                      onSearchOpenChange(true);
                      inputRef.current?.focus();
                    }
                  }}
                >
                  <Search size={15} strokeWidth={1.4} />
                </button>
                <div className="search-input-wrap">
                  <label htmlFor="closet-search" className="sr-only">
                    Search garments
                  </label>
                  <input
                    ref={inputRef}
                    id="closet-search"
                    type="search"
                    className="search-input"
                    placeholder="Search piece, brand, fabric…"
                    value={query}
                    onChange={(e) => onQueryChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        if (query) onQueryChange('');
                        else onSearchOpenChange(false);
                      }
                    }}
                  />
                  {searchOpen && (
                    <button
                      type="button"
                      className="search-clear"
                      aria-label={query ? 'Clear search' : 'Close search'}
                      onClick={() => {
                        if (query) {
                          onQueryChange('');
                          inputRef.current?.focus();
                        } else {
                          onSearchOpenChange(false);
                        }
                      }}
                    >
                      <X size={13} strokeWidth={1.5} />
                    </button>
                  )}
                </div>
              </div>

              <button
                type="button"
                className="header-btn"
                aria-expanded={filtersOpen}
                aria-controls="closet-filter-bar"
                data-active={activeFilterCount > 0 ? 'true' : 'false'}
                onClick={onToggleFilters}
              >
                <SlidersHorizontal size={14} strokeWidth={1.4} />
                <span>
                  Filter
                  {activeFilterCount > 0 ? (
                    <span className="tabular"> · {activeFilterCount}</span>
                  ) : null}
                </span>
              </button>
            </>
          )}

          <div className="menu-anchor" ref={menuAnchorRef}>
            <button
              type="button"
              className="header-btn header-icon-btn"
              aria-label="Archive options"
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              <MoreHorizontal size={16} strokeWidth={1.4} />
            </button>

            <div
              className="origin-menu"
              role="menu"
              data-open={menuOpen ? 'true' : 'false'}
            >
              <button
                type="button"
                role="menuitem"
                className="menu-action"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenCloud();
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <Cloud size={14} strokeWidth={1.4} />
                  Cloud sync
                </span>
                <span style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
                  {syncStatus === 'local' ? 'Off' : syncStatus === 'synced' ? 'Live' : syncStatus}
                </span>
              </button>

              <button
                type="button"
                role="menuitem"
                className="menu-action"
                style={{ marginBottom: 8, borderBottom: '1px solid var(--hairline)', paddingBottom: 10 }}
                disabled={Boolean(exportLabel)}
                onClick={() => {
                  setMenuOpen(false);
                  onExportBackup();
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <Download size={14} strokeWidth={1.4} />
                  {exportLabel ?? 'Export backup (.zip)'}
                </span>
              </button>

              <p className="menu-caption">
                Demo wardrobe items are isolated from your personal pieces and can be removed in one hold.
              </p>

              {hasDemoItems ? (
                <button
                  ref={holdBtnRef}
                  type="button"
                  role="progressbar"
                  aria-label="Hold for one second to wipe demo archive"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={0}
                  className="hold-btn"
                  onPointerDown={startHold}
                  onPointerUp={stopHold}
                  onPointerLeave={stopHold}
                  onPointerCancel={stopHold}
                  onKeyDown={(e) => {
                    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                      e.preventDefault();
                      startHold();
                    }
                  }}
                  onKeyUp={(e) => {
                    if (e.key === ' ' || e.key === 'Enter') stopHold();
                  }}
                >
                  <span ref={holdFillRef} className="hold-fill" aria-hidden="true" />
                  <span className="hold-label">Hold to wipe demo archive</span>
                </button>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  className="menu-action"
                  onClick={() => {
                    setMenuOpen(false);
                    onRestoreDemo();
                  }}
                >
                  <span>Restore demo wardrobe</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Slim mobile workspace switcher */}
      <nav className="closet-container workspace-nav workspace-nav-mobile" aria-label="Workspace">
        {WORKSPACE_VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            className="workspace-link"
            aria-current={activeView === v.id ? 'page' : undefined}
            onClick={() => onSelectView(v.id)}
          >
            {v.label}
          </button>
        ))}
      </nav>
    </header>
  );
}
