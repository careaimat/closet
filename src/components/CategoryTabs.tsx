import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { TABS, type TabId, type ViewLayout } from '../types/closet.ts';

interface CategoryTabsProps {
  activeTab: TabId;
  counts: Record<TabId, number>;
  onSelectTab: (tab: TabId) => void;
  layout: ViewLayout;
  onLayoutChange: (layout: ViewLayout) => void;
  hasManualOrder: boolean;
  onResetOrder: () => void;
}

export function CategoryTabs({
  activeTab,
  counts,
  onSelectTab,
  layout,
  onLayoutChange,
  hasManualOrder,
  onResetOrder,
}: CategoryTabsProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const ruleRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const prevLeftRef = useRef<number | null>(null);

  const positionRule = useCallback((instant = false) => {
    const list = listRef.current;
    const rule = ruleRef.current;
    const target = tabRefs.current[activeTab];
    if (!list || !rule || !target) return;

    const lr = list.getBoundingClientRect();
    const tr = target.getBoundingClientRect();
    const nextLeft = tr.left - lr.left;
    const nextRight = lr.right - tr.right;
    const prevLeft = prevLeftRef.current ?? nextLeft;
    const goingRight = nextLeft > prevLeft;

    if (instant || prevLeftRef.current === null) {
      rule.style.transition = 'none';
    } else {
      const fast = '180ms cubic-bezier(0.2, 0.9, 0.25, 1)';
      const slow = '310ms cubic-bezier(0.32, 1.18, 0.4, 1) 42ms';
      rule.style.transition = goingRight
        ? `right ${fast}, left ${slow}`
        : `left ${fast}, right ${slow}`;
    }

    rule.style.left = `${nextLeft}px`;
    rule.style.right = `${nextRight}px`;
    prevLeftRef.current = nextLeft;
  }, [activeTab]);

  useLayoutEffect(() => {
    positionRule(false);
  }, [positionRule]);

  useEffect(() => {
    const onResize = () => positionRule(true);
    window.addEventListener('resize', onResize);
    if (document.fonts?.ready) {
      document.fonts.ready.then(() => positionRule(true));
    }
    return () => window.removeEventListener('resize', onResize);
  }, [positionRule]);

  return (
    <nav className="nav-band" aria-label="Wardrobe categories">
      <div className="closet-container nav-inner">
        <div className="tabs-scroll">
          <div className="tabs-list" role="tablist" ref={listRef}>
            {TABS.map((tab) => {
              const selected = activeTab === tab;
              return (
                <button
                  key={tab}
                  ref={(el) => {
                    tabRefs.current[tab] = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className="tab-btn"
                  onClick={() => onSelectTab(tab)}
                >
                  <span>{tab}</span>
                  <span className="tab-count tabular">{counts[tab] ?? 0}</span>
                </button>
              );
            })}
            <div className="tab-glide-rule" ref={ruleRef} aria-hidden="true" />
          </div>
        </div>

        <div className="nav-meta-controls">
          {activeTab === 'Everything' && (
            <div className="layout-toggle" role="group" aria-label="Grid layout">
              <button
                type="button"
                className="text-toggle"
                aria-pressed={layout === 'continuous'}
                onClick={() => onLayoutChange('continuous')}
              >
                Continuous
              </button>
              <button
                type="button"
                className="text-toggle"
                aria-pressed={layout === 'sectioned'}
                onClick={() => onLayoutChange('sectioned')}
              >
                By section
              </button>
            </div>
          )}

          {hasManualOrder ? (
            <button
              type="button"
              className="text-toggle"
              onClick={onResetOrder}
              title="Reset manual override back to dominant luminance order"
            >
              Custom order · Reset
            </button>
          ) : (
            <span className="sort-indicator">Light → Dark</span>
          )}
        </div>
      </div>
    </nav>
  );
}
