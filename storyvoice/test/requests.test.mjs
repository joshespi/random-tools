// Request guards and validation: all of these fail before piper/ffmpeg would be spawned.
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync, utimesSync} from 'node:fs';
import path from 'node:path';
import {startServer, post, VALID, PUBLIC_HOST} from './helpers.mjs';

let sv;
before(async () => { sv = await startServer(); });
after(() => sv.close());

test('Host allowlist: unknown Host is rejected', async () => {
  const res = await sv.request({path: '/api/status', headers: {Host: 'evil.test'}});
  assert.equal(res.status, 403);
});

test('Host allowlist: compose service name is accepted', async () => {
  const res = await sv.request({path: '/api/status', headers: {Host: 'storyvoice:43188'}});
  assert.equal(res.status, 200);
});

test('CSRF: POST without Origin is rejected', async () => {
  const res = await post(sv.request, '/api/generate', VALID, {Origin: undefined});
  assert.equal(res.status, 403);
});

test('CSRF: foreign Origin is rejected', async () => {
  const res = await post(sv.request, '/api/generate', VALID, {Origin: 'http://evil.test'});
  assert.equal(res.status, 403);
});

test('CSRF: matching Origin passes the check', async () => {
  // Invalid JSON gets past the Origin and content-type checks and stops at parsing.
  const res = await post(sv.request, '/api/generate', 'not json');
  assert.equal(res.status, 400);
});

test('CSRF: only the last X-Forwarded-Host entry is trusted', async () => {
  const headers = {'X-Forwarded-Host': `evil.test, ${PUBLIC_HOST}`};
  const spoofed = await post(sv.request, '/api/generate', 'not json', {...headers, Origin: 'http://evil.test'});
  assert.equal(spoofed.status, 403);
  const real = await post(sv.request, '/api/generate', 'not json', {...headers, Origin: `http://${PUBLIC_HOST}`});
  assert.equal(real.status, 400);
});

test('POST without application/json is 415', async () => {
  const res = await post(sv.request, '/api/generate', VALID, {'Content-Type': 'text/plain'});
  assert.equal(res.status, 415);
});

test('chunked body over the raw limit is 413, not a reset', async () => {
  // Default SV_MAX_CHARS 20000 gives a 450000-char raw limit. No Content-Length: sent chunked.
  for (let i = 0; i < 5; i++) {
    const res = await post(sv.request, '/api/generate', {...VALID, text: 'a'.repeat(500000)});
    assert.equal(res.status, 413);
    assert.equal(res.headers.connection, 'close');
    assert.equal(res.body.error, 'This passage is too large.');
  }
});

test('Content-Length over the raw limit is 413, not a reset', async () => {
  const body = JSON.stringify({...VALID, text: 'a'.repeat(2000000)});
  for (let i = 0; i < 5; i++) {
    const res = await post(sv.request, '/api/generate', body, {'Content-Length': Buffer.byteLength(body)});
    assert.equal(res.status, 413);
    assert.equal(res.headers.connection, 'close');
    assert.equal(res.body.error, 'This passage is too large.');
  }
});

test('invalid JSON is 400', async () => {
  const res = await post(sv.request, '/api/generate', '{"text":');
  assert.equal(res.status, 400);
});

for (const raw of ['null', '1', '[]', '"x"', 'true']) {
  test(`JSON that isn't an object (${raw}) is 400 on every endpoint`, async () => {
    for (const endpoint of ['/api/generate', '/api/cancel']) {
      const res = await post(sv.request, endpoint, raw);
      assert.equal(res.status, 400, endpoint);
      assert.equal(res.body.error, 'Invalid request.', endpoint);
    }
  });
}

const invalid = {
  'empty text': {text: ''},
  'whitespace text': {text: '   \n\t'},
  'text over SV_MAX_CHARS': {text: 'a'.repeat(20001)},
  'unknown voice': {voice: 'en_US-evil-high'},
  'speed too low': {speed: .6},
  'speed too high': {speed: 1.6},
  'speed not a number': {speed: '1'},
  'pause negative': {pause: -.1},
  'pause too long': {pause: 2.1},
};
for (const [name, change] of Object.entries(invalid)) {
  test(`validation: ${name} is 400`, async () => {
    const res = await post(sv.request, '/api/generate', {...VALID, ...change});
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Maximum: 20,000 characters/);
  });
}

test('/api/status reports defaults', async () => {
  const res = await sv.request({path: '/api/status'});
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.voices.map(voice => voice.id), [
    'af_heart', 'af_bella', 'bf_emma', 'am_michael', 'bm_george', 'en_US-lessac-medium', 'en_GB-alan-low',
  ]);
  for (const voice of res.body.voices) {
    assert.deepEqual(Object.keys(voice), ['id', 'name', 'description']);
  }
  assert.equal(res.body.busy, false);
  assert.equal(res.body.maxChars, 20000);
  assert.equal(res.body.ttlHours, 24);
});

test('voice models must be installed before a voice can be selected', async () => {
  const other = await startServer({}, {kokoro: false});
  try {
    const res = await other.request({path: '/api/status'});
    assert.deepEqual(res.body.voices.map(voice => voice.id), ['en_US-lessac-medium', 'en_GB-alan-low']);
    const job = await post(other.request, '/api/generate', {...VALID, voice: 'af_heart'});
    assert.equal(job.status, 400);
  } finally {
    await other.close();
  }
});

test('/api/status honors env overrides', async () => {
  const other = await startServer({SV_MAX_CHARS: '500', SV_AUDIO_TTL_HOURS: '2'});
  try {
    const res = await other.request({path: '/api/status'});
    assert.equal(res.body.maxChars, 500);
    assert.equal(res.body.ttlHours, 2);
    const long = await post(other.request, '/api/generate', {...VALID, text: 'a'.repeat(501)});
    assert.equal(long.status, 400);
  } finally {
    await other.close();
  }
});

test('/api/jobs/<unknown> is 404', async () => {
  const res = await sv.request({path: '/api/jobs/00000000-0000-0000-0000-000000000000'});
  assert.equal(res.status, 404);
});

test('/audio/<bad name> is 404 without touching the filesystem', async () => {
  for (const p of ['/audio/nope.mp3', '/audio/../server.mjs', '/audio/..%2fserver.mjs',
    '/audio/%2e%2e/server.mjs', '/audio/00000000-0000-0000-0000-000000000000.wav']) {
    const res = await sv.request({path: p});
    assert.equal(res.status, 404, p);
    // The generic route, not the ENOENT handler: the path never reached stat().
    assert.deepEqual(res.body, {error: 'Not found'}, p);
  }
});

test('/audio/<missing uuid>.mp3 is 404', async () => {
  const res = await sv.request({path: '/audio/00000000-0000-0000-0000-000000000000.mp3'});
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'The requested file was not found.');
});

test('cancel for an unknown id returns ok', async () => {
  const res = await post(sv.request, '/api/cancel', {id: 'nope'});
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {ok: true});
});

test('/audio supports HEAD, byte ranges and 416, with a TTL-bound private cache', async () => {
  const id = '11111111-2222-3333-4444-555555555555';
  writeFileSync(path.join(sv.audioDir, id + '.mp3'), '0123456789');
  const get = range => sv.request({path: `/audio/${id}.mp3`, headers: {Range: range}});

  const full = await get(undefined);
  assert.equal(full.status, 200);
  assert.equal(full.raw, '0123456789');
  assert.equal(full.headers['accept-ranges'], 'bytes');
  assert.equal(full.headers['content-length'], '10');
  const maxAge = Number(/^private, max-age=(\d+)$/.exec(full.headers['cache-control'])?.[1]);
  // Default 24 h TTL from the file's mtime (just now).
  assert.ok(maxAge > 24 * 3600 - 60 && maxAge <= 24 * 3600, full.headers['cache-control']);

  const head = await sv.request({method: 'HEAD', path: `/audio/${id}.mp3`});
  assert.equal(head.status, 200);
  assert.equal(head.raw, '');
  assert.equal(head.headers['content-length'], '10');
  assert.equal(head.headers['accept-ranges'], 'bytes');

  const cases = {
    'bytes=2-5': ['2345', 'bytes 2-5/10'],
    'bytes=7-': ['789', 'bytes 7-9/10'],
    'bytes=-3': ['789', 'bytes 7-9/10'],
    'bytes=-30': ['0123456789', 'bytes 0-9/10'],
    'bytes=8-100': ['89', 'bytes 8-9/10'],
  };
  for (const [range, [raw, contentRange]] of Object.entries(cases)) {
    const res = await get(range);
    assert.equal(res.status, 206, range);
    assert.equal(res.raw, raw, range);
    assert.equal(res.headers['content-range'], contentRange, range);
    assert.equal(res.headers['content-length'], String(raw.length), range);
  }

  const headRange = await sv.request({method: 'HEAD', path: `/audio/${id}.mp3`, headers: {Range: 'bytes=0-3'}});
  assert.equal(headRange.status, 206);
  assert.equal(headRange.raw, '');
  assert.equal(headRange.headers['content-length'], '4');

  for (const range of ['bytes=10-', 'bytes=50-60', 'bytes=-0']) {
    const res = await get(range);
    assert.equal(res.status, 416, range);
    assert.equal(res.headers['content-range'], 'bytes */10', range);
  }

  // Multiple or malformed ranges are ignored: the whole file.
  for (const range of ['bytes=0-1,4-5', 'bytes=5-2', 'items=0-1']) {
    const res = await get(range);
    assert.equal(res.status, 200, range);
    assert.equal(res.raw, '0123456789', range);
  }
});

test('/audio max-age counts down to the TTL', async () => {
  const other = await startServer({SV_AUDIO_TTL_HOURS: '1'});
  try {
    const id = '11111111-2222-3333-4444-666666666666';
    const file = path.join(other.audioDir, id + '.mp3');
    writeFileSync(file, 'ID3');
    const halfHourAgo = new Date(Date.now() - 30 * 60 * 1000);
    utimesSync(file, halfHourAgo, halfHourAgo);
    const res = await other.request({path: `/audio/${id}.mp3`});
    const maxAge = Number(/max-age=(\d+)/.exec(res.headers['cache-control'])[1]);
    assert.ok(maxAge > 1700 && maxAge <= 1800, res.headers['cache-control']);
  } finally {
    await other.close();
  }
});
