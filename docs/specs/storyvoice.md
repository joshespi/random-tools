# Storyvoice spec

Source of truth for what `src/storyvoice.php`, `src/assets/readaloud-core.js`, `storyvoice/server.mjs` and `storyvoice/kokoro_tts.py` do. If the code and this file disagree, fix one of them.

## Overview

Storyvoice has two modes. **Read aloud** speaks the text right away with the device's own voices (the browser's Web Speech API) and sends nothing anywhere. **Generate narration** turns the text into an MP3; it is the one feature in this repo that sends data to the server. The page runs in the browser; the narration runs in a separate "sidecar" container (a helper service next to the web container) written in Node. The sidecar starts a text-to-speech engine and pipes its audio into `ffmpeg`, which encodes MP3.

The sidecar is not reachable from outside. Apache in the web container proxies two paths to it: `/storyvoice/api/` and `/storyvoice/audio/` (`apache/storyvoice-proxy.conf`).

## Behaviors

### Writing and importing text

- The user types or pastes a story and an optional chapter title (max 150 characters).
- "Import .txt" loads a plain-text file of up to 400,000 bytes into the text box. If the title is empty, the file name (without `.txt`, cut to 150 characters) becomes the title. Larger files are rejected with a toast.
- "Sample story" fills in a short sample text and title. If there is already text, it asks before replacing it.
- The page shows word count and `characters / maxChars`, counting characters the same way the server does (an emoji counts as one). Over the limit, the count turns red and "Generate narration" is disabled. "Try the opening first" stays enabled, because the preview is short.
- Both buttons are disabled while the text is blank, no voices loaded, or a job is running.

### Drafts

- The text and title are saved to `localStorage` under `storyvoice-draft`: about 0.5 s after typing stops, on "Save draft", after import or sample, and when the tab closes.
- A saved draft is restored on load. Settings (voice, pace, pause) are not saved.
- Drafts never leave the browser until the user starts a narration.

### Narration settings

| Setting | Control | Range | Default |
| --- | --- | --- | --- |
| Narrator | select | installed voices | first voice in the list |
| Reading pace (speed) | slider, step 0.05 | 0.65 to 1.5 | 1 |
| Pause between sentences | slider, step 0.1 | 0 to 2 seconds | 0.3 |

### Voices

The server lists a voice only if its model files exist in the image. Order is fixed:

| id | Name | Description | Engine |
| --- | --- | --- | --- |
| `af_heart` | Heart | American English, natural, expressive | Kokoro |
| `af_bella` | Bella | American English, warm | Kokoro |
| `bf_emma` | Emma | British English, clear | Kokoro |
| `am_michael` | Michael | American English, male, steady | Kokoro |
| `bm_george` | George | British English, male, warm | Kokoro |
| `en_US-lessac-medium` | Lessac | American English, medium quality | Piper |
| `en_GB-alan-low` | Alan | British English, compact voice | Piper |

- The default voice is the first installed one. Today that is Heart (Kokoro), which is slower than Piper (see Open questions).
- A Piper voice whose `<id>.onnx.json` has no valid `audio.sample_rate` is not listed, and the server logs why.
- If no voices are installed, the page shows "No voices available" and both buttons stay disabled.
- Kokoro voices speak at a fixed 24000 Hz. Piper voices use the rate in their own `.onnx.json`.

### Preview vs full narration

- "Generate narration" sends the whole text.
- "Try the opening first" sends only the opening of the text. If the text is longer than 500 characters, the page takes the first 500, cuts at the last `. `, `! ` or `? ` if that is past character 150, otherwise at the last space.
- The server cannot tell the two apart. A preview is a normal request: it counts against the rate limits (unless cancelled early, see `SV_CANCEL_REFUND_SECONDS`) and takes the one job slot.
- The result panel labels the audio "Opening sample" or "Full passage", with the voice name and "Deleted after N hours". The download file is named from the title (letters, digits, spaces and hyphens only; `story` if nothing is left), with `-sample` for previews, plus `.mp3`.

### Progress, cancel and retry

- After a start request succeeds (202), the page polls `GET /api/jobs/:id` every 1 second. A failed poll is retried after 2 seconds; the third failure in a row stops polling and shows an error toast.
- While `state` is `running`, the page shows the `phase` text. `phase` is display-only; the page decides what to do from `state` alone.
- `ready`: the audio player and "Download MP3" link appear.
- `error`: an error toast shows the job's `error` message.
- `cancelled`: no message.
- "Cancel" sends `POST /api/cancel`. The status text becomes "Cancelling..." until the next poll shows `cancelled`.
- Only one job runs at a time. If someone else is narrating, the start request fails with 409 and the page shows the message in a toast. The user retries by pressing the button again; there is no automatic retry or queue. On load, if `/api/status` says `busy`, the page shows the same message as a toast.
- Loading `/api/status` is retried up to 4 more times (1, 2, 4, 8 s) on network errors and 5xx responses, because the sidecar can be briefly down during a deploy.

### Read aloud (device voices)

Runs entirely in the browser through `window.speechSynthesis`. No request to the sidecar, no job slot, no rate limit, no character limit, and it works when the sidecar is down.

- **Voices:** only voices with `localService === true` are listed in the "Read aloud on this device" select as "Name (lang)", English first, then by name. Cloud voices (for example Chrome's "Google US English" or Edge's "Online (Natural)" voices) are left out on purpose, because they send the text to Google or Microsoft. The default is the browser's default voice if it is English; else, if the browser's language is English, a voice with exactly that language (for example `en-US`); else the first English voice; else the browser's default voice; else the first. (Alphabetical order alone would pick a macOS novelty voice such as "Albert".) The user's pick is kept when the list refreshes.
- **Loading voices:** browsers often return no voices at first. The list is filled on load, on `voiceschanged`, and again 1.5 s after load. If there are still no device voices (or no `speechSynthesis` at all), the block stays hidden and the page shows "Read aloud isn't available in this browser."
- **Enabled when** the text is not blank and a device voice is selected. It does not depend on a running narration, the server's voices, or the character limit.
- **Snapshot:** the text is read as it was when "Read aloud" was pressed. Editing during reading changes nothing until the next start. If the text has nothing speakable (for example only `...`), the page shows "There is nothing to read aloud." as a toast.
- **Sentences:** the text is split with the same rules as Kokoro (see "Pause per engine"), then any piece over 220 characters is cut at the last `, ` `; ` or `: ` before the limit, else the last space, else at 220. Each piece is its own utterance (this also avoids Chrome stopping long utterances after about 15 seconds).
- **Settings:** Reading pace sets `utterance.rate` 1:1, read when each piece starts, so a change applies to the next piece. Pause between sentences is silence after each real sentence end, not after the extra cuts in a long sentence.
- **Controls:** while reading, "Read aloud" is replaced by "Pause"/"Resume" and "Stop", and the voice select is locked. Pausing during the silence between sentences holds the remaining silence; Resume waits out the rest. Pausing just as a piece ends holds before the next piece. If the browser reports a speech error other than one caused by Stop or Pause, reading stops and the page shows "Read aloud stopped (error)." as a toast. Stop (or leaving the page, or reaching the end) cancels speech and resets the controls.
- **Now reading:** the "Listening room" panel shows the current sentence and "Sentence N of M". It is `aria-live="off"` so screen readers don't talk over the speech.
- **Browser quirks handled:** the first sentence is spoken straight from the click (Safari only allows speech started by a user action); `speechSynthesis.cancel()` runs before each start, and `resume()` after each stop (Chrome otherwise stays paused and the next run is silent); every callback checks a run counter so a cancelled utterance's `onend` can't start the next sentence.
- Voice quality and the voice list depend on the device and browser.

### Pause per engine

"Pause" is silence after each sentence. Both engines honor the same range, but find sentences differently.

| Engine | How the pause is made |
| --- | --- |
| Piper | Piper's own `--sentence_silence <pause>`. Piper decides where sentences end. |
| Kokoro | `kokoro_tts.py` splits the text into sentences itself, speaks each one separately, and adds `pause` seconds of silence after each one (including the last). |

Kokoro sentence splitting rules:

- A sentence ends at `.`, `!`, `?` or `…`, optionally followed by a closing quote or bracket (`"`, `'`, `”`, `’`, `)`, `]`), then whitespace.
- A blank line (a line break, optional spaces, another line break) also ends a sentence. A single line break does not.
- No split without whitespace after the punctuation ("3.14" stays together).
- A piece ending in `Mr`, `Mrs`, `Ms`, `Dr`, `Prof`, `St`, `Mt`, `Jr`, `Sr`, `vs`, `e.g`, `i.e` or a single capital initial (`J.`) is joined to the next piece.
- Pieces with no word characters (for example `...` or a dash) are dropped. Input with nothing speakable makes the engine exit with an error.

Speed: Kokoro gets `--speed <speed>`; Piper gets `--length_scale <1/speed>` (a larger length scale is slower).

## Inputs and outputs

Apache serves the endpoints under `/storyvoice`. Errors are JSON `{"error": "<message>"}`. Every JSON response sends `Cache-Control: no-store`.

### Endpoints

| Method and path | Purpose | Success |
| --- | --- | --- |
| `GET /api/status` | Voices and limits | 200 |
| `POST /api/generate` | Start a narration | 202 |
| `GET /api/jobs/:id` | Poll a narration | 200 |
| `POST /api/cancel` | Cancel the running narration | 200 |
| `GET /audio/<job id>.mp3` | Download the MP3 | 200 |

### `GET /api/status`

```json
{
  "voices": [{"id": "af_heart", "name": "Heart", "description": "American English · natural, expressive"}],
  "busy": false,
  "maxChars": 20000,
  "ttlHours": 24
}
```

`voices` has exactly `id`, `name`, `description`; the engine and sample rate are not exposed. `busy` is true while a job is running.

### `POST /api/generate`

Request (JSON):

```json
{"text": "...", "voice": "af_heart", "speed": 1, "pause": 0.3}
```

| Field | Rule |
| --- | --- |
| `text` | String, not blank after trimming, at most `maxChars` characters (Unicode code points, so an emoji counts as one) |
| `voice` | Must be the id of an installed voice |
| `speed` | Finite number, 0.65 to 1.5 |
| `pause` | Finite number, 0 to 2 (seconds) |

Response `202`: `{"id": "<uuid>"}`.

The checks run in this order: Host, Origin, content type, body size, JSON parse, busy, field validation, rate limits. So a busy server answers 409 even for an invalid body, and a request that fails validation does not count against the rate limits.

### `GET /api/jobs/:id`

```json
{"id": "<uuid>", "state": "running", "phase": "Speaking your story"}
```

(`error` and `audio` are omitted from the JSON while unset.)

| `state` | Meaning | Also set |
| --- | --- | --- |
| `running` | Generating | `phase` |
| `ready` | MP3 is available | `audio`: `<id>.mp3`, relative to `/storyvoice/audio/` |
| `error` | Failed | `error`: message |
| `cancelled` | Stopped by `POST /api/cancel` | `error`: "Generation cancelled." (the page shows no message for it) |

- `phase` is human-readable text for display. Clients must not branch on it. Today it is "Starting", then "Speaking your story".
- There is no `status` field.
- Jobs live in memory only. A server restart forgets them (404). The cap is the greater of 100 and `SV_GLOBAL_PER_HOUR * SV_AUDIO_TTL_HOURS`. The oldest finished job is dropped first.
- A `ready` job is forgotten when the cleanup sweep deletes its MP3. An `error` or `cancelled` job is forgotten by the sweep once `SV_AUDIO_TTL_HOURS` have passed since it finished.

### `POST /api/cancel`

Request: `{"id": "<job id>"}`. Always answers `200 {"ok": true}`, even for an unknown or finished job; this is intended, so the page never has to handle a cancel race. It only stops the job if that job is the one currently running. The state becomes `cancelled` shortly after, once the child processes exit, and the job's start may then be given back to the rate limits (early cancels only, see Limits and timing).

### `GET /audio/<id>.mp3` and `HEAD /audio/<id>.mp3`

- Only names matching `<36 hex-and-dash characters>.mp3` are served; anything else is the generic 404.
- Audio uses private caching up to its remaining retention time. The server accepts single byte ranges for seeking and returns 416 for unsatisfiable ranges.
- A missing or expired file gives 404 "The requested file was not found."

### Errors

| Status | Message | When |
| --- | --- | --- |
| 400 | Invalid request. | Body is not valid JSON |
| 400 | Check the text and narration settings. Maximum: N characters. | Any field rule above fails |
| 403 | (empty body) | Host header not in the allowlist |
| 403 | Please open Storyvoice from its own page. | POST with a missing or mismatched Origin (CSRF check) |
| 404 | Narration not found. The app may have restarted. | Unknown job id |
| 404 | The requested file was not found. | Missing MP3 |
| 404 | Not found | Any other path |
| 409 | Someone else is narrating right now. Please try again in a minute or two. | A job is already running |
| 413 | This passage is too large. | Raw body over the cap |
| 415 | JSON required. | `Content-Type` is not `application/json` |
| 429 | You've reached the limit of N narration(s) per hour. Try again in about M minute(s). | Per-IP limit |
| 429 | Storyvoice is very busy right now. Try again in about M minute(s). | Global limit |
| 500 | The app could not complete this request. | Unexpected failure |

A job that fails after it started reports `state: "error"` with "Could not create the audio. Please try again." or a timeout message asking for a shorter passage.

### MP3 format

- Mono MP3 via `libmp3lame` at 48 kbit/s.
- Sample rate follows the voice: 24000 Hz for Kokoro, the voice's own rate for Piper.
- One MP3 per job. The encoder writes `<job id>.mp3.part` in the audio directory. The server renames it to `<job id>.mp3` after both programs succeed. Only the finished MP3 can be downloaded. A failed or cancelled job leaves no MP3.

### Generation pipeline

- The engine reads the text on stdin and writes raw PCM to stdout. PCM (pulse-code modulation) is uncompressed audio: here, signed 16-bit little-endian samples, one channel, with no file header.
- Piper runs in a warm worker when `SV_PIPER_WORKER=1` (the image default), else as `python -m piper --output-raw` per job. Kokoro runs as `kokoro_tts.py --output -`, 24000 Hz.
- The warm worker is one long-running `piper_worker.py` with every installed Piper voice loaded. It takes one JSON request per job and sends the same raw PCM as `piper --output-raw`. The rules:
  - A worker the server stops (cancel, timeout, a failed encoder) is replaced at once.
  - If the worker crashes mid-job, that job is retried once as its own `python -m piper` process, within the job's original 20 minutes. A cancelled job is not retried. The replacement worker starts only after the retry ends, so the two never load the models at the same time.
  - After 3 crashes in a row with no clean job in between, the server stops using the worker and runs Piper as one process per job until it restarts.
- The PCM is piped straight into `ffmpeg` (`-f s16le -ar <rate> -ac 1`), which writes the MP3. There is no temporary WAV file. The one phase is "Speaking your story".
- If either program fails, the other is stopped. Process names and exit codes are logged for diagnosis.
- `kokoro_tts.py` can still write a WAV file with `--output <path>`; the server does not use it.

## Constraints

### Environment variables

Defaults shown. The compose file passes the `SV_*` limits and `SV_CPUS` through; the others are set in the Dockerfile or are for tests.

| Variable | Default | Meaning |
| --- | --- | --- |
| `SV_MAX_CHARS` | 20000 | Max characters of text per request, counted in Unicode code points (an emoji is one). Also sets the raw body cap: `max(450000, SV_MAX_CHARS * 12 + 10000)` characters (JSON `\uXXXX` escapes can grow a character up to 12 times, since an emoji takes two) |
| `SV_PER_IP_PER_HOUR` | 5 | Starts per IP per rolling hour (previews count) |
| `SV_GLOBAL_PER_HOUR` | 30 | Starts per rolling hour, all visitors |
| `SV_CANCEL_REFUND_SECONDS` | 30 | Refund window for cancels, see Limits and timing. `0` refunds nothing; a very large value refunds every cancel |
| `SV_AUDIO_TTL_HOURS` | 24 | Hours before an MP3 is deleted, and before a failed or cancelled job is forgotten |
| `SV_CPUS` | 2 | CPU cap for the sidecar container (compose `cpus:`); may be fractional. Compose also passes it in, and Kokoro uses it rounded down (at least 1) as its thread count |
| `SV_MEM_LIMIT` | 1536m | Compose only. Memory cap for the sidecar container |
| `OMP_NUM_THREADS` | 2 | Dockerfile default. Kokoro's thread count only when `SV_CPUS` is not set |
| `SV_ALLOWED_HOSTS` | `storyvoice:43188,127.0.0.1:43188,localhost:43188` | Comma-separated Host header allowlist |
| `SV_AUDIO_DIR` | `<app dir>/audio` | Where MP3s are written (mainly tests; compose mounts a volume at `/app/audio`) |
| `SV_VOICES_DIR` | `<app dir>/voices` | Where voice models are read (mainly tests) |
| `FFMPEG_BIN` | `ffmpeg` | Encoder program (mainly tests) |
| `PYTHON_BIN` | `python3` (Dockerfile: `/opt/tts/bin/python`) | Python used for Piper and Kokoro (mainly tests) |
| `SV_PIPER_WORKER` | off (Dockerfile: `1`) | `1` keeps a warm Piper worker running instead of starting Piper for each job, see Generation pipeline |
| `HOST` | `127.0.0.1` (Dockerfile: `0.0.0.0`) | Address the server listens on |
| `PORT` | 43187 (Dockerfile: 43188) | Port the server listens on |

A numeric variable that is missing, not a number, or not above 0 falls back to its default (`SV_CANCEL_REFUND_SECONDS` also accepts 0).

### Limits and timing

| Limit | Value |
| --- | --- |
| Jobs at once | 1 (409 for any other start request, including from the same user) |
| Per-IP and global rate limits | Rolling one-hour windows, kept in memory, reset when the server restarts |
| Job timeout | 20 minutes from the start, covering a crash retry too. Both programs receive SIGTERM, then SIGKILL if still running after 5 seconds |
| MP3 retention | `SV_AUDIO_TTL_HOURS`, measured from the file's last write; a sweep runs at start and every 15 minutes, so a file can live up to 15 minutes longer |
| Failed job retention | `error` and `cancelled` jobs: `SV_AUDIO_TTL_HOURS` after the job finished, by the same sweep |
| Proxy timeout | Apache `ProxyTimeout 30` seconds per request (polling and the start request are short, so this is not the job timeout) |
| Title length | 150 characters |
| Speed / pause | 0.65 to 1.5 / 0 to 2 s |

- The client IP is the last entry of `X-Forwarded-For` (the one Apache added), else the socket address. Behind another proxy or CDN, every visitor can look like one IP unless Apache uses `RemoteIPHeader` (see README).
- An early cancel does not count against the rate limits: if `POST /api/cancel` was received less than `SV_CANCEL_REFUND_SECONDS` after the job's start, then when the job reaches `cancelled` its one start is removed from both the per-IP and global windows. The time of the cancel request decides, not when the child processes exit. A later cancel, and failed and finished jobs, still count.

### Security guards

- Host allowlist: requests with an unknown `Host` get 403. This blocks DNS rebinding (a trick where an attacker's domain is pointed at an internal address).
- CSRF (cross-site request forgery: another site making the browser send a request on the user's behalf): every POST needs an `Origin` whose host equals the host the browser used. Apache appends the real host to `X-Forwarded-Host`; only the last entry is trusted.
- POST bodies must be JSON, and are read only up to the raw cap.
- Audio file names are matched against a strict pattern, so paths like `/audio/../` never reach the file system.
- The container runs as a non-root user with all capabilities dropped and `no-new-privileges`.

### Memory and CPU budget

- The container is capped at `SV_CPUS` CPUs (default 2) and `SV_MEM_LIMIT` (default 1536m), so a long narration cannot starve the web container.
- Kokoro's thread count must match the CPU cap. Without that, the engine sizes itself from the host's cores and runs several times slower under the cap.
- The engine streams audio to the encoder as it produces it. On 2026-12-11 at `SV_CPUS=2`, 20,000-character runs peaked at 854 MB for Kokoro Michael, about 840 MB for Kokoro Heart and George, and 504 MB for Piper Alan. The measured Kokoro runs took about 7–8 minutes.

### Privacy

- The browser sends the text, voice and settings when the user starts a narration. The title and drafts stay in the browser.
- Read aloud never sends the text anywhere. Only device voices are offered, because cloud browser voices would send it to Google or Microsoft.
- The server keeps the text in memory only while the job runs. It does not store text on disk and the code does not log it. The engine's and encoder's error output is discarded, not logged or shown, because it can echo the text.
- MP3s are deleted after `SV_AUDIO_TTL_HOURS`. Job records and rate-limit counters are in memory only; failed and cancelled job records are also dropped after `SV_AUDIO_TTL_HOURS`.
- The page tells users: "Read aloud stays on this device. Generate narration sends your text to the server; MP3s are deleted after N hours."
- Nothing else is kept. Whether these are commitments is an open question.

## Out of scope

- Accounts, sign-in, and a persistent library of narrations.
- Non-English voices.
- Streaming playback of server voices (the MP3 plays only after the job is `ready`; live listening uses device voices instead).
- Queueing jobs, or running more than one at a time.
- Saving settings or voice choice between visits.

## Open questions (owner)

- Which voice should be the default? Today it is the first installed one (Kokoro "Heart"), which is slower than Piper.
- What is the longest narration that must finish inside the 20-minute timeout on the production CPU cap?
- Are the privacy promises (no logging of text, TTL deletion) commitments or best effort?
- Should more languages or voices be in scope?
