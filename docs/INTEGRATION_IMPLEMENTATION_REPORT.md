# Scrapy integration implementation report

## Delivered

- A versioned `scrapy_miaw` Python package validates crawl configuration and
  emits JSON Lines protocol events.
- The Scrapy worker provides standard, deep, sitemap, focused, asset-oriented,
  and custom profile seeds or follow behavior.
- The Scrapy spider extracts page metadata, headings, text, links, forms,
  Open Graph metadata, Twitter metadata, and discovered asset URLs.
- Scrapy scope middleware rejects unsupported protocols, credentials, private
  destinations, unresolved hosts, and domains outside the configured scope.
- The Fastify API starts one Scrapy subprocess per crawl run and reads stdout
  incrementally.
- Worker events update existing SQLite crawl and page records.
- Discovered assets become existing SQLite asset records and are downloaded
  into existing artifact storage with public-URL, domain, redirect, response,
  per-file, and total-byte limits.
- Cancellation stops the tracked worker and updates the existing crawl run.
- The existing React crawl view continues to poll real pending and running
  crawl state.
- Optional Playwright enrichment captures DOM snapshots and screenshots after
  Scrapy has extracted a page. It does not start its own crawl.
- Crawl profile, Playwright mode, allowed domains, and subdomain scope are
  exposed through the existing crawl configuration UI.
- One-command startup creates or uses the Scrapy virtual environment,
  installs dependencies, starts the API/frontend, and opens the UI.

## Compatibility

The existing project, page, asset, archive, analysis, reconstruction, Studio,
AI, and SQLite workflows remain in place. The existing Playwright crawler
class remains in the Node.js repository but is no longer the crawl route used
for new Scrapy-backed runs.

## Remaining work

No implementation gap remains in the completed audit and integration scope.

## Validation

The following local checks pass at the time of this report:

- 14 focused Scrapy protocol, scope, profile, and extraction tests.
- 6 Node worker protocol, executable-crash, invalid-config, local-fixture,
  and cancellation tests.
- 2 isolated Node worker protocol tests.
- Node worker startup and invalid-configuration failure test.
- Controlled loopback fixture success and cancellation tests.
- Scrawler shared, API, and web TypeScript type-check.
- The `scrapy_miaw` package passes targeted Pylint at 10.00/10.
- The full Pylint matrix reports unrelated existing useless-suppression
  findings in upstream Scrapy command and test modules.
- Mypy could not provision on Windows because the pinned uvloop package does
  not support Windows.
