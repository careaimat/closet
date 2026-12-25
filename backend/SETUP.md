# PJ's Closet — Private Google Backend Setup (~5 min)

> **Fast automated path:** Want an AI agent to create the Sheet, deploy `Code.gs`, install `rembg`, and batch-ingest your existing photo folder in one approval pass? Copy the prompt in [ONBOARDING_PROMPT.md](../ONBOARDING_PROMPT.md).

Your data lives **100% in your own Google Sheet and private Google Drive folder**. Nothing personal, no API keys, and no deployment URLs are ever committed to GitHub.

## 1. Create the Google Sheet & Apps Script
1. Create a new Google Sheet named **`PJ's Closet`**.
2. Open **Extensions → Apps Script**.
3. Replace the contents of `Code.gs` with [Code.gs](./Code.gs) and save (`Ctrl+S`).
4. In the function dropdown at the top, select **`setupCloset`** and click **Run**. Grant permissions when prompted.
   - This automatically creates the 6 tabs (`Items`, `Outfits`, `WearLogs`, `StyleRequests`, `Acquisitions`, `Preferences`), your private Drive folder **`PJ's Closet Images`**, and a random `SESSION_SECRET`.

## 2. Set Script Properties (Secrets)
Open **Project Settings (gear icon) → Script Properties** and add:

| Property | Required | Value |
| :--- | :--- | :--- |
| `APP_PASSPHRASE` | Yes | Personal passphrase to unlock your desktop browser tab |
| `API_TOKEN` | Yes | Random long secret used by the local Antigravity ingestion CLI |
| `TELEGRAM_BOT_TOKEN` | Optional | BotFather token for authenticating your Telegram Mini App |
| `ALLOWED_TELEGRAM_USER_ID` | Optional | Your numeric Telegram user ID (locks the app exclusively to you) |

*(Optional for instant 24/7 `"Style me"` replies: `AI_API_KEY` and optional `AI_MODEL`, defaulting to `gemini-3.5-flash-lite` since `gemini-2.5-flash` was retired Dec 1, 2026. Note: free-tier Gemini prompts may be used by Google to improve models outside EEA/UK/Switzerland.)*

### Optional weekly backup trigger
In the Apps Script editor, select **`setupWeeklyBackup`** and click **Run** once. It saves a weekly Sunday copy of your Google Sheet to a private **`PJ's Closet Backups`** Drive folder and keeps the latest 8 copies automatically.

### Upgrading an existing deployment
If you already deployed an older `Code.gs`, do these in order:

1. Replace the code with the latest file and save.
2. Run **`setupCloset()`** in the editor and approve the permission prompt. This version adds a backup trigger, which needs a new permission, and the web app cannot ask for it. It also copies your Sheet to **`PJ's Closet Backups`**, adds the new columns and carries over existing wear counts.
3. Check **File → Settings → Time zone** in the Sheet. Days are counted in that zone when a device does not send its own.
4. **Deploy → Manage deployments → Edit → New version**, which keeps your URL.

Do not reorder or insert columns inside the tabs: rows are read by position.

## 3. Deploy as Web App
1. Click **Deploy → New deployment**.
2. Select type: **Web app**.
3. Set **Execute as:** `Me`.
4. Set **Who has access:** `Anyone` *(safe because every data endpoint verifies your passphrase session token, Telegram HMAC `initData`, or CLI `API_TOKEN`)*.
5. Copy the resulting **`https://script.google.com/macros/s/.../exec`** URL.

## 4. Connect the Local Antigravity Ingestion CLI
Create `data/cloud.json` (gitignored — never committed):

```json
{
  "apiUrl": "https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec",
  "apiToken": "YOUR_API_TOKEN_FROM_STEP_2"
}
```

Test it from PowerShell:

```powershell
node .\cloud\closet-cloud.mjs ping
```

## 5. Connect Desktop & Telegram Mini App
- **Desktop browser:** open your GitHub Pages URL (or local dev), click **`···` → `Cloud sync`**, paste your Web App URL + `APP_PASSPHRASE`, and tap **Connect & sync**.
- **Telegram Mini App:** point your BotFather Menu Button / Mini App URL to:
  ```
  https://<your-github-user>.github.io/<repo-name>/?api=https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec
  ```
  On first open, the app saves your endpoint locally, strips `?api=` from the address bar, verifies Telegram `initData` automatically, and opens fullscreen with zero login screen.
