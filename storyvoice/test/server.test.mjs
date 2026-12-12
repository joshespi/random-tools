import {test, describe, before, after, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {canSpawnFakes} from './helpers.mjs';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, utimesSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

const HOST = 'storyvoice:43188';
const SITE = 'example.com';
const sandbox = mkdtempSync(path.join(tmpdir(), 'storyvoice-test-'));
const voicesDir = path.join(sandbox, 'voices');
const engineLog = path.join(sandbox, 'engine.log');
const holdFlag = path.join(sandbox, 'hold');
const ignoreTermFlag = path.join(sandbox, 'ignore-term');
const failFlag = path.join(sandbox, 'fail');
const ffmpegFailFlag = path.join(sandbox, 'ffmpeg-fail');
const ffmpegLog = path.join(sandbox, 'ffmpeg.log');
const pidLog = path.join(sandbox, 'pids.log');
const fakePython = path.join(sandbox, 'fake-python');
const fakeFfmpeg = path.join(sandbox, 'fake-ffmpeg');

const skip = !canSpawnFakes && 'fake engine scripts need a shebang (Linux/macOS)';
const servers = [];

before(() => {
  mkdirSync(voicesDir);
  // Kokoro and Lessac installed; Alan deliberately missing.
  for (const file of ['kokoro-v1.0.onnx', 'voices-v1.0.bin', 'en_US-lessac-medium.onnx']) {
    writeFileSync(path.join(voicesDir, file), '');
  }
  writeFileSync(path.join(voicesDir, 'en_US-lessac-medium.onnx.json'), JSON.stringify({audio: {sample_rate: 22050}}));
  // Fake engine: logs its args and pid, writes some PCM to stdout, then exits, fails, or hangs per the flags.
  writeFileSync(fakePython, `#!${process.execPath}
const fs = require('node:fs');
if (fs.existsSync(${JSON.stringify(ignoreTermFlag)})) process.on('SIGTERM', () => {});
fs.appendFileSync(${JSON.stringify(pidLog)}, 'engine ' + process.pid + '\\n');
fs.appendFileSync(${JSON.stringify(engineLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');
process.stdout.on('error', () => {});
process.stdout.write(Buffer.alloc(4800));
process.stdin.resume();
if (fs.existsSync(${JSON.stringify(failFlag)})) {
  process.stderr.write('engine stderr: Once upon a time.');
  process.exit(1);
}
if (fs.existsSync(${JSON.stringify(holdFlag)})) setInterval(() => {}, 1000);
else process.stdin.on('end', () => process.exit(0));
`);
  // Fake ffmpeg: logs its args and pid, reads PCM from stdin, then writes the MP3 (or a partial one and fails).
  writeFileSync(fakeFfmpeg, `#!${process.execPath}
const fs = require('node:fs');
const out = process.argv[process.argv.length - 1];
fs.appendFileSync(${JSON.stringify(ffmpegLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');
if (fs.existsSync(${JSON.stringify(holdFlag)})) {
  fs.writeFileSync(out, 'partial');
  setInterval(() => {}, 1000);
}
fs.appendFileSync(${JSON.stringify(pidLog)}, 'ffmpeg ' + process.pid + '\\n');
let bytes = 0;
process.stdin.on('data', d => { bytes += d.length; });
process.stdin.on('end', () => {
  if (fs.existsSync(${JSON.stringify(ffmpegFailFlag)})) {
    fs.writeFileSync(out, 'partial');
    process.stderr.write('encoder broke');
    process.exit(1);
  }
  if (!fs.existsSync(${JSON.stringify(holdFlag)})) fs.writeFileSync(out, 'mp3:' + bytes);
});
`);
  chmodSync(fakePython, 0o755);
  chmodSync(fakeFfmpeg, 0o755);
  process.env.PYTHON_BIN = fakePython;
  process.env.FFMPEG_BIN = fakeFfmpeg;
});

after(async () => {
  await Promise.all(servers.map(s => new Promise(resolve => {
    s.killActive();
    s.closeAllConnections();
    s.close(resolve);
  })));
  rmSync(sandbox, {recursive: true, force: true});
});

// Each server reads its configuration and keeps its own jobs and rate limits.
async function startServer(env = {}) {
  const audioDir = mkdtempSync(path.join(sandbox, 'audio-'));
  const saved = {...process.env};
  Object.assign(process.env, {SV_AUDIO_DIR: audioDir, SV_VOICES_DIR: voicesDir}, env);
  let server;
  try {
    const {createServer} = await import('../server.mjs');
    server = createServer();
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return {mod: server, audioDir, port: server.address().port};
}

function request(port, {method = 'GET', path: urlPath = '/', headers = {}, body} = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({host: '127.0.0.1', port, method, path: urlPath, agent: false, headers: Object.fromEntries(Object.entries({host: HOST, ...headers}).filter(([, v]) => v !== undefined))}, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(data); } catch {}
        resolve({status: res.statusCode, body: parsed});
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

const postHeaders = {origin: `http://${SITE}`, 'x-forwarded-host': SITE, 'content-type': 'application/json'};
const post = (port, urlPath, data, headers = {}) =>
  request(port, {method: 'POST', path: urlPath, headers: {...postHeaders, ...headers}, body: JSON.stringify(data)});
const validJob = (overrides = {}) =>
  ({text: 'Once upon a time.', voice: 'af_heart', speed: 1, pause: 0.5, title: 'Chapter 1', ...overrides});
const generate = (port, overrides, headers) => post(port, '/api/generate', validJob(overrides), headers);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForJob(port, id, isDone = state => ['ready', 'error', 'cancelled'].includes(state), attempts = 250) {
  for (let i = 0; i < attempts; i++) {
    const res = await request(port, {path: `/api/jobs/${id}`});
    if (res.status === 200 && isDone(res.body.state)) return res.body;
    await sleep(20);
  }
  throw new Error(`job ${id} never reached the expected state`);
}

async function waitForEngineCalls(count) {
  for (let i = 0; i < 250; i++) {
    if (readEngineCalls().length >= count) return;
    await sleep(20);
  }
  throw new Error('fake engine was never started');
}

const readJsonLines = file => existsSync(file)
  ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  : [];
const readEngineCalls = () => readJsonLines(engineLog);
const readFfmpegCalls = () => readJsonLines(ffmpegLog);
const readPids = () => existsSync(pidLog)
  ? Object.fromEntries(readFileSync(pidLog, 'utf8').trim().split('\n').map(line => line.split(' ')).map(([name, pid]) => [name, Number(pid)]))
  : {};
const isAlive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const argAfter = (args, flag) => args[args.indexOf(flag) + 1];
const clearFlags = () => {
  for (const file of [engineLog, holdFlag, ignoreTermFlag, failFlag, ffmpegFailFlag, ffmpegLog, pidLog]) rmSync(file, {force: true});
};

describe('default config', () => {
  let port, audioDir, mod;
  before(async () => ({port, audioDir, mod} = await startServer()));
  beforeEach(clearFlags);

  describe('Host allowlist', () => {
    test('unknown Host is rejected with 403', async () => {
      const res = await request(port, {path: '/api/status', headers: {host: 'evil.test'}});
      assert.equal(res.status, 403);
    });

    test('compose service Host passes', async () => {
      const res = await request(port, {path: '/api/status', headers: {host: 'storyvoice:43188'}});
      assert.equal(res.status, 200);
    });
  });

  describe('CSRF origin check', () => {
    test('POST without Origin is rejected with 403', async () => {
      const res = await generate(port, {}, {origin: undefined});
      assert.equal(res.status, 403);
    });

    test('Origin that does not match X-Forwarded-Host is rejected with 403', async () => {
      const res = await generate(port, {}, {origin: 'http://evil.test', 'x-forwarded-host': 'example.com'});
      assert.equal(res.status, 403);
    });

    test('matching Origin passes the check and reaches the content-type check', async () => {
      const res = await request(port, {method: 'POST', path: '/api/generate', headers: {origin: 'http://example.com', 'x-forwarded-host': 'example.com'}});
      assert.equal(res.status, 415);
    });

    test('only the last X-Forwarded-Host entry is trusted', async () => {
      const spoofed = {'x-forwarded-host': 'evil.test, example.com'};
      const asEvil = await generate(port, {}, {...spoofed, origin: 'http://evil.test'});
      assert.equal(asEvil.status, 403);
      const asSite = await request(port, {method: 'POST', path: '/api/generate', headers: {...spoofed, origin: 'http://example.com'}});
      assert.equal(asSite.status, 415);
    });
  });

  describe('request body', () => {
    test('POST without application/json is rejected with 415', async () => {
      const res = await post(port, '/api/generate', validJob(), {'content-type': 'text/plain'});
      assert.equal(res.status, 415);
    });

    test('body over the raw limit is rejected with 413', async () => {
      const res = await post(port, '/api/generate', validJob({text: 'a'.repeat(460000)}));
      assert.equal(res.status, 413);
    });

    test('invalid JSON is rejected with 400', async () => {
      const res = await request(port, {method: 'POST', path: '/api/generate', headers: postHeaders, body: '{not json'});
      assert.equal(res.status, 400);
      assert.equal(res.body.error, 'Invalid request.');
    });
  });

  describe('generate validation returns 400', () => {
    const cases = {
      'empty text': {text: ''},
      'whitespace-only text': {text: '   \n\t '},
      'text over SV_MAX_CHARS': {text: 'a'.repeat(20001)},
      'unknown voice': {voice: 'nope'},
      'known but uninstalled voice': {voice: 'en_GB-alan-low'},
      'speed below 0.65': {speed: 0.6},
      'speed above 1.5': {speed: 1.6},
      'pause below 0': {pause: -0.1},
      'pause above 2': {pause: 2.1},
    };
    for (const [name, overrides] of Object.entries(cases)) {
      test(name, async () => {
        const res = await generate(port, overrides);
        assert.equal(res.status, 400);
        assert.match(res.body.error, /Maximum: 20,000 characters/);
      });
    }
  });

  describe('/api/status', () => {
    test('lists only installed voices with exactly id, name, description', async () => {
      const res = await request(port, {path: '/api/status'});
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.voices.map(v => v.id), ['af_heart', 'af_bella', 'bf_emma', 'am_michael', 'bm_george', 'en_US-lessac-medium']);
      for (const voice of res.body.voices) assert.deepEqual(Object.keys(voice).sort(), ['description', 'id', 'name']);
    });

    test('reports defaults for busy, maxChars, ttlHours', async () => {
      const res = await request(port, {path: '/api/status'});
      assert.equal(res.body.busy, false);
      assert.equal(res.body.maxChars, 20000);
      assert.equal(res.body.ttlHours, 24);
    });
  });

  describe('not found paths', () => {
    test('/api/jobs/<unknown> returns 404', async () => {
      const res = await request(port, {path: '/api/jobs/does-not-exist'});
      assert.equal(res.status, 404);
    });

    test('/audio/<bad name> returns the generic 404', async () => {
      const res = await request(port, {path: '/audio/not-a-uuid.mp3'});
      assert.equal(res.status, 404);
      assert.equal(res.body.error, 'Not found');
    });

    test('/audio/../ traversal never reaches the filesystem', async () => {
      writeFileSync(path.join(path.dirname(audioDir), 'secret.mp3'), 'secret');
      for (const p of ['/audio/../secret.mp3', '/audio/..%2fsecret.mp3', '/audio/%2e%2e/secret.mp3']) {
        const res = await request(port, {path: p});
        assert.equal(res.status, 404, p);
        assert.equal(res.body.error, 'Not found', p);
      }
    });
  });

  describe('engine args', {skip}, () => {
    test('Kokoro voice runs kokoro_tts.py with voice, lang, speed, pause, raw stdout output', async () => {
      const res = await generate(port, {voice: 'bf_emma', speed: 1.2, pause: 0.7});
      assert.equal(res.status, 202);
      const job = await waitForJob(port, res.body.id);
      assert.equal(job.state, 'ready');
      const [args] = readEngineCalls();
      assert.equal(path.basename(args[0]), 'kokoro_tts.py');
      assert.equal(argAfter(args, '--voice'), 'bf_emma');
      assert.equal(argAfter(args, '--lang'), 'en-gb');
      assert.equal(argAfter(args, '--speed'), '1.2');
      assert.equal(argAfter(args, '--pause'), '0.7');
      assert.equal(argAfter(args, '--output'), '-');
      assert.equal(argAfter(args, '--model'), path.join(voicesDir, 'kokoro-v1.0.onnx'));
    });

    test('Piper voice runs -m piper with length_scale 1/speed and sentence_silence pause', async () => {
      const res = await generate(port, {voice: 'en_US-lessac-medium', speed: 0.8, pause: 0.3});
      assert.equal(res.status, 202);
      const job = await waitForJob(port, res.body.id);
      assert.equal(job.state, 'ready');
      const [args] = readEngineCalls();
      assert.deepEqual(args.slice(0, 2), ['-m', 'piper']);
      assert.equal(argAfter(args, '--model'), path.join(voicesDir, 'en_US-lessac-medium.onnx'));
      assert.equal(argAfter(args, '--length_scale'), '1.25');
      assert.equal(argAfter(args, '--sentence_silence'), '0.3');
      assert.ok(args.includes('--output-raw'));
      assert.equal(args.includes('--output_file'), false);
    });
  });

  describe('ffmpeg pipeline', {skip}, () => {
    test('Piper voice streams into ffmpeg at the sample rate from its .onnx.json', async () => {
      const res = await generate(port, {voice: 'en_US-lessac-medium'}, {'x-forwarded-for': '198.51.100.24'});
      assert.equal((await waitForJob(port, res.body.id)).state, 'ready');
      const [args] = readFfmpegCalls();
      assert.equal(argAfter(args, '-f'), 's16le');
      assert.equal(argAfter(args, '-ar'), '22050');
      assert.equal(argAfter(args, '-ac'), '1');
      assert.equal(argAfter(args, '-i'), '-');
    });

    test('Kokoro voice streams into ffmpeg at 24000 Hz', async () => {
      const res = await generate(port, {voice: 'am_michael'}, {'x-forwarded-for': '198.51.100.25'});
      assert.equal((await waitForJob(port, res.body.id)).state, 'ready');
      const [args] = readFfmpegCalls();
      assert.equal(argAfter(args, '-ar'), '24000');
    });

    test('ffmpeg keeps the MP3 codec settings and publishes the finished file', async () => {
      const res = await generate(port, {}, {'x-forwarded-for': '198.51.100.26'});
      assert.equal((await waitForJob(port, res.body.id)).state, 'ready');
      const [args] = readFfmpegCalls();
      const mp3 = path.join(audioDir, `${res.body.id}.mp3`);
      assert.deepEqual(args.slice(-7), ['-codec:a', 'libmp3lame', '-b:a', '48k', '-f', 'mp3', mp3 + '.part']);
      assert.equal(existsSync(mp3 + '.part'), false);
      assert.equal((await request(port, {path: `/audio/${res.body.id}.mp3`})).status, 200);
    });

    test('engine stdout reaches ffmpeg stdin', async () => {
      const res = await generate(port, {}, {'x-forwarded-for': '198.51.100.27'});
      assert.equal((await waitForJob(port, res.body.id)).state, 'ready');
      assert.equal(readFileSync(path.join(audioDir, `${res.body.id}.mp3`), 'utf8'), 'mp3:4800');
    });

    test('partial audio stays private and cancellation stops both children', async () => {
      writeFileSync(holdFlag, '');
      const res = await generate(port, {}, {'x-forwarded-for': '198.51.100.21'});
      await waitForEngineCalls(1);
      for (let i = 0; i < 250 && !readPids().ffmpeg; i++) await sleep(20);
      const {engine, ffmpeg} = readPids();
      assert.ok(isAlive(engine) && isAlive(ffmpeg));
      const partial = path.join(audioDir, `${res.body.id}.mp3.part`);
      assert.equal(existsSync(partial), true);
      assert.equal((await request(port, {path: `/audio/${res.body.id}.mp3`})).status, 404);
      await post(port, '/api/cancel', {id: res.body.id});
      assert.equal((await waitForJob(port, res.body.id)).state, 'cancelled');
      assert.equal(isAlive(engine), false);
      assert.equal(isAlive(ffmpeg), false);
      assert.equal(existsSync(partial), false);
    });

    test('cancel force-stops an engine that ignores SIGTERM', {timeout: 12000}, async t => {
      writeFileSync(holdFlag, '');
      writeFileSync(ignoreTermFlag, '');
      const res = await generate(port, {}, {'x-forwarded-for': '198.51.100.28'});
      await waitForEngineCalls(1);
      const {engine} = readPids();
      t.after(() => { if (isAlive(engine)) process.kill(engine, 'SIGKILL'); });
      assert.equal(isAlive(engine), true);
      await post(port, '/api/cancel', {id: res.body.id});
      const job = await waitForJob(port, res.body.id, state => state === 'cancelled', 450);
      assert.equal(job.state, 'cancelled');
      assert.equal(isAlive(engine), false);
    });

    test('engine non-zero exit gives state error and leaves no MP3', async () => {
      writeFileSync(failFlag, '');
      const res = await generate(port, {}, {'x-forwarded-for': '198.51.100.22'});
      const job = await waitForJob(port, res.body.id);
      assert.equal(job.state, 'error');
      assert.match(job.error, /Could not create the audio/);
      assert.equal(existsSync(path.join(audioDir, `${res.body.id}.mp3`)), false);
    });

    test('ffmpeg non-zero exit gives state error and deletes the partial MP3', async () => {
      writeFileSync(ffmpegFailFlag, '');
      const res = await generate(port, {}, {'x-forwarded-for': '198.51.100.23'});
      const job = await waitForJob(port, res.body.id);
      assert.equal(job.state, 'error');
      assert.equal(job.error, 'Could not create the audio. Please try again.');
      assert.equal(existsSync(path.join(audioDir, `${res.body.id}.mp3`)), false);
      assert.equal(existsSync(path.join(audioDir, `${res.body.id}.mp3.part`)), false);
    });
  });

  describe('busy and cancel', {skip}, () => {
    test('second generate while one is active returns 409; cancel stops only the active job', async () => {
      writeFileSync(holdFlag, '');
      const first = await generate(port);
      assert.equal(first.status, 202);
      await waitForEngineCalls(1);

      const status = await request(port, {path: '/api/status'});
      assert.equal(status.body.busy, true);
      const second = await generate(port);
      assert.equal(second.status, 409);

      const unknown = await post(port, '/api/cancel', {id: 'not-a-job'});
      assert.deepEqual(unknown.body, {ok: true});
      const stillRunning = await request(port, {path: `/api/jobs/${first.body.id}`});
      assert.equal(stillRunning.body.state, 'running');
      assert.equal(stillRunning.body.phase, 'Speaking your story');

      const cancel = await post(port, '/api/cancel', {id: first.body.id});
      assert.deepEqual(cancel.body, {ok: true});
      const job = await waitForJob(port, first.body.id);
      assert.equal(job.state, 'cancelled');
      assert.equal((await request(port, {path: '/api/status'})).body.busy, false);
    });
  });

  describe('job state and phase', {skip}, () => {
    test('jobs endpoint returns state and phase and no status', async () => {
      writeFileSync(holdFlag, '');
      const res = await generate(port, {}, {'x-forwarded-for': '198.51.100.11'});
      await waitForEngineCalls(1);
      const job = (await request(port, {path: `/api/jobs/${res.body.id}`})).body;
      assert.equal(job.state, 'running');
      assert.equal(typeof job.phase, 'string');
      assert.equal('status' in job, false);
      await post(port, '/api/cancel', {id: res.body.id});
      await waitForJob(port, res.body.id);
    });

    test('finished job has state ready and an audio filename', async () => {
      const res = await generate(port, {}, {'x-forwarded-for': '198.51.100.12'});
      const job = await waitForJob(port, res.body.id);
      assert.equal(job.state, 'ready');
      assert.match(job.audio, /\.mp3$/);
    });

    test('cancelled job has state cancelled', async () => {
      writeFileSync(holdFlag, '');
      const res = await generate(port, {}, {'x-forwarded-for': '198.51.100.13'});
      await waitForEngineCalls(1);
      await post(port, '/api/cancel', {id: res.body.id});
      assert.equal((await waitForJob(port, res.body.id)).state, 'cancelled');
    });

    test('failing engine returns a generic error without its stderr', async () => {
      writeFileSync(failFlag, '');
      const res = await generate(port, {}, {'x-forwarded-for': '198.51.100.15'});
      const job = await waitForJob(port, res.body.id);
      assert.equal(job.error, 'Could not create the audio. Please try again.');
      assert.doesNotMatch(job.error, /engine stderr|Once upon/);
    });

    test('failing engine gives state error with a message', async () => {
      writeFileSync(failFlag, '');
      const res = await generate(port, {}, {'x-forwarded-for': '198.51.100.14'});
      const job = await waitForJob(port, res.body.id);
      assert.equal(job.state, 'error');
      assert.match(job.error, /Could not create the audio/);
    });
  });

  describe('cleanup', {skip}, () => {
    test('expired MP3 is deleted and its job forgotten; fresh MP3 stays', async () => {
      const res = await generate(port);
      await waitForJob(port, res.body.id);
      const expired = path.join(audioDir, `${res.body.id}.mp3`);
      const fresh = path.join(audioDir, '11111111-1111-1111-1111-111111111111.mp3');
      writeFileSync(fresh, 'mp3');
      const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
      utimesSync(expired, old, old);

      await mod.cleanup();

      assert.equal(existsSync(expired), false);
      assert.equal(existsSync(fresh), true);
      assert.equal((await request(port, {path: `/api/jobs/${res.body.id}`})).status, 404);
    });

    test('idle IPs are dropped from the rate-limit map; active ones stay', async () => {
      mod.ipStarts.set('203.0.113.1', [Date.now() - 2 * 60 * 60 * 1000]);
      mod.ipStarts.set('203.0.113.2', [Date.now()]);
      await mod.cleanup();
      assert.equal(mod.ipStarts.has('203.0.113.1'), false);
      assert.equal(mod.ipStarts.has('203.0.113.2'), true);
    });
  });
});

describe('rate limits (SV_PER_IP_PER_HOUR=2, SV_GLOBAL_PER_HOUR=4)', {skip}, () => {
  test('per-IP and global limits count the last X-Forwarded-For entry', async () => {
    const {port} = await startServer({SV_PER_IP_PER_HOUR: '2', SV_GLOBAL_PER_HOUR: '4'});
    const from = xff => ({'x-forwarded-for': xff});
    const startAndFinish = async xff => {
      const res = await generate(port, {}, from(xff));
      if (res.status === 202) await waitForJob(port, res.body.id);
      return res;
    };

    assert.equal((await startAndFinish('198.51.100.1')).status, 202);
    assert.equal((await startAndFinish('198.51.100.1')).status, 202);

    const third = await startAndFinish('198.51.100.1');
    assert.equal(third.status, 429);
    assert.match(third.body.error, /limit of 2 narrations per hour.*about \d+ minutes?\./);

    const spoofedFirst = await startAndFinish('10.9.9.9, 198.51.100.1');
    assert.equal(spoofedFirst.status, 429);
    assert.match(spoofedFirst.body.error, /limit of 2 narrations/);

    assert.equal((await startAndFinish('198.51.100.2')).status, 202);
    assert.equal((await startAndFinish('198.51.100.1, 198.51.100.2')).status, 202);

    const overGlobal = await startAndFinish('198.51.100.3');
    assert.equal(overGlobal.status, 429);
    assert.match(overGlobal.body.error, /very busy.*about \d+ minutes?\./);
  });
});

describe('env overrides (SV_MAX_CHARS=500, SV_AUDIO_TTL_HOURS=2)', () => {
  let port;
  before(async () => ({port} = await startServer({SV_MAX_CHARS: '500', SV_AUDIO_TTL_HOURS: '2'})));

  test('/api/status reports the overridden maxChars and ttlHours', async () => {
    const res = await request(port, {path: '/api/status'});
    assert.equal(res.body.maxChars, 500);
    assert.equal(res.body.ttlHours, 2);
  });

  test('text over the overridden SV_MAX_CHARS returns 400', async () => {
    const res = await generate(port, {text: 'a'.repeat(501)});
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Maximum: 500 characters/);
  });
});

describe('text length counts code points', () => {
  let port;
  before(async () => ({port} = await startServer({SV_MAX_CHARS: '500'})));
  beforeEach(clearFlags);

  test('500 emoji (1000 UTF-16 units) fit SV_MAX_CHARS=500', async () => {
    const res = await generate(port, {text: '😀'.repeat(500)});
    assert.equal(res.status, 202);
    await waitForJob(port, res.body.id);
  });

  test('501 emoji exceed SV_MAX_CHARS=500 with 400', async () => {
    const res = await generate(port, {text: '😀'.repeat(501)});
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Maximum: 500 characters/);
  });
});

describe('raw body cap (SV_MAX_CHARS=40000)', () => {
  beforeEach(clearFlags);

  test('text at SV_MAX_CHARS of emoji sent as JSON \\u escapes is not rejected as too large', async () => {
    const {port} = await startServer({SV_MAX_CHARS: '40000'});
    const body = JSON.stringify(validJob({text: 'X'})).replace('"X"', `"${'\\ud83d\\ude00'.repeat(40000)}"`);
    const res = await request(port, {method: 'POST', path: '/api/generate', headers: postHeaders, body});
    assert.equal(res.status, 202);
    await waitForJob(port, res.body.id);
  });
});

describe('cleanup of failed jobs', {skip}, () => {
  let port, audioDir, mod;
  const HOURS = 60 * 60 * 1000;
  before(async () => ({port, audioDir, mod} = await startServer()));
  beforeEach(clearFlags);

  test('errored and cancelled jobs are forgotten once older than SV_AUDIO_TTL_HOURS; ready jobs follow their MP3', async () => {
    writeFileSync(failFlag, '');
    const failed = await generate(port);
    assert.equal((await waitForJob(port, failed.body.id)).state, 'error');
    clearFlags();

    writeFileSync(holdFlag, '');
    const cancelled = await generate(port);
    await waitForEngineCalls(1);
    await post(port, '/api/cancel', {id: cancelled.body.id});
    assert.equal((await waitForJob(port, cancelled.body.id)).state, 'cancelled');
    clearFlags();

    const ready = await generate(port);
    assert.equal((await waitForJob(port, ready.body.id)).state, 'ready');
    const future = new Date(Date.now() + 48 * HOURS);
    utimesSync(path.join(audioDir, `${ready.body.id}.mp3`), future, future);

    const status = id => request(port, {path: `/api/jobs/${id}`}).then(r => r.status);
    await mod.cleanup(Date.now() + 23 * HOURS);
    assert.equal(await status(failed.body.id), 200);
    assert.equal(await status(cancelled.body.id), 200);

    await mod.cleanup(Date.now() + 25 * HOURS);
    assert.equal(await status(failed.body.id), 404);
    assert.equal(await status(cancelled.body.id), 404);
    assert.equal(await status(ready.body.id), 200);
  });
});

describe('cancel refunds the rate-limit start (SV_PER_IP_PER_HOUR=2, SV_GLOBAL_PER_HOUR=3)', {skip}, () => {
  beforeEach(clearFlags);

  test('a cancelled start is refunded exactly once, per IP and globally', async () => {
    const {port, mod} = await startServer({SV_PER_IP_PER_HOUR: '2', SV_GLOBAL_PER_HOUR: '3'});
    const from = {'x-forwarded-for': '198.51.100.40'};
    const finish = async res => {
      assert.equal(res.status, 202);
      await waitForJob(port, res.body.id);
    };

    await finish(await generate(port, {}, from));

    writeFileSync(holdFlag, '');
    const held = await generate(port, {}, from);
    await waitForEngineCalls(1);
    await post(port, '/api/cancel', {id: held.body.id});
    await post(port, '/api/cancel', {id: held.body.id});
    assert.equal((await waitForJob(port, held.body.id)).state, 'cancelled');
    await post(port, '/api/cancel', {id: held.body.id});
    clearFlags();
    assert.equal(mod.ipStarts.get('198.51.100.40').length, 1);

    await finish(await generate(port, {}, from));
    const overIp = await generate(port, {}, from);
    assert.equal(overIp.status, 429);
    assert.match(overIp.body.error, /limit of 2 narrations/);

    await finish(await generate(port, {}, {'x-forwarded-for': '198.51.100.41'}));
    const overGlobal = await generate(port, {}, {'x-forwarded-for': '198.51.100.42'});
    assert.equal(overGlobal.status, 429);
    assert.match(overGlobal.body.error, /very busy/);
  });
});
