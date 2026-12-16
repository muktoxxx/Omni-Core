# Deploy, update, back up

Short version: clone → `cp .env.example .env` → fill in → `docker compose up -d`. Everything else below is detail.

## 1. What GitHub publishes

The repo is public: <https://github.com/muktoxxx/Omni-Core>. GitHub Actions
(`.github/workflows/`) does:

- **CI** on every push and PR: build, all unit/E2E/security/AI suites, a Docker image smoke test.
- **Release image** on every push to `main` (`:edge`) and every `vX.Y.Z` tag (`:X.Y.Z`, `:X.Y`, `:latest`):
  - multi-arch (amd64 + arm64) images go to `ghcr.io/muktoxxx/omni-core`;
  - tags also create a GitHub Release (notes from `CHANGELOG.md`) with the Android APK attached.

Until the first `vX.Y.Z` tag is pushed there is **no `:latest` image** — only
`:edge`, which moves with every push to `main`. Build from source (below) is
the primary path until then; use `:edge` only if you accept moving main.

## 2. Install on the server

You need a Linux server with Docker and git. Fresh Ubuntu/Debian:

```bash
sudo apt update && sudo apt install -y git
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER      # then log out and back in
```

Then:

```bash
sudo mkdir -p /opt/omnicore && sudo chown $USER /opt/omnicore
git clone https://github.com/muktoxxx/Omni-Core.git /opt/omnicore && cd /opt/omnicore
cp .env.example .env
nano .env                 # fill in what you want (below); anything left empty stays off
docker compose up -d      # the first start builds the app: a few minutes
cat data/api-token        # web password (unless you set API_TOKEN yourself)
```

**Changing settings later:** edit `.env`, then `docker compose up -d`. Only what changed restarts.

### What to put in `.env`

| You want | Set | Notes |
|---|---|---|
| Your time zone | `TIMEZONE=Asia/Riyadh` | |
| Telegram bot + reminders | `TELEGRAM_BOT_TOKEN=` from @BotFather | Message the bot. It replies with your user id: put that in `TELEGRAM_ALLOWED_USER_IDS` and run `docker compose up -d`. |
| Local AI | `COMPOSE_PROFILES=ai` | Starts Ollama, connects the app, and downloads `AI_CHAT_MODEL` + `AI_EMBEDDING_MODEL` (about 2.3 GB; watch `docker compose logs -f omnicore-app`). Needs about 8 GB RAM. |
| Mini App + phone access, quickly | `COMPOSE_PROFILES=quicktunnel` | A free `https://….trycloudflare.com` address, no account or domain. The bot sends you the link and sets the **Open** button. The address changes whenever the tunnel restarts. Good for trying it out. |
| Access from anywhere, permanently | `COMPOSE_PROFILES=tunnel`, `CLOUDFLARE_TUNNEL_TOKEN=` | Your own domain, behind Cloudflare Access. See below. |
| Telegram Mini App on your domain | `PUBLIC_URL=https://tg.yourdomain.com` | With `tunnel`; see below. |
| Web app from other devices at home | `LISTEN=0.0.0.0` | Then `http://<server-ip>:3000`. Plain http, so keep it to your own network. Leave `TRUST_PROXY` unset/false for direct access. |
| Behind Cloudflare Tunnel / quicktunnel | `TRUST_PROXY=true` | Only when every request arrives through the tunnel and the port is not directly reachable; identifies clients by `CF-Connecting-IP` for auth throttling. Never combine with direct `LISTEN=0.0.0.0` exposure. |

Several extras: `COMPOSE_PROFILES=ai,quicktunnel`. The Telegram Mini App needs an https address, which is why it only appears with `quicktunnel` or `tunnel`.

Docker sets the app's own paths, port and folder permissions. The app creates `data/` and `vault/` and runs as the owner of `vault/` (uid 1000 if Docker created it). Every setting is in [CONFIGURATION.md](CONFIGURATION.md).

### Cloudflare Tunnel (no open ports)

1. Cloudflare **Zero Trust** → Networks → Tunnels → **Create a tunnel** → Cloudflared. On the install screen, copy only the token (`eyJ…`) into `CLOUDFLARE_TUNNEL_TOKEN`, and add `tunnel` to `COMPOSE_PROFILES`. Run `docker compose up -d`.
2. In the tunnel's **Public Hostname** tab, add `workspace.yourdomain.com` → type **HTTP**, URL **`omnicore-app:3000`**.
3. Access → Applications → add `workspace.yourdomain.com`, with an email One-time PIN rule for your address, so only you get in.
4. Mini App (optional): add a second hostname, e.g. `tg.yourdomain.com` → `omnicore-app:3000`, with an Access **Bypass** rule (Telegram's in-app browser can't do the Access login; Telegram's signed login protects it instead). Set `PUBLIC_URL=https://tg.yourdomain.com` and run `docker compose up -d`. Details: [GUIDE.md](GUIDE.md#cloudflare-tunnel).

**About the quick tunnel:** anyone who knows the random address can reach the sign-in page. The web app still needs the password, and the Mini App needs your Telegram account, but there's no Cloudflare Access in front. For daily use, move to `tunnel` with your own domain.

Without a tunnel, the web app is reachable on the server only (`127.0.0.1:3000`), or on your network with `LISTEN=0.0.0.0`. From your PC: `ssh -L 3000:127.0.0.1:3000 you@server`, then open http://127.0.0.1:3000. The Telegram bot works either way.

### Check it works

- `docker compose ps`: `omnicore_app` shows **(healthy)**.
- Send the bot `/todo Test !p1 @today 10:00`; it shows up in the web app.
- Logs: `docker compose logs -f omnicore-app`.

Existing Obsidian vault? Change `./vault:/vault` in `docker-compose.yml` to its path. If the files live on a Windows/macOS-shared mount, set `VAULT_POLLING=true`.

`scripts/install.sh` does the same as the commands above (copies `.env` if missing, starts, waits, tells you where the password is) if you prefer one command.

## 3. Update

**With a button:** add `updater` to `COMPOSE_PROFILES` in `.env` (e.g. `COMPOSE_PROFILES=quicktunnel,updater`) and run `docker compose up -d` once. Then use **Settings → App & updates → Check for updates / Update now**. The button runs the same `scripts/update.sh --yes` shown below, through a small helper container (`docker/updater/`):
- it gets the Docker socket, so it can rebuild and restart the app (that means it controls Docker on this machine);
- it mounts your home folder read-only so `git fetch` can use your SSH key or saved credentials (another home: `UPDATER_HOME=/home/you` in `.env`);
- it runs as the owner of the checkout, so the files stay yours;
- it does nothing until you tap a button. The app and the helper talk through `data/.update/` (`request.json`, `status.json`, `last.log`).

If the button fails with "backup failed" and the log is a `docker --help` dump, the helper could not use `docker compose` (fixed in 0.8.2, but the backup step runs from your current checkout, so a pre-0.8.2 checkout cannot fix itself this way). One-time fix on the server, from the checkout: `git pull` once, then tap Update again; or rebuild the helper: `docker compose --profile updater build omnicore-updater && docker compose --profile updater up -d omnicore-updater`.

If the button says the fetch failed, run `git fetch` on the server as the same user once; the helper can't answer password prompts or add new SSH host keys.

**From the command line:**

```bash
cd /opt/omnicore
scripts/update.sh --check     # anything new? (exit code 10 = yes)
scripts/update.sh             # show changes → confirm → back up → update → verify
```

What it does, every time:
1. `git fetch`, then shows the commits and any **database migrations**.
2. Snapshots the database to `data/backups/app-<time>-pre-update-<commit>.db`, using SQLite's online backup, so the app stays up.
3. Checks out the new code and rebuilds/restarts (the extras in `COMPOSE_PROFILES` keep running):
   - **docker** (default): `docker compose build` + `up -d`.
   - **image** (`OMNICORE_IMAGE` set in `.env`): `docker compose pull` + `up -d`.
   - **node**: `npm ci && npm run build`, then restarts the systemd unit `omnicore` (or pm2, or `OMNICORE_RESTART_CMD`).
4. Waits until `/health` reports the **new commit**.
5. If anything fails, it **rolls back on its own**: the old code goes back, and if the new version had started and migrations were included, the pre-update database too. Then it checks the old version is healthy.

Other options:

```bash
scripts/update.sh --yes            # no prompt (cron, CI)
scripts/update.sh --ref v0.6.0     # a specific tag or branch
scripts/update.sh --rollback       # back to the version before the last update
```

**Prebuilt images instead of building on the server** (faster, good for a Raspberry Pi):

```bash
echo "OMNICORE_IMAGE=ghcr.io/muktoxxx/omni-core:edge" >> .env   # :latest/:X.Y.Z only exist after a vX.Y.Z tag
scripts/update.sh        # pulls and restarts with --no-build, with backup + rollback
# by hand, the equivalent is:
docker compose pull && docker compose up -d --no-build
```

Note: with `OMNICORE_IMAGE` set, a plain `docker compose up -d` may still
rebuild locally because the compose file also has a `build:` section — use
`--no-build` (or `scripts/update.sh` / `scripts/install.sh`, which handle it).

**Automatic updates** (optional): a weekly systemd timer.

```ini
# /etc/systemd/system/omnicore-update.service
[Service]
Type=oneshot
WorkingDirectory=/opt/omnicore
ExecStart=/opt/omnicore/scripts/update.sh --yes
User=<you>

# /etc/systemd/system/omnicore-update.timer
[Timer]
OnCalendar=Fri 04:00
Persistent=true
[Install]
WantedBy=timers.target
```

`sudo systemctl enable --now omnicore-update.timer`. Releases are tested in CI, and the script rolls back on failure. Even so, a weekly timer at a quiet hour is safer than a nightly one.

## 4. Coolify (VM with Coolify installed)

Use the dedicated **`docker-compose.coolify.yml`** — not the stock
`docker-compose.yml`, which uses bind mounts, fixed container names, a
published host port, and optional profiles (including the docker.sock
updater) that don't belong in Coolify.

1. Coolify → New Resource → Application → GitHub repo `muktoxxx/Omni-Core`,
   branch `main`, Build Pack **Docker Compose**, compose file
   `docker-compose.coolify.yml`.
2. Assign your HTTPS domain to service `omnicore-app`, port `3000`.
3. Environment variables in Coolify: `API_TOKEN` (**required**, 16+ chars —
   the compose file refuses to start without it), `TIMEZONE`, and optionally
   `PUBLIC_URL=https://<your-domain>` (Mini App), `TELEGRAM_BOT_TOKEN`,
   `TELEGRAM_ALLOWED_USER_IDS`. AI is off by default (`AI_PROVIDER=none`;
   voice capture still works); point `OLLAMA_BASE_URL`/`AI_BASE_URL` at a
   separate service to enable it.
4. Deploy. Data lives in named volumes `omnicore-data`, `omnicore-vault`,
   `omnicore-config` — confirm they appear in Coolify's storage UI and back
   them up (VM snapshot / Coolify backup / restic).
5. Update = back up first, then Redeploy in Coolify. There is no updater
   helper in this compose file, on purpose.

`TRUST_PROXY` defaults to `true` in the Coolify compose because the app is
only reachable through Coolify's proxy (no host port is published). If you
publish the port directly, set `TRUST_PROXY=false`.

## 5. Without Docker (node mode)

```bash
git clone https://github.com/muktoxxx/Omni-Core.git /opt/omnicore && cd /opt/omnicore
cp .env.example .env    # edit
npm ci && npm run build
```

```ini
# /etc/systemd/system/omnicore.service
[Unit]
Description=OmniCore Workspace
After=network-online.target
[Service]
WorkingDirectory=/opt/omnicore
ExecStart=/usr/bin/node apps/server/dist/boot.js
Restart=on-failure
User=<you>
Environment=NODE_ENV=production
[Install]
WantedBy=multi-user.target
```

`sudo systemctl enable --now omnicore`. `scripts/update.sh` detects node mode and restarts the unit; give your user passwordless `sudo systemctl restart omnicore`, or set `OMNICORE_RESTART_CMD`.

## 6. Backups and restore

```bash
docker compose exec omnicore-app node apps/server/dist/backup.js          # snapshot now
docker compose exec omnicore-app node apps/server/dist/backup.js --list
# restore (the app must be stopped):
docker compose stop omnicore-app
docker compose run --rm --no-deps omnicore-app node apps/server/dist/backup.js --restore /data/backups/<file>.db
docker compose up -d omnicore-app
```

Node mode: `npm run backup`, `node apps/server/dist/backup.js --restore data/backups/<file>.db`.

Snapshots keep the newest 20 (`--keep N`). The **vault is plain files**: back it up with git, Syncthing, your NAS or restic. The database holds what isn't in the files (remarks, reminder history, snoozes, the AI index), so copy `data/backups/` off the machine too.

## 7. Troubleshooting

| Symptom | Fix |
|---|---|
| Files in `vault/` owned by the wrong user | Set `PUID`/`PGID` in `.env` to your `id -u` / `id -g` and run `docker compose up -d`; the app re-owns the folders on start |
| AI buttons don't appear | Is `ai` in `COMPOSE_PROFILES`? The first start downloads the models; `docker compose logs omnicore-app \| grep ai` shows progress. Your own Ollama: `OLLAMA_BASE_URL=http://host.docker.internal:11434` (`127.0.0.1` inside Docker is the container itself). |
| Web app doesn't open | On the server itself: `curl -s localhost:3000/health`. If that answers, the app is fine and it's the address you're using: from another device you need `LISTEN=0.0.0.0` (then `http://<server-ip>:3000`) or a tunnel. With Docker inside WSL, open `http://localhost:3000` in Windows. |
| No "Open" button / Mini App in Telegram | Telegram needs https: add `quicktunnel` (or `tunnel` + `PUBLIC_URL`) and run `docker compose up -d`. Reopen the chat after the bot sends the link. |
| Forgot the web password | `cat data/api-token` (or `API_TOKEN` in `.env` if you set one) |
| Edits in Obsidian aren't picked up | `VAULT_POLLING=true` (Docker on Windows/macOS) |
| `update.sh`: "local changes to tracked files" | Someone edited files on the server: `git stash` or `git diff` them, then retry |
| `update.sh`: "this branch tracks nothing" | You're on a pinned tag: `git checkout main`, then `scripts/update.sh` |
| Health check never passes | `docker compose logs --tail 100 omnicore-app`; the script has already rolled back |

## Android APK signing (one-time, do this once)

Without signing secrets, GitHub Actions ships a **debug APK**: each build runner
generates a fresh debug key, so every release is signed differently and Android
refuses to install it over the previous version ("app not installed" / signature
mismatch). The in-app updater detects this and offers a guided
uninstall-then-install, but proper signing makes updates one tap.

One-time setup (the keystore is yours — never commit it):

1. Create a keystore on a computer with a JDK (or in Termux with `openjdk`):
   `keytool -genkeypair -v -keystore omnicore.jks -alias omnicore -keyalg RSA -keysize 2048 -validity 10000`
   Choose strong passwords and back the `.jks` file up somewhere private.
   Losing it means future updates need uninstall-then-install again.
2. Base64-encode it: `base64 -w0 omnicore.jks` (macOS: `base64 -i omnicore.jks`).
3. In GitHub: repo → Settings → Secrets and variables → Actions → add:
   - `OMNICORE_KEYSTORE_BASE64` — the base64 text
   - `OMNICORE_KEYSTORE_PASSWORD` — keystore password
   - `OMNICORE_KEY_ALIAS` — `omnicore`
   - `OMNICORE_KEY_PASSWORD` — key password
4. Next version tag: the workflow builds the signed release APK and attaches
   that to the Release instead of the debug one. The first signed build still
   won't install over a debug-signed install (different key) — use the in-app
   guided reinstall once; every update after that installs in place, keeping
   your login.

In-app updates (0.8.3+): Settings → App & updates downloads the APK inside the
app with progress (no browser), checks the signing key against the installed
app, and hands it to the Android installer. Server address + password are
mirrored to native storage so they survive WebView storage loss, and can be
backed up to / restored from `Downloads/omnicore-connection.json` (contains
your password — keep it private) for the uninstall case. Downloaded APKs are
deleted on next launch.

## Encrypted S3 / Sia backup

Settings → Updates & system → **Encrypted backup (S3 / Sia)** backs up the
vault + database encrypted (AES-256-GCM) to any S3-compatible endpoint.
Each user has their own target and their own private key (generated in
Settings, shown once as a key file to save offline, stored only wrapped
under that user's backup passphrase — there is no shared key).

For Sia Storage: the sia.storage app (hosted indexer, free tier) does not
expose a public S3 API. Run the self-hosted **s3d** gateway against your
Sia account on a machine the OmniCore server can reach, create a bucket
there, and enter its endpoint (typically `http://<lan-ip>:<port>`), bucket
and keys in Settings. LAN endpoints are allowed with a warning;
cloud-metadata addresses are blocked. Restore downloads + decrypts with
your passphrase or imported key file and applies on the next restart
(previous database kept under `data/backups/app-pre-restore-*.db`).
Limits: archive is built in memory (256 MB compressed cap, single-part
upload); schedule it yourself for now (no built-in timer yet).

## Encrypted Google Drive backup

Settings → Updates & system → **Encrypted backup (Google Drive)** uploads the
same per-user AES-256-GCM archive as S3 to Drive's hidden `appDataFolder`
(scope `drive.appdata` only). It needs **your own Google Cloud OAuth Web
client** — nothing is pre-configured; exact project/API/consent/client steps
(including the optional Android client + debug/release SHA-1) are in
[GOOGLE_DRIVE_BACKUP.md](GOOGLE_DRIVE_BACKUP.md). Enter the client in Settings
per user or via `GOOGLE_DRIVE_CLIENT_ID` / `GOOGLE_DRIVE_CLIENT_SECRET` /
`GOOGLE_DRIVE_REDIRECT_URI` in `.env`. Manual backup/list/restore plus an
opt-in automatic schedule (6h–7d; enabling it stores the backup key
re-wrapped under the server master secret — the card and doc warn plainly).
