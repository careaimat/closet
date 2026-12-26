import {
  DEFAULT_PREFERENCES,
  type Category,
  type Garment,
  type ManualWant,
  type Occasion,
  type Season,
  type WardrobeGap,
  type WardrobePreferences,
  type WearLogEntry,
} from '../types/closet.ts';

const SEASONS_CHECK: Season[] = ['Winter', 'Autumn', 'Spring', 'Summer'];

export function isSafeHttpUrl(value: string | undefined | null): boolean {
  if (!value || typeof value !== 'string') return false;
  return /^https?:\/\//i.test(value.trim());
}

/**
 * Resolves the best display image for a garment, preferring local/Drive cutouts
 * and falling back to an external retailer preview URL for Bought placeholders.
 */
export function resolveGarmentImage(
  garment: Pick<Garment, 'thumbUrl' | 'fullUrl' | 'externalImageUrl'>,
  highResOverride?: string | null,
): { src: string; isExternal: boolean } {
  const local = highResOverride || garment.thumbUrl || garment.fullUrl;
  if (local) return { src: local, isExternal: false };
  if (isSafeHttpUrl(garment.externalImageUrl)) {
    return { src: garment.externalImageUrl!.trim(), isExternal: true };
  }
  return { src: '', isExternal: false };
}

function parseMaybeJson<T>(raw: unknown, fallback: T): T {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'string') return raw as T;
  if (!raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Merges raw Google Sheets Preferences rows into a typed WardrobePreferences object. */
export function normalizePreferences(raw: unknown): WardrobePreferences {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const profileRaw = parseMaybeJson<Record<string, unknown>>(src.shopping_profile, {});
  const profile =
    profileRaw && typeof profileRaw === 'object' ? profileRaw : (src as Record<string, unknown>);

  const mutedRaw =
    src.muted_gaps !== undefined
      ? parseMaybeJson<unknown>(src.muted_gaps, [])
      : Array.isArray(src.mutedGapKeys)
        ? src.mutedGapKeys
        : [];
  const mutedGapKeys = Array.isArray(mutedRaw)
    ? mutedRaw.map((k) => String(k)).filter(Boolean)
    : [];

  const wantsRaw =
    src.manual_wants !== undefined
      ? parseMaybeJson<unknown>(src.manual_wants, [])
      : Array.isArray(src.manualWants)
        ? src.manualWants
        : [];
  const manualWants: ManualWant[] = Array.isArray(wantsRaw)
    ? wantsRaw
        .filter((w): w is Record<string, unknown> => Boolean(w) && typeof w === 'object' && Boolean((w as Record<string, unknown>).text))
        .map((w) => ({
          id: String(w.id || ''),
          text: String(w.text || '').trim(),
          category: (typeof w.category === 'string' ? w.category : '') as Category | '',
          maxBudget:
            typeof w.maxBudget === 'number' && Number.isFinite(w.maxBudget)
              ? w.maxBudget
              : null,
          createdAt: String(w.createdAt || ''),
        }))
        .filter((w) => w.id && w.text)
    : [];

  const shopsRaw =
    profile.preferredShops !== undefined ? profile.preferredShops : src.preferredShops;
  const preferredShops = Array.isArray(shopsRaw)
    ? shopsRaw.map((s) => String(s).trim()).filter(Boolean)
    : typeof shopsRaw === 'string' && shopsRaw.trim()
      ? shopsRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [...DEFAULT_PREFERENCES.preferredShops];

  const sizesSrc = (profile.sizesByCategory ?? src.sizesByCategory) as
    | Partial<Record<Category, string>>
    | undefined;
  const sizesByCategory: Partial<Record<Category, string>> = {
    ...DEFAULT_PREFERENCES.sizesByCategory,
    ...(sizesSrc && typeof sizesSrc === 'object' ? sizesSrc : {}),
  };

  return {
    city: String(profile.city ?? src.city ?? DEFAULT_PREFERENCES.city).trim() || DEFAULT_PREFERENCES.city,
    currency:
      String(profile.currency ?? src.currency ?? DEFAULT_PREFERENCES.currency).trim() ||
      DEFAULT_PREFERENCES.currency,
    sizesByCategory,
    preferredShops,
    budgetNotes: String(
      profile.budgetNotes ?? src.budgetNotes ?? DEFAULT_PREFERENCES.budgetNotes,
    ).trim(),
    qualityPriority: String(
      profile.qualityPriority ?? src.qualityPriority ?? DEFAULT_PREFERENCES.qualityPriority,
    ).trim(),
    mutedGapKeys,
    manualWants,
  };
}

/** Splits WardrobePreferences back into the 3 Sheet Preferences keys. */
export function preferencesProfilePayload(prefs: WardrobePreferences) {
  return {
    city: prefs.city,
    currency: prefs.currency,
    sizesByCategory: prefs.sizesByCategory,
    preferredShops: prefs.preferredShops,
    budgetNotes: prefs.budgetNotes,
    qualityPriority: prefs.qualityPriority,
  };
}

function coversSeason(g: Garment, season: Season): boolean {
  return g.seasons.includes('All-Season') || g.seasons.includes(season);
}

function coversAnyOccasion(g: Garment, occasions: Occasion[]): boolean {
  return occasions.some((o) => g.occasions.includes(o));
}

function isWinterCoat(g: Garment): boolean {
  if (g.category !== 'Outerwear') return false;
  const sub = g.subcategory.toLowerCase();
  const text = `${g.name} ${g.description}`.toLowerCase();
  const isCoat = sub === 'coats' || sub === 'coat' || /\b(overcoat|coat|parka|puffer|trench)\b/.test(text);
  return isCoat && coversSeason(g, 'Winter');
}

const PRIORITY_RANK: Record<WardrobeGap['priority'], number> = {
  high: 0,
  medium: 1,
  low: 2,
};

/**
 * Computes balanced, deduplicated wardrobe gaps directly from active pieces and wear logs.
 * Shared identically between the React UI (AcquireView) and Node CLI (`closet-cloud.mjs audit`).
 */
export function analyzeWardrobeGaps(
  garments: Garment[],
  _wearLogs: WearLogEntry[],
  options: { mutedGapKeys?: string[] } = {},
): { activeGaps: WardrobeGap[]; mutedGaps: WardrobeGap[]; toneHints: string[] } {
  const active = garments.filter((g) => !g.archived && !g.deletedAt);
  const mutedSet = new Set(options.mutedGapKeys ?? []);
  const gaps: WardrobeGap[] = [];
  const toneHints: string[] = [];

  if (active.length === 0) {
    return { activeGaps: [], mutedGaps: [], toneHints: [] };
  }

  // 1. Workhorse backups (8+ wears or condition === 'Worn', no similar sibling within ±0.18 L)
  for (const g of active) {
    const needsBackup = g.wearCount >= 8 || g.condition === 'Worn';
    if (!needsBackup) continue;
    const hasSibling = active.some(
      (other) =>
        other.id !== g.id &&
        other.category === g.category &&
        other.subcategory.toLowerCase() === g.subcategory.toLowerCase() &&
        Math.abs((other.dominantLuminance ?? 0.25) - (g.dominantLuminance ?? 0.25)) <= 0.18,
    );
    if (!hasSibling) {
      const reason =
        g.condition === 'Worn'
          ? `Condition marked Worn with no similar ${g.subcategory.toLowerCase()} backup.`
          : `Worn ${g.wearCount} times with no similar ${g.subcategory.toLowerCase()} backup.`;
      gaps.push({
        key: `backup:${g.id}`,
        kind: 'backup',
        priority: 'high',
        title: `Backup for ${g.name}`,
        reason,
        evidence: `${g.category} · ${g.subcategory} · ${g.wearCount} wears · ${g.condition}`,
        suggestedCategory: g.category,
        suggestedSubcategory: g.subcategory,
        relatedItemId: g.id,
      });
    }
  }

  // 2. Deduplicated Occasion × Season bottlenecks (Balanced: 2+ Everyday/Work/Dinner, 1+ Formal)
  const smartOuterwear = active.filter(
    (g) => g.category === 'Outerwear' && coversAnyOccasion(g, ['Work', 'Dinner', 'Formal']),
  );
  if (smartOuterwear.length === 0 && active.length >= 5) {
    const totalOw = active.filter((g) => g.category === 'Outerwear').length;
    gaps.push({
      key: 'thin:Outerwear:Smart',
      kind: 'occasion',
      priority: 'high',
      title: 'Tailored or smart outerwear',
      reason: 'No outerwear works for Work, Dinner, or Formal settings.',
      evidence: `0 smart options (${totalOw} casual outerwear active)`,
      suggestedCategory: 'Outerwear',
      suggestedSubcategory: 'Coats',
    });
  }

  const smartShoes = active.filter(
    (g) => g.category === 'Shoes' && coversAnyOccasion(g, ['Dinner', 'Formal']),
  );
  if (smartShoes.length === 0 && active.length >= 5) {
    const totalShoes = active.filter((g) => g.category === 'Shoes').length;
    gaps.push({
      key: 'thin:Shoes:Smart',
      kind: 'occasion',
      priority: 'high',
      title: 'Smart or dress footwear',
      reason: 'No shoes tagged for Dinner or Formal occasions.',
      evidence: `0 dress/smart options (${totalShoes} shoes active)`,
      suggestedCategory: 'Shoes',
      suggestedSubcategory: 'Loafers',
    });
  }

  const smartBottoms = active.filter(
    (g) => g.category === 'Bottoms' && coversAnyOccasion(g, ['Work', 'Dinner']),
  );
  if (smartBottoms.length < 2 && active.length >= 5) {
    const totalBottoms = active.filter((g) => g.category === 'Bottoms').length;
    gaps.push({
      key: 'thin:Bottoms:Smart',
      kind: 'occasion',
      priority: smartBottoms.length === 0 ? 'high' : 'medium',
      title: 'Smart trousers for rotation',
      reason:
        smartBottoms.length === 0
          ? 'No bottoms available for Work or Dinner.'
          : 'Only 1 bottom covers Work and Dinner — thin rotation.',
      evidence: `${smartBottoms.length}/2 smart bottoms (${totalBottoms} bottoms total)`,
      suggestedCategory: 'Bottoms',
      suggestedSubcategory: 'Trousers',
    });
  }

  const formalTops = active.filter(
    (g) => g.category === 'Tops' && g.occasions.includes('Formal'),
  );
  if (formalTops.length < 1 && active.length >= 5) {
    gaps.push({
      key: 'thin:Tops:Formal',
      kind: 'occasion',
      priority: 'medium',
      title: 'Formal shirt or top',
      reason: 'No top is tagged for Formal occasions.',
      evidence: '0 Formal tops active',
      suggestedCategory: 'Tops',
      suggestedSubcategory: 'Shirts',
    });
  }

  const formalBottoms = active.filter(
    (g) => g.category === 'Bottoms' && g.occasions.includes('Formal'),
  );
  if (formalBottoms.length < 1 && smartBottoms.length >= 2 && active.length >= 5) {
    gaps.push({
      key: 'thin:Bottoms:Formal',
      kind: 'occasion',
      priority: 'medium',
      title: 'Formal trousers',
      reason: 'No trousers are tagged for Formal occasions.',
      evidence: '0 Formal bottoms active',
      suggestedCategory: 'Bottoms',
      suggestedSubcategory: 'Trousers',
    });
  }

  // Everyday per-season checks collapsed by category so repeated seasons emit one clean gap
  const everydayCategories: { cat: Category; min: number; seasons: Season[]; sub: string }[] = [
    { cat: 'Tops', min: 2, seasons: SEASONS_CHECK, sub: 'T-Shirts' },
    { cat: 'Bottoms', min: 2, seasons: SEASONS_CHECK, sub: 'Trousers' },
    { cat: 'Shoes', min: 1, seasons: SEASONS_CHECK, sub: 'Sneakers' },
    { cat: 'Outerwear', min: 1, seasons: ['Winter', 'Autumn'], sub: 'Jackets' },
  ];
  for (const check of everydayCategories) {
    const failingSeasons = check.seasons.filter((season) => {
      const count = active.filter(
        (g) => g.category === check.cat && coversSeason(g, season) && g.occasions.includes('Everyday'),
      ).length;
      return count < check.min;
    });
    if (failingSeasons.length > 0 && active.length >= 5) {
      gaps.push({
        key: `thin:${check.cat}:Everyday`,
        kind: 'occasion',
        priority: failingSeasons.includes('Winter') ? 'high' : 'medium',
        title: `Everyday ${check.cat.toLowerCase()} coverage`,
        reason: `Under ${check.min} option${check.min > 1 ? 's' : ''} for Everyday in ${failingSeasons.join(', ')}.`,
        evidence: `${failingSeasons.length} season${failingSeasons.length > 1 ? 's' : ''} below ${check.min} active`,
        suggestedCategory: check.cat,
        suggestedSubcategory: check.sub,
      });
    }
  }

  // 3. Key Staples (winter coat + footwear count)
  const winterCoats = active.filter(isWinterCoat);
  if (winterCoats.length === 0 && active.length >= 5) {
    gaps.push({
      key: 'staple:WinterCoat',
      kind: 'staple',
      priority: 'high',
      title: 'Cold-weather winter coat',
      reason: 'No coat, overcoat, or parka for cold winters.',
      evidence: `0 coats active (${active.filter((g) => g.category === 'Outerwear').length} jackets)`,
      suggestedCategory: 'Outerwear',
      suggestedSubcategory: 'Coats',
    });
  }

  const allShoes = active.filter((g) => g.category === 'Shoes');
  if (allShoes.length <= 2 && active.length >= 8) {
    gaps.push({
      key: 'staple:Shoes',
      kind: 'staple',
      priority: 'medium',
      title: 'Expand footwear rotation',
      reason: 'Only two or fewer active pairs of shoes limits daily rotation and rest days.',
      evidence: `${allShoes.length} active pair${allShoes.length === 1 ? '' : 's'}`,
      suggestedCategory: 'Shoes',
      suggestedSubcategory: 'Loafers',
    });
  }

  // 4. Soft chat-only tone hints (not pushed to active UI gaps)
  if (allShoes.length >= 2 && allShoes.every((g) => (g.dominantLuminance ?? 0.25) < 0.08)) {
    toneHints.push('All active footwear is dark — a light/stone sneaker or brown loafer would widen outfit contrast.');
  }
  const allBottoms = active.filter((g) => g.category === 'Bottoms');
  const lightBottoms = allBottoms.filter((g) => (g.dominantLuminance ?? 0.25) >= 0.25);
  if (allBottoms.length >= 4 && lightBottoms.length <= 1) {
    toneHints.push(
      `Only ${lightBottoms.length} of ${allBottoms.length} active bottoms is light-toned — stone, ecru, or khaki trousers would balance dark tops.`,
    );
  }
  const allOuterwear = active.filter((g) => g.category === 'Outerwear');
  if (allOuterwear.length >= 2 && allOuterwear.every((g) => (g.dominantLuminance ?? 0.25) < 0.15)) {
    toneHints.push('All active outerwear is dark/mid-tone — a camel, stone, or olive coat would break up monochrome winter looks.');
  }

  const sorted = [...gaps].sort(
    (a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.title.localeCompare(b.title),
  );
  return {
    activeGaps: sorted.filter((g) => !mutedSet.has(g.key)),
    mutedGaps: sorted.filter((g) => mutedSet.has(g.key)),
    toneHints,
  };
}
