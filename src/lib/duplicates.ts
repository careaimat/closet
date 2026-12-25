import type { Category, Garment } from '../types/closet.ts';

export interface DuplicateCandidate {
  name?: string;
  category: Category;
  subcategory: string;
  color: string;
  brand?: string;
  dominantLuminance?: number;
}

export interface DuplicateMatch {
  item: Pick<Garment, 'id' | 'slug' | 'name' | 'category' | 'subcategory' | 'color' | 'brand' | 'dominantLuminance'>;
  score: number;
  reasons: string[];
}

const MAX_LIGHTNESS_DIFF = 4;

function norm(v?: string): string {
  return (v ?? '').trim().toLowerCase();
}

/**
 * CIE lightness (0..100) from linear luminance. Black, charcoal and navy all sit between
 * 0 and 0.08 in luminance but look clearly different, which L* reflects.
 */
function lightness(luminance: number): number {
  return luminance <= 0.008856 ? luminance * 903.3 : 116 * Math.cbrt(luminance) - 16;
}

function tokenOverlap(a: string, b: string): number {
  const ta = new Set(norm(a).split(/[^a-z0-9]+/).filter((t) => t.length >= 3));
  const tb = new Set(norm(b).split(/[^a-z0-9]+/).filter((t) => t.length >= 3));
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const token of ta) {
    if (tb.has(token)) shared++;
  }
  return shared / Math.min(ta.size, tb.size);
}

/**
 * Flags likely duplicate garments (`score >= 65`) based on category, section,
 * color/luminance proximity, brand, and name token overlap.
 */
export function findLikelyDuplicates(
  candidate: DuplicateCandidate,
  existing: Pick<
    Garment,
    'id' | 'slug' | 'name' | 'category' | 'subcategory' | 'color' | 'brand' | 'dominantLuminance' | 'archived'
  >[],
  threshold = 65,
): DuplicateMatch[] {
  const matches: DuplicateMatch[] = [];

  for (const item of existing) {
    if (item.archived) continue;
    let score = 0;
    const reasons: string[] = [];

    if (norm(item.category) === norm(candidate.category)) {
      score += 20;
      if (norm(item.subcategory) === norm(candidate.subcategory)) {
        score += 25;
        reasons.push(`Same category & section (${item.category} · ${item.subcategory})`);
      }
    }

    const sameColor = candidate.color && norm(item.color) === norm(candidate.color);
    const hasLum =
      typeof candidate.dominantLuminance === 'number' &&
      Number.isFinite(candidate.dominantLuminance);
    const lumDiff = hasLum
      ? Math.abs(lightness(item.dominantLuminance) - lightness(candidate.dominantLuminance!))
      : Infinity;

    if (sameColor) {
      score += 30;
      reasons.push(`Matching color (${item.color})`);
    } else if (hasLum && lumDiff <= MAX_LIGHTNESS_DIFF) {
      score += 22;
      reasons.push(
        `Very close tone (L ${candidate.dominantLuminance!.toFixed(2)} vs ${item.dominantLuminance.toFixed(2)})`,
      );
    }

    if (candidate.brand && norm(item.brand) === norm(candidate.brand)) {
      score += 15;
      reasons.push(`Matching brand (${item.brand})`);
    }

    if (candidate.name) {
      const overlap = tokenOverlap(candidate.name, item.name);
      if (overlap >= 0.5) {
        score += 15;
        reasons.push(`Similar title (${item.name})`);
      }
    }

    if (score >= threshold) {
      matches.push({ item, score: Math.min(100, score), reasons });
    }
  }

  return matches.sort((a, b) => b.score - a.score);
}
