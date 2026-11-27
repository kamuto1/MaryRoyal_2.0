# Performance Audit

## Existing measurements

Historical Lighthouse output is stored in `performance/lighthouse.json`, dated 2026-11-22. It records mobile Slow 4G runs with page sizes around 22–64 KB and LCP/TTI values around 0.75–1.05 seconds across the sampled routes. This is historical evidence for the previous UI and is not a before/after benchmark of this pass.

Route timing JSON reports are under `performance/`. The prior repository notes describe local timings; they do not provide a representative concurrent load or API p95 benchmark.

## Current findings

- PostgreSQL uses a bounded pool (`max: 20`) and application helpers release clients in `finally` blocks.
- Learner and finance lists use pagination. Query-by-query N+1 analysis and production `EXPLAIN ANALYZE` were not run because the current local fixtures are missing and no production DB was accessed.
- CSS and JavaScript are compact static assets. Cache headers are configured, with an asset version generated at startup.
- No new cache layer or infrastructure was introduced. There is no measured basis for adding Redis or a queue.

## Verification still needed

Run Lighthouse and API p95 measurements on a representative staging dataset after deployment of the new login and navigation assets. Compare identical hardware, viewport, throttling, route, and user role; record raw reports before claiming a change.
