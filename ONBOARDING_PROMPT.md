# One-Prompt Onboarding Kit

Copy the prompt below into an AI agent (**Antigravity**, **Claude Code**, **Cursor**, etc.) that has shell access and Google Drive/Sheets or browser tools. It will provision your own isolated Google Sheet & Drive backend, process your folder of garment photos into clean studio cutouts, and hand back your personal desktop and optional Telegram Mini App URLs — with zero shared backend and zero secrets committed to git.

```text
Set up my own completely isolated, self-hosted instance of PJ's Closet — fork the repo to my own GitHub account (so I control the frontend code I run, with zero shared infrastructure) and connect it strictly to my own Google account. Follow these steps in order and pause whenever human input or consent is required:

0. Fork & host my own copy
   - Fork `https://github.com/careaimat/closet` to my own GitHub account, clone my fork locally, and enable GitHub Pages (`Settings -> Pages -> Source: GitHub Actions`).
   - Remember my own Pages URL (`https://<my-github-user>.github.io/<my-repo>/`) for Step 5.

1. Check environment & install studio cutout support
   - Verify Node.js 22+ and Python 3 + Pillow are installed.
   - Check if `rembg` is installed (`python -c "import rembg"`). If missing, install it (`pip install "rembg[cpu]"`) so real-world phone photos (on beds, floors, hangers, or walls) get clean studio cutouts automatically via `scripts/ingest_garment.py`.

2. Provision my private Google Sheet & Apps Script backend (`backend/Code.gs`)
   - Create a new private Google Sheet in my Drive named "PJ's Closet".
   - Open Extensions -> Apps Script, replace `Code.gs` with the contents of `backend/Code.gs`, and save.
   - Run `setupCloset()` once to create the 6 tabs (`Items`, `Outfits`, `WearLogs`, `StyleRequests`, `Acquisitions`, `Preferences`), the private Drive folder `"PJ's Closet Images"`, and a random `SESSION_SECRET`.
   - Ask me for:
     - My chosen `APP_PASSPHRASE` (for unlocking my desktop browser tab).
     - Optional: `TELEGRAM_BOT_TOKEN` and `ALLOWED_TELEGRAM_USER_ID` (if I want to open PJ's Closet fullscreen as a private Telegram Mini App).
   - Generate a strong random `API_TOKEN` locally (do not print it back in plain text logs or commit it).
   - Add `APP_PASSPHRASE`, `API_TOKEN`, and any optional Telegram properties in Apps Script -> Project Settings -> Script Properties.
   - Deploy as Web App (`Execute as: Me`, `Who has access: Anyone`). Save the resulting `https://script.google.com/macros/s/.../exec` URL.
   - IMPORTANT: Pause and ask me to complete Google sign-in, 2FA, and the Apps Script "Authorize / Allow" consent screens myself. Never attempt to bypass authentication or consent prompts.

3. Connect the local CLI (gitignored)
   - Write `data/cloud.json` (confirm it is ignored by `.gitignore` and never committed):
     { "apiUrl": "<my-apps-script-url>", "apiToken": "<my-generated-api-token>" }
   - Run `node cloud/closet-cloud.mjs ping` and confirm `{ "ok": true }`.

4. Batch-process my existing garment photos (one approval pass)
   - Ask me for the path to my local folder (or Google Drive folder) of garment photos.
   - Run `python scripts/ingest_garment.py <photo1> <photo2> ... --bg-mode auto` to apply EXIF rotation fix, background removal, conservative deskew, tight trim, dual WebP export (`-thumb.webp` 420px / `-full.webp` 1280px), real sRGB luminance + `colorHint`, and per-item preview images under `assets/staging/`.
   - Visually inspect every generated `<slug>-preview.png` (flagging any rough cutout to re-run with `--no-deskew` or a cleaner photo).
   - Draft metadata for each garment from visual inspection: `name`, one-sentence concrete editorial `description`, `category`, `subcategory`, `color`, `seasons`, `occasions`, and `condition`.
   - STRICT NO-GUESSING RULE: Leave `brand`, `size`, and `material` completely blank (`""`) unless a tag or care label is clearly legible in the photo or I explicitly provide it.
   - Run `node cloud/closet-cloud.mjs check-dup` for each drafted piece against my cloud catalog to flag likely duplicates.
   - Present ONE single batch visual contact sheet (or preview list), the drafted metadata table (clearly showing blank brand/size/material fields), and any duplicate flags. Pause and wait for my approval or edits before uploading anything.
   - After I approve, upload each approved item using `node cloud/closet-cloud.mjs add --meta-file <meta.json> --thumb <thumb.webp> --full <full.webp>` (never publish unapproved items).

5. Clean up & hand off
   - Delete temporary files inside `assets/staging/`.
   - Confirm `git status` shows zero secrets, tokens, or personal images tracked.
   - Never print `API_TOKEN` or `APP_PASSPHRASE` back in the summary.
   - Ask for (or detect) the public site URL where PJ's Closet is hosted, then output:
     - My ready-to-bookmark desktop URL: `<PUBLIC_SITE_URL>/?api=<my-apps-script-url>` (the app saves the endpoint to localStorage and strips `?api=` from the address bar automatically on first load).
     - Optional Telegram BotFather Mini App URL (same `<PUBLIC_SITE_URL>/?api=<my-apps-script-url>` format) if I set up Telegram auth.
```
