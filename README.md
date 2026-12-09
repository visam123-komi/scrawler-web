# Scrawler — Website Frontend Extractor

Scrawler is a TypeScript monorepo for building a controlled website frontend extraction and reconstruction workspace.

## Current status

Scrawler has working local project management, Playwright crawling, persisted crawl/page/asset records, bounded multi-source asset discovery, streamed downloads, ZIP export with an asset manifest, evidence-backed analysis, generic React/Vite reconstruction, Studio operations, local Git helpers, and an optional AI task adapter.

The asset inventory API supports run-level listing, category/status filtering, pagination, and an aggregate report. The current web UI shows a basic inventory panel for the selected crawl; it is not yet the dedicated Assets tab/page from the design specification. The graphite monochrome redesign and full responsive shell are also still in progress. See [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) and [docs/IMPLEMENTATION_ROADMAP.md](docs/IMPLEMENTATION_ROADMAP.md).

Asset extraction is bounded and cannot guarantee a complete offline mirror of arbitrary websites. Review [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) before relying on archive completeness.

## Requirements

- Node.js 22 or newer
- npm 10 or newer
- Python 3.11 or newer with Scrapy Miaw installed

## Setup

```powershell
Set-Location C:\Users\ReppMalefitz\Documents\scrawler-web
npm.cmd run start:all
```

Untuk startup berikutnya tanpa instalasi ulang:

```powershell
npm.cmd run start:all:fast
```

Perintah ini otomatis:

- membuat `.env` dari `.env.example` jika belum ada;
- membuat atau memakai `.venv` pada repository Scrapy;
- menjalankan `npm install`;
- menginstal Scrapy Miaw dalam mode editable;
- mengatur executable Python dan repository Scrapy untuk API;
- menjalankan API dan frontend;
- membuka `http://localhost:5173` secara otomatis.

Open `http://localhost:5173`. Create a project, open its Crawl tab, select a
profile and browser mode, then start the crawl.

## Run integration tests

```powershell
Set-Location C:\Users\ReppMalefitz\Documents\scrapy-2.20.0
python -m pytest -q tests/test_scrapy_miaw_protocol.py tests/test_scrapy_miaw_worker.py

Set-Location C:\Users\ReppMalefitz\Documents\scrawler-web\apps\api
npx.cmd tsx --test --test-name-pattern="worker" test/health.test.ts

Set-Location C:\Users\ReppMalefitz\Documents\scrawler-web
npm.cmd run typecheck
npm.cmd run build
```

Open `http://localhost:5173`. The API listens on `http://127.0.0.1:8787`.

## Commands

```powershell
npm.cmd run dev
npm.cmd run typecheck
npm.cmd run test
npm.cmd run build
npm.cmd run lint
npm.cmd start
```

## Storage

Local SQLite data is stored at `apps/api/data/scrawler.db` by default. Set `DATABASE_PATH` in `.env` to change it. PostgreSQL and distributed storage adapters are future infrastructure and are not silently simulated.

## Security

Only public HTTP(S) targets are intended for crawling. URL checks, browser request routing, and manual asset redirect validation are implemented, but robots/sitemap redirect validation and DNS-to-connection pinning remain limitations. See [docs/SECURITY_MODEL.md](docs/SECURITY_MODEL.md).
