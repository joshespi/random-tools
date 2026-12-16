// Job lifecycle, rate limits and cleanup, using fake piper/ffmpeg scripts.
import {test, describe} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, utimesSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {startServer, post, waitForJob, sleep, VALID, canSpawnFakes} from './helpers.mjs';

const HOUR = 60 * 60 * 1000;
const skip = !canSpawnFakes && 'fake piper/ffmpeg scripts need a shebang (Linux/macOS)';

// Waits until the fake ffmpeg has started the job's MP3, so the fake piper has written audio (and
// set up its signal handling first).
async function waitForPartial(audioDir, id) {
  const mp3 = path.join(audioDir, id + '.mp3.part');
  for (let i = 0; i < 200 && !existsSync(mp3); i++) await sleep(25);
  assert.equal(existsSync(mp3), true);
  return mp3;
}

describe('busy and cancel', {skip}, () => {
  test('second generate while one is active is 409; cancel stops only the active job', async () => {
    const sv = await startServer();
    try {
      const started = await post(sv.request, '/api/generate', {...VALID, text: 'SLOW story'});
      assert.equal(started.status, 202);
      const {id} = started.body;

      assert.equal((await sv.request({path: '/api/status'})).body.busy, true);
      const second = await post(sv.request, '/api/generate', VALID);
      assert.equal(second.status, 409);

      const unknown = await post(sv.request, '/api/cancel', {id: 'not-a-job'});
      assert.deepEqual(unknown.body, {ok: true});
      const still = await sv.request({path: `/api/jobs/${id}`});
      assert.equal(still.body.state, 'running');
      assert.equal(still.body.phase, 'Speaking your story');

      const cancel = await post(sv.request, '/api/cancel', {id});
      assert.deepEqual(cancel.body, {ok: true});
      const done = await waitForJob(sv.request, id);
      assert.equal(done.state, 'cancelled');
      assert.equal((await sv.request({path: '/api/status'})).body.busy, false);
      assert.equal(existsSync(path.join(sv.audioDir, id + '.mp3')), false);
      assert.equal(existsSync(path.join(sv.audioDir, id + '.wav')), false);
    } finally {
      await sv.close();
    }
  });

  test('a finished job is ready with its audio file name and its MP3 is served', async () => {
    const sv = await startServer();
    try {
      const {body: {id}} = await post(sv.request, '/api/generate', VALID);
      const done = await waitForJob(sv.request, id);
      assert.equal(done.state, 'ready');
      assert.equal(done.audio, `${id}.mp3`);
      const audio = await sv.request({path: `/audio/${id}.mp3`});
      assert.equal(audio.status, 200);
      assert.equal(audio.raw, 'ID3');
    } finally {
      await sv.close();
    }
  });

  test('a title in the request is ignored and not echoed back', async () => {
    const sv = await startServer();
    try {
      const started = await post(sv.request, '/api/generate', {...VALID, title: 5});
      assert.equal(started.status, 202);
      const done = await waitForJob(sv.request, started.body.id);
      assert.equal(done.state, 'ready');
      assert.deepEqual(Object.keys(done).sort(), ['audio', 'id', 'phase', 'state']);
    } finally {
      await sv.close();
    }
  });
});

describe('stuck and failing engines', {skip}, () => {
  test('cancel SIGKILLs an engine that ignores SIGTERM, so the server is free again', async () => {
    const sv = await startServer();
    try {
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'STUBBORN story'});
      await waitForPartial(sv.audioDir, id);
      const startedAt = Date.now();
      await post(sv.request, '/api/cancel', {id});
      const done = await waitForJob(sv.request, id, 15000);
      assert.equal(done.state, 'cancelled');
      // It survived SIGTERM and only stopped at the 5 s SIGKILL follow-up.
      assert.ok(Date.now() - startedAt >= 4500, `stopped after ${Date.now() - startedAt} ms`);
      assert.equal((await sv.request({path: '/api/status'})).body.busy, false);
      const next = await post(sv.request, '/api/generate', VALID);
      assert.equal(next.status, 202);
      assert.equal((await waitForJob(sv.request, next.body.id)).state, 'ready');
      assert.equal(existsSync(path.join(sv.audioDir, id + '.mp3')), false);
    } finally {
      await sv.close();
    }
  });

  test('engine stderr is discarded and the browser gets a generic error', async t => {
    const logged = t.mock.method(console, 'error', () => {});
    const sv = await startServer();
    try {
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'FAIL story'});
      const done = await waitForJob(sv.request, id);
      assert.equal(done.state, 'error');
      assert.equal(done.error, 'Could not create the audio. Please try again.');
      const lines = logged.mock.calls.map(c => c.arguments.join(' '));
      assert.ok(lines.some(l => l.includes(id) && l.includes('exited 1')), lines.join('\n'));
      assert.ok(lines.every(l => !l.includes('secret engine detail')));
      assert.equal(existsSync(path.join(sv.audioDir, id + '.wav')), false);
      // ffmpeg saw the end of piper's output and finished, but the half-spoken MP3 is not kept.
      assert.equal(existsSync(path.join(sv.audioDir, id + '.mp3')), false);
    } finally {
      await sv.close();
    }
  });

  test('ffmpeg failing mid-stream stops piper, errors the job and removes the partial MP3', async t => {
    const logged = t.mock.method(console, 'error', () => {});
    const sv = await startServer();
    try {
      // SLOW keeps piper writing after ffmpeg has died, so the broken pipe must be handled.
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'BROKEN SLOW story'});
      const done = await waitForJob(sv.request, id);
      assert.equal(done.state, 'error');
      assert.equal(done.error, 'Could not create the audio. Please try again.');
      assert.equal(existsSync(path.join(sv.audioDir, id + '.mp3')), false);
      const lines = logged.mock.calls.map(c => c.arguments.join(' '));
      assert.ok(lines.some(l => l.includes(id) && l.includes('exited 1')), lines.join('\n'));
      assert.ok(lines.every(l => !l.includes('secret encoder detail')));
      assert.equal((await sv.request({path: '/api/status'})).body.busy, false);
    } finally {
      await sv.close();
    }
  });

  test('an engine that cannot start errors the job and frees the server', async t => {
    const logged = t.mock.method(console, 'error', () => {});
    const sv = await startServer({FFMPEG_BIN: '/nonexistent/ffmpeg'});
    try {
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'SLOW story'});
      const done = await waitForJob(sv.request, id);
      assert.equal(done.state, 'error');
      assert.equal(done.error, 'Could not create the audio. Please try again.');
      const lines = logged.mock.calls.map(c => c.arguments.join(' '));
      assert.ok(lines.some(l => l.includes(id) && l.includes('ENOENT')), lines.join('\n'));
      assert.equal((await sv.request({path: '/api/status'})).body.busy, false);
    } finally {
      await sv.close();
    }
  });
});

describe('engine arguments', {skip}, () => {
  test('piper streams raw audio into ffmpeg at the voice\'s sample rate, encoded at 48 kb/s', async () => {
    const sv = await startServer();
    try {
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, voice: 'en_GB-alan-low', speed: 1.25, pause: .3});
      assert.equal((await waitForJob(sv.request, id)).state, 'ready');
      const calls = sv.calls();
      const piper = calls.find(c => c.piper).piper;
      const ffmpeg = calls.find(c => c.ffmpeg).ffmpeg;
      assert.ok(piper.includes('--output-raw'));
      assert.ok(!piper.includes('--output_file'));
      assert.equal(piper[piper.indexOf('--length_scale') + 1], '0.8');
      assert.equal(piper[piper.indexOf('--sentence_silence') + 1], '0.3');
      assert.ok(piper[piper.indexOf('--model') + 1].endsWith('en_GB-alan-low.onnx'));
      const at = flag => ffmpeg[ffmpeg.indexOf(flag) + 1];
      assert.equal(at('-f'), 's16le');
      assert.equal(at('-ar'), '16000');
      assert.equal(at('-ac'), '1');
      assert.equal(at('-i'), '-');
      assert.equal(at('-b:a'), '48k');
      assert.ok(!ffmpeg.includes('-q:a'));
      assert.equal(ffmpeg.at(-1), path.join(sv.audioDir, id + '.mp3.part'));
    } finally {
      await sv.close();
    }
  });

  test('the American voice uses 22050 Hz', async () => {
    const sv = await startServer();
    try {
      const {body: {id}} = await post(sv.request, '/api/generate', VALID);
      await waitForJob(sv.request, id);
      const ffmpeg = sv.calls().find(c => c.ffmpeg).ffmpeg;
      assert.equal(ffmpeg[ffmpeg.indexOf('-ar') + 1], '22050');
    } finally {
      await sv.close();
    }
  });

  test('Kokoro streams 24 kHz PCM using the selected voice and language', async () => {
    const sv = await startServer();
    try {
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, voice: 'bf_emma', speed: 1.25, pause: .3});
      assert.equal((await waitForJob(sv.request, id)).state, 'ready');
      const calls = sv.calls();
      const kokoro = calls.find(c => c.piper).piper;
      assert.ok(kokoro[0].endsWith('kokoro_tts.py'));
      assert.deepEqual(kokoro.slice(5), [
        '--voice', 'bf_emma', '--lang', 'en-gb', '--speed', '1.25', '--pause', '0.3', '--output', '-',
      ]);
      const ffmpeg = calls.find(c => c.ffmpeg).ffmpeg;
      assert.deepEqual(ffmpeg.slice(4, 14), ['-f', 's16le', '-ar', '24000', '-ac', '1', '-i', '-', '-codec:a', 'libmp3lame']);
    } finally {
      await sv.close();
    }
  });
});

describe('job eviction', {skip}, () => {
  const fake = state => ({id: 'x', state, phase: 't', cancelled: false, child: null});

  test('the cap covers globalPerHour * ttlHours jobs and evicts only the oldest finished job', async () => {
    // Cap = max(100, 200 * 1) = 200.
    const sv = await startServer({SV_GLOBAL_PER_HOUR: '200', SV_AUDIO_TTL_HOURS: '1'});
    try {
      const {jobs} = sv.server;
      jobs.set('unfinished', fake('running')); // oldest, but not finished: kept
      for (let i = 0; i < 199; i++) jobs.set(`old-${i}`, fake(i % 3 ? 'ready' : 'error'));
      assert.equal(jobs.size, 200);

      const {body: {id}} = await post(sv.request, '/api/generate', VALID);
      assert.equal(jobs.size, 200);
      assert.equal(jobs.has('unfinished'), true);
      assert.equal(jobs.has('old-0'), false);
      assert.equal(jobs.has('old-1'), true);
      assert.equal(jobs.has(id), true);
      assert.equal((await waitForJob(sv.request, id)).state, 'ready');
    } finally {
      await sv.close();
    }
  });

  test('with defaults (30/h, 24 h) far more than 100 jobs are kept', async () => {
    const sv = await startServer();
    try {
      const {jobs} = sv.server;
      for (let i = 0; i < 300; i++) jobs.set(`old-${i}`, fake('ready'));
      const {body: {id}} = await post(sv.request, '/api/generate', VALID);
      assert.equal(jobs.size, 301);
      assert.equal(jobs.has('old-0'), true);
      await waitForJob(sv.request, id);
    } finally {
      await sv.close();
    }
  });
});

describe('rate limits', {skip}, () => {
  test('per-IP and global hourly limits use the last X-Forwarded-For entry', async () => {
    const sv = await startServer({SV_PER_IP_PER_HOUR: '2', SV_GLOBAL_PER_HOUR: '3'});
    const from = async xff => {
      const res = await post(sv.request, '/api/generate', VALID, {'X-Forwarded-For': xff});
      if (res.status === 202) await waitForJob(sv.request, res.body.id);
      return res;
    };
    try {
      assert.equal((await from('10.0.0.1')).status, 202);
      assert.equal((await from('10.0.0.1')).status, 202);

      const third = await from('10.0.0.1');
      assert.equal(third.status, 429);
      assert.match(third.body.error, /limit of 2 narrations per hour\. Try again in about \d+ minutes?\./);

      // A spoofed first entry doesn't change who is counted (Apache appends the real client last).
      const spoofed = await from('10.0.0.9, 10.0.0.1');
      assert.equal(spoofed.status, 429);
      assert.match(spoofed.body.error, /limit of 2 narrations/);

      assert.equal((await from('10.0.0.2')).status, 202);

      const global = await from('10.0.0.3');
      assert.equal(global.status, 429);
      assert.match(global.body.error, /very busy right now\. Try again in about \d+ minutes?\./);
    } finally {
      await sv.close();
    }
  });

  // Starts a SLOW job, cancels it after waitMs, then returns the status of the next start (limit 1/hour).
  async function nextStartAfterCancel(env, waitMs) {
    const sv = await startServer({SV_PER_IP_PER_HOUR: '1', ...env});
    try {
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'SLOW story'});
      await waitForPartial(sv.audioDir, id);
      await sleep(waitMs);
      await post(sv.request, '/api/cancel', {id});
      assert.equal((await waitForJob(sv.request, id)).state, 'cancelled');
      return (await post(sv.request, '/api/generate', VALID)).status;
    } finally {
      await sv.close();
    }
  }

  test('a cancel inside the refund window gives its start back', async () => {
    assert.equal(await nextStartAfterCancel({}, 0), 202);
  });

  test('a cancel after the refund window still counts against the limit', async () => {
    // The sleep is a floor, so the cancel always lands at least 150 ms after a 50 ms window.
    assert.equal(await nextStartAfterCancel({SV_CANCEL_REFUND_SECONDS: '0.05'}, 150), 429);
  });

  test('SV_CANCEL_REFUND_SECONDS=0 refunds nothing, even an immediate cancel', async () => {
    assert.equal(await nextStartAfterCancel({SV_CANCEL_REFUND_SECONDS: '0'}, 0), 429);
  });
});

describe('cleanup', {skip}, () => {
  test('expired MP3s and their jobs are removed, fresh ones stay, idle IPs are dropped', async () => {
    const sv = await startServer({SV_AUDIO_TTL_HOURS: '1'});
    try {
      const make = async () => {
        const {body: {id}} = await post(sv.request, '/api/generate', VALID, {'X-Forwarded-For': '10.0.0.5'});
        assert.equal((await waitForJob(sv.request, id)).state, 'ready');
        return id;
      };
      const oldId = await make();
      const freshId = await make();
      const oldMp3 = path.join(sv.audioDir, oldId + '.mp3');
      const freshMp3 = path.join(sv.audioDir, freshId + '.mp3');
      const twoHoursAgo = new Date(Date.now() - 2 * HOUR);
      utimesSync(oldMp3, twoHoursAgo, twoHoursAgo);

      await sv.server.cleanup();
      assert.equal(existsSync(oldMp3), false);
      assert.equal((await sv.request({path: `/api/jobs/${oldId}`})).status, 404);
      assert.equal(existsSync(freshMp3), true);
      assert.equal((await sv.request({path: `/api/jobs/${freshId}`})).status, 200);
      assert.equal(sv.server.ipStarts.has('10.0.0.5'), true);

      // Half an hour on: the IP's starts are still inside the hour, the fresh MP3 is under the TTL.
      await sv.server.cleanup(Date.now() + HOUR / 2);
      assert.equal(sv.server.ipStarts.has('10.0.0.5'), true);
      assert.equal(existsSync(freshMp3), true);

      // Past the hour: the idle IP is dropped.
      await sv.server.cleanup(Date.now() + HOUR + 60 * 1000);
      assert.equal(sv.server.ipStarts.size, 0);
    } finally {
      await sv.close();
    }
  });

  test('stray WAVs from older versions are deleted; the active job keeps its partial file', async () => {
    const sv = await startServer();
    try {
      const stray = path.join(sv.audioDir, '99999999-9999-9999-9999-999999999999.wav');
      writeFileSync(stray, 'RIFF');
      const {body: {id}} = await post(sv.request, '/api/generate', {...VALID, text: 'SLOW story'});
      const activeMp3 = await waitForPartial(sv.audioDir, id);

      await sv.server.cleanup();
      assert.equal(existsSync(stray), false);
      assert.equal(existsSync(activeMp3), true);

      await post(sv.request, '/api/cancel', {id});
      await waitForJob(sv.request, id);
    } finally {
      await sv.close();
    }
  });

  test('a fresh server deletes WAVs left from before a restart on its first cleanup', async () => {
    const sv = await startServer();
    try {
      const left = path.join(sv.audioDir, '88888888-8888-8888-8888-888888888888.wav');
      const mp3 = path.join(sv.audioDir, '88888888-8888-8888-8888-888888888888.mp3');
      writeFileSync(left, 'RIFF');
      writeFileSync(mp3, 'ID3');
      await sv.server.cleanup();
      assert.equal(existsSync(left), false);
      assert.equal(existsSync(mp3), true); // fresh MP3s are untouched
    } finally {
      await sv.close();
    }
  });
});
