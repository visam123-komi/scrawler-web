import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { createHash } from "node:crypto";
import type { CrawlRun, WorkerEvent } from "@extractor/shared";
import type { Database } from "./database.js";
import { parseWorkerEventLine } from "./worker-protocol.js";
import { identifyAsset } from "./asset-intelligence.js";
import { assertPublicHttpUrl } from "./url-safety.js";
import { crawlAssetPath, crawlPageKey } from "./crawl-archive.js";
import { config } from "./config.js";
import { chromium, type Browser } from "playwright";

type ProcessRecord = {
  child: ChildProcess;
  stderr: string[];
  terminalEventReceived: boolean;
  allowedDomains: string[];
  allowSubdomains: boolean;
  maxAssetBytes: number;
  maxTotalAssetBytes: number;
  downloadedBytes: number;
  playwrightMode: "disabled" | "smart" | "all";
  allowPrivateTestTargets?: boolean;
};

type WorkerConfiguration = {
  jobId: string;
  targetUrl: string;
  profile: "standard" | "deep" | "sitemap" | "focused" | "asset-oriented" | "custom";
  maxPages: number;
  maxDepth: number;
  maxRequests: number;
  maxDurationSeconds: number;
  concurrency: number;
  downloadDelay: number;
  timeoutSeconds: number;
  retryLimit: number;
  maxResponseBytes: number;
  maxAssetBytes: number;
  maxTotalAssetBytes: number;
  allowedDomains: string[];
  allowSubdomains: boolean;
  playwrightMode: "disabled" | "smart" | "all";
  allowPrivateTestTargets?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function integerValue(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : fallback;
}

export function resolveScrapyRepositoryRoot(
  configuredPath: string | undefined = process.env.SCRAPY_MIAW_REPOSITORY,
  cwd = process.cwd()
): string {
  const workspaceRoot = /[\\/]apps[\\/]api$/.test(cwd) ? path.resolve(cwd, "../..") : cwd;
  return configuredPath
    ? path.resolve(workspaceRoot, configuredPath)
    : path.resolve(workspaceRoot, "..", "scrapy-2.20.0");
}

function snakeConfiguration(input: WorkerConfiguration): Record<string, unknown> {
  return {
    job_id: input.jobId,
    target_url: input.targetUrl,
    profile: input.profile,
    max_pages: input.maxPages,
    max_depth: input.maxDepth,
    max_requests: input.maxRequests,
    max_duration_seconds: input.maxDurationSeconds,
    concurrency: input.concurrency,
    download_delay: input.downloadDelay,
    timeout_seconds: input.timeoutSeconds,
    retry_limit: input.retryLimit,
    max_response_bytes: input.maxResponseBytes,
    max_asset_bytes: input.maxAssetBytes,
    max_total_asset_bytes: input.maxTotalAssetBytes,
    allowed_domains: input.allowedDomains,
    allow_subdomains: input.allowSubdomains,
    playwright_mode: input.playwrightMode,
    allow_private_test_targets: input.allowPrivateTestTargets === true
  };
}

export class WorkerManager {
  private readonly processes = new Map<string, ProcessRecord>();
  private readonly forceTerminateTimeoutMs = 5000;
  private browser: Browser | null = null;

  constructor(
    private readonly repositoryRoot = resolveScrapyRepositoryRoot(),
    private readonly pythonExecutable = process.env.SCRAPY_MIAW_PYTHON ?? "python"
  ) {}

  start(
    database: Database,
    projectId: string,
    run: CrawlRun,
    configuration: WorkerConfiguration
  ): void {
    if (this.processes.has(run.id)) return;

    const child = spawn(
      this.pythonExecutable,
      ["-m", "scrapy_miaw", "--config-json", JSON.stringify(snakeConfiguration(configuration))],
      {
        cwd: this.repositoryRoot,
        env: { ...process.env, PYTHONUNBUFFERED: "1" },
        shell: false,
        stdio: ["ignore", "pipe", "pipe"]
      }
    );
    const record: ProcessRecord = {
      child,
      stderr: [],
      terminalEventReceived: false,
      allowedDomains: configuration.allowedDomains,
      allowSubdomains: configuration.allowSubdomains,
      maxAssetBytes: configuration.maxAssetBytes,
      maxTotalAssetBytes: configuration.maxTotalAssetBytes,
      downloadedBytes: 0,
      playwrightMode: configuration.playwrightMode
    };
    this.processes.set(run.id, record);

    let stdoutBuffer = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBuffer += chunk.toString("utf8");
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const event = parseWorkerEventLine(line);
          this.handleEvent(database, projectId, run.id, event, record);
        } catch (error) {
          const message = error instanceof Error ? error.message : "MALFORMED_WORKER_EVENT";
          database.updateCrawlRun(run.id, {
            status: "failed",
            completedAt: new Date().toISOString(),
            error: message
          });
          record.terminalEventReceived = true;
        }
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      record.stderr.push(chunk.toString("utf8").slice(-4000));
      if (record.stderr.join("").length > 32000) record.stderr.shift();
    });
    child.on("error", (error: Error) => {
      if (!record.terminalEventReceived) {
        database.updateCrawlRun(run.id, {
          status: "failed",
          completedAt: new Date().toISOString(),
          error: `WORKER_START_FAILED: ${error.message}`
        });
        record.terminalEventReceived = true;
      }
      this.processes.delete(run.id);
    });
    child.on("close", (code: number | null) => {
      if (!record.terminalEventReceived) {
        const existing = database.getCrawlRun(run.id);
        if (existing?.status === "pending" || existing?.status === "running") {
          const stderr = record.stderr.join("").trim();
          database.updateCrawlRun(run.id, {
            status: "failed",
            completedAt: new Date().toISOString(),
            error: stderr
              ? `WORKER_EXITED_BEFORE_COMPLETION (${code ?? "unknown"}): ${stderr.slice(-1000)}`
              : `WORKER_EXITED_BEFORE_COMPLETION (${code ?? "unknown"})`
          });
        }
      }
      this.processes.delete(run.id);
      if (this.processes.size === 0) {
        void this.browser?.close();
        this.browser = null;
      }
    });
  }

  cancel(runId: string, database?: Database): boolean {
    const record = this.processes.get(runId);
    if (!record) return false;
    record.terminalEventReceived = true;
    if (database) {
      database.updateCrawlRun(runId, {
        status: "cancelled",
        completedAt: new Date().toISOString(),
        error: null
      });
    }
    record.child.kill("SIGTERM");
    setTimeout(() => {
      if (record.child.exitCode === null) {
        if (process.platform === "win32") {
          spawn("taskkill", ["/PID", String(record.child.pid), "/T", "/F"], {
            shell: false,
            stdio: "ignore"
          });
        } else {
          record.child.kill("SIGKILL");
        }
      }
    }, this.forceTerminateTimeoutMs);
    return true;
  }

  private resolveChromiumExecutable(): string | undefined {
    const configured = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
    if (configured && fs.existsSync(configured)) return configured;
    const root = path.join(os.homedir(), "AppData", "Local", "ms-playwright");
    if (!fs.existsSync(root)) return undefined;
    const candidates = fs.readdirSync(root).filter((name) => name.startsWith("chromium-")).sort().reverse();
    for (const directory of candidates) {
      const executable = path.join(root, directory, "chrome-win64", "chrome.exe");
      if (fs.existsSync(executable)) return executable;
    }
    return undefined;
  }

  private async enrichPage(
    database: Database,
    runId: string,
    crawledPageId: string,
    finalUrl: string,
    record: ProcessRecord,
    payload: Record<string, unknown>
  ): Promise<void> {
    if (record.playwrightMode === "disabled") return;
    if (record.playwrightMode === "smart"
      && integerValue(payload.html_bytes) >= 2000
      && stringValue(payload.title) !== "(untitled)") {
      return;
    }
    try {
      const target = await assertPublicHttpUrl(finalUrl);
      if (!this.hostnameIsAllowed(target.hostname, record)) return;
      if (!this.browser) {
        this.browser = await chromium.launch({
          headless: true,
          executablePath: this.resolveChromiumExecutable()
        });
      }
      const context = await this.browser.newContext({
        viewport: { width: 1440, height: 900 },
        acceptDownloads: false,
        javaScriptEnabled: true
      });
      await context.route("**/*", async (route) => {
        try {
          const requestUrl = new URL(route.request().url());
          if (!this.hostnameIsAllowed(requestUrl.hostname, record)) {
            await route.abort("blockedbyclient");
            return;
          }
          await assertPublicHttpUrl(requestUrl.toString());
          await route.continue();
        } catch {
          await route.abort("blockedbyclient");
        }
      });
      const page = await context.newPage();
      await page.goto(target.toString(), {
        waitUntil: "domcontentloaded",
        timeout: config.crawlerTimeoutMs
      });
      const screenshotPath = path.join(
        config.artifactsPath,
        `${runId}-${crawlPageKey(finalUrl)}.png`
      );
      const domSnapshotPath = path.join(
        config.artifactsPath,
        `${runId}-${crawlPageKey(finalUrl)}.html`
      );
      await page.screenshot({ path: screenshotPath, fullPage: false, timeout: config.crawlerTimeoutMs });
      fs.writeFileSync(domSnapshotPath, await page.content(), "utf8");
      database.updateCrawledPage(crawledPageId, {
        screenshotPath,
        domSnapshotPath
      });
      await context.close();
    } catch {
      return;
    }
  }

  private async downloadAsset(
    database: Database,
    runId: string,
    assetId: string,
    url: string,
    sourcePage: string,
    record: ProcessRecord
  ): Promise<void> {
    try {
      let target = await assertPublicHttpUrl(url);
      if (!this.hostnameIsAllowed(target.hostname, record)) {
        database.updateCrawlAsset(assetId, {
          downloadStatus: "blocked",
          errorMessage: "DOMAIN_NOT_ALLOWED"
        });
        return;
      }
      let response: Response | null = null;
      for (let redirectCount = 0; redirectCount <= 5; redirectCount++) {
        const candidate = await assertPublicHttpUrl(target.toString());
        if (!this.hostnameIsAllowed(candidate.hostname, record)) {
          database.updateCrawlAsset(assetId, {
            downloadStatus: "blocked",
            errorMessage: "DOMAIN_NOT_ALLOWED"
          });
          return;
        }
        const current = await fetch(candidate, {
          redirect: "manual",
          signal: AbortSignal.timeout(config.crawlerResourceTimeoutMs)
        });
        if (current.status >= 300 && current.status < 400) {
          const location = current.headers.get("location");
          if (!location) break;
          if (redirectCount === 5) {
            database.updateCrawlAsset(assetId, {
              downloadStatus: "failed",
              httpStatus: current.status,
              errorMessage: "TOO_MANY_REDIRECTS"
            });
            return;
          }
          target = new URL(location, candidate);
          continue;
        }
        response = current;
        break;
      }
      if (!response) {
        database.updateCrawlAsset(assetId, {
          downloadStatus: "failed",
          errorMessage: "ASSET_RESPONSE_UNAVAILABLE"
        });
        return;
      }
      if (!response.ok) {
        database.updateCrawlAsset(assetId, {
          downloadStatus: "failed",
          httpStatus: response.status,
          errorMessage: `HTTP_${response.status}`
        });
        return;
      }

      const contentLength = Number(response.headers.get("content-length"));
      if (Number.isSafeInteger(contentLength) && contentLength > record.maxAssetBytes) {
        database.updateCrawlAsset(assetId, {
          downloadStatus: "skipped",
          httpStatus: response.status,
          errorMessage: "ASSET_TOO_LARGE"
        });
        return;
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > record.maxAssetBytes) {
        database.updateCrawlAsset(assetId, {
          downloadStatus: "skipped",
          httpStatus: response.status,
          errorMessage: "ASSET_TOO_LARGE"
        });
        return;
      }
      if (record.downloadedBytes + bytes.byteLength > record.maxTotalAssetBytes) {
        database.updateCrawlAsset(assetId, {
          downloadStatus: "skipped",
          httpStatus: response.status,
          errorMessage: "TOTAL_ASSET_LIMIT_REACHED"
        });
        return;
      }

      fs.mkdirSync(path.join(config.artifactsPath, `${runId}-assets`), { recursive: true });
      const storagePath = crawlAssetPath(
        config.artifactsPath,
        runId,
        crawlPageKey(sourcePage || target.toString()),
        target.toString()
      );
      fs.mkdirSync(path.dirname(storagePath), { recursive: true });
      fs.writeFileSync(storagePath, bytes);
      record.downloadedBytes += bytes.byteLength;
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const duplicate = database.getCrawlAssetBySha256(runId, sha256);
      const mimeType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() || null;
      database.updateCrawlAsset(assetId, {
        finalUrl: target.toString(),
        mimeType,
        httpStatus: response.status,
        sizeBytes: bytes.byteLength,
        lastAttemptedAt: new Date().toISOString(),
        retryCount: 0,
        downloadStatus: "downloaded",
        storagePath,
        sha256,
        duplicateOfId: duplicate?.id === assetId ? null : duplicate?.id ?? null,
        errorMessage: null
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "ASSET_DOWNLOAD_FAILED";
      database.updateCrawlAsset(assetId, {
        downloadStatus: "failed",
        lastAttemptedAt: new Date().toISOString(),
        errorMessage: message.slice(0, 1000)
      });
    }
  }

  private hostnameIsAllowed(hostname: string, record: ProcessRecord): boolean {
    const normalized = hostname.toLowerCase().replace(/\.$/, "");
    return record.allowedDomains.some((domain) => {
      const allowed = domain.toLowerCase().replace(/\.$/, "");
      return normalized === allowed
        || record.allowSubdomains && normalized.endsWith(`.${allowed}`);
    });
  }

  private handleEvent(
    database: Database,
    projectId: string,
    runId: string,
    event: WorkerEvent,
    record: ProcessRecord
  ): void {
    const now = new Date().toISOString();
    const payload = event.payload;
    if (event.eventType === "crawl.started" || event.eventType === "worker.ready") {
      database.updateCrawlRun(runId, { status: "running", startedAt: now, error: null });
      return;
    }
    if (event.eventType === "crawl.progress") {
      database.updateCrawlRun(runId, { pagesCrawled: integerValue(payload.pages_crawled) });
      return;
    }
    if (event.eventType === "page.extracted" && isRecord(payload)) {
      const finalUrl = stringValue(payload.final_url);
      if (!finalUrl) return;
      const assetUrls = Array.isArray(payload.asset_urls)
        ? payload.asset_urls.filter((item): item is string => typeof item === "string")
        : [];
      const crawledPage = database.addCrawledPage({
        runId,
        url: finalUrl,
        title: stringValue(payload.title) ?? "(untitled)",
        statusCode: integerValue(payload.status_code, -1) >= 0
          ? integerValue(payload.status_code)
          : null,
        crawlError: null,
        inaccessibleStylesheets: [],
        discoveryLimitsReached: [],
        interactionDiscoveryRan: false,
        interactionCount: 0,
        depth: integerValue(payload.depth),
        htmlBytes: integerValue(payload.html_bytes),
        screenshotPath: null,
        domSnapshotPath: null,
        stylesheetUrls: assetUrls.filter((url) => /\.css(?:$|[?#])/i.test(url)),
        scriptUrls: assetUrls.filter((url) => /\.(?:m?js)(?:$|[?#])/i.test(url)),
        assetUrls,
        extractedCss: [],
        downloadedAssets: 0,
        crawledAt: now
      });
      database.updateCrawlRun(runId, {
        pagesCrawled: database.listCrawledPages(runId).length
      });
      void this.enrichPage(database, runId, crawledPage.id, finalUrl, record, payload);
      return;
    }
    if (event.eventType === "asset.discovered" && isRecord(payload)) {
      const url = stringValue(payload.url);
      if (!url) return;
      let canonicalUrl = url;
      try {
        const parsed = new URL(url);
        parsed.hash = "";
        canonicalUrl = parsed.toString();
      } catch {
        return;
      }
      const identity = identifyAsset(canonicalUrl);
      const pathname = new URL(canonicalUrl).pathname;
      const filename = decodeURIComponent(pathname.split("/").filter(Boolean).pop() ?? "") || null;
      const extension = filename?.includes(".")
        ? filename.slice(filename.lastIndexOf(".") + 1).toLowerCase().replace(/[^a-z0-9]/g, "") || null
        : null;
      const asset = database.registerCrawlAsset({
        projectId,
        runId,
        url,
        canonicalUrl,
        category: identity.category,
        filename,
        extension,
        sourcePage: stringValue(payload.source_page) ?? "",
        discoveryMethod: stringValue(payload.discovery_method) ?? "scrapy"
      });
      void this.downloadAsset(database, runId, asset.id, canonicalUrl,
        stringValue(payload.source_page) ?? "", record);
      return;
    }
    if (event.eventType === "crawl.completed") {
      record.terminalEventReceived = true;
      const stats = isRecord(payload.stats) ? payload.stats : {};
      const pagesCrawled = integerValue(stats.item_scraped_count)
        || database.listCrawledPages(runId).length;
      database.updateCrawlRun(runId, {
        status: "completed",
        completedAt: now,
        pagesCrawled,
        error: null
      });
      return;
    }
    if (event.eventType === "crawl.cancelled") {
      record.terminalEventReceived = true;
      database.updateCrawlRun(runId, {
        status: "cancelled",
        completedAt: now,
        error: null
      });
      return;
    }
    if (event.eventType === "crawl.error" || event.eventType === "worker.error") {
      record.terminalEventReceived = true;
      const message = stringValue(payload.message)
        ?? stringValue(payload.code)
        ?? "SCRAPY_WORKER_ERROR";
      database.updateCrawlRun(runId, {
        status: "failed",
        completedAt: now,
        error: message
      });
    }
  }
}
