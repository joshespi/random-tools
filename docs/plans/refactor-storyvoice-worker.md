> Delete this file once every section below is done (or moved elsewhere). Remove a section as soon as it's completed.

# Storyvoice warm-worker refactors

## Let the Piper worker pool own the crash retry

- **Why:** the crash retry policy lives in `generate()`, as a special case for the worker. `generate()` has a nested try/catch/finally, reads `worker.crashed`, picks `{name: 'piper worker', child: worker}` vs the spawn narrator, and must call `piper.resume()` in `finally`, or a worker that crashed on that job is never replaced. `piperWorker()` carries `busy` and `replacementPending` state only to support that caller contract. A new engine or retry rule has to be threaded through `generate()` by hand.
- **Where:** `storyvoice/server.mjs`:
  - `generate()` in `createServer`: the `attempt` helper, the inner try/catch/finally, `worker?.crashed`, `piper?.resume()`.
  - `piperWorker()`: `busy`, `replacementPending`, `resume()`, the `crashed && busy === worker` branch in `exited()`, the `job()` close handler.
  - `workerJob()`: the `crashed` field and the `recycled` callback it needs to set it.
- **Proposed approach:** give the pool one call such as `piper.narrate(job, encoder, input, deadline, fallback)` (or a small `withRetry` wrapper around `run()`) that runs the worker job, retries once with the `fallback` spawn narrator when the worker crashed mid-job and the job was not cancelled, and starts the replacement worker after the attempt settles (an `await`, not a flag the caller flips). `generate()` then makes one call per engine. `crashed`, `resume()`, `busy` and `replacementPending` go away or become private to the pool.
- **Door:** two-way. Internal to the sidecar; no API, protocol or file-format change.
- **Risks / open questions:** keep the exact ordering the spec promises (retry first, replacement worker only after the retry ends, so models never load twice at once). Keep the shared 20-minute deadline across both attempts. Keep the "3 crashes in a row with no clean job" fallback and the counter reset on a clean job.
- **Suggested scope:** in: moving the retry and replacement timing into the pool, simplifying `generate()`, keeping every test in `storyvoice/test/worker.test.mjs` and `jobs.test.mjs` green on Linux (the fake engines do not spawn on Windows): CRASH retry, CRASH FAIL, CRASH SLOW cancel, retry after timeout, crashes with clean jobs in between, fallback after 3 crashes. Out: the child-process contract (next section), `piper_worker.py`, Kokoro, the job API.

## Replace the fake ChildProcess with a small step contract

- **Why:** `workerJob()` hand-builds an EventEmitter that mimics a ChildProcess (`stdin: null`, `pid`, `killed`, `exitCode`, `signalCode` getters, `kill()`) because `stop()` and `run()` read those fields. Every field `stop()` reads has to be mirrored by hand, and `run()` still has `stdin?.` checks for the worker case.
- **Where:** `storyvoice/server.mjs`: `workerJob()`, `stop()`, `stopJob()`, `run()` (`speak.child.stdin?.end(input)`, the listener loop), `job.children`.
- **Proposed approach:** define one contract, e.g. `{stdout, start(input), stop(), done: Promise<code>}`. Wrap spawned children with a short `fromChild(child)` adapter (holding today's SIGTERM-then-SIGKILL logic from `stop()`), and have `workerJob()` return the same shape directly. `run()` and `stopJob()` depend only on the contract.
- **Door:** two-way. Internal; no API change.
- **Risks / open questions:** optional; the current shim works and is covered by tests. Worth doing only together with, or after, the section above. Keep the "ffmpeg blocked on stdin ignores SIGTERM until EOF" handling: the worker job's stream must still end on cancel/timeout.
- **Suggested scope:** in: the contract, `fromChild`, `workerJob` returning it, `run()`/`stop()` using it, tests green as above. Afterwards a real-image check: `docker compose up -d --build`, narrate with a Piper voice, cancel mid-job, narrate again. Out: frame protocol, Kokoro.
