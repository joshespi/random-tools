> Delete this file once every section below is done (or moved elsewhere). Remove a section as soon as it's completed.

# Storyvoice refactors

## Make the warm Piper worker look like a child process inside run()

- **Why:** the warm Piper worker (`SV_PIPER_WORKER=1`) was bolted onto `run()` as special cases. `run()` now mixes two lifecycles: a spawned narrator piped into ffmpeg, and a long-lived worker whose framed stdout is hand-fed into ffmpeg. Every future change to finish, stop or timeout has to be checked against both. The worker path also had to rebuild by hand what `pipe()` gives the spawned path for free (backpressure, and EOF to ffmpeg; the missing EOF was only found through the "DEAF" ffmpeg test). Separately, `piperWorker` tells "we stopped it" from "it crashed" by reading `worker.killed`, which couples it to `run()`/`stopJob` always stopping it through `child.kill()`.
- **Where:** `storyvoice/server.mjs`:
  - `run()`: `speak.worker || spawn(...)`, `step.release?.()`, the `if (step === speak && speak.worker) encode.child.stdin.end()` special case in `finish`, `if (step.worker) continue` in the listener loop, the `if (!speak.worker) {...; return}` fork, the hand-written pause/drain/resume, `speak.release` / `encode.release`, and the `s.worker ? 'piper worker' : ...` in the error log.
  - `piperWorker()`: the `!worker.killed` crash test and `get()`'s `!child.killed`.
  - `frameReader()` stays as the protocol parser.
- **Proposed approach:** add a `workerJob(worker, request)` adapter (~40-50 lines) that returns an EventEmitter shaped like a child process:
  - `stdout`: a PassThrough (or a Transform built from `frameReader`) fed with each job's PCM frames, honouring backpressure; ended on the end frame.
  - `close` event: 0 on the end frame, 1 on the failed frame, non-zero if the worker dies mid-job (even with code 0).
  - `stdin`: null (the request line is written when the adapter is created).
  - `kill(sig)`: calls a new `piper.recycle()` (or similar) that records the stop as intended and kills the worker; `pid`, `killed`, `exitCode`, `signalCode` read through so `stop()` keeps working.
  - Removes its own listeners from the worker on close and resumes the worker's stdout if the job's stream is destroyed early.
  Then `run()` goes back to its pre-worker shape: `speak.child = narrator.child ?? spawn(...)`, `pipe()` for both paths, and steps get a `name` used in the error log. `piperWorker` counts crashes from its own `recycle()` bookkeeping instead of `.killed`.
- **Door:** two-way. Internal to the sidecar; no API, protocol or file-format change.
- **Risks / open questions:** ffmpeg blocked reading stdin ignores SIGTERM until EOF, so the adapter's stream must end (or be unpiped and ended) on cancel/timeout. Keep the respawn and `WORKER_DEATHS` fallback behaviour identical.
- **Suggested scope:** in: adapter, `run()` simplification, `piperWorker` stop accounting, keeping `storyvoice/test/worker.test.mjs` and `jobs.test.mjs` green (FAIL, CRASH, SLOW, STUBBORN, DEAF, cancel, timeout, fallback cases) on Linux (the fake engines do not spawn on Windows). Afterwards run a real-image check: `docker compose up -d --build`, narrate with a Piper voice, cancel mid-job, then narrate again. Out: changes to `piper_worker.py`'s frame protocol, Kokoro, or the job API.

## Warm Piper worker: crash fallback policy

- **Why:** the original plan said "fall back to per-job spawn if it dies". Today a job whose worker dies mid-job fails outright (`died` maps to `finish(speak, 1)`), and the crash counter never resets, so three crashes spread over weeks turn the warm worker off until the server restarts. A worker that crashes at load (bad model, OOM) also fails up to three user jobs before the fallback kicks in.
- **Where:** `storyvoice/server.mjs`: `piperWorker()` (`deaths`, `WORKER_DEATHS`, `exited`), `run()` (`died`), and the caller in `createServer` that picks `piper?.get()` vs the per-job spawn.
- **Proposed approach:** reset the crash count after a job finishes cleanly, so only back-to-back crashes trigger the fallback. When the worker dies mid-job (not stopped by us), retry that job once with the per-job `python -m piper` spawn instead of failing it, as long as the job was not cancelled or timed out. Best done together with, or after, the run() adapter section above, since both touch the same lifecycle code.
- **Door:** two-way. Internal failure handling; no API change.
- **Risks / open questions:** a retry doubles the narration time for that job, and a crash caused by the text itself would crash the spawn too (it then fails as it does now). Decide whether a retry should also count against the job timeout from the original start.
- **Suggested scope:** in: counter reset, one spawn retry, tests in `storyvoice/test/worker.test.mjs` (CRASH mid-job then success via spawn; three non-consecutive crashes keep the worker on). Out: forwarding worker stderr (kept ignored for privacy).
