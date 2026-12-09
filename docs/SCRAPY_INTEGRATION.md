# Scrapy worker integration

## Roles

Scrapy is the primary crawling engine. Scrawler remains the application
platform, SQLite database owner, API, worker orchestrator, frontend, artifact
store, analysis engine, reconstruction environment, Studio, and export service.

Node.js is the only process that writes Scrawler database records or artifacts.
The Python worker communicates through a versioned JSON Lines protocol.

For local development, set `SCRAPY_MIAW_REPOSITORY` to the Scrapy checkout and
`SCRAPY_MIAW_PYTHON` to the Python executable with Scrapy Miaw installed.

The private-network test option is test-only. Public API requests do not
expose it. Integration fixtures use loopback targets with
`allowPrivateTestTargets` set inside the test process only.

## Full-crawl default

The UI uses one action and does not expose crawl tuning controls. New crawls
default to a deep crawl, 100 pages, depth 5, subdomain access, and Playwright
enrichment for eligible pages. The target hostname remains the allowed domain
scope.

These limits prevent unbounded crawling and resource use. They do not mean
the website is guaranteed to be a complete offline mirror. Authentication,
bot protection, private APIs, temporary resources, and unsupported formats
can still leave gaps.

## Crawl configuration

The existing crawl API remains compatible with `maxPages` and `maxDepth`.
New optional fields use the following names:

- `profile`: `standard`, `deep`, `sitemap`, `focused`, `asset-oriented`, or
  `custom`.
- `maxPages`
- `maxDepth`
- `maxRequests`
- `maxDurationSeconds`
- `concurrency`
- `downloadDelay`
- `timeoutSeconds`
- `retryLimit`
- `maxResponseBytes`
- `maxAssetBytes`
- `maxTotalAssetBytes`
- `allowedDomains`
- `allowSubdomains`
- `playwrightMode`: `disabled`, `smart`, or `all`.

The first implementation keeps safe defaults and caps values in the Python
configuration validator.

## Worker event envelope

Each Python stdout line is one JSON object:

```json
{
  "protocol_version": "1",
  "job_id": "crawl-run-id",
  "event_type": "crawl.progress",
  "timestamp": "2026-12-08T00:00:00Z",
  "payload": {}
}
```

Node.js parses stdout incrementally and ignores no unrecognized event without
recording a malformed-event warning. Supported event types are:

- `worker.ready`
- `crawl.started`
- `crawl.progress`
- `page.discovered`
- `page.extracted`
- `asset.discovered`
- `asset.downloaded`
- `crawl.warning`
- `crawl.error`
- `crawl.cancelled`
- `crawl.completed`
- `worker.error`

Stderr is not interpreted as a protocol event. It is captured as diagnostic
output for worker failures.

## Process lifecycle

The Node.js API starts one worker process per active crawl. The database run
record remains the persistent state; a run record is not proof that a worker
process exists.

Cancellation first requests the worker process to stop. Node.js then tracks
termination and marks the run cancelled only after the worker stops or the
process reaches a bounded forced-termination fallback.

Unexpected process exit marks the run failed if it is still pending or running.
Malformed events are reported as crawl warnings or errors and do not corrupt
existing database state.

## Security boundary

The API validates target URLs and keeps the existing public HTTP(S),
private-network, credentials, redirect, domain, and artifact containment
rules. The Python worker also enforces allowed domains and redirect scope.

Playwright is disabled or used only as optional enrichment. It must not become
a second competing crawler.
