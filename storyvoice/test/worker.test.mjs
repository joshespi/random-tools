// The warm Piper worker (SV_PIPER_WORKER=1): its frame format, and jobs run through the fake worker
// in helpers.mjs, including restarts and the fall back to one Piper process per job.
import {test, describe} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {frameReader} from '../server.mjs';
import {startServer, post, waitForJob, sleep, logLines, VALID, canSpawnFakes} from './helpers.mjs';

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
      const lines = logLines(logged);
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
      // A worker we stopped is not a crash: no retry.
      assert.equal(piperSpawns(sv).length, 0);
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
      // The worker was stopped because ffmpeg failed, not crashed: no retry.
      assert.equal(piperSpawns(sv).length, 0);
    } finally {
      await sv.close();
    }
  });

  test('a worker that dies mid-job is replaced and the job is retried once as its own Piper process', async t => {
    const logged = t.mock.method(console, 'error', () => {});
    const sv = await startServer(WORKER);
    try {
      await waitForWorkers(sv, 1);
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'CRASH story'});
      const done = await waitForJob(sv.request, id);
      assert.equal(done.state, 'ready');
      assert.equal((await sv.request({path: `/audio/${id}.mp3`})).raw, 'ID3');
      assert.equal(jobs(sv).length, 1);
      const [{piper}] = piperSpawns(sv);
      assert.ok(piper.includes('--output-raw'));
      // The retry's own ffmpeg wrote the MP3 (the first attempt's is stopped, maybe before it logs).
      assert.equal(sv.calls().findLast(c => c.ffmpeg).ffmpeg.at(-1), path.join(sv.audioDir, id + '.mp3.part'));
      const lines = logLines(logged);
      assert.ok(lines.some(l => l.includes(id) && l.includes('exited 1')), lines.join('\n'));
      assert.ok(lines.some(l => l.includes(id) && l.includes('retrying')), lines.join('\n'));
      assert.ok(lines.every(l => !l.includes('one Piper process per job')), lines.join('\n'));
      // The replacement worker starts only after the retry, so the two never load the models at once.
      await waitForWorkers(sv, 2);
      const order = sv.calls().filter(c => c.worker || c.piper).map(c => (c.worker ? 'worker' : 'piper'));
      assert.deepEqual(order, ['worker', 'piper', 'worker']);

      const next = await post(sv.request, '/api/generate', VALID);
      assert.equal((await waitForJob(sv.request, next.body.id)).state, 'ready');
      assert.equal(jobs(sv).length, 2);
      assert.equal(piperSpawns(sv).length, 1);
    } finally {
      await sv.close();
    }
  });

  test('a job whose retry fails too errors without an MP3', async t => {
    t.mock.method(console, 'error', () => {});
    const sv = await startServer(WORKER);
    try {
      await waitForWorkers(sv, 1);
      // CRASH kills the worker; FAIL then fails the Piper process.
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'CRASH FAIL story'});
      const done = await waitForJob(sv.request, id);
      assert.equal(done.state, 'error');
      assert.equal(done.error, 'Could not create the audio. Please try again.');
      assert.equal(piperSpawns(sv).length, 1);
      assert.equal(existsSync(path.join(sv.audioDir, id + '.mp3')), false);
      assert.equal(existsSync(path.join(sv.audioDir, id + '.mp3.part')), false);
    } finally {
      await sv.close();
    }
  });

  test('cancel during the retry stops it, and only then is the worker replaced', async t => {
    t.mock.method(console, 'error', () => {});
    const sv = await startServer(WORKER);
    try {
      await waitForWorkers(sv, 1);
      // CRASH kills the worker; SLOW keeps the retry's Piper process running until it is stopped.
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'CRASH SLOW story'});
      for (let i = 0; i < 200 && !piperSpawns(sv).length; i++) await sleep(25);
      assert.equal(piperSpawns(sv).length, 1);
      // The crashed worker waits for the retry, which is still running.
      await sleep(100);
      assert.equal(workers(sv).length, 1);

      await post(sv.request, '/api/cancel', {id});
      const done = await waitForJob(sv.request, id);
      assert.equal(done.state, 'cancelled');
      assert.equal(existsSync(path.join(sv.audioDir, id + '.mp3')), false);
      assert.equal(existsSync(path.join(sv.audioDir, id + '.mp3.part')), false);
      await waitForWorkers(sv, 2);

      const next = await post(sv.request, '/api/generate', VALID);
      assert.equal((await waitForJob(sv.request, next.body.id)).state, 'ready');
      assert.equal(jobs(sv).length, 2);
      assert.equal(piperSpawns(sv).length, 1);
    } finally {
      await sv.close();
    }
  });

  test('a worker that dies after the job\'s time is up is not retried and the job times out', async t => {
    const logged = t.mock.method(console, 'error', () => {});
    const now = Date.now.bind(Date);
    let skew = 0;
    t.mock.method(Date, 'now', () => now() + skew);
    const sv = await startServer(WORKER);
    try {
      await waitForWorkers(sv, 1);
      // Paused, the worker only reads the job (and crashes) once the clock has passed the timeout.
      const [{pid}] = workers(sv);
      process.kill(pid, 'SIGSTOP');
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'CRASH story'});
      skew = 21 * 60 * 1000;
      process.kill(pid, 'SIGCONT');
      const done = await waitForJob(sv.request, id);
      assert.equal(done.state, 'error');
      assert.equal(done.error, 'Narration took too long and was stopped. Try a shorter passage.');
      assert.equal(piperSpawns(sv).length, 0);
      assert.equal(existsSync(path.join(sv.audioDir, id + '.mp3')), false);
      const lines = logLines(logged);
      assert.ok(lines.every(l => !l.includes('retrying')), lines.join('\n'));
    } finally {
      await sv.close();
    }
  });

  test('a worker that dies just after a job\'s audio is not retried and is replaced once', async t => {
    t.mock.method(console, 'error', () => {});
    const sv = await startServer(WORKER);
    try {
      await waitForWorkers(sv, 1);
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'QUIT story'});
      assert.equal((await waitForJob(sv.request, id)).state, 'ready');
      assert.equal((await sv.request({path: `/audio/${id}.mp3`})).raw, 'ID3');
      assert.equal(piperSpawns(sv).length, 0);
      await waitForWorkers(sv, 2);
      await sleep(100);
      assert.equal(workers(sv).length, 2);

      const next = await post(sv.request, '/api/generate', VALID);
      assert.equal((await waitForJob(sv.request, next.body.id)).state, 'ready');
      assert.equal(piperSpawns(sv).length, 0);
    } finally {
      await sv.close();
    }
  });

  test('crashes with clean jobs in between keep the worker in use', async t => {
    const logged = t.mock.method(console, 'error', () => {});
    const sv = await startServer({...WORKER, SV_PER_IP_PER_HOUR: '10'});
    try {
      for (let i = 1; i <= 3; i++) {
        await waitForWorkers(sv, i);
        const crash = await post(sv.request, '/api/generate', {...VALID, text: 'CRASH story'});
        assert.equal((await waitForJob(sv.request, crash.body.id)).state, 'ready');
        await waitForWorkers(sv, i + 1);
        const clean = await post(sv.request, '/api/generate', VALID);
        assert.equal((await waitForJob(sv.request, clean.body.id)).state, 'ready');
      }
      assert.equal(jobs(sv).length, 6);
      assert.equal(piperSpawns(sv).length, 3); // the three retries only
      const lines = logLines(logged);
      assert.ok(lines.every(l => !l.includes('one Piper process per job')), lines.join('\n'));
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
