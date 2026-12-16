# Google Drive encrypted backup — setup

OmniCore backs up your vault + database to Google Drive's hidden
**appDataFolder**, encrypted with your own per-user backup key (the same key
as the S3/Sia card) before upload. Google only ever sees ciphertext, and the
OAuth scope (`drive.appdata`) means OmniCore can only see its own backups in
that hidden folder — never your Drive files.

**There is no built-in/shared Google client.** Login only works after you
create your own Google Cloud OAuth client (free, ~5 minutes) and enter it in
Settings → Updates & system → **Encrypted backup (Google Drive)** — or in
`.env`. Never commit the client secret to git.

## 1. Decide your redirect URI first

It is your OmniCore public address plus the callback path:

```
https://<your-omnicore-host>/api/backup/drive/callback
```

- Use the same https address you open OmniCore at (e.g. your Cloudflare
  Tunnel hostname). It must be **https** — Google rejects plain http except
  `http://localhost:3000/api/backup/drive/callback` for local development.
- A LAN IP / `192.168.x.x` address will **not** work as a redirect URI.
  Drive backup needs your public https URL reachable from your browser
  (the callback goes browser → your server; Google's servers never call it).
- If `PUBLIC_URL` is already set in `.env`, OmniCore pre-fills this URI in
  Settings. Register **exactly** that string in Google Cloud (no trailing
  slash differences).

## 2. Create the Google Cloud project + enable the Drive API

1. Go to <https://console.cloud.google.com> and sign in with the Google
   account whose Drive will hold the backups.
2. Top bar project picker → **New project** → name it e.g. `OmniCore backup`
   → **Create**, then select that project.
3. **APIs & Services → Library** → search **Google Drive API** → **Enable**.

## 3. Configure the OAuth consent screen

1. **APIs & Services → OAuth consent screen** (newer consoles: **Google Auth
   Platform → Branding / Audience**).
2. User type: **External** → Create. (Internal only exists for Workspace
   organisations.)
3. App name `OmniCore`, your email as support + developer contact → save
   through the steps. You do **not** need to add scopes here, and you do
   **not** need Google verification for personal use.
4. **Audience / Test users**: while the app is in **Testing** publishing
   status, add your own Google account under **Test users** — otherwise
   sign-in is refused. Testing mode works fine, but Google expires refresh
   tokens after 7 days in Testing, so you'd reconnect weekly. To avoid
   that, click **Publish app** (→ In production). With only the
   `drive.appdata` scope and only you using it, publishing needs no
   verification review; you may see an "unverified app" warning once —
   **Advanced → Go to OmniCore (unsafe)** is expected for your own client.

## 4. Create the OAuth client (Web application — required)

1. **APIs & Services → Credentials → Create credentials → OAuth client ID**.
2. Application type: **Web application**. Name: `OmniCore server`.
3. **Authorized redirect URIs → Add URI** → paste your redirect URI from
   step 1 exactly.
4. **Create**. Copy the **Client ID** (`…apps.googleusercontent.com`) and
   **Client secret**. The secret is shown once here (you can reset it later
   in Credentials if lost).

This Web client is what the server uses for both web and the Android app:
Connect opens Google in the browser (system browser on Android), Google
redirects to your server, and the server stores an encrypted refresh token.
No Google sign-in SDK or Play Services is needed in the APK.

## 5. Optional: Android OAuth client (not needed for backup)

Only create this if a future native Google sign-in asks for it — Drive
backup does **not** use it. If you want it registered anyway:

1. **Credentials → Create credentials → OAuth client ID → Android**.
2. Package name: `app.omnicore.mobile`
3. SHA-1 certificate fingerprint — get it from the keystore that signs the
   APK you actually install:
   - **Debug APK** (what CI ships without release secrets; note each CI
     runner generates a *fresh* debug key, so its SHA-1 changes per build —
     fine for trying, useless long-term):
     ```bash
     keytool -list -v -keystore ~/.android/debug.keystore \
       -alias androiddebugkey -storepass android -keypass android | grep SHA1
     ```
     For an APK file you already have:
     ```bash
     keytool -printcert -jarfile omnicore.apk | grep SHA1
     # or: apksigner verify --print-certs omnicore.apk
     ```
   - **Release APK** (your own `omnicore.jks`, the stable one):
     ```bash
     keytool -list -v -keystore omnicore.jks -alias <your-alias> | grep SHA1
     ```
     Register the **release** SHA-1 once you sign releases with your own
     keystore; add the debug SHA-1 as a second Android client only while
     testing debug builds.
4. An Android client has no secret and nothing from it goes into OmniCore
   Settings or `.env`.

## 6. Enter the client in OmniCore and connect

Either in the app (per user — each OmniCore user can use their own Google
account/client):

1. Settings → Updates & system → **Encrypted backup (Google Drive)**.
2. Paste **Client ID**, **Client secret**, confirm the **Redirect URI** →
   **Save client** (secret is encrypted on the server, never shown again).
3. If you have no backup key yet, generate one in the **Encrypted backup
   (S3 / Sia)** card above and save the key file offline. Drive uses the
   same key.
4. **Connect Google Drive** → sign in + allow the app-data permission →
   you land back on OmniCore. On Android, finish in the system browser,
   return to the app, tap **Refresh status**.
5. Enter your backup passphrase → **Back up now (encrypted)**. Then
   **List backups** should show `omnicore-<timestamp>.tar.gz.enc`.

Or server-wide defaults in `.env` (per-user Settings win):

```bash
GOOGLE_DRIVE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
GOOGLE_DRIVE_CLIENT_SECRET=<secret>
GOOGLE_DRIVE_REDIRECT_URI=https://<your-host>/api/backup/drive/callback
# optional if PUBLIC_URL already gives the right redirect URI
```

## Automatic backups

Settings card → **Automatic backups**: pick 6h / 12h / 24h / 7d, enter your
passphrase, **Turn on automatic**. The server checks hourly and uploads when
due; failures show in the card. Honest trade-off: a timer can't ask for your
passphrase, so enabling auto stores your backup key re-wrapped under the
server's master secret (`BACKUP_SECRETS_KEY`, else `API_TOKEN`/session
secret). Anyone who fully compromises the server could then decrypt Drive
backups. Manual backups never store that copy, and turning auto off deletes
it. Set a strong `BACKUP_SECRETS_KEY` in `.env` if you use auto.

## Restore

**List backups → Restore this** (or **Restore latest**) with your passphrase
(or the saved key file via the API). The archive downloads, decrypts and is
staged; it applies on the next server restart, keeping your current database
as `data/backups/app-pre-restore-*.db`. Vault files are copied over, never
deleted. Restart the server/container to apply.

Beside **Disconnect**, Settings shows **Last backup** and **Last restore**
in local time (`HH:mm dd-MM-yy`, or "never"). The restore time is recorded
when the restore is staged and preserved across the restart that applies
it — applying a restore replaces the database with the backup's copy, so
the applied-restore record is kept in `restore-applied.json` beside the
database rather than only inside it.

## Troubleshooting

- **`redirect_uri_mismatch`** — the URI in Settings/`.env` differs from
  Google Cloud by even one character (scheme, host, trailing slash). Make
  them identical; wait a few minutes after editing Google Cloud.
- **`access_denied` / app blocked** — your account isn't a Test user while
  the consent screen is in Testing, or you declined. Add yourself as a test
  user or publish the app (step 3).
- **Connected, then "reconnect" after ~7 days** — Testing-mode refresh
  tokens expire weekly. Publish the app (step 3), then Reconnect once.
- **"Google didn't return a refresh token"** — remove OmniCore at
  <https://myaccount.google.com/permissions>, then Connect again.
- **Backups not visible in Drive** — correct: appDataFolder is hidden.
  See them via **List backups** in Settings (or Drive → Settings → Manage
  apps shows the storage used).
- **Disconnect** revokes the token at Google and deletes the saved sign-in
  + automatic key copy. Backups already in Drive stay until you delete the
  app data in Drive → Settings → Manage apps.

Limits: archive is built in memory (256 MB compressed cap, single-part
upload); restore download cap 300 MB.
