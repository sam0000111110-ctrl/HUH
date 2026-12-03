# Backend hardening audit

A read of the whole backend (`backend/src`, ~12.4k lines) for security, secrets hygiene
and performance, plus the changes that came out of it. Everything below was verified in
the code, not assumed.

## What was already in place (no change needed)

| Area | Where | Note |
| --- | --- | --- |
| Security headers | `src/hardening.js` `SECURITY_HEADERS` | nosniff, DENY framing, no-referrer, same-origin CORP, HSTS, `default-src 'none'` CSP. Applied to every response in `src/server.js`. |
| IP rate limiting | `RateLimiter` + `createRateLimiter` | Fixed window, keyed by client IP, applied globally before routing. |
| Money-endpoint limiting | `createMoneyRateLimiter` | Per `uid:path` on wallet routes, so one user cannot drain their own balance path. |
| Request body cap | `readJsonBody(req, maxBytes = 65_536)` | Rejects with 413 and destroys the socket past the cap. |
| SQL injection | `src/ledgerStore.js`, `src/callStore.js` | Every statement is parameterized (`$1`, `$2`, ...). Dynamic `WHERE` fragments are assembled from static column strings only (`listHostApplications`); no user value reaches the SQL text. |
| Secret comparison | `src/hardening.js`, `src/livekitJwt.js`, `src/authMiddleware.js` | `crypto.timingSafeEqual` for the RTDN secret, webhook secrets, admin keys and token hashes. |
| Production env validation | `validateProductionEnv` | Refuses to boot production without the required secrets. |
| Secrets in git | CI `secret-scan` (gitleaks 8.24, full history) | Green. Test fixtures are allowlisted in `.gitleaks.toml`; no real key is committed. |
| Webhook auth | `/api/webhooks/livekit`, RTDN | LiveKit JWT verified against the API secret; RTDN requires its shared secret and returns 503 when unconfigured rather than accepting anything. |
| Observability | `src/observability.js` | Request id on every response, structured request log, `/metrics` non-public unless authorized. |

## What this change adds

1. **Response compression** (`compressPayload` in `src/hardening.js`, used by `sendJson`).
   gzip when the client sends `Accept-Encoding: gzip` and the body is at least 1 KiB.
   Bodies that do not shrink are sent as-is, so a small or already-compressed payload never
   gets bigger. `Vary: Accept-Encoding` is always advertised. The largest payloads are the
   app-copy bundle, badge lists and admin queues, all of which are now a fraction of their
   size on the wire.
2. **Conditional GET** (`weakEtag`, `etagMatches`). Every `200` JSON read carries a weak
   ETag; a matching `If-None-Match` returns `304` with no body. Cache-Control stays
   `no-store` by default, so this only saves bandwidth where a route opts in.
3. **Revalidating cache policy on the three public read routes** (`/api/config/flags`,
   `/api/config/call-reliability`, the app-copy bundle). They were `no-store`; they are now
   `private, max-age=0, must-revalidate`, which keeps the same freshness guarantee (a client
   must revalidate) while letting an unchanged body come back as a 304. Nothing that carries
   user or money data changed its caching.
4. **HTTP server timeouts** (`resolveHttpTimeouts`, `applyHttpTimeouts`). `requestTimeout`,
   `headersTimeout`, `keepAliveTimeout` and `maxHeadersCount` are set explicitly from
   `HTTP_REQUEST_TIMEOUT_MS`, `HTTP_HEADERS_TIMEOUT_MS`, `HTTP_KEEPALIVE_TIMEOUT_MS` and
   `HTTP_MAX_HEADERS`, each clamped to a safe range, with `headersTimeout` forced above
   `keepAliveTimeout`. Defaults: 30 s request, 20 s headers, 5 s keep-alive, 100 headers.
   This is the slow-loris and header-flood guard; Node's own defaults were in place before
   but unstated and untunable.
5. **Three missing indexes** (migration `007_hot_path_indexes.sql`, mirrored in
   `sql/schema.sql`). Each backs a query that exists today:
   - `payout_requests (uid, created_at DESC)` for the per-user payout history.
   - `users (host_status, updated_at DESC, uid DESC)` for the admin host-application queue,
     whose keyset pagination otherwise sorts the table.
   - `ledger_entries (uid, entry_type, created_at DESC)` for the gift-recipient lookup, which
     previously filtered `entry_type` row by row across the user's whole ledger.

Tests: `backend/test/httpHardening.test.js` (8 tests) covers gzip negotiation including
`q=0`, the size threshold, the no-grow fallback, ETag stability, weak comparison, timeout
clamping under hostile environment values, and a real HTTP round trip proving a gzip client
gets a decompressible body while an identity client gets plain JSON and a repeat request
with `If-None-Match` gets 304.

## Limits and what is not done here

- **The rate limiter is per process.** There is no Redis client in this build, so one
  instance is the only supported topology; a second instance would double the effective
  limit. Documented in `/health` as `multiInstanceSupported: false`. Fixing it needs a shared
  store, which is a provider decision.
- **TLS termination, WAF and edge rate limits are hosting concerns**, not app concerns. The
  app already sends HSTS and assumes a proxy for `X-Forwarded-For` only when
  `TRUST_PROXY=true`.
- **No compression of non-JSON responses.** The metrics endpoint is text and small; PDFs and
  images are not served by this backend.
- **No response caching for user data.** Anything authenticated stays `no-store`.
