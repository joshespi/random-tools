// The warm Piper worker (SV_PIPER_WORKER=1): its frame format, and jobs run through the fake worker
// in helpers.mjs, including restarts and the fall back to one Piper process per job.
import {test, describe} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {frameReader} from '../server.mjs';
import {startServer, post, waitForJob, sleep, VALID, canSpawnFakes} from './helpers.mjs';

const skip = !canSpawnFakes && 'fake piper/ffmpeg scripts need a shebang (Linux/macOS)';
const WORKER = {SV_PIPER_WORKER: '1'};

const size = n => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const frame = text => Buffer.concat([size(Buffer.byteLength(text)), Buffer.from(text)]);

function reader() {
  const seen = {audio: [], done: []};
  const read = frameReader({
    onAudio: pcm => seen.audio.push(pcm.toString()),
    onDone: ok => seen.done.push(ok),
  });
  return {read, seen};
}

describe('frameReader', () => {
  test('passes each frame\'s PCM on and ends at a zero-length frame', () => {
    const {read, seen} = reader();
    read(Buffer.concat([frame('one'), frame('two'), size(0)]));
    assert.deepEqual(seen, {audio: ['one', 'two'], done: [true]});
  });

  test('reassembles frames and lengths split across chunks', () => {
    const {read, seen} = reader();
    const all = Buffer.concat([frame('hello'), frame('world!'), size(0)]);
    for (let i = 0; i < all.length; i++) read(all.subarray(i, i + 1));
    assert.deepEqual(seen, {audio: ['hello', 'world!'], done: [true]});
  });

  test('a failed frame ends the job as not ok', () => {
    const {read, seen} = reader();
    read(Buffer.concat([frame('half'), size(0xFFFFFFFF)]));
    assert.deepEqual(seen, {audio: ['half'], done: [false]});
  });

  test('ignores anything after the end of the job', () => {
    const {read, seen} = reader();
    read(Buffer.concat([size(0), frame('stray')]));
    read(frame('later'));
    read(size(0));
    assert.deepEqual(seen, {audio: [], done: [true]});
  });
});

const workers = sv => sv.calls().filter(c => c.worker);
const jobs = sv => sv.calls().filter(c => c.job).map(c => c.job);
const piperSpawns = sv => sv.calls().filter(c => c.piper);

// Waits until the fake log shows n worker starts.
async function waitForWorkers(sv, n) {
  for (let i = 0; i < 200 && workers(sv).length < n; i++) await sleep(25);
  assert.equal(workers(sv).length, n);
}

const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('warm Piper worker', {skip}, () => {
  test('starts once with every Piper model and narrates each Piper job without a new process', async () => {
    const sv = await startServer(WORKER);
    try {
      await waitForWorkers(sv, 1);
      const [{worker: models}] = workers(sv);
      assert.deepEqual(models.map(m => path.basename(m)).sort(), ['en_GB-alan-low.onnx', 'en_US-lessac-medium.onnx']);

      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, voice: 'en_GB-alan-low', speed: 1.25, pause: .3});
      const done = await waitForJob(sv.request, id);
      assert.equal(done.state, 'ready');
      const audio = await sv.request({path: `/audio/${id}.mp3`});
      assert.equal(audio.raw, 'ID3');

      const [request] = jobs(sv);
      assert.ok(request.model.endsWith('en_GB-alan-low.onnx'));
      assert.equal(request.length_scale, .8);
      assert.equal(request.sentence_silence, .3);
      assert.equal(request.text, VALID.text + '\n');
      const ffmpeg = sv.calls().find(c => c.ffmpeg).ffmpeg;
      assert.equal(ffmpeg[ffmpeg.indexOf('-ar') + 1], '16000');
      assert.equal(ffmpeg.at(-1), path.join(sv.audioDir, id + '.mp3.part'));

      const second = await post(sv.request, '/api/generate', VALID);
      assert.equal((await waitForJob(sv.request, second.body.id)).state, 'ready');
      assert.equal(jobs(sv).length, 2);
      assert.equal(workers(sv).length, 1);
      assert.equal(piperSpawns(sv).length, 0);
    } finally {
      await sv.close();
    }
  });

  test('Kokoro voices still run as their own process', async () => {
    const sv = await startServer(WORKER);
    try {
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, voice: 'bf_emma'});
      assert.equal((await waitForJob(sv.request, id)).state, 'ready');
      assert.ok(piperSpawns(sv)[0].piper[0].endsWith('kokoro_tts.py'));
      assert.equal(jobs(sv).length, 0);
    } finally {
      await sv.close();
    }
  });

  test('a failed job errors without detail and keeps the same worker', async t => {
    const logged = t.mock.method(console, 'error', () => {});
    const sv = await startServer(WORKER);
    try {
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'FAIL story'});
      const done = await waitForJob(sv.request, id);
      assert.equal(done.state, 'error');
      assert.equal(done.error, 'Could not create the audio. Please try again.');
      assert.equal(existsSync(path.join(sv.audioDir, id + '.mp3')), false);
      const lines = logged.mock.calls.map(c => c.arguments.join(' '));
      assert.ok(lines.some(l => l.includes(id) && l.includes('exited 1')), lines.join('\n'));
      assert.ok(lines.every(l => !l.includes('secret engine detail')));

      const next = await post(sv.request, '/api/generate', VALID);
      assert.equal((await waitForJob(sv.request, next.body.id)).state, 'ready');
      assert.equal(workers(sv).length, 1);
    } finally {
      await sv.close();
    }
  });

  test('cancel stops the worker mid-job, leaves no MP3 and starts a fresh worker for the next job', async () => {
    const sv = await startServer(WORKER);
    try {
      await waitForWorkers(sv, 1);
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'SLOW story'});
      const mp3 = path.join(sv.audioDir, id + '.mp3.part');
      for (let i = 0; i < 200 && !existsSync(mp3); i++) await sleep(25);
      assert.equal(existsSync(mp3), true);

      await post(sv.request, '/api/cancel', {id});
      const done = await waitForJob(sv.request, id);
      assert.equal(done.state, 'cancelled');
      assert.equal((await sv.request({path: '/api/status'})).body.busy, false);
      assert.equal(existsSync(path.join(sv.audioDir, id + '.mp3')), false);
      assert.equal(existsSync(mp3), false);
      assert.equal(alive(workers(sv)[0].pid), false);
      await waitForWorkers(sv, 2);

      const next = await post(sv.request, '/api/generate', VALID);
      assert.equal((await waitForJob(sv.request, next.body.id)).state, 'ready');
      assert.equal(jobs(sv).length, 2);
      assert.equal(piperSpawns(sv).length, 0);
    } finally {
      await sv.close();
    }
  });

  test('cancel ends ffmpeg\'s input, so an ffmpeg waiting on it stops at once', async () => {
    const sv = await startServer(WORKER);
    try {
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'DEAF SLOW story'});
      const mp3 = path.join(sv.audioDir, id + '.mp3.part');
      for (let i = 0; i < 200 && !existsSync(mp3); i++) await sleep(25);
      await sleep(50);
      const startedAt = Date.now();
      await post(sv.request, '/api/cancel', {id});
      assert.equal((await waitForJob(sv.request, id, 15000)).state, 'cancelled');
      assert.ok(Date.now() - startedAt < 2000, `stopped after ${Date.now() - startedAt} ms`);
      assert.equal(existsSync(path.join(sv.audioDir, id + '.mp3')), false);
      assert.equal(existsSync(mp3), false);
    } finally {
      await sv.close();
    }
  });

  test('cancel SIGKILLs a worker that ignores SIGTERM', async () => {
    const sv = await startServer(WORKER);
    try {
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'STUBBORN story'});
      const mp3 = path.join(sv.audioDir, id + '.mp3.part');
      for (let i = 0; i < 200 && !existsSync(mp3); i++) await sleep(25);
      const startedAt = Date.now();
      await post(sv.request, '/api/cancel', {id});
      const done = await waitForJob(sv.request, id, 15000);
      assert.equal(done.state, 'cancelled');
      assert.ok(Date.now() - startedAt >= 4500, `stopped after ${Date.now() - startedAt} ms`);
      assert.equal(alive(workers(sv)[0].pid), false);
      const next = await post(sv.request, '/api/generate', VALID);
      assert.equal((await waitForJob(sv.request, next.body.id)).state, 'ready');
      assert.equal(existsSync(path.join(sv.audioDir, id + '.mp3')), false);
    } finally {
      await sv.close();
    }
  });

  test('ffmpeg failing mid-job stops the worker, errors the job and a new worker takes the next job', async t => {
    t.mock.method(console, 'error', () => {});
    const sv = await startServer(WORKER);
    try {
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'BROKEN SLOW story'});
      const done = await waitForJob(sv.request, id);
      assert.equal(done.state, 'error');
      assert.equal(existsSync(path.join(sv.audioDir, id + '.mp3')), false);
      await waitForWorkers(sv, 2);
      const next = await post(sv.request, '/api/generate', VALID);
      assert.equal((await waitForJob(sv.request, next.body.id)).state, 'ready');
    } finally {
      await sv.close();
    }
  });

  test('a worker that dies mid-job errors that job and is replaced', async t => {
    const logged = t.mock.method(console, 'error', () => {});
    const sv = await startServer(WORKER);
    try {
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'CRASH story'});
      const done = await waitForJob(sv.request, id);
      assert.equal(done.state, 'error');
      assert.equal(done.error, 'Could not create the audio. Please try again.');
      assert.equal(existsSync(path.join(sv.audioDir, id + '.mp3')), false);
      const lines = logged.mock.calls.map(c => c.arguments.join(' '));
      assert.ok(lines.some(l => l.includes(id) && l.includes('exited 1')), lines.join('\n'));
      await waitForWorkers(sv, 2);
      const next = await post(sv.request, '/api/generate', VALID);
      assert.equal((await waitForJob(sv.request, next.body.id)).state, 'ready');
      assert.equal(piperSpawns(sv).length, 0);
    } finally {
      await sv.close();
    }
  });

  test('a worker that keeps dying is given up on and Piper runs as one process per job', async t => {
    const logged = t.mock.method(console, 'error', () => {});
    const sv = await startServer({...WORKER, SV_FAKE_WORKER: 'die'});
    try {
      await waitForWorkers(sv, 3);
      for (let i = 0; i < 200 && !logged.mock.calls.length; i++) await sleep(25);
      assert.match(logged.mock.calls[0].arguments.join(' '), /one Piper process per job/);

      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, speed: 1.25, pause: .3});
      assert.equal((await waitForJob(sv.request, id)).state, 'ready');
      const [{piper}] = piperSpawns(sv);
      assert.ok(piper.includes('--output-raw'));
      assert.equal(piper[piper.indexOf('--length_scale') + 1], '0.8');
      assert.equal(piper[piper.indexOf('--sentence_silence') + 1], '0.3');
      await sleep(100);
      assert.equal(workers(sv).length, 3);
    } finally {
      await sv.close();
    }
  });

  test('closing the server stops the worker', async () => {
    const sv = await startServer(WORKER);
    await waitForWorkers(sv, 1);
    const [{pid}] = workers(sv);
    assert.equal(alive(pid), true);
    await sv.close();
    for (let i = 0; i < 200 && alive(pid); i++) await sleep(25);
    assert.equal(alive(pid), false);
  });

  test('without SV_PIPER_WORKER no worker starts', async () => {
    const sv = await startServer();
    try {
      const {body: {id}} = await post(sv.request, '/api/generate', VALID);
      assert.equal((await waitForJob(sv.request, id)).state, 'ready');
      assert.equal(workers(sv).length, 0);
      assert.equal(piperSpawns(sv).length, 1);
    } finally {
      await sv.close();
    }
  });
});
