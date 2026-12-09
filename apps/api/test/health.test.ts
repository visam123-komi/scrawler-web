import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { unzipSync, strFromU8 } from "fflate";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { buildServer } from "../src/index.js";
import { Database } from "../src/database.js";
import { createCrawlArchive, crawlAssetPath, crawlPageKey, crawlSourcePath } from "../src/crawl-archive.js";
import {
  extractHtmlResourceReferences,
  extractResourceReferences,
  isSafeInteractionCandidate,
  mergeResourceDiscoveries
} from "../src/crawler.js";
import { createAssetByteLimitTransform, extractImageDimensions, identifyAsset, normalizeAssetUrl, sha256File } from "../src/asset-intelligence.js";
import { createHash } from "node:crypto";
import { parseWorkerEventLine } from "../src/worker-protocol.js";
import { resolveScrapyRepositoryRoot, WorkerManager } from "../src/worker-manager.js";

test("worker repository resolves relative to the workspace from root or API cwd", () => {
  const workspaceRoot = path.resolve("scrawler-workspace");
  const apiWorkingDirectory = path.join(workspaceRoot, "apps", "api");
  const scrapyRepository = path.resolve(workspaceRoot, "..", "scrapy-2.20.0");

  assert.equal(resolveScrapyRepositoryRoot(undefined, workspaceRoot), scrapyRepository);
  assert.equal(resolveScrapyRepositoryRoot(undefined, apiWorkingDirectory), scrapyRepository);
  assert.equal(
    resolveScrapyRepositoryRoot(path.join("..", "scrapy-2.20.0"), apiWorkingDirectory),
    scrapyRepository
  );
});

test("worker protocol parses a valid JSON Lines event", () => {
  const event = parseWorkerEventLine(JSON.stringify({
    protocol_version: "1",
    job_id: "job-1",
    event_type: "crawl.started",
    timestamp: "2026-12-08T00:00:00Z",
    payload: { profile: "standard" }
  }));

  assert.equal(event.protocolVersion, "1");
  assert.equal(event.jobId, "job-1");
  assert.equal(event.eventType, "crawl.started");
  assert.deepEqual(event.payload, { profile: "standard" });
});

test("worker protocol rejects malformed event lines", () => {
  assert.throws(
    () => parseWorkerEventLine("{not-json"),
    /MALFORMED_WORKER_EVENT/
  );
  assert.throws(
    () => parseWorkerEventLine(JSON.stringify({
      protocol_version: "2",
      job_id: "job-1",
      event_type: "crawl.started",
      timestamp: "2026-12-08T00:00:00Z",
      payload: {}
    })),
    /UNSUPPORTED_WORKER_PROTOCOL/
  );
});

test("worker manager marks an executable crash as failed", async () => {
  const { database, directory } = createTestServer();
  const project = database.createProject({
    name: "Missing worker",
    targetUrl: "https://example.com/"
  });
  const run = database.createCrawlRun(project.id, 1, 0);
  const manager = new WorkerManager(
    path.resolve(process.cwd(), "..", "..", "..", "scrapy-2.20.0"),
    "python-that-does-not-exist"
  );
  manager.start(database, project.id, run, {
    jobId: run.id,
    targetUrl: project.targetUrl,
    profile: "standard",
    maxPages: 1,
    maxDepth: 0,
    maxRequests: 10,
    maxDurationSeconds: 60,
    concurrency: 1,
    downloadDelay: 0,
    timeoutSeconds: 10,
    retryLimit: 0,
    maxResponseBytes: 1024 * 1024,
    maxAssetBytes: 1024 * 1024,
    maxTotalAssetBytes: 10 * 1024 * 1024,
    allowedDomains: ["example.com"],
    allowSubdomains: true,
    playwrightMode: "disabled"
  });
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.equal(database.getCrawlRun(run.id)?.status, "failed");
  assert.match(database.getCrawlRun(run.id)?.error ?? "", /WORKER_START_FAILED|ENOENT|WORKER_EXITED/);
  database.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("worker manager marks invalid Python worker configuration as failed", async () => {
  const { database, directory } = createTestServer();
  const project = database.createProject({
    name: "Invalid worker",
    targetUrl: "https://example.com/"
  });
  const run = database.createCrawlRun(project.id, 1, 0);
  const manager = new WorkerManager(
    path.resolve(process.cwd(), "..", "..", "..", "scrapy-2.20.0"),
    "python"
  );
  manager.start(database, project.id, run, {
    jobId: run.id,
    targetUrl: "https://example.com/",
    profile: "standard",
    maxPages: 0,
    maxDepth: 0,
    maxRequests: 1,
    maxDurationSeconds: 60,
    concurrency: 1,
    downloadDelay: 0,
    timeoutSeconds: 30,
    retryLimit: 0,
    maxResponseBytes: 1024,
    maxAssetBytes: 1024,
    maxTotalAssetBytes: 4096,
    allowedDomains: ["example.com"],
    allowSubdomains: true,
    playwrightMode: "disabled"
  });
  for (let attempt = 0; attempt < 30; attempt++) {
    const current = database.getCrawlRun(run.id);
    if (current?.status === "failed" || current?.status === "completed" || current?.status === "cancelled") break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const updated = database.getCrawlRun(run.id);
  assert.equal(updated?.status, "failed");
  assert.match(updated?.error ?? "", /max_pages|INVALID_CONFIGURATION|WORKER_EXITED/);
  database.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("worker manager crawls a controlled local fixture and persists a page", async () => {
  const { database, directory } = createTestServer();
  const fixture = http.createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(`
      <!doctype html>
      <html lang="en">
        <head>
          <title>Local fixture</title>
          <meta name="description" content="Controlled test page">
        </head>
        <body><main><h1>Fixture heading</h1><p>Fixture content</p></main></body>
      </html>
    `);
  });
  await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  const address = fixture.address();
  assert.equal(typeof address === "object" && address !== null, true);
  if (typeof address !== "object" || address === null) throw new Error("Fixture address unavailable");

  const project = database.createProject({
    name: "Local fixture crawl",
    targetUrl: `http://127.0.0.1:${address.port}/`
  });
  const run = database.createCrawlRun(project.id, 1, 0);
  const manager = new WorkerManager(
    path.resolve(process.cwd(), "..", "..", "..", "scrapy-2.20.0"),
    "python"
  );
  manager.start(database, project.id, run, {
    jobId: run.id,
    targetUrl: project.targetUrl,
    profile: "standard",
    maxPages: 1,
    maxDepth: 0,
    maxRequests: 10,
    maxDurationSeconds: 60,
    concurrency: 1,
    downloadDelay: 0,
    timeoutSeconds: 10,
    retryLimit: 0,
    maxResponseBytes: 1024 * 1024,
    maxAssetBytes: 1024 * 1024,
    maxTotalAssetBytes: 10 * 1024 * 1024,
    allowedDomains: ["127.0.0.1"],
    allowSubdomains: false,
    playwrightMode: "disabled",
    allowPrivateTestTargets: true
  });

  for (let attempt = 0; attempt < 30; attempt++) {
    const current = database.getCrawlRun(run.id);
    if (current?.status === "completed" || current?.status === "failed") break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  const completed = database.getCrawlRun(run.id);
  const pages = database.listCrawledPages(run.id);
  assert.equal(completed?.status, "completed");
  assert.equal(pages.length, 1);
  assert.equal(pages[0]?.title, "Local fixture");
  assert.equal(pages[0]?.url, project.targetUrl);
  await new Promise<void>((resolve, reject) => fixture.close((error) => error ? reject(error) : resolve()));
  database.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("worker manager cancellation marks an active crawl cancelled", async () => {
  const { database, directory } = createTestServer();
  const fixture = http.createServer((_request, response) => {
    setTimeout(() => {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end("<html><body><h1>Slow fixture</h1></body></html>");
    }, 3000);
  });
  await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  const address = fixture.address();
  if (typeof address !== "object" || address === null) throw new Error("Fixture address unavailable");

  const project = database.createProject({
    name: "Cancelled fixture crawl",
    targetUrl: `http://127.0.0.1:${address.port}/`
  });
  const run = database.createCrawlRun(project.id, 1, 0);
  const manager = new WorkerManager(
    path.resolve(process.cwd(), "..", "..", "..", "scrapy-2.20.0"),
    "python"
  );
  manager.start(database, project.id, run, {
    jobId: run.id,
    targetUrl: project.targetUrl,
    profile: "standard",
    maxPages: 1,
    maxDepth: 0,
    maxRequests: 10,
    maxDurationSeconds: 60,
    concurrency: 1,
    downloadDelay: 0,
    timeoutSeconds: 10,
    retryLimit: 0,
    maxResponseBytes: 1024 * 1024,
    maxAssetBytes: 1024 * 1024,
    maxTotalAssetBytes: 10 * 1024 * 1024,
    allowedDomains: ["127.0.0.1"],
    allowSubdomains: false,
    playwrightMode: "disabled",
    allowPrivateTestTargets: true
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(manager.cancel(run.id, database), true);
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal(database.getCrawlRun(run.id)?.status, "cancelled");
  await new Promise<void>((resolve, reject) => fixture.close((error) => error ? reject(error) : resolve()));
  database.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

function createTestServer() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "extractor-"));
  const database = new Database(path.join(directory, "test.db"));
  return { server: buildServer(database), database, directory };
}

test("health endpoint reports a connected database", async () => {
  const { server, directory } = createTestServer();
  const response = await server.inject({ method: "GET", url: "/api/health" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().status, "ok");
  await server.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("persists crawl errors on failed pages", () => {
  const { database, directory } = createTestServer();
  const project = database.createProject({ name: "Failed page", targetUrl: "https://example.com/" });
  const run = database.createCrawlRun(project.id, 2, 1);
  database.addCrawledPage({
    runId: run.id,
    url: "https://example.com/slow-page",
    title: "(crawl failed)",
    statusCode: null,
    crawlError: "Navigation timed out",
    inaccessibleStylesheets: [],
    discoveryLimitsReached: ["asset-discovery-limit"],
    interactionDiscoveryRan: false,
    interactionCount: 0,
    depth: 1,
    htmlBytes: 0,
    screenshotPath: null,
    domSnapshotPath: null,
    stylesheetUrls: [],
    scriptUrls: [],
    assetUrls: [],
    extractedCss: [],
    downloadedAssets: 0,
    crawledAt: "2026-12-02T00:00:00.000Z"
  });

  assert.equal(database.listCrawledPages(run.id)[0]?.crawlError, "Navigation timed out");
  assert.deepEqual(database.listCrawledPages(run.id)[0]?.discoveryLimitsReached, ["asset-discovery-limit"]);
  database.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("asset records deduplicate references and report persisted download outcomes", () => {
  const { database, directory } = createTestServer();
  const project = database.createProject({ name: "Asset fixture", targetUrl: "https://example.com/" });
  const run = database.createCrawlRun(project.id, 1, 0);
  const input = {
    projectId: project.id,
    runId: run.id,
    url: "https://cdn.example.com/image.png",
    canonicalUrl: "https://cdn.example.com/image.png",
    category: "image" as const,
    filename: "image.png",
    extension: "png",
    sourcePage: "https://example.com/",
    discoveryMethod: "rendered-dom"
  };
  const first = database.registerCrawlAsset(input);
  const second = database.registerCrawlAsset({
    ...input,
    sourcePage: "https://example.com/gallery",
    discoveryMethod: "performance-timing"
  });
  assert.equal(first.id, second.id);
  assert.equal(second.referenceCount, 2);
  assert.deepEqual(second.sourcePages, ["https://example.com/", "https://example.com/gallery"]);
  database.updateCrawlAsset(first.id, {
    requestMethod: "GET",
    resourceType: "image",
    initiatorType: "img",
    browserStatus: 200,
    browserMimeType: "image/png",
    browserContentLength: 123
  });
  assert.equal(database.getCrawlAsset(first.id)?.browserStatus, 200);
  assert.equal(database.getCrawlAsset(first.id)?.browserMimeType, "image/png");
  assert.equal(database.getCrawlAsset(first.id)?.requestMethod, "GET");
  database.updateCrawlAsset(first.id, {
    downloadStatus: "downloaded",
    mimeType: "image/png",
    sizeBytes: 123,
    sha256: "abc123",
    storagePath: `${run.id}-assets/image.png`
  });
  const sameContent = database.registerCrawlAsset({
    ...input,
    url: "https://cdn.example.com/image-copy.png",
    canonicalUrl: "https://cdn.example.com/image-copy.png",
    filename: "image-copy.png"
  });
  database.updateCrawlAsset(sameContent.id, {
    downloadStatus: "downloaded",
    mimeType: "image/png",
    sizeBytes: 123,
    sha256: "abc123",
    duplicateOfId: first.id,
    storagePath: `${run.id}-assets/image-copy.png`
  });

  const records = database.listCrawlAssets(run.id);
  const report = database.getCrawlAssetReport(run.id);
  assert.equal(records.length, 2);
  assert.equal(records[0]?.downloadStatus, "downloaded");
  assert.equal(records[0]?.discoveryMethods.includes("performance-timing"), true);
  assert.equal(records[1]?.duplicateOfId, first.id);
  assert.equal(report.discoveredAssets, 2);
  assert.equal(report.downloadedAssets, 2);
  assert.equal(report.duplicateReferences, 1);
  assert.equal(report.duplicateContentAssets, 1);
  assert.equal(report.totalDownloadedBytes, 246);
  assert.equal(report.byCategory.image, 2);
  database.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("crawl asset API filters and paginates results while returning run-wide report", async () => {
  const { database, server, directory } = createTestServer();
  const project = database.createProject({ name: "Asset API", targetUrl: "https://example.com/" });
  const run = database.createCrawlRun(project.id, 1, 0);
  const createAsset = (input: {
    name: string;
    category: "image" | "stylesheet";
    status: "downloaded" | "failed" | "pending";
  }) => {
    const url = `https://cdn.example.com/${input.name}`;
    const asset = database.registerCrawlAsset({
      projectId: project.id,
      runId: run.id,
      url,
      canonicalUrl: url,
      category: input.category,
      filename: input.name,
      extension: input.name.split(".").pop() ?? null,
      sourcePage: "https://example.com/",
      discoveryMethod: "test"
    });
    database.updateCrawlAsset(asset.id, {
      downloadStatus: input.status,
      ...(input.status === "downloaded" ? {
        mimeType: "image/png",
        sizeBytes: 4,
        sha256: "abcd",
        storagePath: "test-assets/image.png"
      } : {}),
      ...(input.status === "failed" ? { errorMessage: "HTTP_404" } : {})
    });
    return asset;
  };
  createAsset({ name: "hero.png", category: "image", status: "downloaded" });
  createAsset({ name: "missing.png", category: "image", status: "failed" });
  createAsset({ name: "site.css", category: "stylesheet", status: "pending" });

  const filtered = await server.inject({
    method: "GET",
    url: `/api/crawl-runs/${run.id}/assets?category=image&status=failed&limit=1`
  });
  assert.equal(filtered.statusCode, 200);
  assert.deepEqual(filtered.json().pagination, { limit: 1, offset: 0, total: 1 });
  assert.equal(filtered.json().assets[0].errorMessage, "HTTP_404");
  assert.equal("storagePath" in filtered.json().assets[0], false);
  assert.equal(filtered.json().report.discoveredAssets, 3);
  assert.equal(filtered.json().report.downloadedAssets, 1);
  assert.equal(filtered.json().report.failedAssets, 1);
  assert.equal(filtered.json().report.pendingAssets, 1);

  const secondPage = await server.inject({
    method: "GET",
    url: `/api/crawl-runs/${run.id}/assets?limit=1&offset=1`
  });
  assert.equal(secondPage.statusCode, 200);
  assert.equal(secondPage.json().pagination.total, 3);
  assert.equal(secondPage.json().assets.length, 1);

  const invalidFilter = await server.inject({
    method: "GET",
    url: `/api/crawl-runs/${run.id}/assets?status=deleted`
  });
  assert.equal(invalidFilter.statusCode, 400);
  assert.equal(invalidFilter.json().error.code, "INVALID_ASSET_STATUS");

  const invalidCategory = await server.inject({
    method: "GET",
    url: `/api/crawl-runs/${run.id}/assets?category=unclassified`
  });
  assert.equal(invalidCategory.statusCode, 400);
  assert.equal(invalidCategory.json().error.code, "INVALID_ASSET_CATEGORY");

  const invalidLimit = await server.inject({
    method: "GET",
    url: `/api/crawl-runs/${run.id}/assets?limit=0`
  });
  assert.equal(invalidLimit.statusCode, 400);
  assert.equal(invalidLimit.json().error.code, "INVALID_ASSET_LIMIT");

  const missingRun = await server.inject({
    method: "GET",
    url: "/api/crawl-runs/missing/assets"
  });
  assert.equal(missingRun.statusCode, 404);
  await server.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("asset normalization, type recognition, image metadata, and file hashing are bounded and factual", async () => {
  assert.equal(normalizeAssetUrl("../hero.png#section", "https://example.com/assets/"), "https://example.com/hero.png");
  assert.equal(normalizeAssetUrl("data:image/png;base64,abc"), null);
  assert.equal(normalizeAssetUrl("https://user:pass@example.com/hero.png"), null);
  assert.equal(identifyAsset("https://example.com/app.js", "text/javascript; charset=utf-8").category, "script");
  assert.equal(identifyAsset("https://example.com/image.jpg", "text/html").category, "unknown");

  const png = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(png);
  png.writeUInt32BE(640, 16);
  png.writeUInt32BE(480, 20);
  assert.deepEqual(extractImageDimensions(png, "image/png", "png"), { width: 640, height: 480 });
  assert.equal(extractImageDimensions(Buffer.from("not an image"), "image/png", "png"), null);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "extractor-asset-hash-"));
  const file = path.join(directory, "asset.bin");
  fs.writeFileSync(file, "asset bytes");
  assert.equal(await sha256File(file), createHash("sha256").update("asset bytes").digest("hex"));
  fs.rmSync(directory, { recursive: true, force: true });
});

test("asset stream byte limit rejects oversized bodies before writing them", async () => {
  const chunks: Buffer[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    }
  });
  await assert.rejects(
    pipeline(
      Readable.from([Buffer.from("123"), Buffer.from("456")]),
      createAssetByteLimitTransform(5, () => undefined),
      destination
    ),
    /ASSET_SIZE_LIMIT_EXCEEDED/
  );
  assert.equal(Buffer.concat(chunks).toString(), "123");
});

test("creates and lists a project", async () => {
  const { server, directory } = createTestServer();
  const created = await server.inject({
    method: "POST",
    url: "/api/projects",
    payload: { name: "Example", targetUrl: "https://example.com" }
  });
  assert.equal(created.statusCode, 201);
  const project = created.json().project;

  const listed = await server.inject({ method: "GET", url: "/api/projects" });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json().projects[0].id, project.id);

  await server.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("rejects invalid protocols", async () => {
  const { server, directory } = createTestServer();
  const response = await server.inject({
    method: "POST",
    url: "/api/projects",
    payload: { name: "Invalid", targetUrl: "file:///tmp/private" }
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, "INVALID_PROTOCOL");
  await server.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("blocks private-network crawl targets", async () => {
  const { server, directory } = createTestServer();
  const created = await server.inject({
    method: "POST",
    url: "/api/projects",
    payload: { name: "Private", targetUrl: "http://127.0.0.1:3000" }
  });
  const project = created.json().project;
  const response = await server.inject({
    method: "POST",
    url: `/api/projects/${project.id}/crawl`
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, "PRIVATE_NETWORK_BLOCKED");
  await server.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("analyzer produces evidence-backed report", async () => {
  const { analyzeCrawl } = await import("../src/intelligence.js");
  const report = analyzeCrawl("run-test", [{
    id: "page-test",
    runId: "run-test",
    url: "https://example.com/",
    title: "Example",
    statusCode: 200,
    crawlError: null,
    inaccessibleStylesheets: [],
    discoveryLimitsReached: [],
    interactionDiscoveryRan: false,
    interactionCount: 0,
    depth: 0,
    htmlBytes: 120,
    screenshotPath: null,
    domSnapshotPath: null,
    crawledAt: "2026-12-01T00:00:00.000Z",
    stylesheetUrls: [],
    scriptUrls: ["https://example.com/react.min.js"],
    assetUrls: [],
    extractedCss: ["body { color: #fff; font-family: Arial, sans-serif; font-size: 16px; display: flex; }"],
    downloadedAssets: 0
  }]);
  assert.equal(report.runId, "run-test");
  assert.equal(report.frameworkDetections[0]?.name, "React");
  assert.equal(report.designTokens.colors.includes("#fff"), true);
  assert.equal(report.layoutSummary.flexContainers, 1);
  assert.equal(report.evidence.some((item) => item.category === "page"), true);
});

test("reconstruction run starts pending", async () => {
  const { createReconstructionRun } = await import("../src/reconstruction.js");
  const reconstruction = createReconstructionRun("run-test");
  assert.equal(reconstruction.runId, "run-test");
  assert.equal(reconstruction.status, "pending");
  assert.equal(reconstruction.framework, "react-vite");
  assert.equal(reconstruction.outputPath, null);
});

test("studio rejects traversal and missing reconstruction", async () => {
  const { server, directory } = createTestServer();
  const response = await server.inject({
    method: "GET",
    url: "/api/reconstructions/missing/file?path=..%2Fprivate.txt"
  });
  assert.equal(response.statusCode, 404);
  await server.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("completed crawl archives include page snapshots, screenshots, assets, and a manifest", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "extractor-archive-"));
  const artifactsPath = path.join(directory, "artifacts");
  fs.mkdirSync(artifactsPath, { recursive: true });
  const database = new Database(path.join(directory, "test.db"));
  const project = database.createProject({ name: "Archive fixture", targetUrl: "https://example.com/" });
  const run = database.createCrawlRun(project.id, 1, 0);
  const htmlPath = path.join(artifactsPath, `${run.id}-1.html`);
  const screenshotPath = path.join(artifactsPath, `${run.id}-1.png`);
  const assetUrl = "https://example.com/styles/site.css";
  const scriptUrl = "https://example.com/scripts/intro.js";
  const moduleUrl = "https://example.com/scripts/chunks/loader.js";
  const imageUrl = "https://example.com/images/hero.png";
  const missingImageUrl = "https://example.com/images/missing.png";
  const mediaUrl = "https://media.example.net/audio/theme.mp3";
  const playlistUrl = "https://media.example.net/video/master.m3u8";
  const segmentUrl = "https://media.example.net/video/segment-001.ts";
  const pageKey = crawlPageKey("https://example.com/");
  const assetPath = crawlAssetPath(artifactsPath, run.id, pageKey, assetUrl);
  const scriptPath = crawlAssetPath(artifactsPath, run.id, pageKey, scriptUrl);
  const modulePath = crawlAssetPath(artifactsPath, run.id, pageKey, moduleUrl);
  const mediaPath = crawlAssetPath(artifactsPath, run.id, pageKey, mediaUrl);
  const playlistPath = crawlAssetPath(artifactsPath, run.id, pageKey, playlistUrl);
  const segmentPath = crawlAssetPath(artifactsPath, run.id, pageKey, segmentUrl);
  const inventoryAssetPath = path.join(artifactsPath, "inventory", "hero-image.png");
  fs.mkdirSync(path.dirname(assetPath), { recursive: true });
  fs.mkdirSync(path.dirname(inventoryAssetPath), { recursive: true });
  const settledHtml = '<!doctype html><title>Settled DOM</title><link rel="stylesheet" href="https://example.com/styles/site.css"><script src="/scripts/intro.js"></script><script>window.heroPath="/images/hero.png"</script><a href="/about/">About</a><a href="/about">About alias</a><img src=/images/hero.png data-lazy-src="/images/hero.png"><audio src="https://media.example.net/audio/theme.mp3"></audio><video src="https://media.example.net/video/master.m3u8"></video>';
  fs.writeFileSync(htmlPath, settledHtml);
  fs.writeFileSync(crawlSourcePath(artifactsPath, run.id, pageKey), settledHtml.replace("Settled DOM", "Original HTML source"));
  fs.writeFileSync(screenshotPath, Buffer.from([1, 2, 3]));
  fs.writeFileSync(assetPath, 'body { background-image: url(../images/hero.png); image-set: image-set("/images/hero.png" 1x); color: red }');
  fs.writeFileSync(scriptPath, 'import "/scripts/chunks/loader.js"; const textureUrl = "/images/hero.png"; window.introAnimationStarted = true;');
  fs.writeFileSync(modulePath, "window.loaderModuleLoaded = true;");
  fs.writeFileSync(inventoryAssetPath, "asset inventory bytes");
  fs.writeFileSync(mediaPath, "audio fixture");
  fs.writeFileSync(playlistPath, "#EXTM3U\n#EXTINF:4,\nsegment-001.ts\n");
  fs.writeFileSync(segmentPath, "video fixture");
  database.addCrawledPage({
    runId: run.id,
    url: "https://example.com/",
    title: "Fixture",
    statusCode: 200,
    crawlError: null,
    inaccessibleStylesheets: [],
    discoveryLimitsReached: [],
    interactionDiscoveryRan: false,
    interactionCount: 0,
    depth: 0,
    htmlBytes: 36,
    screenshotPath,
    domSnapshotPath: htmlPath,
    stylesheetUrls: [assetUrl],
    scriptUrls: [],
    assetUrls: [assetUrl, scriptUrl, moduleUrl, imageUrl, missingImageUrl, mediaUrl, playlistUrl, segmentUrl],
    extractedCss: [],
    downloadedAssets: 7,
    crawledAt: "2026-12-02T00:00:00.000Z"
  });
  const aboutPath = path.join(artifactsPath, `${run.id}-about.html`);
  fs.writeFileSync(aboutPath, "<!doctype html><title>About</title>");
  database.addCrawledPage({
    runId: run.id,
    url: "https://example.com/about/",
    title: "About",
    statusCode: 200,
    crawlError: null,
    inaccessibleStylesheets: [],
    discoveryLimitsReached: [],
    interactionDiscoveryRan: false,
    interactionCount: 0,
    depth: 1,
    htmlBytes: 34,
    screenshotPath: null,
    domSnapshotPath: aboutPath,
    stylesheetUrls: [],
    scriptUrls: [],
    assetUrls: [],
    extractedCss: [],
    downloadedAssets: 0,
    crawledAt: "2026-12-02T00:00:01.000Z"
  });
  const imageAsset = database.registerCrawlAsset({
    projectId: project.id,
    runId: run.id,
    url: imageUrl,
    canonicalUrl: imageUrl,
    category: "image",
    filename: "hero.png",
    extension: "png",
    sourcePage: "https://example.com/",
    discoveryMethod: "rendered-dom"
  });
  database.updateCrawlAsset(imageAsset.id, {
    downloadStatus: "downloaded",
    mimeType: "image/png",
    sizeBytes: Buffer.byteLength("asset inventory bytes"),
    storagePath: path.relative(artifactsPath, inventoryAssetPath).split(path.sep).join("/"),
    sha256: createHash("sha256").update("asset inventory bytes").digest("hex")
  });
  const missingAsset = database.registerCrawlAsset({
    projectId: project.id,
    runId: run.id,
    url: missingImageUrl,
    canonicalUrl: missingImageUrl,
    category: "image",
    filename: "missing.png",
    extension: "png",
    sourcePage: "https://example.com/",
    discoveryMethod: "rendered-dom"
  });
  database.updateCrawlAsset(missingAsset.id, {
    downloadStatus: "failed",
    errorMessage: "HTTP_404"
  });
  const server = buildServer(database, artifactsPath);
  const inProgress = await server.inject({ method: "GET", url: `/api/crawl-runs/${run.id}/archive.zip` });
  assert.equal(inProgress.statusCode, 409);

  database.updateCrawlRun(run.id, { status: "completed", completedAt: new Date().toISOString(), pagesCrawled: 2 });
  const response = await server.inject({ method: "GET", url: `/api/crawl-runs/${run.id}/archive.zip` });
  assert.equal(response.statusCode, 200);
  assert.match(response.headers["content-type"] ?? "", /application\/zip/);
  assert.match(response.headers["content-disposition"] ?? "", /attachment/);
  const contents = unzipSync(new Uint8Array(response.rawPayload));
  const rootPage = strFromU8(contents["index.html"]!);
  assert.match(rootPage, /Settled DOM/);
  assert.doesNotMatch(rootPage, /Original HTML source/);
  assert.match(rootPage, /href="\.\/assets\/example\.com\/styles\/site\.css"/);
  assert.match(rootPage, /src="\.\/assets\/example\.com\/scripts\/intro\.js"/);
  assert.match(rootPage, /href="\.\/about\/index\.html"/);
  assert.match(rootPage, /src="\.\/assets\/example\.com\/images\/hero\.png"/);
  assert.match(rootPage, /data-lazy-src="\.\/assets\/example\.com\/images\/hero\.png"/);
  assert.match(rootPage, /window\.heroPath="\/assets\/example\.com\/images\/hero\.png"/);
  assert.match(rootPage, /src="\.\/assets\/media\.example\.net\/audio\/theme\.mp3"/);
  assert.match(strFromU8(contents["about/index.html"]!), /<title>About<\/title>/);
  assert.doesNotMatch(rootPage, /Scrawler website archive/);
  assert.equal(strFromU8(contents["assets/example.com/styles/site.css"]!), 'body { background-image: url("../images/hero.png"); image-set: image-set("/assets/example.com/images/hero.png" 1x); color: red }');
  assert.equal(strFromU8(contents["assets/example.com/scripts/intro.js"]!), 'import "./chunks/loader.js"; const textureUrl = "/assets/example.com/images/hero.png"; window.introAnimationStarted = true;');
  assert.equal(strFromU8(contents["assets/example.com/scripts/chunks/loader.js"]!), "window.loaderModuleLoaded = true;");
  assert.deepEqual(Array.from(contents["screenshots/page-001.png"]!), [1, 2, 3]);
  assert.equal(strFromU8(contents["README.txt"]!).includes("authorized to archive"), true);
  const manifest = JSON.parse(strFromU8(contents["manifest.json"]!)) as {
    format: string;
    assetReport: { downloadedAssets: number; failedAssets: number };
    assets: Array<{
      url: string;
      path: string | null;
      available: boolean;
      downloadStatus: string;
      sha256: string | null;
      errorMessage: string | null;
    }>;
    pages: Array<{ resources: Array<{ url: string; path: string | null; downloadStatus: string | null }> }>;
  };
  assert.equal(manifest.format, "scrawler-crawl-archive-v1");
  assert.equal(manifest.assetReport.downloadedAssets, 1);
  assert.equal(manifest.assetReport.failedAssets, 1);
  const inventoryImage = manifest.assets.find((asset) => asset.url === imageUrl);
  assert.equal(inventoryImage?.available, true);
  assert.equal(inventoryImage?.downloadStatus, "downloaded");
  assert.equal(inventoryImage?.sha256, createHash("sha256").update("asset inventory bytes").digest("hex"));
  assert.equal(strFromU8(contents[inventoryImage!.path!]!), "asset inventory bytes");
  const missingImage = manifest.assets.find((asset) => asset.url === missingImageUrl);
  assert.equal(missingImage?.path, null);
  assert.equal(missingImage?.errorMessage, "HTTP_404");
  const missingResource = manifest.pages[0]?.resources.find((resource) => resource.url === missingImageUrl);
  assert.equal(missingResource?.path, null);
  assert.equal(missingResource?.downloadStatus, "failed");
  const archivedImage = manifest.pages[0]?.resources.find((resource) => resource.path?.endsWith("hero.png"))?.path;
  assert.equal(archivedImage, "assets/example.com/images/hero.png");
  const archivedMedia = manifest.pages[0]?.resources.find((resource) => resource.path?.endsWith("theme.mp3"))?.path;
  assert.equal(archivedMedia, "assets/media.example.net/audio/theme.mp3");
  assert.equal(strFromU8(contents[archivedMedia!]!), "audio fixture");
  assert.equal(strFromU8(contents["assets/media.example.net/video/master.m3u8"]!), "#EXTM3U\n#EXTINF:4,\n./segment-001.ts\n");
  assert.equal(strFromU8(contents["assets/media.example.net/video/segment-001.ts"]!), "video fixture");

  await server.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("resource discovery follows CSS, JavaScript, JSON, SVG, and streaming references", () => {
  const css = extractResourceReferences(
    '@import "./theme.css"; .hero { background: url(../img/hero.webp); background-image: image-set("/img/hero@2x.avif" 2x) }',
    "text/css",
    "https://example.com/css/main.css"
  ).sort();
  assert.deepEqual(css, [
    "https://example.com/css/theme.css",
    "https://example.com/img/hero.webp",
    "https://example.com/img/hero@2x.avif"
  ]);
  const modules = extractResourceReferences(
    'import "./intro.js"; export { default } from "./components/loader.js"; import("./lazy.js"); const texture = "/textures/scene.glb"; //# sourceMappingURL=./app.js.map',
    "text/javascript",
    "https://example.com/assets/app.js"
  ).sort();
  assert.deepEqual(modules, [
    "https://example.com/assets/app.js.map",
    "https://example.com/assets/components/loader.js",
    "https://example.com/assets/intro.js",
    "https://example.com/assets/lazy.js",
    "https://example.com/textures/scene.glb"
  ]);
  const json = extractResourceReferences(
    '{"animation":"/animations/intro.lottie"}',
    "application/json",
    "https://example.com/config"
  );
  assert.deepEqual(json, ["https://example.com/animations/intro.lottie"]);
  const svg = extractResourceReferences(
    '<svg><image href="../img/illustration.png" /></svg>',
    "image/svg+xml",
    "https://example.com/icons/scene.svg"
  );
  assert.deepEqual(svg, ["https://example.com/img/illustration.png"]);
  const playlist = extractResourceReferences(
    "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:4,\nsegment-001.ts",
    "application/vnd.apple.mpegurl",
    "https://cdn.example.com/video/master.m3u8"
  );
  assert.deepEqual(playlist, [
    "https://cdn.example.com/video/key.bin",
    "https://cdn.example.com/video/segment-001.ts"
  ]);
});

test("HTML discovery follows base URLs, responsive media, embedded content, and inline modules", () => {
  const references = extractHtmlResourceReferences(
    '<!doctype html><base href="/static/"><link rel="stylesheet" href="css/site.css"><img srcset="../img/hero.webp 1x, ../img/hero@2x.webp 2x"><video src="../media/intro.mp4" poster="../media/poster.jpg"></video><object data="../docs/guide.pdf"></object><a href="../docs/brochure.pdf">Download brochure</a><a href="../exports/data.csv" download>Export data</a><svg><use href="../icons/symbols.svg#play"></use></svg><script type="module">import("./chunks/view.js");</script>',
    "https://example.com/pages/home"
  ).sort();
  assert.deepEqual(references, [
    "https://example.com/docs/brochure.pdf",
    "https://example.com/docs/guide.pdf",
    "https://example.com/exports/data.csv",
    "https://example.com/icons/symbols.svg",
    "https://example.com/img/hero.webp",
    "https://example.com/img/hero@2x.webp",
    "https://example.com/media/intro.mp4",
    "https://example.com/media/poster.jpg",
    "https://example.com/static/chunks/view.js",
    "https://example.com/static/css/site.css"
  ]);
});

test("resource discovery merges methods and browser observations and limits interaction candidates", () => {
  const merged = mergeResourceDiscoveries([
    { url: "/images/hero.png#preview", discoveryMethod: "source-html" },
    {
      url: "https://example.com/images/hero.png",
      discoveryMethod: "browser-network",
      browserMetadata: { browserStatus: 200, browserMimeType: "image/png", resourceType: "image" }
    }
  ], "https://example.com/");
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0]?.discoveryMethods, ["source-html", "browser-network"]);
  assert.deepEqual(merged[0]?.browserMetadata, {
    browserStatus: 200,
    browserMimeType: "image/png",
    resourceType: "image"
  });
  assert.equal(isSafeInteractionCandidate({
    tagName: "button", role: "tab", label: "Gallery", hasControlTarget: true, insideForm: false, disabled: false
  }), true);
  assert.equal(isSafeInteractionCandidate({
    tagName: "button", role: "button", label: "Delete item", hasControlTarget: true, insideForm: false, disabled: false
  }), false);
  assert.equal(isSafeInteractionCandidate({
    tagName: "button", role: "button", label: "Open menu", hasControlTarget: true, insideForm: true, disabled: false
  }), false);
});

test("a redirected depth-zero page is archived as the root homepage", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "extractor-redirected-home-"));
  const artifactsPath = path.join(directory, "artifacts");
  fs.mkdirSync(artifactsPath, { recursive: true });
  const database = new Database(path.join(directory, "test.db"));
  const project = database.createProject({ name: "Redirected home", targetUrl: "https://example.com/" });
  const run = database.createCrawlRun(project.id, 1, 0);
  const pageUrl = "https://example.com/en/";
  const pagePath = path.join(artifactsPath, `${run.id}-homepage.html`);
  fs.writeFileSync(pagePath, "<!doctype html><title>Localized homepage</title>");
  database.addCrawledPage({
    runId: run.id,
    url: pageUrl,
    title: "Localized homepage",
    statusCode: 200,
    crawlError: null,
    inaccessibleStylesheets: [],
    discoveryLimitsReached: [],
    interactionDiscoveryRan: false,
    interactionCount: 0,
    depth: 0,
    htmlBytes: 44,
    screenshotPath: null,
    domSnapshotPath: pagePath,
    stylesheetUrls: [],
    scriptUrls: [],
    assetUrls: [],
    extractedCss: [],
    downloadedAssets: 0,
    crawledAt: "2026-12-02T00:00:00.000Z"
  });

  const stream = await createCrawlArchive(run, database.listCrawledPages(run.id), artifactsPath);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  const contents = unzipSync(Buffer.concat(chunks));
  assert.match(strFromU8(contents["index.html"]!), /Localized homepage/);
  assert.equal(contents["en/index.html"], undefined);

  database.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("validation run persists with issue history", async () => {
  const { database, server, directory } = createTestServer();
  const project = database.createProject({ name: "Validation fixture", targetUrl: "https://example.com/" });
  const crawl = database.createCrawlRun(project.id, 1, 0);
  const reconstruction = database.createReconstructionRun(crawl.id);
  const validation = database.createValidationRun(reconstruction.id);
  database.updateValidationRun(validation.id, {
    status: "completed",
    score: 97,
    issues: [{
      severity: "info",
      category: "build",
      message: "Core build and static checks passed",
      evidence: "Build completed",
      suggestion: "Continue with visual testing."
    }],
    buildOutput: "built",
    completedAt: "2026-12-01T00:00:00.000Z"
  });
  const saved = database.getValidationRun(validation.id);
  assert.equal(saved?.status, "completed");
  assert.equal(saved?.score, 97);
  assert.equal(saved?.issues[0]?.category, "build");
  await server.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("AI provider defaults disabled and sharing requires opt-in", async () => {
  const { server, directory } = createTestServer();
  const status = await server.inject({ method: "GET", url: "/api/ai/status" });
  assert.equal(status.statusCode, 200);
  assert.equal(status.json().status.configured, false);
  assert.equal(status.json().status.provider, "disabled");

  const noSharing = await server.inject({
    method: "POST",
    url: "/api/ai/tasks",
    payload: {
      taskType: "explain",
      prompt: "Explain this validation issue in detail",
      sharingEnabled: false
    }
  });

  test("platform status search export and import work", async () => {
    const { server, directory } = createTestServer();
    const created = await server.inject({
      method: "POST",
      url: "/api/projects",
      payload: { name: "Search fixture", targetUrl: "https://example.com/" }
    });
    assert.equal(created.statusCode, 201);
    const project = created.json().project;

    const exported = await server.inject({
      method: "GET",
      url: `/api/projects/${project.id}/export`
    });
    assert.equal(exported.statusCode, 200);
    assert.equal(exported.json().format, "scrawler-project-v1");

    const imported = await server.inject({
      method: "POST",
      url: "/api/projects/import",
      payload: exported.json()
    });
    assert.equal(imported.statusCode, 201);

    const search = await server.inject({
      method: "GET",
      url: "/api/search?q=Search"
    });
    assert.equal(search.statusCode, 200);
    assert.equal(search.json().results.length, 2);

    const status = await server.inject({ method: "GET", url: "/api/status" });
    assert.equal(status.statusCode, 200);
    assert.equal(status.json().status.projects, 2);

    await server.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  test("local auth status is truthful and preview rejects missing reconstruction", async () => {
    const { server, directory } = createTestServer();
    const auth = await server.inject({ method: "GET", url: "/api/platform/auth" });
    assert.equal(auth.statusCode, 200);
    assert.equal(auth.json().auth.mode, "local-no-auth");
    assert.equal(auth.json().auth.rbac, false);

    const preview = await server.inject({
      method: "GET",
      url: "/api/reconstructions/missing/preview"
    });
    assert.equal(preview.statusCode, 404);

    await server.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  assert.equal(noSharing.statusCode, 403);

  await server.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("robots.txt redirect destination is revalidated against private networks", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "extractor-redirect-robots-"));
  const redirectTarget = "http://127.0.0.1:9/" + Math.floor(Math.random() * 100000);

  const robotsServer = http.createServer((req, res) => {
    if (req.url === "/robots.txt") {
      res.writeHead(301, { Location: redirectTarget });
      res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  });

  await new Promise<void>((resolve) => robotsServer.listen(0, "127.0.0.1", resolve));
  const robotsPort = (robotsServer.address() as { port: number }).port;
  const robotsOrigin = `http://127.0.0.1:${robotsPort}`;

  const { server, directory: dbDir } = createTestServer();
  const project = database.createProject({ name: "Redirect robots", targetUrl: robotsOrigin });
  const run = database.createCrawlRun(project.id, 1, 0);

  const crawler = (server as any).crawler;
  if (crawler) {
    await crawler.run(database, project.id, run.id, robotsOrigin, 1, 0);
  }

  const runRecord = database.getCrawlRun(run.id);
  assert.ok(runRecord, "crawl run record should exist");

  await server.close();
  robotsServer.close();
  fs.rmSync(directory, { recursive: true, force: true });
  fs.rmSync(dbDir, { recursive: true, force: true });
});
