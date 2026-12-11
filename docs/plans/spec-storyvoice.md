> Delete this file once every section below is done (or moved elsewhere). Remove a section as soon as it's completed.

# Storyvoice spec

## Write a spec for Storyvoice

- **Why:** Storyvoice has no written spec. Reviews (for example the Kokoro voice change, Dec 2026) cannot check the code against intended behavior, so limits, voice choice and privacy promises live only in code and README prose.
- **What the code does today (as far as the code shows):**
  - Page `src/storyvoice.php`: paste or import text, pick a narrator, set speed and pause, preview the first ~500 characters or narrate the whole passage, then play/download an MP3. Drafts are saved in localStorage.
  - Sidecar `storyvoice/server.mjs` (Node, only reachable from the `web` container through Apache at `/storyvoice/api/` and `/storyvoice/audio/`):
    - `GET /api/status`: installed voices (`id`, `name`, `description`), busy flag, `maxChars`, `ttlHours`.
    - `POST /api/generate`: validates text (1..`SV_MAX_CHARS`), voice (must be installed), speed 0.65–1.5, pause 0–2 s, title ≤150 chars. One job at a time (409 when busy). Per-IP and global hourly rate limits (429). Returns a job id.
    - Job polling, cancel, and MP3 serving; MP3s are deleted after `SV_AUDIO_TTL_HOURS`.
    - Guards: Host allowlist, Origin/X-Forwarded-Host CSRF check, JSON-only, raw body cap, 20-minute job timeout.
  - Engines: Kokoro (`storyvoice/kokoro_tts.py`, voices af_heart, af_bella, bf_emma) and Piper (lessac, alan). Text goes to the engine, WAV is converted to MP3 with ffmpeg.
  - Resource caps: `SV_CPUS` (also Kokoro's thread count via `OMP_NUM_THREADS`), `SV_MEM_LIMIT`.
- **Where the spec should live:** `docs/storyvoice-spec.md` (linked from the README's Storyvoice section).
- **What it should cover:**
  - Behaviors: user flows (preview vs full, cancel, retry when busy), voice list and the default voice, what "pause" means per engine (Piper sentence silence vs Kokoro per-sentence silence).
  - Inputs/outputs: API endpoints, request/response shapes, error codes and messages, MP3 format.
  - Constraints: limits and their env vars, rate limits, one-job-at-a-time, timeouts, memory/CPU budget, privacy promise (text sent to the server, MP3s deleted after TTL, nothing else kept).
  - Out of scope: accounts, persistent libraries, non-English voices, streaming playback.
- **Sources to draw from:** `README.md`, `src/storyvoice.php`, `storyvoice/server.mjs`, `storyvoice/kokoro_tts.py`, `storyvoice/Dockerfile`, `docker-compose.yml`, `docs/plans/tests-storyvoice.md` (its case list is close to an API contract), commit history (`git log -- storyvoice src/storyvoice.php`).
- **Door:** two-way. Docs only.
- **Open questions only the owner can answer:**
  - Which voice should be the default? Today it is the first installed one (Kokoro "Heart"), which is slower than Piper.
  - What is the longest narration that must finish inside the 20-minute timeout on the production CPU cap?
  - Are the privacy promises (no logging of text, TTL deletion) commitments or best effort?
  - Should more languages or voices be in scope?
- **Suggested scope:** in: a single spec doc describing current intended behavior. Out: changing behavior to match the spec (file follow-ups instead).
