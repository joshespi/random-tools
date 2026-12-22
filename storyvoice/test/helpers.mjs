// Shared harness for the server tests. `node --test` also loads this file; it defines no tests.
import http from 'node:http';
import {mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, existsSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createServer} from '../server.mjs';

export const HOST = 'storyvoice:43188';
export const PUBLIC_HOST = 'example.com';
export const VALID = {text: 'Once upon a time.', voice: 'en_US-lessac-medium', speed: 1, pause: .5};

// Fake piper/ffmpeg need a shebang, which Windows can't spawn without a shell.
export const canSpawnFakes = process.platform !== 'win32';

// Stand-in for `python -m piper --output-raw`: writes the text back to stdout as its "audio"; text
// with "SLOW" keeps writing until killed, "STUBBORN" also ignores SIGTERM, and "FAIL" writes to
// stderr and exits 1. Every call is logged to SV_FAKE_LOG as a JSON line.
//
// Run as `piper_worker.py MODEL...` it is the warm Piper worker instead: logs {worker: models, pid},
// then per JSON request line logs {job: request} and answers with the text as one PCM frame and an
// end frame. "FAIL" sends a job-failed frame instead of the end frame, "CRASH" exits 1 mid-job,
// "QUIT" exits 1 just after the end frame, "SLOW"/"STUBBORN" keep sending frames as above.
// SV_FAKE_WORKER=die makes it exit 1 at start.
const fakePiper = `#!${process.execPath}
const {appendFileSync} = require('node:fs');
if (process.argv[2]?.endsWith('piper_worker.py')) {
  appendFileSync(process.env.SV_FAKE_LOG, JSON.stringify({worker: process.argv.slice(3), pid: process.pid}) + '\\n');
  if (process.env.SV_FAKE_WORKER === 'die') process.exit(1);
  const size = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const frame = data => process.stdout.write(Buffer.concat([size(Buffer.byteLength(data)), Buffer.from(data)]));
  let pending = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => {
    pending += d;
    for (let i; (i = pending.indexOf('\\n')) !== -1; pending = pending.slice(i + 1)) {
      const job = JSON.parse(pending.slice(0, i));
      appendFileSync(process.env.SV_FAKE_LOG, JSON.stringify({job}) + '\\n');
      const {text} = job;
      if (text.includes('STUBBORN')) process.on('SIGTERM', () => {});
      frame(text);
      if (text.includes('CRASH')) process.exit(1);
      if (text.includes('FAIL')) {
        process.stderr.write('secret engine detail /opt/piper\\n');
        process.stdout.write(size(0xFFFFFFFF));
      } else if (text.includes('SLOW') || text.includes('STUBBORN')) setInterval(() => frame('pcm'), 10);
      else process.stdout.write(size(0));
      if (text.includes('QUIT')) process.exit(1);
    }
  });
  return;
}
appendFileSync(process.env.SV_FAKE_LOG, JSON.stringify({piper: process.argv.slice(2)}) + '\\n');
let text = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => { text += d; });
process.stdin.on('end', () => {
  if (text.includes('STUBBORN')) process.on('SIGTERM', () => {});
  process.stdout.write(text);
  if (text.includes('FAIL')) {
    process.stderr.write('secret engine detail /opt/piper\\n');
    process.exit(1);
  }
  if (text.includes('SLOW') || text.includes('STUBBORN')) setInterval(() => process.stdout.write('pcm'), 10);
});
`;
// Stand-in for ffmpeg: reads stdin, creates the output file (the last argument) on the first data as
// ffmpeg does, and exits 0 at the end of input. Input with "BROKEN" leaves a partial file and exits 1;
// input with "DEAF" ignores SIGTERM, as real ffmpeg does while it waits on stdin, until input ends.
const fakeFfmpeg = `#!${process.execPath}
const {appendFileSync, writeFileSync} = require('node:fs');
appendFileSync(process.env.SV_FAKE_LOG, JSON.stringify({ffmpeg: process.argv.slice(2)}) + '\\n');
const out = process.argv.at(-1);
let started = false;
process.stdin.on('data', d => {
  if (!started) writeFileSync(out, 'ID3');
  started = true;
  if (d.toString().includes('DEAF')) process.on('SIGTERM', () => {});
  if (d.toString().includes('BROKEN')) {
    process.stderr.write('secret encoder detail\\n');
    process.exit(1);
  }
});
process.stdin.on('end', () => {
  if (!started) writeFileSync(out, 'ID3');
});
`;

const SV_KEYS = ['SV_ALLOWED_HOSTS', 'SV_MAX_CHARS', 'SV_PER_IP_PER_HOUR',
  'SV_GLOBAL_PER_HOUR', 'SV_CANCEL_REFUND_SECONDS', 'SV_AUDIO_TTL_HOURS', 'SV_AUDIO_DIR', 'PYTHON_BIN', 'FFMPEG_BIN', 'SV_FAKE_LOG', 'SV_PIPER_WORKER', 'SV_FAKE_WORKER'];

// Creates a server with the given env on a random port, in a fresh temp dir.
export async function startServer(env = {}, {kokoro = true} = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'storyvoice-test-'));
  const audioDir = path.join(dir, 'audio');
  const piper = path.join(dir, 'fake-piper.cjs');
  const ffmpeg = path.join(dir, 'fake-ffmpeg.cjs');
  const log = path.join(dir, 'calls.log');
  const voicesDir = path.join(dir, 'voices');
  mkdirSync(voicesDir);
  for (const [id, sample_rate] of [['en_US-lessac-medium', 22050], ['en_GB-alan-low', 16000]]) {
    writeFileSync(path.join(voicesDir, id + '.onnx'), '');
    writeFileSync(path.join(voicesDir, id + '.onnx.json'), JSON.stringify({audio: {sample_rate}}));
  }
  if (kokoro) {
    for (const file of ['kokoro-v1.0.onnx', 'voices-v1.0.bin']) {
      writeFileSync(path.join(voicesDir, file), '');
    }
  }
  writeFileSync(piper, fakePiper);
  writeFileSync(ffmpeg, fakeFfmpeg);
  chmodSync(piper, 0o755);
  chmodSync(ffmpeg, 0o755);

  for (const key of SV_KEYS) delete process.env[key];
  Object.assign(process.env, {SV_AUDIO_DIR: audioDir, PYTHON_BIN: piper, FFMPEG_BIN: ffmpeg, SV_FAKE_LOG: log}, env);

  const server = createServer({voicesDir});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address();

  const request = (opts = {}) => send(port, opts);
  const close = async () => {
    server.killActive();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, {recursive: true, force: true});
  };
  // The fake engines' argument lists, in call order: [{piper: [...]}, {ffmpeg: [...]}, ...].
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []);
  return {server, request, audioDir, calls, close};
}

// Sends one request with explicit headers (fetch can't set Host). Resolves {status, body} or {reset}.
function send(port, {method = 'GET', path: urlPath = '/', headers = {}, body} = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: urlPath,
      // An undefined value drops that header.
      headers: Object.fromEntries(Object.entries({Host: HOST, ...headers}).filter(([, v]) => v !== undefined)),
      agent: false,
    }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', d => { raw += d; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch {}
        resolve({status: res.statusCode, headers: res.headers, body: json, raw});
      });
    });
    req.on('error', e => {
      if (['ECONNRESET', 'EPIPE'].includes(e.code)) resolve({reset: e.code});
      else reject(e);
    });
    if (body !== undefined) req.write(body);
    req.end();
  });
}

// A same-origin JSON POST as the browser would send it through Apache.
export const post = (request, urlPath, data, headers = {}) => request({
  method: 'POST',
  path: urlPath,
  headers: {
    Origin: `http://${PUBLIC_HOST}`,
    'X-Forwarded-Host': PUBLIC_HOST,
    'Content-Type': 'application/json',
    ...headers,
  },
  body: typeof data === 'string' ? data : JSON.stringify(data),
});

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// The lines a mocked console method was called with, each call's arguments joined by spaces.
export const logLines = mocked => mocked.mock.calls.map(c => c.arguments.join(' '));

// Polls /api/jobs/<id> until the job leaves the running state (gives up after ~maxMs).
export async function waitForJob(request, id, maxMs = 5000) {
  for (let i = 0; i < maxMs / 25; i++) {
    const {body} = await request({path: `/api/jobs/${id}`});
    if (['ready', 'error', 'cancelled'].includes(body?.state)) return body;
    await sleep(25);
  }
  throw new Error(`job ${id} did not finish`);
}
