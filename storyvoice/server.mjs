import http from 'node:http';
import {readdir, rename, unlink, stat} from 'node:fs/promises';
import {existsSync, mkdirSync, createReadStream, readFileSync} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {randomUUID} from 'node:crypto';

const root = path.dirname(fileURLToPath(import.meta.url));
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 43187);
const origin = `http://127.0.0.1:${port}`;
const envList = (name, fallback) =>
  (process.env[name] ?? fallback).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
// allowZero lets 0 through as a real setting (e.g. "never refund"); a blank value still falls back.
const envNum = (name, fallback, {allowZero = false} = {}) => {
  const raw = process.env[name];
  const n = raw?.trim() ? Number(raw) : NaN;
  return Number.isFinite(n) && (n > 0 || (allowZero && n === 0)) ? n : fallback;
};

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const JOB_TIMEOUT_MS = 20 * MINUTE; // kill a stuck piper/kokoro/ffmpeg run
const TIMED_OUT = 'Narration took too long and was stopped. Try a shorter passage.';
const CLEANUP_EVERY_MS = 15 * MINUTE;
const MAX_JOBS_KEPT = 100; // floor; the real cap also covers every job the global limit allows within the TTL
const KILL_GRACE_MS = 5000; // SIGTERM first, then SIGKILL if piper/ffmpeg hasn't exited
const FINISHED = new Set(['ready', 'error', 'cancelled']); // job.state values other than 'running'
const FAILED = 'Could not create the audio. Please try again.';
const WORKER_DEATHS = 3; // crashes in a row (not our own stops) before Piper goes back to one process per job
const FRAME_FAILED = 0xFFFFFFFF; // piper_worker.py's job-failed frame length; 0 ends a job

const KOKORO_MODEL = 'kokoro-v1.0.onnx';
const KOKORO_VOICES = 'voices-v1.0.bin';
const kokoroFiles = [KOKORO_MODEL, KOKORO_VOICES];
const piperFiles = id => [id + '.onnx', id + '.onnx.json'];
const voices = [
  {id: 'af_heart', name: 'Heart', description: 'American English · natural, expressive', engine: 'kokoro', lang: 'en-us', files: kokoroFiles},
  {id: 'af_bella', name: 'Bella', description: 'American English · warm', engine: 'kokoro', lang: 'en-us', files: kokoroFiles},
  {id: 'bf_emma', name: 'Emma', description: 'British English · clear', engine: 'kokoro', lang: 'en-gb', files: kokoroFiles},
  {id: 'am_michael', name: 'Michael', description: 'American English · male, steady', engine: 'kokoro', lang: 'en-us', files: kokoroFiles},
  {id: 'bm_george', name: 'George', description: 'British English · male, warm', engine: 'kokoro', lang: 'en-gb', files: kokoroFiles},
  {id: 'en_US-lessac-medium', name: 'Lessac', description: 'American English · medium quality', engine: 'piper', files: piperFiles('en_US-lessac-medium'), rate: 22050},
  {id: 'en_GB-alan-low', name: 'Alan', description: 'British English · compact voice', engine: 'piper', files: piperFiles('en_GB-alan-low'), rate: 16000},
];
// Kokoro uses a fixed sample rate. Piper publishes it in each model's metadata.
function sampleRate(voice, voicesDir) {
  if (voice.engine === 'kokoro') return 24000;
  try {
    const rate = JSON.parse(readFileSync(path.join(voicesDir, voice.id + '.onnx.json'), 'utf8')).audio?.sample_rate;
    if (Number.isInteger(rate) && rate > 0) return rate;
  } catch {}
  console.error(`Skipping voice ${voice.id}: no valid audio.sample_rate in its .onnx.json.`);
  return null;
}

const json = (res, data, status = 200) => {
  res.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
  res.end(JSON.stringify(data));
};

// Asks a child to stop, then force-kills it if it ignores SIGTERM (a hung child never fires close).
function stop(child) {
  if (!child?.pid || child.killed || child.exitCode !== null || child.signalCode !== null) return;
  child.kill();
  const timer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
  timer.unref();
  child.once('close', () => clearTimeout(timer));
}

// Stops every process a job still has running.
const stopJob = job => job?.children.forEach(stop);

const prune = (list, now) => list.filter(t => now - t < HOUR);
const minutesUntil = (list, now) => Math.max(1, Math.ceil((list[0] + HOUR - now) / MINUTE));
const plural = n => (n === 1 ? '' : 's');

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string') {
    const last = fwd.split(',').map(s => s.trim()).filter(Boolean).pop();
    if (last) return last;
  }
  return req.socket.remoteAddress || 'unknown';
}

// CSRF guard: the Origin host must match the host the browser used (as forwarded by Apache).
function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o) return false;
  let originHost;
  try {
    originHost = new URL(o).host.toLowerCase();
  } catch {
    return false;
  }
  const fwd = req.headers['x-forwarded-host'];
  // Apache appends the real Host to any client-sent X-Forwarded-Host, so trust only the last entry.
  const expected = (typeof fwd === 'string' && fwd ? fwd.split(',').pop() : req.headers.host || '').trim().toLowerCase();
  return !!expected && originHost === expected;
}

// Returns a function to feed piper_worker.py's stdout to, chunk by chunk. Each frame is a 4-byte
// big-endian length and that much PCM; onAudio(pcm) gets each one. A zero length ends the job and
// FRAME_FAILED fails it: onDone(ok) is called once and anything after it is ignored.
export function frameReader({onAudio, onDone}) {
  let buffered = Buffer.alloc(0);
  let done = false;
  return chunk => {
    if (done) return;
    buffered = buffered.length ? Buffer.concat([buffered, chunk]) : chunk;
    while (buffered.length >= 4) {
      const size = buffered.readUInt32BE(0);
      if (size === 0 || size === FRAME_FAILED) {
        done = true;
        buffered = Buffer.alloc(0);
        return onDone(size === 0);
      }
      if (buffered.length < 4 + size) return;
      onAudio(buffered.subarray(4, 4 + size));
      buffered = buffered.subarray(4 + size);
    }
  };
}

// Keeps one piper_worker.py running with the given Piper models loaded. job(request) runs a request
// on it (see workerJob), or returns null when there is no worker to use. A worker we stopped
// (cancel, timeout, a failed encoder) is replaced at once; one that dies by itself is replaced too,
// until it has died WORKER_DEATHS times with no clean job in between. A crash mid-job waits to be
// replaced until resume(), so the job's retry and a new worker never load the models at once.
function piperWorker(command, models) {
  let child = null;
  let deaths = 0;
  let closed = false;
  let busy = null; // the worker a job is running on
  let replacementPending = false; // a crashed worker's replacement waits for resume()
  // Workers we stopped on purpose; any other exit is a crash.
  const recycled = new WeakSet();
  const recycle = worker => {
    recycled.add(worker);
    if (child === worker) child = null;
    stop(worker);
  };
  const start = () => {
    const worker = spawn(command, [path.join(root, 'piper_worker.py'), ...models], {cwd: root, stdio: ['pipe', 'pipe', 'ignore']});
    child = worker;
    worker.stdin.on('error', () => {});
    worker.stdout.on('error', () => {});
    let gone = false;
    const exited = () => {
      if (gone) return;
      gone = true;
      if (child === worker) child = null;
      const crashed = !recycled.has(worker);
      if (crashed && ++deaths >= WORKER_DEATHS) {
        console.error('storyvoice: the Piper worker keeps dying; narrating with one Piper process per job.');
      }
      if (closed || deaths >= WORKER_DEATHS) return;
      if (crashed && busy === worker) replacementPending = true;
      else start();
    };
    // A failed spawn may report only through error.
    worker.on('error', () => { if (worker.pid === undefined) exited(); });
    // Registered before any job's close listener (workerJob's died), so exited() still sees busy and
    // defers a mid-job crash's replacement; the job's close handler clears busy only afterwards.
    worker.on('close', exited);
  };
  start();
  return {
    // The caller must call resume() once the job and any retry are settled, or a worker that
    // crashed on this job is never replaced.
    job(request) {
      const worker = child;
      if (!worker) return null;
      const job = workerJob(worker, request, {
        recycle: () => recycle(worker),
        recycled: () => recycled.has(worker),
      });
      busy = worker;
      job.once('close', code => {
        if (busy === worker) busy = null;
        // Only back-to-back crashes give up on the worker.
        if (code === 0) deaths = 0;
      });
      return job;
    },
    // Starts the replacement for a worker that crashed mid-job; call once that job is settled.
    resume() {
      if (!replacementPending) return;
      replacementPending = false;
      if (!closed) start();
    },
    close() {
      closed = true;
      if (child) recycle(child);
    },
  };
}

// Sends one request to the Piper worker and returns the job shaped like a spawned narrator, so run()
// handles both alike. stdout carries the job's PCM and ends with it; close reports 0 on the end
// frame, 1 on a failed frame, and non-zero if the worker exits mid-job (crashed is set unless the pool
// stopped it, which recycled() tells). kill() stops the worker through recycle(), so it is replaced and
// not counted as a crash.
function workerJob(worker, request, {recycle, recycled}) {
  const out = new PassThrough();
  const {stdout} = worker;
  let done = false;
  let code = null;
  let killed = false; // kill() was called; stop() reads it through the killed getter
  // What stop() and run() read on a child process; the process fields come from the worker.
  const job = Object.defineProperties(new EventEmitter(), Object.getOwnPropertyDescriptors({
    stdin: null,
    stdout: out,
    crashed: false,
    get pid() { return worker.pid; },
    get killed() { return killed; },
    get exitCode() { return done ? code : worker.exitCode; },
    get signalCode() { return worker.signalCode; },
    // recycle() stops the worker with stop(), which force-kills it if it must, so the signal is unused.
    kill() {
      killed = true;
      unfeed();
      recycle();
    },
  }));
  const resume = () => stdout.resume();
  // The worker outlives the job, so its listeners come off when the job's audio ends. Its stdout
  // pauses while the reader catches up; dropping the listener and resuming discards anything left.
  // Ending out ends ffmpeg's input: ffmpeg blocked reading stdin ignores SIGTERM until EOF.
  const unfeed = () => {
    stdout.off('data', read);
    out.off('drain', resume);
    stdout.resume();
    if (!out.writableEnded) out.end();
  };
  const finish = (exit, signal = null) => {
    if (done) return;
    done = true;
    code = exit;
    unfeed();
    worker.off('close', died);
    job.emit('close', exit, signal);
  };
  const read = frameReader({
    onAudio: pcm => {
      // A stream destroyed early (its reader gone) just drops the rest of the job.
      if (out.writable && !out.write(pcm)) stdout.pause();
    },
    onDone: ok => finish(ok ? 0 : 1),
  });
  // The worker exiting mid-job is a failure even with code 0: the narration is cut short.
  const died = (exit, signal) => {
    job.crashed = !recycled();
    finish(exit === 0 ? 1 : exit, signal);
  };
  out.on('drain', resume);
  out.on('close', () => { if (!done) resume(); });
  stdout.on('data', read);
  worker.on('close', died);
  worker.stdin.write(JSON.stringify(request) + '\n');

  return job;
}

// Pipes the narrator's raw audio into ffmpeg. Rejects if either exits non-zero, on
// cancel, or once the deadline (a timestamp) passes; when one fails the other is stopped too. Each step
// is a process to spawn ({command, args}) or one already running ({child, name}, such as
// a Piper worker job); the narrator gets input on stdin if it has one.
function run(job, narrator, ffmpeg, input, deadline) {
  return new Promise((resolve, reject) => {
    if (Date.now() >= deadline) return reject(new Error(TIMED_OUT));
    const steps = [narrator, ffmpeg].map(step => ({name: step.name ?? path.basename(step.command), ...step, code: null, done: false}));
    const [speak, encode] = steps;
    // Engines can echo the input text on stderr.
    speak.child ??= spawn(speak.command, speak.args, {cwd: root, stdio: ['pipe', 'pipe', 'ignore']});
    encode.child = spawn(encode.command, encode.args, {cwd: root, stdio: ['pipe', 'ignore', 'ignore']});
    job.children = steps.map(step => step.child);
    let timedOut = false;
    const stopRest = () => steps.forEach(step => { if (!step.done) stop(step.child); });
    const timer = setTimeout(() => {
      timedOut = true;
      stopRest();
    }, deadline - Date.now());

    const finish = (step, code) => {
      if (step.done) return;
      step.done = true;
      step.code = code;
      job.children = job.children.filter(child => child !== step.child);
      // A dead encoder can block the narrator; a dead narrator can leave a partial MP3.
      if (code !== 0) stopRest();
      if (!steps.every(s => s.done)) return;
      clearTimeout(timer);
      if (job.cancelled) reject(new Error('Generation cancelled.'));
      else if (timedOut) reject(new Error(TIMED_OUT));
      else if (steps.every(s => s.code === 0)) resolve();
      else {
        for (const s of steps) {
          if (s.code !== 0) console.error(`storyvoice job ${job.id}: ${s.name} exited ${s.code}`);
        }
        reject(new Error(FAILED));
      }
    };
    for (const step of steps) {
      step.child.stdin?.on('error', () => {}); // EPIPE if the child dies first; its exit code reports it
      step.child.stdout?.on('error', () => {});
      step.child.on('error', e => {
        // Only a failed spawn ends the step here; a running child still reports through close.
        if (step.child.pid === undefined) finish(step, e.code || -1);
      });
      step.child.on('close', code => finish(step, code));
    }
    speak.child.stdout.pipe(encode.child.stdin);
    speak.child.stdin?.end(input);
  });
}

// Reads a request body as text, up to limit. Over the limit (by Content-Length up front, or while a
// chunked body streams) it answers 413 at once with Connection: close and resolves null, but keeps
// reading and discarding until the request ends: closing with unread input would reset the socket.
function readBody(req, res, limit) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let over = false;
    const tooLarge = () => {
      over = true;
      raw = '';
      res.writeHead(413, {'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close'});
      res.write(JSON.stringify({error: 'This passage is too large.'}));
      resolve(null);
    };
    if (Number(req.headers['content-length']) > limit) tooLarge();
    req.setEncoding('utf8');
    req.on('data', part => {
      if (over) return;
      raw += part;
      if (raw.length > limit) tooLarge();
    });
    req.on('end', () => (over ? res.end() : resolve(raw)));
    req.on('error', reject);
  });
}

// Parses a single `bytes=` range against size: {start, end}, 'unsatisfiable', or null to send it all.
function byteRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || (!m[1] && !m[2])) return null;
  let start, end;
  if (!m[1]) {
    const suffix = Number(m[2]);
    if (!suffix) return 'unsatisfiable';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (m[2] && Number(m[2]) < start) return null; // malformed: ignore the header
  }
  return start >= size || start > end ? 'unsatisfiable' : {start, end};
}

// Builds the server from the current env without listening. Tests get cleanup(), ipStarts (the
// rate-limit map) and jobs on it; killActive() stops a running piper/ffmpeg on shutdown.
export function createServer({voicesDir = process.env.SV_VOICES_DIR || path.join(root, 'voices')} = {}) {
  voicesDir = path.resolve(voicesDir);
  const installedVoices = voices
    .filter(voice => voice.files.every(file => existsSync(path.join(voicesDir, file))))
    .map(voice => ({...voice, sampleRate: sampleRate(voice, voicesDir)}))
    .filter(voice => voice.sampleRate);
  const publicVoices = installedVoices.map(({id, name, description}) => ({id, name, description}));
  // Host header allowlist (DNS-rebinding guard). The compose service name is how Apache reaches us.
  const allowedHosts = new Set(envList('SV_ALLOWED_HOSTS', 'storyvoice:43188,127.0.0.1:43188,localhost:43188'));
  const maxChars = envNum('SV_MAX_CHARS', 20000);
  const perIpPerHour = envNum('SV_PER_IP_PER_HOUR', 5);
  const globalPerHour = envNum('SV_GLOBAL_PER_HOUR', 30);
  const cancelRefundMs = envNum('SV_CANCEL_REFUND_SECONDS', 30, {allowZero: true}) * 1000; // a cancel this late or later counts; 0 refunds nothing
  const ttlHours = envNum('SV_AUDIO_TTL_HOURS', 24);
  // A single code point can require two JSON Unicode escapes (12 characters).
  const rawBodyLimit = Math.max(450000, maxChars * 12 + 10000);
  const audioTtlMs = ttlHours * HOUR;
  const audioDir = path.resolve(process.env.SV_AUDIO_DIR || path.join(root, 'audio'));
  // Keep every job whose MP3 can still be served: at most globalPerHour start per hour within the TTL.
  const maxJobsKept = Math.max(MAX_JOBS_KEPT, globalPerHour * ttlHours);

  mkdirSync(audioDir, {recursive: true});

  const jobs = new Map();
  let active = null;
  // Opt-in (the image sets SV_PIPER_WORKER=1): a warm Piper process instead of one per job.
  const piperModel = voice => path.join(voicesDir, voice.id + '.onnx');
  const piperModels = installedVoices.filter(voice => voice.engine === 'piper').map(piperModel);
  const piper = process.env.SV_PIPER_WORKER === '1' && piperModels.length
    ? piperWorker(process.env.PYTHON_BIN || 'python3', piperModels)
    : null;

  // In-memory rolling-hour rate limits (reset on restart): start times per client IP, plus '*' for everyone.
  const starts = new Map();
  const GLOBAL = '*';

  // Drops a key's starts older than an hour; returns what's left.
  function recent(key, now) {
    const kept = prune(starts.get(key) || [], now);
    if (kept.length) starts.set(key, kept);
    else starts.delete(key);
    return kept;
  }

  // Minutes until the key is under its limit again, or 0 if it already is.
  function check(key, limit, now) {
    const list = recent(key, now);
    return list.length >= limit ? minutesUntil(list, now) : 0;
  }

  // Returns an error message if over a limit, otherwise null.
  function checkLimits(ip, now) {
    let m = check(ip, perIpPerHour, now);
    if (m) return `You've reached the limit of ${perIpPerHour} narration${plural(perIpPerHour)} per hour. Try again in about ${m} minute${plural(m)}.`;
    m = check(GLOBAL, globalPerHour, now);
    if (m) return `Storyvoice is very busy right now. Try again in about ${m} minute${plural(m)}.`;
    return null;
  }

  function recordStart(ip, now) {
    for (const key of [ip, GLOBAL]) starts.set(key, [...(starts.get(key) || []), now]);
  }

  function refundStart({ip, at}) {
    for (const key of [ip, GLOBAL]) {
      const list = starts.get(key);
      const i = list?.lastIndexOf(at) ?? -1;
      if (i !== -1) list.splice(i, 1);
      if (list?.length === 0) starts.delete(key);
    }
  }

  // Over the cap, forget the oldest finished job; a running one is never evicted.
  function evictJobs() {
    if (jobs.size <= maxJobsKept) return;
    for (const [id, job] of jobs) {
      if (job !== active && FINISHED.has(job.state)) {
        jobs.delete(id);
        return;
      }
    }
  }

  async function generate(job, text, voice, speed, pause) {
    const mp3 = path.join(audioDir, job.id + '.mp3');
    const partial = mp3 + '.part';
    // Shared by a retry, so the whole job stays within the timeout.
    const deadline = Date.now() + JOB_TIMEOUT_MS;
    try {
      job.phase = 'Speaking your story';
      const args = voice.engine === 'kokoro'
        ? [
          path.join(root, 'kokoro_tts.py'),
          '--model', path.join(voicesDir, KOKORO_MODEL),
          '--voices', path.join(voicesDir, KOKORO_VOICES),
          '--voice', voice.id,
          '--lang', voice.lang,
          '--speed', String(speed),
          '--pause', String(pause),
          '--output', '-',
        ]
        : [
          '-m', 'piper',
          '--model', piperModel(voice),
          '--output-raw',
          '--length_scale', String(1 / speed),
          '--sentence_silence', String(pause),
        ];
      // Same text and settings either way; the worker matches `piper --output-raw` (see piper_worker.py).
      const piperJob = voice.engine === 'piper'
        ? piper?.job({model: piperModel(voice), length_scale: 1 / speed, sentence_silence: pause, text: text.toWellFormed() + '\n'})
        : null;
      const narrator = {command: process.env.PYTHON_BIN || 'python3', args};
      // -y: a retry's ffmpeg overwrites the partial MP3 of the failed attempt.
      const encoder = {
        command: process.env.FFMPEG_BIN || 'ffmpeg',
        args: [
          '-hide_banner', '-loglevel', 'error', '-y',
          '-f', 's16le', '-ar', String(voice.sampleRate), '-ac', '1', '-i', '-',
          '-codec:a', 'libmp3lame', '-b:a', '48k', '-f', 'mp3', partial,
        ],
      };
      const attempt = speak => run(job, speak, encoder, text + '\n', deadline);
      try {
        await attempt(piperJob ? {name: 'piper worker', child: piperJob} : narrator);
      } catch (e) {
        // A worker that died by itself mid-job gets one retry as its own Piper process, in the time left.
        if (!piperJob?.crashed || job.cancelled) throw e;
        console.error(`storyvoice job ${job.id}: the Piper worker died; retrying with one Piper process`);
        await attempt(narrator);
      } finally {
        // A worker that crashed on this job is replaced only now, after any retry.
        piper?.resume();
      }
      await rename(partial, mp3);
      if (job.cancelled) throw new Error('Generation cancelled.');
      job.state = 'ready';
      job.audio = job.id + '.mp3';
    } catch (e) {
      await Promise.all([unlink(partial).catch(() => {}), unlink(mp3).catch(() => {})]);
      job.state = job.cancelled ? 'cancelled' : 'error';
      job.error = job.cancelled ? 'Generation cancelled.' : (e.code ? FAILED : e.message);
      // Only an early cancel gives its start back; judged by when it was requested, not when the engines stopped.
      if (job.cancelled && job.cancelledAt - job.start.at < cancelRefundMs) refundStart(job.start);
    } finally {
      job.finishedAt = Date.now();
      active = null;
    }
  }

  // Delete MP3s older than the TTL and forget their jobs; delete WAVs left by older versions, which
  // wrote one per job (none is written now); drop rate-limit entries for idle IPs.
  async function cleanup(now = Date.now()) {
    for (const key of starts.keys()) recent(key, now);
    for (const [id, job] of jobs) {
      if ((job.state === 'error' || job.state === 'cancelled') && now - job.finishedAt > audioTtlMs) jobs.delete(id);
    }
    let names;
    try {
      names = await readdir(audioDir);
    } catch {
      return;
    }
    for (const name of names) {
      const file = path.join(audioDir, name);
      if (name.endsWith('.wav')) {
        await unlink(file).catch(() => {});
        continue;
      }
      const partial = /^[0-9a-f-]{36}\.mp3\.part$/.test(name);
      if (!partial && !name.endsWith('.mp3')) continue;
      if (active && (name === active.id + '.mp3' || name === active.id + '.mp3.part')) continue;
      try {
        const {mtimeMs} = await stat(file);
        if (now - mtimeMs > audioTtlMs) {
          await unlink(file);
          if (!partial) jobs.delete(name.slice(0, -4));
        }
      } catch {}
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!allowedHosts.has(String(req.headers.host || '').toLowerCase())) {
        res.writeHead(403);
        return res.end();
      }

      const pathname = new URL(req.url, origin).pathname;
      if (req.method === 'GET' && pathname === '/api/status') {
        return json(res, {
          voices: publicVoices,
          busy: !!active,
          maxChars,
          ttlHours,
        });
      }

      if (req.method === 'POST') {
        if (!sameOrigin(req)) {
          return json(res, {error: 'Please open Storyvoice from its own page.'}, 403);
        }
        if (!req.headers['content-type']?.startsWith('application/json')) {
          return json(res, {error: 'JSON required.'}, 415);
        }

        const raw = await readBody(req, res, rawBodyLimit);
        if (raw === null) return;
        let body;
        try {
          body = JSON.parse(raw);
        } catch {}
        // Every endpoint takes a JSON object; null, numbers, strings and arrays would throw below.
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return json(res, {error: 'Invalid request.'}, 400);
        }

        if (pathname === '/api/generate') {
          if (active) {
            return json(res, {error: 'Someone else is narrating right now. Please try again in a minute or two.'}, 409);
          }
          const {text, voice: voiceId, speed, pause} = body;
          const voice = installedVoices.find(candidate => candidate.id === voiceId);
          if (
            typeof text !== 'string' || !text.trim() || [...text].length > maxChars ||
            !voice ||
            !Number.isFinite(speed) || speed < .65 || speed > 1.5 ||
            !Number.isFinite(pause) || pause < 0 || pause > 2
          ) {
            return json(res, {error: `Check the text and narration settings. Maximum: ${maxChars.toLocaleString('en-US')} characters.`}, 400);
          }

          const ip = clientIp(req);
          const now = Date.now();
          const limited = checkLimits(ip, now);
          if (limited) {
            return json(res, {error: limited}, 429);
          }
          recordStart(ip, now);

          const job = {
            id: randomUUID(),
            // state drives the page; phase is display text only, while state is 'running'.
            state: 'running',
            phase: 'Starting',
            // The cancel request flag: set by /api/cancel, read by run() and generate() to stop.
            cancelled: false,
            cancelledAt: 0, // when /api/cancel first arrived; decides the quota refund
            children: [], // narrator and encoder while they run
            start: {ip, at: now},
          };
          jobs.set(job.id, job);
          active = job;
          evictJobs();
          void generate(job, text, voice, speed, pause);
          return json(res, {id: job.id}, 202);
        }

        if (pathname === '/api/cancel') {
          const job = jobs.get(body.id);
          if (job && job === active) {
            if (!job.cancelled) job.cancelledAt = Date.now();
            job.cancelled = true;
            stopJob(job);
          }
          return json(res, {ok: true});
        }
      }

      if (req.method === 'GET' && pathname.startsWith('/api/jobs/')) {
        const job = jobs.get(pathname.split('/').pop());
        return job
          // audio is the MP3's file name, relative to the audio path beside the API (set once ready).
          ? json(res, {id: job.id, state: job.state, phase: job.phase, error: job.error, audio: job.audio})
          : json(res, {error: 'Narration not found. The app may have restarted.'}, 404);
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && /^\/audio\/[0-9a-f-]{36}\.mp3$/.test(pathname)) {
        const name = path.basename(pathname);
        if (active && name === active.id + '.mp3') {
          return json(res, {error: 'The requested file was not found.'}, 404);
        }
        const file = path.join(audioDir, name);
        const {size, mtimeMs} = await stat(file);
        // Each UUID's MP3 never changes, so the browser may keep it until cleanup deletes it.
        const maxAge = Math.max(0, Math.floor((mtimeMs + audioTtlMs - Date.now()) / 1000));
        const headers = {
          'Content-Type': 'audio/mpeg',
          'Accept-Ranges': 'bytes',
          'Cache-Control': `private, max-age=${maxAge}`,
          'X-Content-Type-Options': 'nosniff',
        };
        // Safari needs byte ranges to play <audio>, and seeking uses them.
        const range = byteRange(req.headers.range, size);
        if (range === 'unsatisfiable') {
          res.writeHead(416, {...headers, 'Content-Range': `bytes */${size}`, 'Content-Length': 0});
          return res.end();
        }
        if (range) {
          res.writeHead(206, {
            ...headers,
            'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
            'Content-Length': range.end - range.start + 1,
          });
        } else {
          res.writeHead(200, {...headers, 'Content-Length': size});
        }
        if (req.method === 'HEAD') return res.end();
        await pipeline(createReadStream(file, range || {}), res);
        return;
      }

      json(res, {error: 'Not found'}, 404);
    } catch (error) {
      if (res.headersSent) return res.end();
      const missing = error.code === 'ENOENT';
      json(res, {error: missing ? 'The requested file was not found.' : 'The app could not complete this request.'}, missing ? 404 : 500);
    }
  });
  server.cleanup = cleanup;
  server.ipStarts = starts;
  server.jobs = jobs;
  server.killActive = () => stopJob(active);
  server.on('close', () => piper?.close());
  return server;
}

// Only listen and schedule cleanup when run directly (node server.mjs), not when imported by tests.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createServer();
  setInterval(() => { void server.cleanup(); }, CLEANUP_EVERY_MS).unref();
  void server.cleanup();
  server.listen(port, host, () => console.log(`Storyvoice is ready at http://${host}:${port}`));
  server.on('error', e => {
    console.error(e.code === 'EADDRINUSE' ? `Storyvoice is already running, or port ${port} is in use.` : e.message);
    process.exitCode = 1;
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      server.killActive();
      server.close();
    });
  }
}
