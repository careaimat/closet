#!/usr/bin/env python3
"""
Process raw studio garment images in assets/raw/ into transparent WebP cutouts
in public/demo/, synthesize 5 photorealistic dark studio colorways directly on
the transparent base cutouts (preserving fabric texture, ribbing, stitching,
and fold lighting), compute true dominant color & relative luminance from
opaque cutout pixels, write src/data/cutoutMetrics.json, and emit a visual
contact sheet for inspection.
"""

from __future__ import annotations

import json
import math
from collections import deque
from pathlib import Path
from typing import Dict, List, Tuple

from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "assets" / "raw"
OUT_DIR = ROOT / "public" / "demo"
METRICS_PATH = ROOT / "src" / "data" / "cutoutMetrics.json"
CONTACT_SHEET_PATH = Path(
    r"C:\Users\Sultan\.gemini\antigravity\brain\1d34735d-228e-4cd6-a24b-160439d2e5db\scratch\cutout-contact-sheet.png"
)

# 7 real generated studio photographs
BASE_CONFIG: Dict[str, dict] = {
    "chalk-cotton-tee": {"tol": 13, "soft": 8, "interior_holes": False, "cool_bg": True, "br_margin": 3},
    "bone-wool-overcoat": {"tol": 13, "soft": 9, "interior_holes": True, "cool_bg": True, "br_margin": 4},
    "ecru-cashmere-crewneck": {"tol": 12, "soft": 8, "interior_holes": False, "cool_bg": True, "br_margin": 4},
    "cream-leather-sneaker": {"tol": 11, "soft": 8, "interior_holes": False, "cool_bg": True, "br_margin": 3},
    "stone-linen-trousers": {"tol": 20, "soft": 11, "interior_holes": True, "cool_bg": True, "br_margin": 6},
    "taupe-flannel-trousers": {"tol": 22, "soft": 13, "interior_holes": True, "cool_bg": False},
    "camel-merino-scarf": {"tol": 22, "soft": 13, "interior_holes": False, "cool_bg": False},
}

# 5 photorealistic dark colorways derived from base transparent cutouts
# Uses luminance-curve + micro-contrast preservation so weaves, ribs, and creases stay crisp.
DERIVED_VARIANTS: List[dict] = [
    {
        "slug": "espresso-merino-scarf",
        "source": "camel-merino-scarf",
        "flip_x": True,
        "target_rgb": (64, 46, 36),      # rich espresso brown
        "gamma": 1.25,
        "contrast": 1.48,
        "shadow_floor": 0.24,
        "highlight_cap": 1.52,
    },
    {
        "slug": "slate-cashmere-crewneck",
        "source": "ecru-cashmere-crewneck",
        "flip_x": True,
        "target_rgb": (54, 58, 65),      # cool charcoal-slate
        "gamma": 1.18,
        "contrast": 1.58,
        "shadow_floor": 0.22,
        "highlight_cap": 1.48,
    },
    {
        "slug": "charcoal-wool-overcoat",
        "source": "bone-wool-overcoat",
        "flip_x": False,
        "target_rgb": (42, 43, 47),      # deep graphite charcoal
        "gamma": 1.22,
        "contrast": 1.65,
        "shadow_floor": 0.20,
        "highlight_cap": 1.55,
    },
    {
        "slug": "ink-wool-trousers",
        "source": "stone-linen-trousers",
        "flip_x": True,
        "target_rgb": (31, 39, 56),      # deep ink navy
        "gamma": 1.20,
        "contrast": 1.62,
        "shadow_floor": 0.22,
        "highlight_cap": 1.58,
    },
    {
        "slug": "obsidian-leather-sneaker",
        "source": "cream-leather-sneaker",
        "flip_x": False,
        "target_rgb": (30, 31, 34),      # matte obsidian calfskin
        "gamma": 1.12,
        "contrast": 1.75,
        "shadow_floor": 0.20,
        "highlight_cap": 1.95,           # preserves crisp leather specular & lace highlights
    },
]


def median(vals: List[float]) -> float:
    s = sorted(vals)
    n = len(s)
    if n == 0:
        return 0.0
    mid = n // 2
    return s[mid] if n % 2 == 1 else (s[mid - 1] + s[mid]) / 2.0


def rgb_dist(a: Tuple[float, float, float], b: Tuple[float, float, float]) -> float:
    return math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2)


def srgb_to_linear(c: float) -> float:
    c = c / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def relative_luminance(rgb: Tuple[float, float, float]) -> float:
    return (
        0.2126 * srgb_to_linear(rgb[0])
        + 0.7152 * srgb_to_linear(rgb[1])
        + 0.0722 * srgb_to_linear(rgb[2])
    )


def estimate_background(img: Image.Image) -> Tuple[Tuple[float, float, float], float]:
    w, h = img.size
    px = img.load()
    margin = max(4, min(w, h) // 60)
    rs, gs, bs = [], [], []
    for x in range(0, w, 2):
        for y in range(margin):
            r, g, b = px[x, y][:3]
            rs.append(r); gs.append(g); bs.append(b)
            r, g, b = px[x, h - 1 - y][:3]
            rs.append(r); gs.append(g); bs.append(b)
    for y in range(0, h, 2):
        for x in range(margin):
            r, g, b = px[x, y][:3]
            rs.append(r); gs.append(g); bs.append(b)
            r, g, b = px[w - 1 - x, y][:3]
            rs.append(r); gs.append(g); bs.append(b)
    bg = (median(rs), median(gs), median(bs))
    dists = sorted(
        rgb_dist(bg, (r, g, b)) for r, g, b in zip(rs[::4], gs[::4], bs[::4])
    )
    spread = dists[int(len(dists) * 0.90)] if dists else 2.0
    return bg, spread


def remove_background(
    img: Image.Image,
    tol: float,
    soft: float,
    interior_holes: bool,
    cool_bg: bool = False,
    br_margin: float = 5.0,
) -> Image.Image:
    rgb_img = img.convert("RGB")
    w, h = rgb_img.size
    px = rgb_img.load()
    bg, spread = estimate_background(rgb_img)
    bg_br = bg[2] - bg[0]  # cool gray backdrop has positive B - R (~ +11)

    bg_tol = min(tol + 4.0, max(tol, spread + 5.0)) if cool_bg else max(tol, spread + 10.0)

    def is_bg_pixel(c: Tuple[int, int, int]) -> bool:
        if rgb_dist(c, bg) > bg_tol:
            return False
        if cool_bg:
            # Protect warm ivory/cream/ecru/bone fabrics (R >= B) even in soft cool shadow
            if (c[2] - c[0]) < (bg_br - br_margin):
                return False
        return True

    # Flood-fill from outer border using Euclidean RGB distance + optional cool-chroma guard
    bg_mask = bytearray(w * h)
    q = deque()

    def try_seed(x: int, y: int) -> None:
        idx = y * w + x
        if bg_mask[idx]:
            return
        if is_bg_pixel(px[x, y]):
            bg_mask[idx] = 1
            q.append((x, y))

    for x in range(w):
        try_seed(x, 0)
        try_seed(x, h - 1)
    for y in range(h):
        try_seed(0, y)
        try_seed(w - 1, y)

    while q:
        x, y = q.popleft()
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                idx = ny * w + nx
                if not bg_mask[idx] and is_bg_pixel(px[nx, ny]):
                    bg_mask[idx] = 1
                    q.append((nx, ny))

    # Enclosed background holes (e.g., between sleeves and torso or trouser legs)
    if interior_holes:
        strict_tol = max(9.0, min(15.0, bg_tol * 0.62))
        visited = bytearray(w * h)
        min_hole_area = max(120, int(w * h * 0.0006))
        for sy in range(1, h - 1, 2):
            for sx in range(1, w - 1, 2):
                sidx = sy * w + sx
                if bg_mask[sidx] or visited[sidx]:
                    continue
                if rgb_dist(px[sx, sy], bg) > strict_tol:
                    continue
                comp: List[int] = []
                rq = deque([(sx, sy)])
                visited[sidx] = 1
                strong = 0
                while rq:
                    cx, cy = rq.popleft()
                    comp.append(cy * w + cx)
                    if rgb_dist(px[cx, cy], bg) <= min(6.5, strict_tol * 0.55):
                        strong += 1
                    for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                        if 0 <= nx < w and 0 <= ny < h:
                            nidx = ny * w + nx
                            if not bg_mask[nidx] and not visited[nidx]:
                                if rgb_dist(px[nx, ny], bg) <= strict_tol:
                                    visited[nidx] = 1
                                    rq.append((nx, ny))
                if len(comp) >= min_hole_area and strong >= len(comp) * 0.45:
                    for idx in comp:
                        bg_mask[idx] = 1

    alpha = Image.new("L", (w, h), 255)
    apx = alpha.load()
    for y in range(h):
        row = y * w
        for x in range(w):
            if bg_mask[row + x]:
                apx[x, y] = 0

    mask_img = alpha.filter(ImageFilter.MinFilter(3))
    soft_edge = alpha.filter(ImageFilter.GaussianBlur(radius=0.8))
    mpx = mask_img.load()
    epx = soft_edge.load()

    rgba = rgb_img.convert("RGBA")
    rpx = rgba.load()

    for y in range(h):
        row = y * w
        for x in range(w):
            if bg_mask[row + x]:
                rpx[x, y] = (0, 0, 0, 0)
                continue
            if mpx[x, y] == 0:
                r, g, b = px[x, y]
                d = rgb_dist((r, g, b), bg)
                frac = max(0.0, min(1.0, (d - (bg_tol * 0.5)) / max(1.0, soft + bg_tol * 0.5)))
                a_val = int(round(min(255, max(epx[x, y] * 0.55 + frac * 255 * 0.45, frac * 255))))
                if a_val < 24:
                    rpx[x, y] = (0, 0, 0, 0)
                    continue
                af = max(0.28, a_val / 255.0)
                dr = int(max(0, min(255, round((r - bg[0] * (1.0 - af)) / af))))
                dg = int(max(0, min(255, round((g - bg[1] * (1.0 - af)) / af))))
                db = int(max(0, min(255, round((b - bg[2] * (1.0 - af)) / af))))
                rpx[x, y] = (dr, dg, db, a_val)

    # Purge tiny disconnected JPEG-noise dust islands in the background margin
    ab = rgba.split()[3].load()
    fg_vis = bytearray(w * h)
    min_fg_area = max(300, int(w * h * 0.004))
    for sy in range(h):
        for sx in range(w):
            sidx = sy * w + sx
            if fg_vis[sidx] or ab[sx, sy] < 32:
                continue
            comp: List[Tuple[int, int]] = []
            dq = deque([(sx, sy)])
            fg_vis[sidx] = 1
            while dq:
                cx, cy = dq.popleft()
                comp.append((cx, cy))
                for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                    if 0 <= nx < w and 0 <= ny < h:
                        nidx = ny * w + nx
                        if not fg_vis[nidx] and ab[nx, ny] >= 32:
                            fg_vis[nidx] = 1
                            dq.append((nx, ny))
            if len(comp) < min_fg_area:
                for cx, cy in comp:
                    rpx[cx, cy] = (0, 0, 0, 0)

    return rgba


def trim_transparent(rgba: Image.Image, pad: int = 10) -> Image.Image:
    w, h = rgba.size
    alpha = rgba.split()[3]
    bbox = alpha.point(lambda p: 255 if p > 22 else 0).getbbox()
    if not bbox:
        return rgba
    x0, y0, x1, y1 = bbox
    return rgba.crop((max(0, x0 - pad), max(0, y0 - pad), min(w, x1 + pad), min(h, y1 + pad)))


def dye_garment(
    base_rgba: Image.Image,
    target_rgb: Tuple[int, int, int],
    gamma: float,
    contrast: float,
    shadow_floor: float,
    highlight_cap: float,
    flip_x: bool = False,
) -> Image.Image:
    src = ImageOps.mirror(base_rgba) if flip_x else base_rgba.copy()
    w, h = src.size
    px = src.load()

    # Measure perceptual grayscale distribution of opaque garment pixels
    lums: List[float] = []
    step = max(1, min(w, h) // 160)
    for y in range(0, h, step):
        for x in range(0, w, step):
            r, g, b, a = px[x, y]
            if a >= 200:
                lums.append((0.299 * r + 0.587 * g + 0.114 * b) / 255.0)
    lums.sort()
    p_lo = lums[int(len(lums) * 0.04)] if lums else 0.2
    p_mid = lums[int(len(lums) * 0.55)] if lums else 0.65
    p_hi = lums[int(len(lums) * 0.96)] if lums else 0.92
    span = max(0.08, p_hi - p_lo)

    out = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    opx = out.load()
    tr, tg, tb = target_rgb

    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a < 10:
                continue
            lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
            # Normalized local shading relative to median fabric value
            rel = (lum - p_mid) / span
            # Shape dynamic range while protecting seams, ribbing, and folds
            shaded = 1.0 + rel * contrast
            # Slight nonlinear lift for deep shadows & glossy specular edges
            if lum > p_hi * 0.985:
                shaded += (lum - p_hi * 0.985) * 4.5
            shaded = max(shadow_floor, min(highlight_cap, shaded))
            shaded = shaded ** gamma

            # Preserve tiny warm/cool neutrality from real fabric highlights (e.g., horn buttons/stitching)
            sat_diff = max(r, g, b) - min(r, g, b)
            nr = tr * shaded
            ng = tg * shaded
            nb = tb * shaded
            if sat_diff > 28 and lum < p_mid * 0.75:
                # Subtle hint of original contrast hardware/shadow warmth (e.g., coat buttons)
                blend = min(0.35, (sat_diff - 28) / 110.0)
                nr = nr * (1.0 - blend) + r * 0.45 * blend
                ng = ng * (1.0 - blend) + g * 0.42 * blend
                nb = nb * (1.0 - blend) + b * 0.38 * blend

            # Gentle cool lift in the brightest specular highlight so dark leather doesn't flatten
            if shaded > 1.32:
                spec = (shaded - 1.32) * 28.0
                nr += spec
                ng += spec
                nb += spec * 1.04

            opx[x, y] = (
                int(max(0, min(255, round(nr)))),
                int(max(0, min(255, round(ng)))),
                int(max(0, min(255, round(nb)))),
                a,
            )
    return out


def compute_metrics(rgba: Image.Image) -> dict:
    small = rgba.copy()
    small.thumbnail((160, 160), Image.Resampling.BILINEAR)
    px = small.load()
    w, h = small.size
    samples: List[Tuple[float, int, int, int]] = []
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a >= 210:
                samples.append((relative_luminance((r, g, b)), r, g, b))
    if not samples:
        return {"dominantHex": "#808080", "dominantLuminance": 0.2159}
    samples.sort(key=lambda t: t[0])
    lo = int(len(samples) * 0.05)
    hi = max(lo + 1, int(len(samples) * 0.95))
    trimmed = samples[lo:hi]
    mr = int(round(median([t[1] for t in trimmed])))
    mg = int(round(median([t[2] for t in trimmed])))
    mb = int(round(median([t[3] for t in trimmed])))
    return {
        "dominantHex": f"#{mr:02X}{mg:02X}{mb:02X}",
        "dominantLuminance": round(relative_luminance((mr, mg, mb)), 4),
    }


def save_resized_webp(rgba: Image.Image, path: Path, max_dim: int, quality: int) -> int:
    copy = rgba.copy()
    copy.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
    copy.save(path, "WEBP", quality=quality, method=6)
    return path.stat().st_size


def find_raw_file(slug: str) -> Path | None:
    for ext in (".png", ".jpg", ".jpeg", ".webp"):
        p = RAW_DIR / f"{slug}{ext}"
        if p.exists():
            return p
    return None


def make_contact_sheet(records: List[dict]) -> None:
    records_sorted = sorted(records, key=lambda r: r["dominantLuminance"], reverse=True)
    cols = 4
    rows = math.ceil(len(records_sorted) / cols)
    cell_w, cell_h = 340, 420
    pad = 24
    sheet = Image.new("RGB", (cols * cell_w + pad * 2, rows * cell_h + pad * 2 + 56), (250, 249, 247))
    draw = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("arial.ttf", 14)
        title_font = ImageFont.truetype("arial.ttf", 22)
    except OSError:
        font = ImageFont.load_default()
        title_font = font

    draw.text((pad, 20), "PJ's Closet — 12 Cutouts Verification Sheet (Light -> Dark)", fill=(20, 19, 18), font=title_font)

    for i, rec in enumerate(records_sorted):
        r = i // cols
        c = i % cols
        x = pad + c * cell_w
        y = 56 + pad + r * cell_h
        draw.rectangle([x + 6, y + 6, x + cell_w - 6, y + cell_h - 6], outline=(228, 224, 218))
        thumb = Image.open(OUT_DIR / f"{rec['slug']}-thumb.webp").convert("RGBA")
        thumb.thumbnail((cell_w - 56, cell_h - 96), Image.Resampling.LANCZOS)
        tx = x + (cell_w - thumb.width) // 2
        ty = y + 20 + (cell_h - 96 - thumb.height) // 2
        sheet.paste(thumb, (tx, ty), thumb)
        hx = rec["dominantHex"]
        rgb = tuple(int(hx[j : j + 2], 16) for j in (1, 3, 5))
        draw.rectangle([x + 20, y + cell_h - 52, x + 38, y + cell_h - 34], fill=rgb, outline=(180, 176, 170))
        draw.text((x + 48, y + cell_h - 55), rec["slug"], fill=(20, 19, 18), font=font)
        meta = f"L {rec['dominantLuminance']:.3f}  {hx}  {rec['thumbKB']}KB"
        draw.text((x + 48, y + cell_h - 36), meta, fill=(110, 106, 101), font=font)

    CONTACT_SHEET_PATH.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(CONTACT_SHEET_PATH)
    print(f"Contact sheet saved to {CONTACT_SHEET_PATH}")


def main() -> None:
    import sys

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    METRICS_PATH.parent.mkdir(parents=True, exist_ok=True)
    only_slugs = set(sys.argv[1:]) if len(sys.argv) > 1 else None
    metrics: Dict[str, dict] = (
        json.loads(METRICS_PATH.read_text(encoding="utf-8"))
        if METRICS_PATH.exists() and only_slugs
        else {}
    )
    base_cutouts: Dict[str, Image.Image] = {}
    records: List[dict] = []

    needed_bases = set(BASE_CONFIG.keys())
    if only_slugs:
        needed_bases = {s for s in only_slugs if s in BASE_CONFIG}
        for spec in DERIVED_VARIANTS:
            if spec["slug"] in only_slugs:
                needed_bases.add(spec["source"])

    for slug, cfg in BASE_CONFIG.items():
        if slug not in needed_bases:
            continue
        raw_path = find_raw_file(slug)
        if not raw_path:
            raise FileNotFoundError(f"Missing raw file for {slug}")
        rgba = remove_background(
            Image.open(raw_path),
            cfg["tol"],
            cfg["soft"],
            cfg["interior_holes"],
            cool_bg=cfg.get("cool_bg", False),
            br_margin=cfg.get("br_margin", 5.0),
        )
        rgba = trim_transparent(rgba, pad=10)
        base_cutouts[slug] = rgba
        if only_slugs and slug not in only_slugs:
            continue
        m = compute_metrics(rgba)
        tb = save_resized_webp(rgba, OUT_DIR / f"{slug}-thumb.webp", 420, 82)
        fb = save_resized_webp(rgba, OUT_DIR / f"{slug}-full.webp", 1280, 88)
        m["aspectRatio"] = round(rgba.width / max(1, rgba.height), 4)
        m["width"] = rgba.width
        m["height"] = rgba.height
        metrics[slug] = m
        print(f"[BASE]    {slug:26s} L={m['dominantLuminance']:.4f} {m['dominantHex']} thumb={tb/1024:.1f}KB full={fb/1024:.1f}KB")

    for spec in DERIVED_VARIANTS:
        slug = spec["slug"]
        if only_slugs and slug not in only_slugs:
            continue
        src_rgba = base_cutouts[spec["source"]]
        dyed = dye_garment(
            src_rgba,
            target_rgb=spec["target_rgb"],
            gamma=spec["gamma"],
            contrast=spec["contrast"],
            shadow_floor=spec["shadow_floor"],
            highlight_cap=spec["highlight_cap"],
            flip_x=spec["flip_x"],
        )
        m = compute_metrics(dyed)
        tb = save_resized_webp(dyed, OUT_DIR / f"{slug}-thumb.webp", 420, 82)
        fb = save_resized_webp(dyed, OUT_DIR / f"{slug}-full.webp", 1280, 88)
        m["aspectRatio"] = round(dyed.width / max(1, dyed.height), 4)
        m["width"] = dyed.width
        m["height"] = dyed.height
        metrics[slug] = m
        print(f"[DERIVED] {slug:26s} L={m['dominantLuminance']:.4f} {m['dominantHex']} thumb={tb/1024:.1f}KB full={fb/1024:.1f}KB")

    METRICS_PATH.write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")
    for s, m in metrics.items():
        tp = OUT_DIR / f"{s}-thumb.webp"
        if tp.exists():
            records.append({"slug": s, **m, "thumbKB": round(tp.stat().st_size / 1024, 1)})
    make_contact_sheet(records)


if __name__ == "__main__":
    main()
