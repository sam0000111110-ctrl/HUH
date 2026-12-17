# Tracing a slow request, and the counters that say money is failing

Two gaps, both found by the 50-concurrent load run: a 500 on the leaderboard could not be attributed to
the query that caused it, and nothing counted a money operation that failed rather than being refused.

Both are behind flags, off by default. Off, no request context is entered, no new log field is written
and no metric that did not exist before appears.

| Variable | Default | What it does |
| --- | --- | --- |
| `OBSERVABILITY_EXTRAS_ENABLED` | off | Puts a request id on every log line written while a request is in flight, and counts a money route that answered 5xx. |
| `PG_INSTRUMENTATION_ENABLED` | off | Measures the pool: statement duration, statements over `PG_SLOW_QUERY_MS`, failures by sqlstate, connection waits, pool depth. |
| `PG_SLOW_QUERY_MS` | 1000 | With `PG_INSTRUMENTATION_ENABLED`, the threshold at which a statement is logged as slow. |

## The request id

`backend/src/requestContext.js` holds an `AsyncLocalStorage`. With the flag on, the HTTP handler puts the
request id on the context on its first line, so every log line written while that request is in flight
carries `requestId`, in this process, through any await, in any module. A caller may supply one
(`x-request-id`, 8-64 characters of `[A-Za-z0-9._-]`); anything else is replaced with a fresh uuid rather
than trusted.

The handler is one long function and `backend/src/server.js` is cited by line number in 224 addresses in
`docs/`, so the id is put on the context with `enterWith` instead of wrapping the handler in
`storage.run`. That keeps the file line-neutral, which is what the citation checker requires.

## What it answers

Run 3 of the load harness (50 concurrent, 10 s, `backend/load/run.sh`, real PostgreSQL) with both flags
on, 79 requests answered 5xx:

- 79 of 79 `pg_query_failed` lines carry a `requestId`.
- 79 of 79 HTTP 5xx join to exactly one failed query each.
- 76 of the 79 are sqlstate `57014` (statement timeout) on the leaderboard's aggregate; 3 are `55P03`
  (lock timeout).
- 0 are connection-acquire failures.

The same run with `OBSERVABILITY_EXTRAS_ENABLED` off: 76 of 76 `pg_query_failed` lines carry no
`requestId`, and none of the 5xx can be joined to a query.

A single trace, both flags on, all three lines sharing one id:

```
pg_query_failed        WITH totals AS ( SELECT w.uid ...   57014  5102ms
unhandled_request_error /api/ranks/leaderboard
http_request            /api/ranks/leaderboard            500    5282.5ms
```

## The money counter

`money_operation_failed_total{route}` counts a POST to a money route (`MONEY_ROUTES` in
`backend/src/server.js`) that answered 5xx. A refusal is 4xx and is already counted
(`money_app_check_rejected_total`, `money_rate_limited_total`); this is the other half, the one that says
an operation was attempted and broke.

The ledger-drift counter the launch needs already exists: `ledger_reconciliation_drift_total`, with
`ledger_reconciliation_incomplete_total` and `ledger_reconciliation_failed_total` beside it. It was not
duplicated.
