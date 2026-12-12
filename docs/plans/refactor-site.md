> Delete this file once every section below is done (or moved elsewhere). Remove a section as soon as it's completed.

# Site-wide refactors and parked review findings

Leftovers from the 2026-12-12 review and work session.

## Warm Piper process for Storyvoice

- **Why:** each job cold-starts `python -m piper`: ~1.3-1.4 s per job in the real container, ~1.0 s of it model load. Matters mostly for short previews. The owner asked for it; it was skipped on 2026-12-12 as small gain for the added moving parts.
- **Where:** `storyvoice/server.mjs` (`run()`/`generate()`, now piper `--output-raw` piped into ffmpeg), new `storyvoice/piper_worker.py`, `storyvoice/Dockerfile`, `storyvoice/.dockerignore`, `storyvoice/test/`.
- **Proposed approach:** the CLI can't do it (`--output-raw` is one stream with no per-job boundary; speed and sentence pause are fixed per process). Use the piper Python API: load each voice once (`PiperVoice.load`), synthesize per job with `SynthesisConfig(length_scale=...)`, add the sentence pause itself like `piper/__main__.py`, write length-prefixed PCM frames to stdout, pipe each job's frames into ffmpeg. Restart the worker on cancel; fall back to per-job spawn if it dies.
- **Door:** two-way. Internal to the sidecar.
- **Risks / open questions:** worth it only if the ~1 s matters to you.
- **Suggested scope:** in: worker, server integration, tests, real e2e check. Out: codec or voice changes.

## Integer thread count for Storyvoice (after merging main)

- **Why:** on `main`, `docker-compose.yml` sets `OMP_NUM_THREADS: ${SV_CPUS:-2}`, which breaks for a fractional `SV_CPUS` like `1.5`. This branch doesn't have that line yet.
- **Where:** `docker-compose.yml` (storyvoice service), after `main` is merged into this branch.
- **Proposed approach:** add a separate integer `SV_THREADS` (default 2) for `OMP_NUM_THREADS`; keep `SV_CPUS` for the `cpus:` limit. Document both in the README.
- **Door:** two-way.
- **Risks / open questions:** none.
- **Suggested scope:** that one env var.
