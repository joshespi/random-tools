import http from 'node:http';
import {readdir, rename, unlink, mkdir, stat} from 'node:fs/promises';
import {existsSync, readFileSync, createReadStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';

const root = path.dirname(fileURLToPath(import.meta.url));
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 43187);
const origin = `http://127.0.0.1:${port}`;
const envList = (name, fallback) =>
  (process.env[name] ?? fallback).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const envNum = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

// Host header allowlist (DNS-rebinding guard). The compose service name is how Apache reaches us.
const allowedHosts = new Set(envList('SV_ALLOWED_HOSTS', 'storyvoice:43188,127.0.0.1:43188,localhost:43188'));
// Public path prefix Apache mounts us under; job URLs are returned with it.
const publicPrefix = (process.env.SV_PUBLIC_PREFIX ?? '/storyvoice').replace(/\/+$/, '');
const maxChars = envNum('SV_MAX_CHARS', 20000);
const perIpPerHour = envNum('SV_PER_IP_PER_HOUR', 5);
const globalPerHour = envNum('SV_GLOBAL_PER_HOUR', 30);
const ttlHours = envNum('SV_AUDIO_TTL_HOURS', 24);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const JOB_TIMEOUT_MS = 20 * MINUTE; // kill a stuck piper/kokoro/ffmpeg run
const KILL_GRACE_MS = 5000;
const CLEANUP_EVERY_MS = 15 * MINUTE;
const MAX_TITLE = 150; // matches the page's maxlength
const MAX_JOBS_KEPT = 100;
// Raw JSON body cap: \uXXXX escapes can grow each character up to 12x (two for an emoji), plus room for the other fields.
const rawBodyLimit = Math.max(450000, maxChars * 12 + 10000);
const audioTtlMs = ttlHours * HOUR;
const audioDir = path.resolve(process.env.SV_AUDIO_DIR || path.join(root, 'audio'));
const voicesDir = path.resolve(process.env.SV_VOICES_DIR || path.join(root, 'voices'));

const KOKORO_MODEL = 'kokoro-v1.0.onnx';
const KOKORO_VOICES = 'voices-v1.0.bin';
const KOKORO_SAMPLE_RATE = 24000; // what kokoro_tts.py --output - streams
const kokoroFiles = [KOKORO_MODEL, KOKORO_VOICES];
const piperFiles = id => [id + '.onnx', id + '.onnx.json'];
const voices = [
  {id: 'af_heart', name: 'Heart', description: 'American English · natural, expressive', engine: 'kokoro', lang: 'en-us', files: kokoroFiles},
  {id: 'af_bella', name: 'Bella', description: 'American English · warm', engine: 'kokoro', lang: 'en-us', files: kokoroFiles},
  {id: 'bf_emma', name: 'Emma', description: 'British English · clear', engine: 'kokoro', lang: 'en-gb', files: kokoroFiles},
  {id: 'am_michael', name: 'Michael', description: 'American English · male, steady', engine: 'kokoro', lang: 'en-us', files: kokoroFiles},
  {id: 'bm_george', name: 'George', description: 'British English · male, warm', engine: 'kokoro', lang: 'en-gb', files: kokoroFiles},
  {id: 'en_US-lessac-medium', name: 'Lessac', description: 'American English · medium quality', engine: 'piper', files: piperFiles('en_US-lessac-medium')},
  {id: 'en_GB-alan-low', name: 'Alan', description: 'British English · compact voice', engine: 'piper', files: piperFiles('en_GB-alan-low')},
];
// Raw PCM has no header, so ffmpeg needs each voice's rate; Piper keeps it in <id>.onnx.json.
function sampleRate(voice) {
  if (voice.engine === 'kokoro') return KOKORO_SAMPLE_RATE;
  try {
    const rate = JSON.parse(readFileSync(path.join(voicesDir, voice.id + '.onnx.json'), 'utf8')).audio.sample_rate;
    if (Number.isInteger(rate) && rate > 0) return rate;
  } catch {}
  console.error(`Skipping voice ${voice.id}: no audio.sample_rate in its .onnx.json.`);
  return null;
}
// Voice models are baked into the image, so check for them once.
const installedVoices = voices
  .filter(voice => voice.files.every(file => existsSync(path.join(voicesDir, file))))
  .map(voice => ({...voice, sampleRate: sampleRate(voice)}))
  .filter(voice => voice.sampleRate);
// What /api/status shows: the engine details stay server-side.
const publicVoices = installedVoices.map(({id, name, description}) => ({id, name, description}));

const jobs = new Map();
let active = null;

const json = (res, data, status = 200) => {
  res.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
  res.end(JSON.stringify(data));
};

// In-memory rolling-hour rate limits (reset on restart).
export const ipStarts = new Map();
let globalStarts = [];
const prune = (list, now) => list.filter(t => now - t < HOUR);
const minutesUntil = (list, now) => Math.max(1, Math.ceil((list[0] + HOUR - now) / MINUTE));
const plural = n => (n === 1 ? '' : 's');

// Drops an IP's starts older than an hour; returns what's left.
function pruneIp(ip, now) {
  const kept = prune(ipStarts.get(ip) || [], now);
  if (kept.length) ipStarts.set(ip, kept);
  else ipStarts.delete(ip);
  return kept;
}

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string') {
    const last = fwd.split(',').map(s => s.trim()).filter(Boolean).pop();
    if (last) return last;
  }
  return req.socket.remoteAddress || 'unknown';
}

// Returns an error message if over a limit, otherwise null.
function checkLimits(ip, now) {
  globalStarts = prune(globalStarts, now);
  const mine = pruneIp(ip, now);
  if (mine.length >= perIpPerHour) {
    const m = minutesUntil(mine, now);
    return `You've reached the limit of ${perIpPerHour} narration${plural(perIpPerHour)} per hour. Try again in about ${m} minute${plural(m)}.`;
  }
  if (globalStarts.length >= globalPerHour) {
    const m = minutesUntil(globalStarts, now);
    return `Storyvoice is very busy right now. Try again in about ${m} minute${plural(m)}.`;
  }
  return null;
}

function recordStart(ip, now) {
  globalStarts.push(now);
  const mine = ipStarts.get(ip) || [];
  mine.push(now);
  ipStarts.set(ip, mine);
}

// Gives back one start; equal timestamps are interchangeable, so removing any one match is exact.
function refundStart({ip, at}) {
  const drop = list => {
    const i = list.lastIndexOf(at);
    if (i !== -1) list.splice(i, 1);
  };
  drop(globalStarts);
  const mine = ipStarts.get(ip);
  if (mine) {
    drop(mine);
    if (!mine.length) ipStarts.delete(ip);
  }
}

const charCount = text => {
  let n = 0;
  for (const _ of text) n++;
  return n;
};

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

// Resolves with a child's exit code (null after a signal or spawn failure); never rejects.
function finished(child) {
  return new Promise(resolve => {
    child.on('error', () => resolve(null));
    child.on('close', code => resolve(code));
  });
}

function stopChildren(job) {
  for (const child of job.children) {
    if (!child.pid || child.killed || child.exitCode !== null || child.signalCode !== null) continue;
    child.kill();
    const force = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
    force.unref();
    child.once('exit', () => clearTimeout(force));
  }
}

// Pipes the engine's raw PCM into the encoder. Rejects if either fails, on cancel, or after 20 minutes;
// whichever way it ends, both children are stopped.
async function runPipeline(job, engine, encoder) {
  // stderr is discarded: it can echo story text, which must not reach job errors or logs.
  const tts = spawn(engine.command, engine.args, {cwd: root, stdio: ['pipe', 'pipe', 'ignore']});
  const enc = spawn(encoder.command, encoder.args, {cwd: root, stdio: ['pipe', 'ignore', 'ignore']});
  job.children = [tts, enc];
  let stopping = false;
  let timedOut = false;
  let failure = null;
  const stopAll = () => {
    stopping = true;
    stopChildren(job);
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stopAll();
  }, JOB_TIMEOUT_MS);
  // The first child to fail on its own is the cause; the other is then killed, and its exit ignored.
  const watch = (child, label) => finished(child).then(code => {
    if (code === 0) return;
    if (!stopping && !failure) failure = `${label} failed (${code}).`;
    stopAll();
  });
  for (const stream of [tts.stdin, tts.stdout, enc.stdin]) stream?.on('error', () => {});
  tts.stdout?.pipe(enc.stdin);
  tts.stdin?.end(engine.input);
  await Promise.all([watch(tts, 'Audio engine'), watch(enc, 'MP3 encoder')]);
  clearTimeout(timer);
  job.children = [];
  if (job.cancelled) throw new Error('Generation cancelled.');
  if (timedOut) throw new Error('Narration took too long and was stopped. Try a shorter passage.');
  if (failure) throw new Error(failure);
}

async function generate(job, text, voice, speed, pause) {
  const mp3 = path.join(audioDir, job.id + '.mp3');
  const partial = mp3 + '.part';
  try {
    // Speech and encoding run together, so one phase covers both.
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
        '--model', path.join(voicesDir, voice.id + '.onnx'),
        '--output_raw',
        '--length_scale', String(1 / speed),
        '--sentence_silence', String(pause),
      ];
    await runPipeline(
      job,
      {command: process.env.PYTHON_BIN || 'python3', args, input: text + '\n'},
      {
        command: process.env.FFMPEG_BIN || 'ffmpeg',
        args: [
          '-hide_banner', '-loglevel', 'error', '-y',
          '-f', 's16le', '-ar', String(voice.sampleRate), '-ac', '1', '-i', '-',
          '-codec:a', 'libmp3lame', '-q:a', '2', '-f', 'mp3', partial,
        ],
      },
    );
    await rename(partial, mp3);
    if (job.cancelled) throw new Error('Generation cancelled.');
    job.state = 'ready';
    job.url = publicPrefix + '/audio/' + job.id + '.mp3';
  } catch (e) {
    await Promise.all([unlink(partial).catch(() => {}), unlink(mp3).catch(() => {})]);
    job.state = job.cancelled ? 'cancelled' : 'error';
    job.error = job.cancelled ? 'Generation cancelled.' : e.message;
    if (job.cancelled && job.start) {
      refundStart(job.start);
      job.start = null;
    }
  } finally {
    job.finishedAt = Date.now();
    active = null;
  }
}

// Delete MP3s older than the TTL and forget their jobs, forget failed jobs past the TTL,
// and drop rate-limit entries for idle IPs.
export async function cleanup(now = Date.now()) {
  for (const ip of [...ipStarts.keys()]) pruneIp(ip, now);
  for (const [id, job] of jobs) {
    if ((job.state === 'error' || job.state === 'cancelled') && now - job.finishedAt > audioTtlMs) jobs.delete(id);
  }
  let names = [];
  try {
    names = await readdir(audioDir);
  } catch {
    return;
  }
  for (const name of names) {
    const partial = /^[0-9a-f-]{36}\.mp3\.part$/.test(name);
    if (!partial && !name.endsWith('.mp3')) continue;
    if (active && (name === active.id + '.mp3' || name === active.id + '.mp3.part')) continue;
    const file = path.join(audioDir, name);
    try {
      const {mtimeMs} = await stat(file);
      if (now - mtimeMs > audioTtlMs) {
        await unlink(file);
        if (!partial) jobs.delete(name.slice(0, -4));
      }
    } catch {}
  }
}
// Request handler shares module state (jobs, active, rate limits) across servers from one import.
export const createServer = () => http.createServer(async (req, res) => {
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

      req.setEncoding('utf8');
      let raw = '';
      for await (const part of req) {
        raw += part;
        if (raw.length > rawBodyLimit) {
          return json(res, {error: 'This passage is too large.'}, 413);
        }
      }
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return json(res, {error: 'Invalid request.'}, 400);
      }

      if (pathname === '/api/generate') {
        if (active) {
          return json(res, {error: 'Someone else is narrating right now. Please try again in a minute or two.'}, 409);
        }
        const {text, voice: voiceId, speed, pause, title} = body;
        const voice = installedVoices.find(candidate => candidate.id === voiceId);
        if (
          typeof text !== 'string' || !text.trim() || charCount(text) > maxChars ||
          !voice ||
          !Number.isFinite(speed) || speed < .65 || speed > 1.5 ||
          !Number.isFinite(pause) || pause < 0 || pause > 2 ||
          typeof title !== 'string' || title.length > MAX_TITLE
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
          title: title || 'Untitled chapter',
          state: 'running',
          phase: 'Starting',
          cancelled: false,
          children: [],
          start: {ip, at: now},
        };
        jobs.set(job.id, job);
        if (jobs.size > MAX_JOBS_KEPT) jobs.delete(jobs.keys().next().value);
        active = job;
        void generate(job, text, voice, speed, pause);
        return json(res, {id: job.id}, 202);
      }

      if (pathname === '/api/cancel') {
        const job = jobs.get(body.id);
        if (job && job === active) {
          job.cancelled = true;
          stopChildren(job);
        }
        return json(res, {ok: true});
      }
    }

    if (req.method === 'GET' && pathname.startsWith('/api/jobs/')) {
      const job = jobs.get(pathname.split('/').pop());
      return job
        ? json(res, {id: job.id, state: job.state, phase: job.phase, error: job.error, url: job.url, title: job.title})
        : json(res, {error: 'Narration not found. The app may have restarted.'}, 404);
    }

    if (req.method === 'GET' && /^\/audio\/[0-9a-f-]{36}\.mp3$/.test(pathname)) {
      const name = path.basename(pathname);
      if (active && name === active.id + '.mp3') {
        return json(res, {error: 'The requested file was not found.'}, 404);
      }
      const file = path.join(audioDir, name);
      const {size} = await stat(file);
      res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Content-Length': size,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      await pipeline(createReadStream(file), res);
      return;
    }

    json(res, {error: 'Not found'}, 404);
  } catch (error) {
    if (res.headersSent) return res.end();
    const missing = error.code === 'ENOENT';
    json(res, {error: missing ? 'The requested file was not found.' : 'The app could not complete this request.'}, missing ? 404 : 500);
  }
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await mkdir(audioDir, {recursive: true});
  setInterval(() => { void cleanup(); }, CLEANUP_EVERY_MS).unref();
  void cleanup();
  const server = createServer();
  server.listen(port, host, () => console.log(`Storyvoice is ready at http://${host}:${port}`));
  server.on('error', e => {
    console.error(e.code === 'EADDRINUSE' ? `Storyvoice is already running, or port ${port} is in use.` : e.message);
    process.exitCode = 1;
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      if (active) stopChildren(active);
      server.close();
    });
  }
}
