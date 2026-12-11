import http from 'node:http';
import {readdir, unlink, mkdir, stat} from 'node:fs/promises';
import {existsSync, createReadStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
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
const CLEANUP_EVERY_MS = 15 * MINUTE;
const MAX_TITLE = 150; // matches the page's maxlength
const MAX_JOBS_KEPT = 100;
// Raw JSON body cap: JSON unicode escapes can grow text ~6x, plus room for the other fields.
const rawBodyLimit = Math.max(450000, maxChars * 6 + 10000);
const audioTtlMs = ttlHours * HOUR;
const audioDir = path.join(root, 'audio');

await mkdir(audioDir, {recursive: true});

const KOKORO_MODEL = 'kokoro-v1.0.onnx';
const KOKORO_VOICES = 'voices-v1.0.bin';
const kokoroFiles = [KOKORO_MODEL, KOKORO_VOICES];
const piperFiles = id => [id + '.onnx', id + '.onnx.json'];
const voices = [
  {id: 'af_heart', name: 'Heart', description: 'American English · natural, expressive', engine: 'kokoro', lang: 'en-us', files: kokoroFiles},
  {id: 'af_bella', name: 'Bella', description: 'American English · warm', engine: 'kokoro', lang: 'en-us', files: kokoroFiles},
  {id: 'bf_emma', name: 'Emma', description: 'British English · clear', engine: 'kokoro', lang: 'en-gb', files: kokoroFiles},
  {id: 'en_US-lessac-medium', name: 'Lessac', description: 'American English · medium quality', engine: 'piper', files: piperFiles('en_US-lessac-medium')},
  {id: 'en_GB-alan-low', name: 'Alan', description: 'British English · compact voice', engine: 'piper', files: piperFiles('en_GB-alan-low')},
];
// Voice models are baked into the image, so check for them once.
const installedVoices = voices.filter(voice =>
  voice.files.every(file => existsSync(path.join(root, 'voices', file)))
);
// What /api/status shows: the engine details stay server-side.
const publicVoices = installedVoices.map(({id, name, description}) => ({id, name, description}));

const jobs = new Map();
let active = null;

const json = (res, data, status = 200) => {
  res.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
  res.end(JSON.stringify(data));
};

// In-memory rolling-hour rate limits (reset on restart).
const ipStarts = new Map();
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

// Runs one child process for a job; rejects on non-zero exit, cancel, or a 20-minute timeout.
function run(command, args, input, job) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {cwd: root, stdio: ['pipe', 'ignore', 'pipe']});
    job.child = child;
    let errors = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, JOB_TIMEOUT_MS);
    child.stderr.on('data', d => { errors = (errors + d.toString()).slice(-4000); });
    child.on('error', e => {
      clearTimeout(timer);
      reject(e);
    });
    child.stdin.on('error', () => {});
    child.on('close', code => {
      clearTimeout(timer);
      job.child = null;
      if (code === 0 && !job.cancelled) resolve();
      else if (job.cancelled) reject(new Error('Generation cancelled.'));
      else if (timedOut) reject(new Error('Narration took too long and was stopped. Try a shorter passage.'));
      else reject(new Error(`Audio engine failed (${code}). ${errors.slice(-500)}`));
    });
    child.stdin.end(input);
  });
}

async function generate(job, text, voice, speed, pause) {
  const wav = path.join(audioDir, job.id + '.wav');
  const mp3 = path.join(audioDir, job.id + '.mp3');
  try {
    job.status = 'Speaking your story';
    const args = voice.engine === 'kokoro'
      ? [
        path.join(root, 'kokoro_tts.py'),
        '--model', path.join(root, 'voices', KOKORO_MODEL),
        '--voices', path.join(root, 'voices', KOKORO_VOICES),
        '--voice', voice.id,
        '--lang', voice.lang,
        '--speed', String(speed),
        '--pause', String(pause),
        '--output', wav,
      ]
      : [
        '-m', 'piper',
        '--model', path.join(root, 'voices', voice.id + '.onnx'),
        '--output_file', wav,
        '--length_scale', String(1 / speed),
        '--sentence_silence', String(pause),
      ];
    await run(process.env.PYTHON_BIN || 'python3', args, text + '\n', job);
    if (job.cancelled) throw new Error('Generation cancelled.');
    job.status = 'Creating your MP3';
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', wav, '-codec:a', 'libmp3lame', '-q:a', '2', mp3], '', job);
    job.status = 'ready';
    job.url = publicPrefix + '/audio/' + job.id + '.mp3';
  } catch (e) {
    job.status = job.cancelled ? 'cancelled' : 'error';
    job.error = e.message;
    await unlink(mp3).catch(() => {});
  } finally {
    await unlink(wav).catch(() => {});
    active = null;
  }
}

// Delete MP3s older than the TTL and forget their jobs; drop rate-limit entries for idle IPs.
async function cleanup() {
  const now = Date.now();
  for (const ip of [...ipStarts.keys()]) pruneIp(ip, now);
  let names = [];
  try {
    names = await readdir(audioDir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.endsWith('.mp3')) continue;
    const file = path.join(audioDir, name);
    try {
      const {mtimeMs} = await stat(file);
      if (now - mtimeMs > audioTtlMs) {
        await unlink(file);
        jobs.delete(name.slice(0, -4));
      }
    } catch {}
  }
}
setInterval(() => { void cleanup(); }, CLEANUP_EVERY_MS).unref();
void cleanup();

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
          typeof text !== 'string' || !text.trim() || text.length > maxChars ||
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
          status: 'Starting',
          cancelled: false,
          child: null,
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
          job.child?.kill();
        }
        return json(res, {ok: true});
      }
    }

    if (req.method === 'GET' && pathname.startsWith('/api/jobs/')) {
      const job = jobs.get(pathname.split('/').pop());
      return job
        ? json(res, {id: job.id, status: job.status, error: job.error, url: job.url, title: job.title})
        : json(res, {error: 'Narration not found. The app may have restarted.'}, 404);
    }

    if (req.method === 'GET' && /^\/audio\/[0-9a-f-]{36}\.mp3$/.test(pathname)) {
      const file = path.join(audioDir, path.basename(pathname));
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
server.listen(port, host, () => console.log(`Storyvoice is ready at http://${host}:${port}`));
server.on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `Storyvoice is already running, or port ${port} is in use.` : e.message);
  process.exitCode = 1;
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    active?.child?.kill();
    server.close(() => process.exit());
  });
}
