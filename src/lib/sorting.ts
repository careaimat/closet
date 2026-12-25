import {
  SUBCATEGORY_ORDER,
  type Category,
  type ClosetFilters,
  type Garment,
  type SortMode,
} from '../types/closet.ts';

const SIX_MONTHS_MS = 183 * 24 * 60 * 60 * 1000;

export function isUnwornSixMonths(garment: Garment, now: Date = new Date()): boolean {
  if (garment.archived) return false;
  if (!garment.lastWorn) return true;
  const wornTime = new Date(garment.lastWorn).getTime();
  if (Number.isNaN(wornTime)) return true;
  return now.getTime() - wornTime >= SIX_MONTHS_MS;
}

export function sortGarments(items: Garment[], mode: SortMode = 'luminance'): Garment[] {
  return [...items].sort((a, b) => {
    if (mode === 'luminance') {
      const aHasManual = typeof a.manualOrder === 'number';
      const bHasManual = typeof b.manualOrder === 'number';
      if (aHasManual && bHasManual && a.manualOrder !== b.manualOrder) {
        return a.manualOrder! - b.manualOrder!;
      }
      if (aHasManual !== bHasManual) {
        return aHasManual ? -1 : 1;
      }
      if (b.dominantLuminance !== a.dominantLuminance) {
        return b.dominantLuminance - a.dominantLuminance;
      }
      return a.name.localeCompare(b.name);
    }

    if (mode === 'recent') {
      const at = a.lastWorn ? new Date(a.lastWorn).getTime() : 0;
      const bt = b.lastWorn ? new Date(b.lastWorn).getTime() : 0;
      return bt - at;
    }

    // 'worn' = most worn first
    if (b.wearCount !== a.wearCount) return b.wearCount - a.wearCount;
    return b.dominantLuminance - a.dominantLuminance;
  });
}

export function filterGarments(
  items: Garment[],
  filters: ClosetFilters,
  now: Date = new Date(),
): Garment[] {
  const q = filters.query.trim().toLowerCase();

  return items.filter((item) => {
    if (filters.showArchived) {
      if (!item.archived) return false;
    } else {
      if (item.archived) return false;
    }

    if (filters.tab !== 'Everything' && item.category !== filters.tab) {
      return false;
    }

    if (filters.color && item.color.toLowerCase() !== filters.color.toLowerCase()) {
      return false;
    }

    if (filters.brand && item.brand.toLowerCase() !== filters.brand.toLowerCase()) {
      return false;
    }

    if (filters.season) {
      const matchesSeason =
        item.seasons.includes(filters.season) ||
        (filters.season !== 'All-Season' && item.seasons.includes('All-Season'));
      if (!matchesSeason) return false;
    }

    if (filters.occasion && !item.occasions.includes(filters.occasion)) {
      return false;
    }

    if (filters.unwornSixMonths && !isUnwornSixMonths(item, now)) {
      return false;
    }

    if (q) {
      const haystack = [
        item.name,
        item.description,
        item.brand,
        item.color,
        item.material,
        item.category,
        item.subcategory,
        item.notes,
        item.seasons.join(' '),
        item.occasions.join(' '),
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });
}

export interface GarmentSection {
  key: string;
  title: string;
  items: Garment[];
}

export function groupBySubcategory(items: Garment[], categoryFilter?: Category): GarmentSection[] {
  const buckets = new Map<string, Garment[]>();
  for (const item of items) {
    const key = categoryFilter ? item.subcategory : `${item.category}:${item.subcategory}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.push(item);
    } else {
      buckets.set(key, [item]);
    }
  }

  const orderIndex = (cat: Category, sub: string): number => {
    const catRank = ['Outerwear', 'Tops', 'Bottoms', 'Shoes', 'Accessories'].indexOf(cat);
    const subRank = SUBCATEGORY_ORDER[cat].indexOf(sub);
    return catRank * 100 + (subRank === -1 ? 99 : subRank);
  };

  return [...buckets.entries()]
    .map(([key, sectionItems]) => {
      const first = sectionItems[0];
      return {
        key,
        title: first.subcategory,
        order: orderIndex(first.category, first.subcategory),
        items: sortGarments(sectionItems, 'luminance'),
      };
    })
    .sort((a, b) => a.order - b.order)
    .map(({ key, title, items: sortedItems }) => ({ key, title, items: sortedItems }));
}

export function getScalePreset(item: Garment): string {
  const sub = item.subcategory.toLowerCase();
  if (item.category === 'Outerwear') {
    return sub.includes('coat') ? 'coat' : 'jacket';
  }
  if (item.category === 'Bottoms') return 'bottom';
  if (item.category === 'Tops') return 'top';
  if (item.category === 'Shoes') return 'shoe';
  if (sub.includes('bag') || sub.includes('tote')) return 'bag';
  if (sub.includes('scarf') || sub.includes('scarves')) return 'scarf';
  return 'accessory';
}

export function formatShortDate(iso: string | null): string {
  if (!iso) return 'Never worn';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function daysSinceLabel(iso: string | null, now: Date = new Date()): string {
  if (!iso) return 'Unworn';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const days = Math.max(0, Math.floor((now.getTime() - d.getTime()) / (24 * 60 * 60 * 1000)));
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  const years = Math.floor(days / 365);
  return `${years}y ago`;
}
