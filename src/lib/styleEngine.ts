import type {
  CanvasItemPlacement,
  Garment,
  Occasion,
  Season,
  StyleOutfitSuggestion,
  WeatherSnapshot,
} from '../types/closet.ts';

function wmoCondition(code: number): string {
  if (code === 0) return 'Clear';
  if (code <= 3) return 'Partly cloudy';
  if (code <= 48) return 'Overcast / fog';
  if (code <= 57) return 'Light drizzle';
  if (code <= 67) return 'Rain';
  if (code <= 77) return 'Snow';
  if (code <= 82) return 'Showers';
  if (code <= 86) return 'Snow showers';
  return 'Storm';
}

export async function fetchCurrentWeather(): Promise<WeatherSnapshot> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    throw new Error('Geolocation unavailable in this browser');
  }
  const coords = await new Promise<GeolocationCoordinates>((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve(pos.coords),
      (err) => reject(new Error(err.message || 'Location permission declined')),
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 600000 },
    );
  });

  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${coords.latitude.toFixed(3)}` +
    `&longitude=${coords.longitude.toFixed(3)}&current=temperature_2m,weather_code`;

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Weather lookup failed (${res.status})`);
  const data = (await res.json()) as {
    current?: { temperature_2m?: number; weather_code?: number };
  };
  if (typeof data.current?.temperature_2m !== 'number') {
    throw new Error('Weather data is unavailable right now'); // not "0°C"
  }
  const temp = Math.round(data.current.temperature_2m);
  const condition = wmoCondition(Number(data.current?.weather_code ?? 0));
  return {
    summary: `${temp}°C · ${condition}`,
    tempC: temp,
    condition,
    source: 'open-meteo',
  };
}

/**
 * Fetches today's daytime (08:00–22:00) feels-like low/high and precipitation chance
 * for a saved city via free Open-Meteo geocoding + forecast (no API key).
 */
export async function fetchCityDailyWeather(city: string): Promise<WeatherSnapshot> {
  const query = city.trim();
  if (!query) throw new Error('Enter a city name');
  const geoUrl =
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}` +
    '&count=1&language=en&format=json';
  const geoRes = await fetch(geoUrl);
  if (!geoRes.ok) throw new Error(`City lookup failed (${geoRes.status})`);
  const geo = (await geoRes.json()) as {
    results?: { latitude: number; longitude: number; name: string }[];
  };
  const place = geo.results?.[0];
  if (!place) throw new Error(`Could not find “${query}”`);

  const fcUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude.toFixed(3)}` +
    `&longitude=${place.longitude.toFixed(3)}` +
    '&hourly=apparent_temperature,precipitation_probability,weather_code&timezone=auto&forecast_days=1';
  const fcRes = await fetch(fcUrl);
  if (!fcRes.ok) throw new Error(`Forecast unavailable (${fcRes.status})`);
  const data = (await fcRes.json()) as {
    hourly?: {
      apparent_temperature?: number[];
      precipitation_probability?: number[];
      weather_code?: number[];
    };
  };
  const temps = (data.hourly?.apparent_temperature ?? []).slice(8, 23).filter((n) => Number.isFinite(n));
  const precips = (data.hourly?.precipitation_probability ?? []).slice(8, 23).filter((n) => Number.isFinite(n));
  const codes = (data.hourly?.weather_code ?? []).slice(8, 23).filter((n) => Number.isFinite(n));
  if (temps.length === 0) throw new Error('Forecast data unavailable right now');

  const low = Math.round(Math.min(...temps));
  const high = Math.round(Math.max(...temps));
  const maxPrecip = precips.length ? Math.round(Math.max(...precips)) : 0;
  const worstCode = codes.length ? Math.max(...codes) : 0;
  const condition = wmoCondition(worstCode);
  const midTemp = Math.round((low + high) / 2);

  return {
    summary: `Feels ${low}° to ${high}°C · ${condition}${maxPrecip >= 30 ? ` (${maxPrecip}%)` : ''}`,
    tempC: midTemp,
    feelsLikeLowC: low,
    feelsLikeHighC: high,
    precipChance: maxPrecip,
    city: place.name,
    condition,
    source: 'open-meteo',
  };
}

export function pickTodayQuietNudge(
  garments: Garment[],
  lookItemIds: string[],
  now: Date = new Date(),
): string | null {
  const members = lookItemIds
    .map((id) => garments.find((g) => g.id === id))
    .filter((g): g is Garment => Boolean(g));
  if (members.length === 0) return null;

  const oldest = [...members].sort((a, b) =>
    (a.lastWorn ?? '0000').localeCompare(b.lastWorn ?? '0000'),
  )[0];
  if (!oldest) return null;
  if (!oldest.lastWorn) return `Unworn piece: ${oldest.name}`;

  const m = oldest.lastWorn.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(oldest.lastWorn);
  if (Number.isNaN(d.getTime())) return null;
  const days = Math.round((now.getTime() - d.getTime()) / (24 * 60 * 60 * 1000));
  if (days >= 45) {
    const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return `Not worn since ${label} — ${oldest.name}`;
  }
  return null;
}

/**
 * Arranges garments into a balanced editorial flat-lay on normalized 0..100 coordinates.
 */
export function autoArrangeCanvas(garments: Garment[]): CanvasItemPlacement[] {
  const byCat = {
    Outerwear: garments.filter((g) => g.category === 'Outerwear'),
    Tops: garments.filter((g) => g.category === 'Tops'),
    Bottoms: garments.filter((g) => g.category === 'Bottoms'),
    Shoes: garments.filter((g) => g.category === 'Shoes'),
    Accessories: garments.filter((g) => g.category === 'Accessories'),
  };

  const placements: CanvasItemPlacement[] = [];
  let z = 1;

  byCat.Bottoms.forEach((g, i) => {
    placements.push({
      garmentId: g.id,
      x: byCat.Outerwear.length ? 64 + i * 5 : 54 + i * 6,
      y: 67 + i * 3,
      scale: 0.96,
      zIndex: z++,
    });
  });

  byCat.Outerwear.forEach((g, i) => {
    placements.push({
      garmentId: g.id,
      x: 26 + i * 8,
      y: 44 + i * 4,
      scale: 1.05,
      zIndex: z++,
    });
  });

  byCat.Tops.forEach((g, i) => {
    placements.push({
      garmentId: g.id,
      x: byCat.Outerwear.length ? 65 - i * 6 : 42 + i * 10,
      y: 28 + i * 5,
      scale: 0.88,
      zIndex: z++,
    });
  });

  byCat.Shoes.forEach((g, i) => {
    placements.push({
      garmentId: g.id,
      x: byCat.Outerwear.length ? 29 + i * 10 : 72 - i * 10,
      y: 80,
      scale: 0.82,
      zIndex: z++,
    });
  });

  byCat.Accessories.forEach((g, i) => {
    placements.push({
      garmentId: g.id,
      x: 47 + i * 7,
      y: 30 + i * 10,
      scale: 0.72,
      zIndex: z++,
    });
  });

  return placements;
}

function parsePromptSignals(prompt: string, weather: WeatherSnapshot | null) {
  const text = `${prompt} ${weather?.summary ?? ''} ${weather?.condition ?? ''}`.toLowerCase();

  let tempC: number | null = typeof weather?.tempC === 'number' ? weather.tempC : null;
  if (tempC === null) {
    const cMatch = text.match(/(-?\d{1,2})\s*°?\s*c\b/);
    const fMatch = text.match(/(\d{2,3})\s*°?\s*f\b/);
    if (cMatch) tempC = Number(cMatch[1]);
    else if (fMatch) tempC = Math.round(((Number(fMatch[1]) - 32) * 5) / 9);
  }

  const isCold =
    (tempC !== null && tempC <= 12) ||
    /\b(cold|freezing|chilly|winter|snow|frost|crisp|wind)\b/.test(text);
  const isWarm =
    (tempC !== null && tempC >= 22) ||
    /\b(warm|hot|summer|heat|humid|sunny)\b/.test(text);
  const isRain = /\b(rain|drizzle|wet|shower|storm|damp)\b/.test(text);

  let occasion: Occasion | null = null;
  if (/\b(formal|black tie|gala|wedding|suit)\b/.test(text)) occasion = 'Formal';
  else if (/\b(dinner|date|evening|cocktail|restaurant|night)\b/.test(text)) occasion = 'Dinner';
  else if (/\b(work|office|meeting|client|presentation)\b/.test(text)) occasion = 'Work';
  else if (/\b(travel|flight|airport|weekend trip|train)\b/.test(text)) occasion = 'Travel';
  else if (/\b(casual|everyday|coffee|walk|errand|gallery)\b/.test(text)) occasion = 'Everyday';

  return { tempC, isCold, isWarm, isRain, occasion };
}

function scoreGarment(
  g: Garment,
  occasion: Occasion | null,
  isCold: boolean,
  isWarm: boolean,
  toneTarget: 'light' | 'dark' | 'contrast',
): number {
  let s = 0;
  if (occasion && g.occasions.includes(occasion)) s += 4;
  if (isCold && (g.seasons.includes('Winter') || g.seasons.includes('Autumn'))) s += 3;
  if (isWarm && (g.seasons.includes('Summer') || g.seasons.includes('Spring'))) s += 3;
  if (g.seasons.includes('All-Season')) s += 1;
  if (toneTarget === 'light') s += g.dominantLuminance * 3;
  else if (toneTarget === 'dark') s += (1 - g.dominantLuminance) * 3;
  else s += (0.5 - Math.abs(g.dominantLuminance - 0.35)) * 2;
  return s;
}

function pickBest(
  pool: Garment[],
  usedIds: Set<string>,
  occasion: Occasion | null,
  isCold: boolean,
  isWarm: boolean,
  toneTarget: 'light' | 'dark' | 'contrast',
  varietyPenalty = 4.5,
  restPenalty: (g: Garment) => number = () => 0,
): Garment | null {
  if (pool.length === 0) return null;
  const ranked = [...pool].sort((a, b) => {
    const aPenalty = (usedIds.has(a.id) ? -varietyPenalty : 0) - restPenalty(a);
    const bPenalty = (usedIds.has(b.id) ? -varietyPenalty : 0) - restPenalty(b);
    return (
      scoreGarment(b, occasion, isCold, isWarm, toneTarget) +
      bPenalty -
      (scoreGarment(a, occasion, isCold, isWarm, toneTarget) + aPenalty)
    );
  });
  return ranked[0] ?? null;
}

const SUBCAT_SINGULAR: Record<string, string> = {
  coats: 'coat',
  jackets: 'jacket',
  blazers: 'blazer',
  vests: 'vest',
  't-shirts': 'T-shirt',
  'long sleeves': 'long sleeve',
  shirts: 'shirt',
  scarves: 'scarf',
  bags: 'bag',
  belts: 'belt',
  hats: 'hat',
};

function garmentLabel(g: Garment, includeSubcatOnly = false): string {
  if (includeSubcatOnly) {
    const rawSub = g.subcategory.toLowerCase();
    const sub = SUBCAT_SINGULAR[rawSub] ?? rawSub;
    return `${g.color.toLowerCase()} ${sub}`;
  }
  const nameLower = g.name.toLowerCase();
  const colorLower = g.color.toLowerCase();
  if (colorLower && nameLower.startsWith(colorLower)) {
    return nameLower;
  }
  return colorLower ? `${colorLower} ${nameLower}` : nameLower;
}

/**
 * Rule-based local stylist returning 3 complete, distinct outfits using strictly
 * non-archived garments currently in the user's closet.
 */
export function generateLocalStyleOutfits(
  prompt: string,
  weather: WeatherSnapshot | null,
  garments: Garment[],
  /** Days since each piece was last worn. Recently worn pieces step back for a week. */
  daysSinceWorn: Map<string, number> = new Map(),
): StyleOutfitSuggestion[] {
  const rest = (g: Garment): number => {
    const days = daysSinceWorn.get(g.id);
    if (days === undefined || days > 7) return 0;
    // Coats and shoes repeat day to day more naturally than a shirt does
    return (8 - days) * (g.category === 'Outerwear' || g.category === 'Shoes' ? 0.25 : 0.8);
  };
  const active = garments.filter((g) => !g.archived);
  const { tempC, isCold, isWarm, isRain, occasion } = parsePromptSignals(prompt, weather);
  const inCategory = (category: Garment['category']) => {
    const all = active.filter((g) => g.category === category);
    // Season is a rule, not a score: no linen in the snow, unless that is all there is.
    // A piece tagged for the opposite season only counts as All-Season when nothing better fits.
    const wanted: Season[] = isCold ? ['Winter', 'Autumn'] : isWarm ? ['Summer', 'Spring'] : [];
    if (wanted.length === 0) return all;
    const avoid: Season = isCold ? 'Summer' : 'Winter';
    const fits = all.filter(
      (g) =>
        g.seasons.length === 0 ||
        ((g.seasons.includes('All-Season') || g.seasons.some((s) => wanted.includes(s))) &&
          !g.seasons.includes(avoid)),
    );
    return fits.length > 0 ? fits : all;
  };
  const tops = inCategory('Tops');
  const bottoms = inCategory('Bottoms');
  const shoes = inCategory('Shoes');
  const outerwear = inCategory('Outerwear');
  const accessories = inCategory('Accessories');

  const wantsOuterwear = isCold || isRain || (!isWarm && outerwear.length > 0);
  const wantsAccessory = isCold && accessories.length > 0;

  const plans: { tone: 'light' | 'dark' | 'contrast'; title: string }[] = [
    {
      tone: 'dark',
      title: occasion === 'Dinner' ? 'Evening Monochrome' : 'Quiet Dark Study',
    },
    {
      tone: 'light',
      title: isWarm ? 'Airy Tonal Light' : 'Soft Alabaster Layers',
    },
    {
      tone: 'contrast',
      title: 'Balanced Contrast',
    },
  ];

  const usedGlobal = new Set<string>();
  const usedSignatures = new Set<string>();
  const results: StyleOutfitSuggestion[] = [];

  for (let pIdx = 0; pIdx < plans.length; pIdx++) {
    const plan = plans[pIdx];
    const picked: Garment[] = [];
    const addIf = (g: Garment | null) => {
      if (g && !picked.some((p) => p.id === g.id)) {
        picked.push(g);
        usedGlobal.add(g.id);
      }
    };

    if (wantsOuterwear) {
      addIf(pickBest(outerwear, usedGlobal, occasion, isCold, isWarm, plan.tone, 6.0, rest));
    }
    addIf(pickBest(tops, usedGlobal, occasion, isCold, isWarm, plan.tone, 6.5, rest));
    addIf(pickBest(bottoms, usedGlobal, occasion, isCold, isWarm, plan.tone, 5.0, rest));
    addIf(pickBest(shoes, usedGlobal, occasion, isCold, isWarm, plan.tone, 4.5, rest));
    if (wantsAccessory) {
      addIf(pickBest(accessories, usedGlobal, occasion, isCold, isWarm, plan.tone, 4.5, rest));
    }

    // If this combination duplicates a prior suggestion, swap the top/bottom for the next distinct piece
    let sig = [...picked].map((g) => g.id).sort().join(',');
    if (usedSignatures.has(sig)) {
      const altBottom = bottoms.find((b) => !picked.some((p) => p.id === b.id));
      const altTop = tops.find((t) => !picked.some((p) => p.id === t.id));
      const altCoat = outerwear.find((c) => !picked.some((p) => p.id === c.id));
      if (altTop) {
        const idx = picked.findIndex((p) => p.category === 'Tops');
        if (idx >= 0) picked[idx] = altTop;
      } else if (altBottom) {
        const idx = picked.findIndex((p) => p.category === 'Bottoms');
        if (idx >= 0) picked[idx] = altBottom;
      } else if (altCoat) {
        const idx = picked.findIndex((p) => p.category === 'Outerwear');
        if (idx >= 0) picked[idx] = altCoat;
      }
      sig = [...picked].map((g) => g.id).sort().join(',');
    }
    usedSignatures.add(sig);

    if (picked.length === 0) continue;

    const top = picked.find((g) => g.category === 'Tops');
    const bottom = picked.find((g) => g.category === 'Bottoms');
    const coat = picked.find((g) => g.category === 'Outerwear');
    const shoe = picked.find((g) => g.category === 'Shoes');

    const weatherClause =
      tempC !== null
        ? `for ${tempC}°C${isRain ? ' wet weather' : ''}`
        : isRain
          ? 'for damp weather'
          : isCold
            ? 'for colder air'
            : isWarm
              ? 'for mild-to-warm weather'
              : 'across changing temperatures';

    const reasonParts: string[] = [];
    if (coat && top) {
      reasonParts.push(
        `Pairs the ${garmentLabel(coat, true)} over the ${garmentLabel(top)}`,
      );
    } else if (top && bottom) {
      reasonParts.push(
        `Balances the ${garmentLabel(top)} with ${garmentLabel(bottom)}`,
      );
    }
    if (bottom && coat) {
      reasonParts.push(`anchored by ${garmentLabel(bottom, true)}`);
    }
    if (shoe) {
      reasonParts.push(`and ${garmentLabel(shoe, true)}`);
    }
    const reason = `${reasonParts.join(' ')} ${weatherClause}${occasion ? ` (${occasion.toLowerCase()})` : ''}.`;

    results.push({
      title: plan.title,
      itemIds: picked.map((g) => g.id),
      reason: reason.charAt(0).toUpperCase() + reason.slice(1),
    });
  }

  return results;
}
