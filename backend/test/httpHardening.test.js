import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import {
  acceptsGzip,
  applyHttpTimeouts,
  compressPayload,
  etagMatches,
  resolveHttpTimeouts,
  weakEtag
} from '../src/hardening.js';

test('acceptsGzip honours q-values and wildcards', () => {
  assert.equal(acceptsGzip('gzip'), true);
  assert.equal(acceptsGzip('deflate, gzip;q=0.8'), true);
  assert.equal(acceptsGzip('*'), true);
  assert.equal(acceptsGzip('gzip;q=0'), false);
  assert.equal(acceptsGzip('deflate, br'), false);
  assert.equal(acceptsGzip(''), false);
  assert.equal(acceptsGzip(undefined), false);
});

test('compressPayload skips small bodies, refuses without gzip, and shrinks large JSON', () => {
  const small = JSON.stringify({ ok: true });
  assert.equal(compressPayload(small, { acceptEncoding: 'gzip' }).encoding, null);

  const large = JSON.stringify({ items: Array.from({ length: 400 }, (_, i) => ({ i, label: `عنصر رقم ${i}` })) });
  assert.equal(compressPayload(large, { acceptEncoding: '' }).encoding, null);

  const compressed = compressPayload(large, { acceptEncoding: 'gzip' });
  assert.equal(compressed.encoding, 'gzip');
  assert.ok(compressed.body.length < Buffer.byteLength(large));
  assert.equal(zlib.gunzipSync(compressed.body).toString('utf8'), large);
});

test('weakEtag is stable per body and differs across bodies', () => {
  const a = weakEtag('{"a":1}');
  assert.equal(a, weakEtag(Buffer.from('{"a":1}', 'utf8')));
  assert.notEqual(a, weakEtag('{"a":2}'));
  assert.ok(a.startsWith('W/"'));
  // SHA-256 in base64url, unpadded: 43 characters. Pinned because the digest is what a scan reads
  // as the algorithm, and a quiet return to a 28-character SHA-1 digest is exactly the change this
  // test exists to catch.
  const digest = a.slice(a.indexOf('-') + 1, -1);
  assert.equal(digest.length, 43, 'the ETag digest is SHA-256, not a shorter one');
});

test('etagMatches does a weak comparison across a list', () => {
  const etag = weakEtag('{"a":1}');
  assert.equal(etagMatches(etag, etag), true);
  assert.equal(etagMatches(`"other", ${etag}`, etag), true);
  assert.equal(etagMatches('*', etag), true);
  assert.equal(etagMatches('W/"nope"', etag), false);
  assert.equal(etagMatches(undefined, etag), false);
});

test('resolveHttpTimeouts clamps hostile environment values', () => {
  const defaults = resolveHttpTimeouts({});
  assert.equal(defaults.requestTimeoutMs, 30_000);
  assert.equal(defaults.headersTimeoutMs, 20_000);
  assert.equal(defaults.keepAliveTimeoutMs, 5_000);
  assert.equal(defaults.maxHeadersCount, 100);

  const hostile = resolveHttpTimeouts({
    HTTP_REQUEST_TIMEOUT_MS: '99999999',
    HTTP_HEADERS_TIMEOUT_MS: '1',
    HTTP_KEEPALIVE_TIMEOUT_MS: '99999999',
    HTTP_MAX_HEADERS: '0'
  });
  assert.equal(hostile.requestTimeoutMs, 300_000);
  assert.equal(hostile.keepAliveTimeoutMs, 60_000);
  assert.equal(hostile.maxHeadersCount, 20);
  // headersTimeout has to stay above keepAliveTimeout.
  assert.ok(hostile.headersTimeoutMs > hostile.keepAliveTimeoutMs);

  const garbage = resolveHttpTimeouts({ HTTP_REQUEST_TIMEOUT_MS: 'abc' });
  assert.equal(garbage.requestTimeoutMs, 30_000);
});

test('applyHttpTimeouts writes the values onto a server', () => {
  const server = http.createServer(() => {});
  const applied = applyHttpTimeouts(server, { HTTP_REQUEST_TIMEOUT_MS: '45000' });
  assert.equal(server.requestTimeout, 45_000);
  assert.equal(server.headersTimeout, applied.headersTimeoutMs);
  assert.equal(server.keepAliveTimeout, applied.keepAliveTimeoutMs);
  assert.equal(server.maxHeadersCount, applied.maxHeadersCount);
});

// A miniature server that uses the same sendJson contract as src/server.js, so the
// wire behaviour (gzip, ETag, 304, no-store) is exercised end to end.
function startTestServer() {
  const server = http.createServer((req, res) => {
    res.request = req;
    const body = JSON.stringify({ items: Array.from({ length: 500 }, (_, i) => ({ i, label: `row ${i}` })) });
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': res.getHeader('Cache-Control') || 'no-store',
      Vary: 'Accept-Encoding'
    };
    const etag = weakEtag(body);
    if (req.method === 'GET') {
      headers.ETag = etag;
      if (etagMatches(req.headers['if-none-match'], etag)) {
        res.writeHead(304, headers);
        return res.end();
      }
    }
    const { body: out, encoding } = compressPayload(body, { acceptEncoding: req.headers['accept-encoding'] });
    if (encoding) headers['Content-Encoding'] = encoding;
    headers['Content-Length'] = out.length;
    res.writeHead(200, headers);
    res.end(out);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('a gzip client gets a compressed body a plain client gets plain JSON', async () => {
  const server = await startTestServer();
  const { port } = server.address();
  const plain = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/x', headers: { 'accept-encoding': 'identity' } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ res, text: Buffer.concat(chunks).toString('utf8') }));
    }).on('error', reject);
  });
  const zipped = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/x', headers: { 'accept-encoding': 'gzip' } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ res, buf: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
  server.close();

  assert.equal(plain.res.statusCode, 200);
  assert.equal(plain.res.headers['content-encoding'], undefined);
  assert.equal(zipped.res.headers['content-encoding'], 'gzip');
  assert.ok(zipped.buf.length < Buffer.byteLength(plain.text));
  assert.equal(zlib.gunzipSync(zipped.buf).toString('utf8'), plain.text);
  assert.equal(zipped.res.headers.vary, 'Accept-Encoding');
});

test('an If-None-Match hit returns 304 with no body', async () => {
  const server = await startTestServer();
  const { port } = server.address();
  const first = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/x', headers: { 'accept-encoding': 'gzip' } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res));
    }).on('error', reject);
  });
  const etag = first.headers.etag;
  assert.ok(etag && etag.startsWith('W/"'));

  const second = await new Promise((resolve, reject) => {
    http.get(
      { host: '127.0.0.1', port, path: '/x', headers: { 'if-none-match': etag } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ res, buf: Buffer.concat(chunks) }));
      }
    ).on('error', reject);
  });
  server.close();

  assert.equal(second.res.statusCode, 304);
  assert.equal(second.buf.length, 0);
  assert.equal(second.res.headers.etag, etag);
});
