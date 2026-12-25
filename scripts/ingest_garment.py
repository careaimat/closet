#!/usr/bin/env python3
"""
PJ's Closet — Local Studio Garment Ingestion Pipeline.

Processes one or more garment photos into:
  - <slug>-thumb.webp  (max 420px, quality 82, transparent background)
  - <slug>-full.webp   (max 1280px, quality 88, transparent background)
  - <slug>-preview.png (side-by-side approval card on #F2F0EC gallery plaster)
  - manifest.json      (dimensions, WebP KB sizes, dominantHex, dominantLuminance, colorHint)

Uses local `rembg` automatically when installed (`--bg-mode auto`), and falls back
to a chroma-aware border flood-fill + interior hole removal + dust-island purge.
"""

from __future__ import annotations

import argparse
import io
import json
import math
import re
from collections import deque
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from PIL import Image, ImageCms, ImageDraw, ImageFilter, ImageFont, ImageOps

try:  # iPhone photos are HEIC by default: pip install pillow-heif
    from pillow_heif import register_heif_opener  # type: ignore

    register_heif_opener()
except ImportError:
    pass

PALETTE_HINTS: List[Tuple[str, Tuple[int, int, int]]] = [
    ("Chalk", (238, 238, 235)),
    ("Bone", (214, 206, 192)),
    ("Ecru", (222, 212, 196)),
    ("Cream", (229, 221, 204)),
    ("Stone", (188, 178, 162)),
    ("Sand", (196, 177, 148)),
    ("Camel", (174, 132, 95)),
    ("Taupe", (142, 129, 120)),
    ("Sage", (128, 138, 118)),
    ("Olive", (96, 102, 74)),
    ("Espresso", (64, 46, 36)),
    ("Slate", (58, 63, 72)),
    ("Charcoal", (44, 45, 48)),
    ("Ink", (29, 36, 52)),
    ("Obsidian", (24, 25, 28)),
    ("Denim", (72, 96, 126)),
    ("Sky", (166, 190, 212)),
    ("Burgundy", (88, 34, 42)),
    ("Rust", (146, 74, 48)),
]


def slugify(value: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return s or "garment"


def median(vals: List[float]) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    m = len(s) // 2
    return s[m] if len(s) % 2 == 1 else (s[m - 1] + s[m]) / 2.0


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


def nearest_color_hint(rgb: Tuple[int, int, int]) -> str:
    best_name, best_dist = "Neutral", 1e9
    for name, ref in PALETTE_HINTS:
        d = rgb_dist(rgb, ref)
        if d < best_dist:
            best_name, best_dist = name, d
    return best_name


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
    dists = sorted(rgb_dist(bg, (r, g, b)) for r, g, b in zip(rs[::4], gs[::4], bs[::4]))
    spread = dists[int(len(dists) * 0.90)] if dists else 2.0
    return bg, spread


def load_photo(img_path: Path) -> Image.Image:
    """Opens upright and in sRGB. Phone photos are often Display P3, which reads as duller colors."""
    img = Image.open(img_path)
    icc = img.info.get("icc_profile")
    img = ImageOps.exif_transpose(img).convert("RGB")
    if icc:
        try:
            src = ImageCms.ImageCmsProfile(io.BytesIO(icc))
            img = ImageCms.profileToProfile(img, src, ImageCms.createProfile("sRGB"))
        except ImageCms.PyCMSError:
            pass
    img.info.pop("icc_profile", None)
    return img


_rembg_session = None


def remove_bg_rembg(img: Image.Image) -> Optional[Image.Image]:
    try:
        from rembg import new_session, remove  # type: ignore
    except ImportError:
        return None
    global _rembg_session
    if _rembg_session is None:  # loading the model is the slow part: do it once per batch
        _rembg_session = new_session()
    out = remove(img.convert("RGBA"), session=_rembg_session)
    return out if isinstance(out, Image.Image) else Image.open(out).convert("RGBA")


def remove_bg_flood(img: Image.Image) -> Image.Image:
    rgb_img = img.convert("RGB")
    w, h = rgb_img.size
    px = rgb_img.load()
    bg, spread = estimate_background(rgb_img)
    bg_br = bg[2] - bg[0]
    cool_bg = bg_br >= 5.0 and min(bg) < 236
    bg_tol = min(22.0, max(13.0, spread + 6.0)) if cool_bg else max(22.0, min(32.0, spread + 10.0))

    def is_bg_pixel(c: Tuple[int, int, int]) -> bool:
        if rgb_dist(c, bg) > bg_tol:
            return False
        if cool_bg and (c[2] - c[0]) < (bg_br - 4.0):
            return False
        return True

    bg_mask = bytearray(w * h)
    q = deque()

    def try_seed(x: int, y: int) -> None:
        idx = y * w + x
        if not bg_mask[idx] and is_bg_pixel(px[x, y]):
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

    # Enclosed flat-background holes (e.g., inside tote handles, between trouser legs)
    strict_tol = max(9.0, min(14.0, bg_tol * 0.62))
    visited = bytearray(w * h)
    min_hole_area = max(140, int(w * h * 0.0007))
    for sy in range(1, h - 1, 2):
        for sx in range(1, w - 1, 2):
            sidx = sy * w + sx
            if bg_mask[sidx] or visited[sidx]:
                continue
            if rgb_dist(px[sx, sy], bg) > strict_tol:
                continue
            if cool_bg and (px[sx, sy][2] - px[sx, sy][0]) < (bg_br - 4.0):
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
                        if not bg_mask[nidx] and not visited[nidx] and rgb_dist(px[nx, ny], bg) <= strict_tol:
                            if not cool_bg or (px[nx, ny][2] - px[nx, ny][0]) >= (bg_br - 4.0):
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
    soft = 9.0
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
                rpx[x, y] = (
                    int(max(0, min(255, round((r - bg[0] * (1.0 - af)) / af)))),
                    int(max(0, min(255, round((g - bg[1] * (1.0 - af)) / af)))),
                    int(max(0, min(255, round((b - bg[2] * (1.0 - af)) / af)))),
                    a_val,
                )

    return purge_dust_islands(rgba)


def purge_dust_islands(rgba: Image.Image) -> Image.Image:
    w, h = rgba.size
    rpx = rgba.load()
    ab = rgba.split()[3].load()
    vis = bytearray(w * h)
    min_fg_area = max(300, int(w * h * 0.004))
    for sy in range(h):
        for sx in range(w):
            sidx = sy * w + sx
            if vis[sidx] or ab[sx, sy] < 32:
                continue
            comp: List[Tuple[int, int]] = []
            dq = deque([(sx, sy)])
            vis[sidx] = 1
            while dq:
                cx, cy = dq.popleft()
                comp.append((cx, cy))
                for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                    if 0 <= nx < w and 0 <= ny < h:
                        nidx = ny * w + nx
                        if not vis[nidx] and ab[nx, ny] >= 32:
                            vis[nidx] = 1
                            dq.append((nx, ny))
            if len(comp) < min_fg_area:
                for cx, cy in comp:
                    rpx[cx, cy] = (0, 0, 0, 0)
    return rgba


def conservative_deskew(rgba: Image.Image) -> Tuple[Image.Image, float]:
    """
    Estimates the principal axis tilt of elongated garments (coats, trousers, scarves)
    from a downsampled binary alpha mask. Only applies a small correction when clearly
    skewed (1.2 deg < |angle| <= 12 deg) and eccentricity is strong, avoiding accidental
    rotation of square sweaters/tees/sneakers.
    """
    small = rgba.split()[3].copy()
    small.thumbnail((140, 140), Image.Resampling.BILINEAR)
    px = small.load()
    w, h = small.size
    xs, ys = [], []
    for y in range(h):
        for x in range(w):
            if px[x, y] >= 128:
                xs.append(x)
                ys.append(y)
    if len(xs) < 40:
        return rgba, 0.0

    mx = sum(xs) / len(xs)
    my = sum(ys) / len(ys)
    sxx = sum((x - mx) ** 2 for x in xs) / len(xs)
    syy = sum((y - my) ** 2 for y in ys) / len(ys)
    sxy = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / len(xs)

    # Check eigenvalues / elongation ratio before trusting axis angle
    disc = math.sqrt((sxx - syy) ** 2 + 4 * sxy * sxy)
    l1 = 0.5 * (sxx + syy + disc)
    l2 = max(1e-6, 0.5 * (sxx + syy - disc))
    if l1 / l2 < 2.2:
        return rgba, 0.0

    # Angle of major axis relative to vertical (0 deg = upright)
    theta_rad = 0.5 * math.atan2(2 * sxy, syy - sxx)
    angle_deg = math.degrees(theta_rad)
    # Only correct mild tilt (avoid flipping horizontal items like scarves/shoes)
    if abs(angle_deg) < 1.2 or abs(angle_deg) > 12.0:
        return rgba, 0.0

    rotated = rgba.rotate(-angle_deg, resample=Image.Resampling.BICUBIC, expand=True)
    return rotated, round(-angle_deg, 2)


def trim_transparent(rgba: Image.Image, pad: int = 10) -> Image.Image:
    w, h = rgba.size
    bbox = rgba.split()[3].point(lambda p: 255 if p > 22 else 0).getbbox()
    if not bbox:
        return rgba
    x0, y0, x1, y1 = bbox
    return rgba.crop((max(0, x0 - pad), max(0, y0 - pad), min(w, x1 + pad), min(h, y1 + pad)))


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
        return {"dominantHex": "#808080", "dominantLuminance": 0.2159, "colorHint": "Neutral"}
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
        "colorHint": nearest_color_hint((mr, mg, mb)),
    }


def save_webp(rgba: Image.Image, path: Path, max_dim: int, quality: int) -> int:
    c = rgba.copy()
    c.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
    c.save(path, "WEBP", quality=quality, method=6)
    return path.stat().st_size


def save_preview(orig: Image.Image, cutout: Image.Image, out_path: Path, slug: str, meta: dict) -> None:
    cw, ch = 460, 520
    pad = 24
    canvas = Image.new("RGB", (cw * 2 + pad * 3, ch + 86), (242, 240, 236))
    draw = ImageDraw.Draw(canvas)
    try:
        title_f = ImageFont.truetype("arial.ttf", 19)
        sub_f = ImageFont.truetype("arial.ttf", 13)
    except OSError:
        title_f = ImageFont.load_default()
        sub_f = title_f

    draw.text((pad, 18), f"Ingest Preview: {slug}", fill=(20, 19, 18), font=title_f)
    meta_line = (
        f"Color hint: {meta['colorHint']} ({meta['dominantHex']})  |  "
        f"L {meta['dominantLuminance']:.3f}  |  Deskew: {meta['deskewDeg']:+.1f} deg  |  "
        f"Thumb {meta['thumbKB']}KB / Full {meta['fullKB']}KB"
    )
    draw.text((pad, 44), meta_line, fill=(102, 98, 92), font=sub_f)

    # Left: original photo
    draw.rectangle([pad, 70, pad + cw, 70 + ch], fill=(233, 230, 223), outline=(210, 206, 198))
    o_fit = orig.convert("RGB")
    o_fit.thumbnail((cw - 24, ch - 24), Image.Resampling.LANCZOS)
    canvas.paste(o_fit, (pad + (cw - o_fit.width) // 2, 70 + (ch - o_fit.height) // 2))

    # Right: transparent cutout on gallery plaster #F2F0EC
    rx = pad * 2 + cw
    draw.rectangle([rx, 70, rx + cw, 70 + ch], fill=(242, 240, 236), outline=(210, 206, 198))
    c_fit = cutout.copy()
    c_fit.thumbnail((cw - 48, ch - 48), Image.Resampling.LANCZOS)
    canvas.paste(c_fit, (rx + (cw - c_fit.width) // 2, 70 + (ch - c_fit.height) // 2), c_fit)

    # Swatch pill inside bottom-left of cutout frame
    hx = meta["dominantHex"]
    rgb = tuple(int(hx[j : j + 2], 16) for j in (1, 3, 5))
    draw.rectangle([rx + 14, 70 + ch - 30, rx + 30, 70 + ch - 14], fill=rgb, outline=(120, 116, 110))
    draw.text((rx + 38, 70 + ch - 29), f"{meta['bgMethod']} cutout", fill=(102, 98, 92), font=sub_f)

    canvas.save(out_path)


def process_one(
    img_path: Path,
    out_root: Path,
    slug_override: Optional[str],
    bg_mode: str,
    do_deskew: bool,
) -> dict:
    slug = slugify(slug_override or img_path.stem)
    item_dir = out_root / slug
    item_dir.mkdir(parents=True, exist_ok=True)

    orig = load_photo(img_path)
    if max(orig.size) > 2400:
        orig.thumbnail((2400, 2400), Image.Resampling.LANCZOS)

    rgba: Optional[Image.Image] = None
    bg_method = "flood"
    if bg_mode in ("auto", "rembg"):
        rgba = remove_bg_rembg(orig)
        if rgba is not None:
            rgba = purge_dust_islands(rgba)
            bg_method = "rembg"
        elif bg_mode == "rembg":
            raise RuntimeError("`rembg` is not installed. Run with --bg-mode auto or flood.")

    if rgba is None:
        rgba = remove_bg_flood(orig)

    deskew_deg = 0.0
    if do_deskew:
        rgba, deskew_deg = conservative_deskew(rgba)

    rgba = trim_transparent(rgba, pad=10)
    metrics = compute_metrics(rgba)

    thumb_path = item_dir / f"{slug}-thumb.webp"
    full_path = item_dir / f"{slug}-full.webp"
    preview_path = item_dir / f"{slug}-preview.png"

    tb = save_webp(rgba, thumb_path, 420, 82)
    fb = save_webp(rgba, full_path, 1280, 88)

    result = {
        "slug": slug,
        "source": str(img_path.resolve()),
        "thumbPath": str(thumb_path.resolve()),
        "fullPath": str(full_path.resolve()),
        "previewPath": str(preview_path.resolve()),
        "width": rgba.width,
        "height": rgba.height,
        "aspectRatio": round(rgba.width / max(1, rgba.height), 4),
        "thumbKB": round(tb / 1024, 1),
        "fullKB": round(fb / 1024, 1),
        "bgMethod": bg_method,
        "deskewDeg": deskew_deg,
        **metrics,
    }
    save_preview(orig, rgba, preview_path, slug, result)
    (item_dir / "manifest.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    return result


def main() -> None:
    default_out = Path(__file__).resolve().parent.parent / "assets" / "staging"
    parser = argparse.ArgumentParser(description="Process garment photo(s) into PJ's Closet WebP cutouts.")
    parser.add_argument("images", nargs="+", help="Path(s) to input garment photo(s)")
    parser.add_argument("--slug", help="Custom slug (single image only)")
    parser.add_argument("--out-dir", default=str(default_out), help="Output staging directory")
    parser.add_argument("--bg-mode", choices=["auto", "rembg", "flood"], default="auto")
    parser.add_argument("--no-deskew", action="store_true", help="Skip conservative auto-straightening")
    args = parser.parse_args()

    out_root = Path(args.out_dir)
    out_root.mkdir(parents=True, exist_ok=True)
    results: List[dict] = []
    failed: List[dict] = []
    used_slugs: set = set()

    for raw_p in args.images:
        p = Path(raw_p)
        base = slugify(args.slug if (args.slug and len(args.images) == 1) else p.stem)
        slug, n = base, 2
        while slug in used_slugs:  # two photos named alike must not overwrite each other
            slug, n = f"{base}-{n}", n + 1
        used_slugs.add(slug)
        try:
            results.append(process_one(p, out_root, slug, args.bg_mode, not args.no_deskew))
        except Exception as err:  # one unreadable photo must not lose the rest of the batch
            failed.append({"source": str(p), "error": str(err) or type(err).__name__})

    print(
        json.dumps(
            {"ok": not failed, "count": len(results), "items": results, "failed": failed}, indent=2
        )
    )
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
