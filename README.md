# Espi's Random Tools

Small everyday tools. PHP + Tailwind, runs in Docker. Almost everything stays in your browser (Storyvoice is the exception, see below).

- **Weighted Picker** — Options with weights and day-of-week bonuses. Optional decay (recent picks lose weight, then recover) and distance weighting from a chosen starting point. Named sets saved to localStorage with JSON import/export and CSV import. See [docs/specs/picker.md](docs/specs/picker.md).
- **Passphrase Generator** — Word-based passphrases from the 7,776-word EFF pool. Configurable count, delimiter, capitalisation, appended number/symbol.
- **Key Generator** — Random keys and secrets (base64, base64url, hex, UUID v4) with custom length and prefix. Presets for Laravel `APP_KEY`, JWT secrets and more.
- **Tip Calculator** — Bill, tip percentage and split, with optional round-to-whole-dollar per person.
- **Dice Roller** — d4–d100, any count, flat modifier, animated rolls and history.
- **Coin Flip** — Animated flip with streak tracking and history.
- **Meme Builder** — Templates or your own image (upload, paste or drop), draggable text, PNG download.
- **Storyvoice** — Paste text, pick a voice, get an MP3 narration (Kokoro and Piper TTS). The one tool that uses the server: your text is sent to it to be narrated, and the MP3s are deleted after 24 hours.

The app is installable as a PWA and works offline once visited (service worker in `src/sw.js`).

What changed in each release: [CHANGELOG.md](CHANGELOG.md).

## Run

```bash
docker compose up -d --build
```

Open [http://localhost:8083](http://localhost:8083). This serves the copy of `src/` baked into the image, CSS included.

For development, mount `src/` live and rebuild the CSS as you edit:

```bash
npm install     # first time
docker compose -f docker-compose.yml -f compose.dev.yml up -d --build
npm run watch   # leave running; the mount hides the image's built app.css
```

PHP edits then reflect immediately.

## Deploy

CI checks every PR and push. A deploy runs automatically when the checks pass and either a `v*` tag is pushed on main or a PR labelled `deploy` is merged to main. Runner and server setup: [docs/deploy-runner.md](docs/deploy-runner.md). An optional server-pull timer is described in [docs/deploy.md](docs/deploy.md).

To deploy by hand, on the server, from the repo:

```bash
scripts/deploy.sh            # git pull, docker compose up -d --build
scripts/deploy.sh --no-pull  # deploy what's checked out
scripts/deploy.sh --rollback # undo a failed deploy that moved the code
DEPLOY_REF=v1.2.0 scripts/deploy.sh  # deploy a tag or commit (detached checkout)
```

Every deploy rebuilds the images (layer-cached) and passes the short commit hash as the web image's `VERSION` build arg (from `APP_VERSION`, see `docker-compose.yml`), which bakes it into `/var/www/html/VERSION`. That hash is the app version: it's shown in the footer, busts the CSS cache, and is passed to the service worker (`/sw.js?v=<hash>`), so every deploy installs a fresh worker and cache. Without it (local dev) the version is `dev-<app.css mtime>`. Apache sends `Cache-Control: immutable` for `/assets/` files requested with `?v=`.

### Storyvoice

See the [spec](docs/specs/storyvoice.md) for behavior, API and limits.

Runs as a sidecar container (`storyvoice/`, Node + Kokoro + Piper) that only `web` can reach; Apache proxies `/storyvoice/api/` and `/storyvoice/audio/` to it. The first `docker compose up --build` downloads ~470 MB of voice models (Kokoro is ~350 MB of that).

Limits are env vars (defaults shown). The per-IP count includes previews.

| Variable | Default | |
| --- | --- | --- |
| `SV_MAX_CHARS` | 20000 | Max characters per request |
| `SV_PER_IP_PER_HOUR` | 5 | Requests per IP per hour |
| `SV_GLOBAL_PER_HOUR` | 30 | Requests per hour, all visitors |
| `SV_CANCEL_REFUND_SECONDS` | 30 | A cancel requested less than this many seconds after the start is not counted against the limits; `0` counts every cancel |
| `SV_AUDIO_TTL_HOURS` | 24 | Hours before MP3s are deleted |
| `SV_CPUS` | 2 | CPU cap for the storyvoice container; fractions like `1.5` are fine. Kokoro's thread count is this, rounded down (at least 1); the image's `OMP_NUM_THREADS=2` is only a fallback when `SV_CPUS` is unset |
| `SV_MEM_LIMIT` | 1536m | Memory cap for the storyvoice container. At `SV_CPUS=2`, 20,000-character narrations peaked at 854 MB for Kokoro Michael, around 840 MB for Heart and George, and 504 MB for Piper Alan. Kokoro runs took about 7–8 minutes. |

To tune, put overrides in a gitignored `.env` next to `docker-compose.yml` on the server, then `docker compose up -d` (no rebuild needed).

If the public server sits behind another proxy or CDN (e.g. Cloudflare), Apache sees every visitor as one IP, so the per-IP limit acts like a global one. Configure `RemoteIPHeader` (mod_remoteip) to fix that.

## Styles

Tailwind is compiled to `src/assets/app.css` (gitignored). The web image builds it in a Node stage, so nothing needs committing. For the dev setup above:

```bash
npm install     # first time
npm run build   # or: npm run watch
```

## Structure

```text
src/
├── assets/
│   ├── input.css      # Tailwind entry + global styles
│   └── app.css        # built output (gitignored; built in the image)
├── includes/
│   ├── pages.php      # page registry: nav label, title, subtitle, card description
│   ├── header.php     # head, nav, page heading, shared JS helpers
│   ├── footer.php
│   └── words.php      # EFF large wordlist
├── index.php
├── picker.php  passphrase.php  keygen.php  tip.php  dice.php  coin.php  meme.php  storyvoice.php
├── sw.js              # service worker
└── manifest.json
```

To add a tool: create `src/<name>.php` (include header/footer) and add one entry to `includes/pages.php`; the nav, home card and heading come from it.
