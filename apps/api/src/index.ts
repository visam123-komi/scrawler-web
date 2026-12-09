import Fastify from "fastify";
import cors from "@fastify/cors";
import { config } from "./config.js";
import { Database } from "./database.js";
import type {
  AssetCategory,
  AssetDownloadStatus,
  CreateProjectInput,
  CrawlAsset,
  CrawlAssetListResult,
  CrawlAssetSortField,
  SortDirection
} from "@extractor/shared";
import type { CrawlProfile, PlaywrightMode } from "@extractor/shared";
import { WorkerManager } from "./worker-manager.js";
import { assertPublicHttpUrl } from "./url-safety.js";
import { analyzeCrawl } from "./intelligence.js";
import { createReconstructionRun, reconstructProject } from "./reconstruction.js";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { OpenAiCompatibleAdapter } from "./ai.js";
import { createCrawlArchive } from "./crawl-archive.js";

const assetCategories: AssetCategory[] = [
  "image", "font", "stylesheet", "script", "media", "data", "model", "document", "other", "unknown"
];
const assetStatuses: AssetDownloadStatus[] = ["pending", "downloaded", "failed", "skipped", "blocked"];
const assetSortFields: CrawlAssetSortField[] = ["discoveredAt", "filename", "category", "status", "sizeBytes", "mimeType"];
const safePreviewMimeTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/svg+xml",
  "audio/mpeg",
  "audio/mp4",
  "audio/ogg",
  "audio/wav",
  "audio/webm",
  "video/mp4",
  "video/webm",
  "video/ogg"
]);

function isAssetSortField(value: string): value is CrawlAssetSortField {
  return assetSortFields.includes(value as CrawlAssetSortField);
}

function isAssetCategory(value: string): value is AssetCategory {
  return assetCategories.includes(value as AssetCategory);
}

function isAssetStatus(value: string): value is AssetDownloadStatus {
  return assetStatuses.includes(value as AssetDownloadStatus);
}

function parseBoundedInteger(value: string | undefined, fallback: number, max: number): number | null {
  if (value === undefined) return fallback;
  if (!/^(0|[1-9]\d*)$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed <= max ? parsed : null;
}

function toCrawlAssetSummary({ archivePath: _archivePath, storagePath: _storagePath, ...asset }: CrawlAsset) {
  return asset;
}

function resolveStudioFile(outputPath: string, requestedPath: string): string | null {
  if (!requestedPath || requestedPath.includes("\0")) return null;
  const normalized = requestedPath.replaceAll("\\", "/").replace(/^\/+/, "");
  if (normalized.startsWith("../") || normalized.includes("/../") || normalized.includes("node_modules/") || normalized.startsWith("dist/")) return null;
  const root = path.resolve(outputPath);
  const resolved = path.resolve(root, normalized);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) return null;
  return resolved;
}

function runStudioBuild(outputPath: string): Promise<{ success: boolean; output: string }> {
  return new Promise((resolve) => {
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    let output = "";
    const child = spawn(npm, ["run", "build"], {
      cwd: outputPath,
      env: process.env,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.on("error", (error: Error) => resolve({ success: false, output: error.message }));
    child.on("close", (code: number | null) => resolve({ success: code === 0, output: output.slice(-8000) }));
  });
}

function runGit(outputPath: string, args: string[]): Promise<{ initialized: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn("git", args, {
      cwd: outputPath,
      env: process.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.on("error", (error: Error) => resolve({ initialized: false, output: error.message }));
    child.on("close", (code: number | null) => resolve({
      initialized: code === 0,
      output: output.slice(-8000)
    }));
  });
}

function copyStudioSources(outputPath: string, checkpointDir: string): void {
  fs.mkdirSync(checkpointDir, { recursive: true });
  for (const name of fs.readdirSync(outputPath, { withFileTypes: true })) {
    if (name.name === "node_modules" || name.name === "dist" || name.name === ".checkpoints") continue;
    const source = path.join(outputPath, name.name);
    const target = path.join(checkpointDir, name.name);
    fs.cpSync(source, target, { recursive: true, dereference: true });
  }
}

function restoreStudioSources(checkpointDir: string, outputPath: string): void {
  for (const name of fs.readdirSync(outputPath, { withFileTypes: true })) {
    if (name.name === "node_modules" || name.name === "dist" || name.name === ".checkpoints") continue;
    const target = path.join(outputPath, name.name);
    fs.rmSync(target, { recursive: true, force: true });
  }
  for (const name of fs.readdirSync(checkpointDir, { withFileTypes: true })) {
    if (name.name === "label.txt") continue;
    fs.cpSync(path.join(checkpointDir, name.name), path.join(outputPath, name.name), { recursive: true, dereference: true });
  }
}

async function validateReconstruction(outputPath: string): Promise<{
  output: string;
  issues: Array<{
    severity: "error" | "warning" | "info";
    category: "build" | "html" | "source" | "asset";
    message: string;
    evidence: string;
    suggestion: string;
  }>;
}> {
  const build = await runStudioBuild(outputPath);
  const issues: Array<{
    severity: "error" | "warning" | "info";
    category: "build" | "html" | "source" | "asset";
    message: string;
    evidence: string;
    suggestion: string;
  }> = [];
  if (!build.success) {
    issues.push({
      severity: "error",
      category: "build",
      message: "Reconstruction build failed",
      evidence: build.output.slice(0, 500),
      suggestion: "Fix the reported TypeScript or Vite build error and revalidate."
    });
  }

  const htmlPath = path.join(outputPath, "index.html");
  const html = fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, "utf8") : "";
  if (!/<html[^>]*lang=/i.test(html)) {
    issues.push({
      severity: "warning",
      category: "html",
      message: "HTML root does not declare a language",
      evidence: "index.html is missing an html lang attribute",
      suggestion: "Add an appropriate lang attribute to the html element."
    });
  }
  if (!/<title[\s>]/i.test(html)) {
    issues.push({
      severity: "warning",
      category: "html",
      message: "Document title is missing",
      evidence: "index.html has no title element",
      suggestion: "Add a descriptive title element."
    });
  }

  const sourceFiles: string[] = [];
  const walk = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(absolute);
      else if (/\.(tsx|jsx|html)$/i.test(entry.name)) sourceFiles.push(absolute);
    }
  };
  walk(outputPath);
  let missingAlt = 0;
  for (const file of sourceFiles) {
    const content = fs.readFileSync(file, "utf8");
    missingAlt += (content.match(/<img\b(?![^>]*\balt=)[^>]*>/gi) ?? []).length;
  }
  if (missingAlt > 0) {
    issues.push({
      severity: "warning",
      category: "source",
      message: `${missingAlt} image element(s) may be missing alt text`,
      evidence: `${missingAlt} img tag(s) without an alt attribute`,
      suggestion: "Add meaningful alt text or alt=\"\" for decorative images."
    });
  }
  if (issues.length === 0) {
    issues.push({
      severity: "info",
      category: "build",
      message: "Core build and static checks passed",
      evidence: "Build completed and baseline HTML/source checks found no issue",
      suggestion: "Continue with visual and interaction testing."
    });
  }
  return { output: build.output, issues };
}

export function buildServer(database = new Database(config.databasePath), artifactsPath = config.artifactsPath) {
  const app = Fastify({
    logger: { level: config.logLevel }
  });

  app.register(cors, { origin: config.corsOrigin });
  const workerManager = new WorkerManager();

  app.get("/api/health", async () => ({
    status: "ok",
    database: "connected",
    timestamp: new Date().toISOString()
  }));

  app.get("/api/projects", async () => ({ projects: database.listProjectsWithSummary() }));

  app.get<{ Params: { id: string } }>("/api/projects/:id", async (request, reply) => {
    const project = database.getProject(request.params.id);
    if (!project) {
      return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND", message: "Project not found" } });
    }
    return { project };
  });

  app.post<{ Body: CreateProjectInput }>("/api/projects", async (request, reply) => {
    const { name, targetUrl } = request.body ?? {};
    if (!name?.trim() || name.trim().length > 120) {
      return reply.code(400).send({ error: { code: "INVALID_NAME", message: "Name must be 1–120 characters" } });
    }
    let url: URL;
    try {
      url = new URL(targetUrl);
    } catch {
      return reply.code(400).send({ error: { code: "INVALID_URL", message: "Enter a valid absolute URL" } });
    }
    if (!["http:", "https:"].includes(url.protocol)) {
      return reply.code(400).send({ error: { code: "INVALID_PROTOCOL", message: "Only HTTP and HTTPS URLs are allowed" } });
    }
    const project = database.createProject({ name: name.trim(), targetUrl: url.toString() });
    return reply.code(201).send({ project });
  });

  app.delete<{ Params: { id: string } }>("/api/projects/:id", async (request, reply) => {
    if (!database.deleteProject(request.params.id)) {
      return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND", message: "Project not found" } });
    }
    return reply.code(204).send();
  });

  app.post<{
    Params: { id: string };
    Body: {
      maxPages?: number;
      maxDepth?: number;
      profile?: CrawlProfile;
      allowedDomains?: string[];
      allowSubdomains?: boolean;
      playwrightMode?: PlaywrightMode;
    };
  }>(
    "/api/projects/:id/crawl",
    async (request, reply) => {
      const project = database.getProject(request.params.id);
      if (!project) {
        return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND", message: "Project not found" } });
      }
      try {
        await assertPublicHttpUrl(project.targetUrl);
      } catch (error) {
        const code = error instanceof Error ? error.message : "UNSAFE_URL";
        return reply.code(400).send({ error: { code, message: "Target is not an authorized public HTTP destination" } });
      }
      const maxPages = Math.min(Math.max(Number(request.body?.maxPages ?? 100), 1), 100);
      const maxDepth = Math.min(Math.max(Number(request.body?.maxDepth ?? 5), 0), 5);
      const profiles: CrawlProfile[] = [
        "standard",
        "deep",
        "sitemap",
        "focused",
        "asset-oriented",
        "custom"
      ];
      const profile = request.body?.profile ?? "deep";
      if (!profiles.includes(profile)) {
        return reply.code(400).send({
          error: { code: "INVALID_CRAWL_PROFILE", message: "Unknown crawl profile" }
        });
      }
      const playwrightMode = request.body?.playwrightMode ?? "all";
      if (!["disabled", "smart", "all"].includes(playwrightMode)) {
        return reply.code(400).send({
          error: { code: "INVALID_PLAYWRIGHT_MODE", message: "Unknown Playwright mode" }
        });
      }
      const target = new URL(project.targetUrl);
      const requestedDomains = request.body?.allowedDomains ?? [target.hostname];
      if (
        !Array.isArray(requestedDomains)
        || requestedDomains.length > 32
        || requestedDomains.some((domain) =>
          typeof domain !== "string"
          || !domain.trim()
          || domain.includes("://")
          || domain.includes("/")
        )
      ) {
        return reply.code(400).send({
          error: { code: "INVALID_ALLOWED_DOMAINS", message: "Allowed domains must be hostnames" }
        });
      }
      const run = database.createCrawlRun(project.id, maxPages, maxDepth);
      workerManager.start(database, project.id, run, {
        jobId: run.id,
        targetUrl: project.targetUrl,
        profile,
        maxPages,
        maxDepth,
        maxRequests: Math.max(maxPages * 10, 100),
        maxDurationSeconds: 900,
        concurrency: 2,
        downloadDelay: 0,
        timeoutSeconds: 30,
        retryLimit: 2,
        maxResponseBytes: 10 * 1024 * 1024,
        maxAssetBytes: 100 * 1024 * 1024,
        maxTotalAssetBytes: 1024 * 1024 * 1024,
        allowedDomains: requestedDomains.map((domain) => domain.toLowerCase().replace(/\.$/, "")),
        allowSubdomains: request.body?.allowSubdomains !== false,
        playwrightMode
      });
      return reply.code(202).send({ run });
    }
  );

  app.get<{ Params: { id: string } }>("/api/projects/:id/crawl-runs", async (request, reply) => {
    if (!database.getProject(request.params.id)) {
      return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND", message: "Project not found" } });
    }
    return { runs: database.listCrawlRuns(request.params.id) };
  });

  app.get<{ Params: { id: string } }>("/api/crawl-runs/:id", async (request, reply) => {
    const run = database.getCrawlRun(request.params.id);
    if (!run) {
      return reply.code(404).send({ error: { code: "CRAWL_RUN_NOT_FOUND", message: "Crawl run not found" } });
    }
    return { run, pages: database.listCrawledPages(run.id) };
  });

  app.get<{
    Params: { id: string };
    Querystring: {
      category?: string;
      limit?: string;
      offset?: string;
      status?: string;
      mime?: string;
      sourcePage?: string;
      sortBy?: string;
      sortDir?: string;
    };
  }>("/api/crawl-runs/:id/assets", async (request, reply) => {
    const run = database.getCrawlRun(request.params.id);
    if (!run) {
      return reply.code(404).send({ error: { code: "CRAWL_RUN_NOT_FOUND", message: "Crawl run not found" } });
    }

    const limit = parseBoundedInteger(request.query.limit, 100, 250);
    if (limit === null || limit < 1) {
      return reply.code(400).send({ error: { code: "INVALID_ASSET_LIMIT", message: "Limit must be an integer from 1 to 250" } });
    }
    const offset = parseBoundedInteger(request.query.offset, 0, 1_000_000);
    if (offset === null) {
      return reply.code(400).send({ error: { code: "INVALID_ASSET_OFFSET", message: "Offset must be an integer from 0 to 1000000" } });
    }
    if (request.query.category !== undefined && !isAssetCategory(request.query.category)) {
      return reply.code(400).send({ error: { code: "INVALID_ASSET_CATEGORY", message: "Unknown asset category" } });
    }
    if (request.query.status !== undefined && !isAssetStatus(request.query.status)) {
      return reply.code(400).send({ error: { code: "INVALID_ASSET_STATUS", message: "Unknown asset download status" } });
    }
    if (request.query.sortBy !== undefined && !isAssetSortField(request.query.sortBy)) {
      return reply.code(400).send({ error: { code: "INVALID_ASSET_SORT", message: "Unknown asset sort field" } });
    }
    const sortDir: SortDirection | undefined = request.query.sortDir === "desc"
      ? "desc"
      : request.query.sortDir === "asc"
        ? "asc"
        : undefined;
    if (request.query.sortDir !== undefined && sortDir === undefined) {
      return reply.code(400).send({ error: { code: "INVALID_ASSET_SORT_DIR", message: "Sort direction must be asc or desc" } });
    }

    const mime = request.query.mime?.trim();
    const sourcePage = request.query.sourcePage?.trim();
    const filters = {
      limit,
      offset,
      ...(request.query.category ? { category: request.query.category } : {}),
      ...(request.query.status ? { status: request.query.status } : {}),
      ...(mime ? { mime } : {}),
      ...(sourcePage ? { sourcePage } : {}),
      ...(request.query.sortBy ? { sortBy: request.query.sortBy } : {}),
      ...(sortDir ? { sortDir } : {})
    };
    const result: CrawlAssetListResult = {
      assets: database.listCrawlAssets(run.id, filters).map(toCrawlAssetSummary),
      report: database.getCrawlAssetReport(run.id),
      pagination: {
        limit,
        offset,
        total: database.countCrawlAssets(run.id, filters)
      }
    };
    return result;
  });

  app.get<{ Params: { id: string; assetId: string } }>("/api/crawl-runs/:id/assets/:assetId/content", async (request, reply) => {
    const asset = database.getCrawlAssetById(request.params.id, request.params.assetId);
    if (!asset) {
      return reply.code(404).send({ error: { code: "ASSET_NOT_FOUND", message: "Asset not found" } });
    }
    if (asset.downloadStatus !== "downloaded" || !asset.storagePath) {
      return reply.code(404).send({ error: { code: "ASSET_CONTENT_UNAVAILABLE", message: "Asset content is not available" } });
    }
    const mime = (asset.mimeType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!safePreviewMimeTypes.has(mime)) {
      return reply.code(415).send({ error: { code: "UNSUPPORTED_PREVIEW_TYPE", message: "Preview is only available for supported image, SVG, audio, and video assets" } });
    }
    const root = path.resolve(artifactsPath);
    const resolved = path.resolve(asset.storagePath);
    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
      return reply.code(403).send({ error: { code: "INVALID_ASSET_PATH", message: "Asset path is outside artifacts root" } });
    }
    if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
      return reply.code(404).send({ error: { code: "ASSET_FILE_MISSING", message: "Asset file not found on disk" } });
    }
    reply.header("Content-Type", mime);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Content-Security-Policy", "default-src 'none'; sandbox");
    return reply.send(fs.readFileSync(resolved));
  });

  app.get<{ Params: { id: string } }>("/api/crawl-runs/:id/archive.zip", async (request, reply) => {
    const run = database.getCrawlRun(request.params.id);
    if (!run) {
      return reply.code(404).send({ error: { code: "CRAWL_RUN_NOT_FOUND", message: "Crawl run not found" } });
    }
    if (run.status === "pending" || run.status === "running") {
      return reply.code(409).send({ error: { code: "RUN_IN_PROGRESS", message: "Wait for the crawl to finish before exporting its archive" } });
    }
    const archive = await createCrawlArchive(
      run,
      database.listCrawledPages(run.id),
      artifactsPath,
      database.listCrawlAssets(run.id),
      database.getCrawlAssetReport(run.id)
    );
    reply
      .header("Content-Type", "application/zip")
      .header("Content-Disposition", `attachment; filename="scrawler-crawl-${run.id}.zip"`);
    return reply.send(archive);
  });

  app.post<{ Params: { id: string } }>("/api/crawl-runs/:id/analyze", async (request, reply) => {
    const run = database.getCrawlRun(request.params.id);
    if (!run) {
      return reply.code(404).send({ error: { code: "CRAWL_RUN_NOT_FOUND", message: "Crawl run not found" } });
    }
    if (run.status !== "completed") {
      return reply.code(409).send({ error: { code: "RUN_NOT_COMPLETED", message: "Analysis requires a completed crawl run" } });
    }
    const report = analyzeCrawl(run.id, database.listCrawledPages(run.id));
    const evidence = report.evidence.map((item) => ({ ...item, reportId: report.id }));
    database.saveAnalysisReport({ ...report, evidence });
    return reply.code(201).send({ report: database.getAnalysisReport(run.id) });
  });

  app.get<{ Params: { id: string } }>("/api/crawl-runs/:id/analysis", async (request, reply) => {
    const report = database.getAnalysisReport(request.params.id);
    if (!report) {
      return reply.code(404).send({ error: { code: "ANALYSIS_NOT_FOUND", message: "No analysis report exists for this crawl run" } });
    }
    return { report };
  });

  app.post<{ Params: { id: string } }>("/api/crawl-runs/:id/cancel", async (request, reply) => {
    const run = database.getCrawlRun(request.params.id);
    if (!run) {
      return reply.code(404).send({ error: { code: "CRAWL_RUN_NOT_FOUND", message: "Crawl run not found" } });
    }
    if (run.status !== "pending" && run.status !== "running") {
      return reply.code(409).send({ error: { code: "RUN_NOT_ACTIVE", message: "Crawl run is not active" } });
    }
    if (!workerManager.cancel(run.id, database)) {
      database.updateCrawlRun(run.id, { status: "cancelled", completedAt: new Date().toISOString() });
    }
    return { run: database.getCrawlRun(run.id) };
  });

  app.post<{ Params: { id: string } }>("/api/crawl-runs/:id/reconstruct", async (request, reply) => {
    const run = database.getCrawlRun(request.params.id);
    if (!run) {
      return reply.code(404).send({ error: { code: "CRAWL_RUN_NOT_FOUND", message: "Crawl run not found" } });
    }
    if (run.status !== "completed") {
      return reply.code(409).send({ error: { code: "RUN_NOT_COMPLETED", message: "Reconstruction requires a completed crawl run" } });
    }
    const report = database.getAnalysisReport(run.id);
    if (!report) {
      return reply.code(409).send({ error: { code: "ANALYSIS_NOT_FOUND", message: "Generate analysis before reconstruction" } });
    }
    const reconstruction = database.createReconstructionRun(run.id);
    database.updateReconstructionRun(reconstruction.id, { status: "building" });
    void reconstructProject(reconstruction, database.listCrawledPages(run.id), report, config.artifactsPath)
      .then((result) => {
        database.updateReconstructionRun(reconstruction.id, {
          status: "completed",
          outputPath: result.outputPath,
          buildOutput: result.buildOutput,
          error: null,
          completedAt: new Date().toISOString()
        });
        database.addNotification("success", "Reconstruction completed", "A React/Vite reconstruction build completed.");
      })
      .catch((error: unknown) => {
        database.updateReconstructionRun(reconstruction.id, {
          status: "failed",
          error: error instanceof Error ? error.message : "Reconstruction failed",
          completedAt: new Date().toISOString()
        });
        database.addNotification("warning", "Reconstruction failed", "The reconstruction build reported an error.");
      });
    return reply.code(202).send({ reconstruction: database.getReconstructionRun(reconstruction.id) });
  });

  app.get<{ Params: { id: string } }>("/api/crawl-runs/:id/reconstructions", async (request, reply) => {
    if (!database.getCrawlRun(request.params.id)) {
      return reply.code(404).send({ error: { code: "CRAWL_RUN_NOT_FOUND", message: "Crawl run not found" } });
    }
    return { reconstructions: database.listReconstructionRuns(request.params.id) };
  });

  app.get<{ Params: { reconstructionId: string } }>("/api/reconstructions/:reconstructionId/files", async (request, reply) => {
    const reconstruction = database.getReconstructionRun(request.params.reconstructionId);
    if (!reconstruction?.outputPath) {
      return reply.code(404).send({ error: { code: "RECONSTRUCTION_NOT_FOUND", message: "Reconstruction is unavailable" } });
    }
    if (!fs.existsSync(reconstruction.outputPath)) {
      return reply.code(404).send({ error: { code: "OUTPUT_NOT_FOUND", message: "Reconstruction output does not exist" } });
    }
    const files: Array<{ path: string; size: number }> = [];
    const walk = (directory: string) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) walk(absolute);
        else files.push({ path: path.relative(reconstruction.outputPath!, absolute).replaceAll("\\", "/"), size: fs.statSync(absolute).size });
      }
    };
    walk(reconstruction.outputPath);
    return { files };
  });

  app.get<{ Params: { reconstructionId: string }; Querystring: { path: string } }>(
    "/api/reconstructions/:reconstructionId/file",
    async (request, reply) => {
      const reconstruction = database.getReconstructionRun(request.params.reconstructionId);
      if (!reconstruction?.outputPath) {
        return reply.code(404).send({ error: { code: "RECONSTRUCTION_NOT_FOUND", message: "Reconstruction is unavailable" } });
      }
      const result = resolveStudioFile(reconstruction.outputPath, request.query.path);
      if (!result) return reply.code(400).send({ error: { code: "INVALID_FILE_PATH", message: "File path is invalid" } });
      if (!fs.existsSync(result)) return reply.code(404).send({ error: { code: "FILE_NOT_FOUND", message: "File not found" } });
      return { path: request.query.path, content: fs.readFileSync(result, "utf8") };
    }
  );

  app.put<{ Params: { reconstructionId: string }; Body: { path: string; content: string } }>(
    "/api/reconstructions/:reconstructionId/file",
    async (request, reply) => {
      const reconstruction = database.getReconstructionRun(request.params.reconstructionId);
      if (!reconstruction?.outputPath) {
        return reply.code(404).send({ error: { code: "RECONSTRUCTION_NOT_FOUND", message: "Reconstruction is unavailable" } });
      }
      if (typeof request.body?.path !== "string" || typeof request.body?.content !== "string") {
        return reply.code(400).send({ error: { code: "INVALID_FILE", message: "A file path and content are required" } });
      }
      const result = resolveStudioFile(reconstruction.outputPath, request.body.path);
      if (!result) return reply.code(400).send({ error: { code: "INVALID_FILE_PATH", message: "File path is invalid" } });
      if (!fs.existsSync(path.dirname(result))) return reply.code(404).send({ error: { code: "FILE_NOT_FOUND", message: "File not found" } });
      fs.writeFileSync(result, request.body.content, "utf8");
      return { path: request.body.path, size: Buffer.byteLength(request.body.content) };
    }
  );

  app.post<{ Params: { reconstructionId: string } }>("/api/reconstructions/:reconstructionId/build", async (request, reply) => {
    const reconstruction = database.getReconstructionRun(request.params.reconstructionId);
    if (!reconstruction?.outputPath || !fs.existsSync(reconstruction.outputPath)) {
      return reply.code(404).send({ error: { code: "RECONSTRUCTION_NOT_FOUND", message: "Reconstruction output is unavailable" } });
    }
    const result = await runStudioBuild(reconstruction.outputPath);
    if (!result.success) {
      database.updateReconstructionRun(reconstruction.id, { status: "failed", error: result.output, completedAt: new Date().toISOString() });
      return reply.code(422).send({ success: false, output: result.output });
    }
    database.updateReconstructionRun(reconstruction.id, { status: "completed", buildOutput: result.output, error: null, completedAt: new Date().toISOString() });
    return { success: true, output: result.output };
  });

  app.get<{ Params: { reconstructionId: string } }>("/api/reconstructions/:reconstructionId/checkpoints", async (request, reply) => {
    const reconstruction = database.getReconstructionRun(request.params.reconstructionId);
    if (!reconstruction?.outputPath) {
      return reply.code(404).send({ error: { code: "RECONSTRUCTION_NOT_FOUND", message: "Reconstruction is unavailable" } });
    }
    const checkpointDir = path.join(reconstruction.outputPath, ".checkpoints");
    if (!fs.existsSync(checkpointDir)) return { checkpoints: [] };
    const checkpoints = fs.readdirSync(checkpointDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({
        id: entry.name,
        reconstructionId: reconstruction.id,
        label: fs.existsSync(path.join(checkpointDir, entry.name, "label.txt"))
          ? fs.readFileSync(path.join(checkpointDir, entry.name, "label.txt"), "utf8")
          : entry.name,
        createdAt: fs.statSync(path.join(checkpointDir, entry.name)).birthtime.toISOString()
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { checkpoints };
  });

  app.post<{ Params: { reconstructionId: string }; Body: { label?: string } }>("/api/reconstructions/:reconstructionId/checkpoints", async (request, reply) => {
    const reconstruction = database.getReconstructionRun(request.params.reconstructionId);
    if (!reconstruction?.outputPath || !fs.existsSync(reconstruction.outputPath)) {
      return reply.code(404).send({ error: { code: "RECONSTRUCTION_NOT_FOUND", message: "Reconstruction is unavailable" } });
    }
    const id = randomUUID();
    const checkpointDir = path.join(reconstruction.outputPath, ".checkpoints", id);
    copyStudioSources(reconstruction.outputPath, checkpointDir);
    fs.writeFileSync(path.join(checkpointDir, "label.txt"), (request.body?.label ?? "Manual checkpoint").slice(0, 120), "utf8");
    return reply.code(201).send({
      checkpoint: {
        id,
        reconstructionId: reconstruction.id,
        label: fs.readFileSync(path.join(checkpointDir, "label.txt"), "utf8"),
        createdAt: fs.statSync(checkpointDir).birthtime.toISOString()
      }
    });
  });

  app.post<{ Params: { reconstructionId: string; checkpointId: string } }>("/api/reconstructions/:reconstructionId/checkpoints/:checkpointId/restore", async (request, reply) => {
    const reconstruction = database.getReconstructionRun(request.params.reconstructionId);
    if (!reconstruction?.outputPath || !fs.existsSync(reconstruction.outputPath)) {
      return reply.code(404).send({ error: { code: "RECONSTRUCTION_NOT_FOUND", message: "Reconstruction is unavailable" } });
    }
    const checkpointDir = path.join(reconstruction.outputPath, ".checkpoints", request.params.checkpointId);
    if (!fs.existsSync(checkpointDir)) return reply.code(404).send({ error: { code: "CHECKPOINT_NOT_FOUND", message: "Checkpoint not found" } });
    restoreStudioSources(checkpointDir, reconstruction.outputPath);
    return { restored: true, checkpointId: request.params.checkpointId };
  });

  app.post<{ Params: { reconstructionId: string } }>("/api/reconstructions/:reconstructionId/validate", async (request, reply) => {
    const reconstruction = database.getReconstructionRun(request.params.reconstructionId);
    if (!reconstruction?.outputPath || !fs.existsSync(reconstruction.outputPath)) {
      return reply.code(404).send({ error: { code: "RECONSTRUCTION_NOT_FOUND", message: "Reconstruction output is unavailable" } });
    }
    const validation = database.createValidationRun(reconstruction.id);
    database.updateValidationRun(validation.id, { status: "running" });
    void validateReconstruction(reconstruction.outputPath)
      .then((result) => {
        const score = Math.max(0, 100 - result.issues.reduce((total, issue) =>
          total + (issue.severity === "error" ? 20 : issue.severity === "warning" ? 8 : 3), 0));
        database.updateValidationRun(validation.id, {
          status: "completed",
          score,
          issues: result.issues,
          buildOutput: result.output,
          completedAt: new Date().toISOString()
        });
        database.addNotification("success", "Validation completed", `Validation completed with a score of ${score}/100.`);
      })
      .catch((error: unknown) => {
        database.updateValidationRun(validation.id, {
          status: "failed",
          score: 0,
          issues: [{
            severity: "error",
            category: "build",
            message: "Validation could not complete",
            evidence: "Validator process failed",
            suggestion: "Check the reconstruction output and build configuration."
          }],
          buildOutput: error instanceof Error ? error.message : "Validation failed",
          completedAt: new Date().toISOString()
        });
      });
    return reply.code(202).send({ validation: database.getValidationRun(validation.id) });
  });

  app.get<{ Params: { reconstructionId: string } }>("/api/reconstructions/:reconstructionId/validations", async (request, reply) => {
    if (!database.getReconstructionRun(request.params.reconstructionId)) {
      return reply.code(404).send({ error: { code: "RECONSTRUCTION_NOT_FOUND", message: "Reconstruction is unavailable" } });
    }
    return { validations: database.listValidationRuns(request.params.reconstructionId) };
  });

  app.get<{ Querystring: { projectId?: string } }>("/api/ai/status", async (request) => {
    const configured = config.aiProvider === "openai-compatible"
      && Boolean(config.aiApiKey)
      && Boolean(config.aiBaseUrl)
      && Boolean(config.aiModel);
    return {
      status: {
        configured,
        provider: config.aiProvider,
        model: configured ? config.aiModel : null,
        sharingEnabled: false,
        budgetTokens: config.aiProjectBudgetTokens,
        usageTokens: database.getAiUsage(request.query.projectId)
      }
    };
  });

  app.get<{ Querystring: { projectId?: string } }>("/api/ai/tasks", async (request) => ({
    tasks: database.listAiTasks(request.query.projectId)
  }));

  app.get("/api/status", async () => ({ status: database.getPlatformStatus() }));

  app.get("/api/notifications", async () => ({ notifications: database.listNotifications() }));

  app.post<{ Params: { id: string } }>("/api/notifications/:id/read", async (request, reply) => {
    if (!database.markNotificationRead(request.params.id)) {
      return reply.code(404).send({ error: { code: "NOTIFICATION_NOT_FOUND", message: "Notification not found" } });
    }
    return { success: true };
  });

  app.get<{ Querystring: { q: string } }>("/api/search", async (request) => {
    const query = (request.query.q ?? "").trim().toLowerCase();
    if (!query) return { results: [] };
    const projects = database.listProjects()
      .filter((project) => project.name.toLowerCase().includes(query) || project.targetUrl.toLowerCase().includes(query))
      .map((project) => ({ type: "project", id: project.id, title: project.name, detail: project.targetUrl }));
    return { results: projects.slice(0, 25) };
  });

  app.get<{ Params: { id: string } }>("/api/projects/:id/export", async (request, reply) => {
    const project = database.getProject(request.params.id);
    if (!project) {
      return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND", message: "Project not found" } });
    }
    const runs = database.listCrawlRuns(project.id);
    return {
      format: "scrawler-project-v1",
      exportedAt: new Date().toISOString(),
      project,
      crawlRuns: runs
    };
  });

  app.post<{
    Body: {
      format?: string;
      project?: { name?: string; targetUrl?: string };
    }
  }>("/api/projects/import", async (request, reply) => {
    if (request.body?.format !== "scrawler-project-v1" || !request.body.project) {
      return reply.code(400).send({ error: { code: "INVALID_IMPORT", message: "Unsupported project export format" } });
    }
    const name = request.body.project.name?.trim();
    const targetUrl = request.body.project.targetUrl;
    if (!name || name.length > 120 || typeof targetUrl !== "string") {
      return reply.code(400).send({ error: { code: "INVALID_PROJECT", message: "Import requires name and targetUrl" } });
    }
    try {
      const url = new URL(targetUrl);
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error();
      const project = database.createProject({ name, targetUrl: url.toString() });
      database.addNotification("success", "Project imported", `Imported ${project.name}`);
      return reply.code(201).send({ project });
    } catch {
      return reply.code(400).send({ error: { code: "INVALID_IMPORT_URL", message: "Imported targetUrl must be HTTP or HTTPS" } });
    }
  });

  app.post<{
    Body: {
      projectId?: string;
      taskType?: "explain" | "diagnose" | "plan";
      prompt?: string;
      sharingEnabled?: boolean;
    }
  }>("/api/ai/tasks", async (request, reply) => {
    const taskType = request.body?.taskType ?? "explain";
    const prompt = request.body?.prompt?.trim() ?? "";
    const sharingEnabled = request.body?.sharingEnabled === true;
    if (prompt.length < 10 || prompt.length > 4000) {
      return reply.code(400).send({ error: { code: "INVALID_AI_PROMPT", message: "Prompt must be 10–4000 characters" } });
    }
    if (!sharingEnabled) {
      return reply.code(403).send({ error: { code: "DATA_SHARING_NOT_ENABLED", message: "Explicit data-sharing opt-in is required" } });
    }
    if (request.body?.projectId && !database.getProject(request.body.projectId)) {
      return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND", message: "Project not found" } });
    }
    const configured = config.aiProvider === "openai-compatible"
      && Boolean(config.aiApiKey)
      && Boolean(config.aiBaseUrl)
      && Boolean(config.aiModel);
    if (!configured) {
      return reply.code(503).send({ error: { code: "AI_PROVIDER_NOT_CONFIGURED", message: "No AI provider is configured" } });
    }
    const usage = database.getAiUsage(request.body.projectId);
    if (usage >= config.aiProjectBudgetTokens) {
      return reply.code(429).send({ error: { code: "AI_BUDGET_EXCEEDED", message: "AI token budget is exhausted" } });
    }

    const summary = prompt.length > 160 ? `${prompt.slice(0, 157)}...` : prompt;
    const task = database.createAiTask(request.body.projectId ?? null, taskType, summary);
    database.updateAiTask(task.id, { status: "pending" });
    const adapter = new OpenAiCompatibleAdapter(config.aiBaseUrl, config.aiApiKey, config.aiModel);
    void adapter.run(prompt)
      .then((result) => {
        database.updateAiTask(task.id, {
          status: "completed",
          response: result.response,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          completedAt: new Date().toISOString(),
          error: null
        });
      })
      .catch((error: unknown) => {
        database.updateAiTask(task.id, {
          status: "failed",
          error: error instanceof Error ? error.message : "AI task failed",
          completedAt: new Date().toISOString()
        });
      });
    return reply.code(202).send({ task: database.getAiTask(task.id) });
  });

  app.get<{ Params: { reconstructionId: string } }>("/api/reconstructions/:reconstructionId/git/status", async (request, reply) => {
    const reconstruction = database.getReconstructionRun(request.params.reconstructionId);
    if (!reconstruction?.outputPath || !fs.existsSync(reconstruction.outputPath)) {
      return reply.code(404).send({ error: { code: "RECONSTRUCTION_NOT_FOUND", message: "Reconstruction output is unavailable" } });
    }
    const topLevel = await runGit(reconstruction.outputPath, ["rev-parse", "--show-toplevel"]);
    const normalizedTop = topLevel.output.trim().replaceAll("/", "\\").replace(/[\\]+$/, "").toLowerCase();
    const normalizedOutput = reconstruction.outputPath.replaceAll("/", "\\").replace(/[\\]+$/, "").toLowerCase();
    if (!topLevel.initialized || normalizedTop !== normalizedOutput) {
      return { initialized: false, output: "Not initialized in reconstruction folder", remoteConfigured: false };
    }
    const result = await runGit(reconstruction.outputPath, ["status", "--short", "--branch"]);
    return { initialized: true, output: result.output, remoteConfigured: false };
  });

  app.post<{ Params: { reconstructionId: string } }>("/api/reconstructions/:reconstructionId/git/init", async (request, reply) => {
    const reconstruction = database.getReconstructionRun(request.params.reconstructionId);
    if (!reconstruction?.outputPath || !fs.existsSync(reconstruction.outputPath)) {
      return reply.code(404).send({ error: { code: "RECONSTRUCTION_NOT_FOUND", message: "Reconstruction output is unavailable" } });
    }
    const result = await runGit(reconstruction.outputPath, ["init"]);
    if (!result.initialized) return reply.code(422).send({ error: { code: "GIT_INIT_FAILED", message: result.output } });
    await runGit(reconstruction.outputPath, ["add", "."]);
    await runGit(reconstruction.outputPath, ["-c", "user.name=Scrawler Local", "-c", "user.email=local@scrawler.invalid", "commit", "-m", "Initial reconstruction"]);
    const status = await runGit(reconstruction.outputPath, ["status", "--short", "--branch"]);
    return { initialized: true, output: status.output, remoteConfigured: false };
  });

  app.get("/api/platform/auth", async () => ({
    auth: {
      mode: "local-no-auth",
      authenticated: true,
      user: "local-owner",
      roles: ["owner"],
      capabilities: ["projects.manage", "crawl.run", "reconstruct.run", "studio.edit", "validate.run"],
      externalAuthentication: false,
      rbac: false
    }
  }));

  app.get<{ Params: { id: string } }>("/api/projects/:id/backup", async (request, reply) => {
    const project = database.getProject(request.params.id);
    if (!project) return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND", message: "Project not found" } });
    return {
      format: "scrawler-backup-v1",
      createdAt: new Date().toISOString(),
      project,
      crawlRuns: database.listCrawlRuns(project.id),
      aiTasks: database.listAiTasks(project.id)
    };
  });

  app.get<{ Params: { reconstructionId: string } }>("/api/reconstructions/:reconstructionId/preview", async (request, reply) => {
    const reconstruction = database.getReconstructionRun(request.params.reconstructionId);
    if (!reconstruction?.outputPath) {
      return reply.code(404).send({ error: { code: "RECONSTRUCTION_NOT_FOUND", message: "Reconstruction output is unavailable" } });
    }
    const distPath = path.join(reconstruction.outputPath, "dist");
    const indexPath = path.join(distPath, "index.html");
    if (!fs.existsSync(indexPath)) {
      return reply.code(404).send({ error: { code: "PREVIEW_NOT_BUILT", message: "Run a successful build before preview" } });
    }
    return {
      preview: {
        available: true,
        indexPath,
        viewports: [
          { name: "Desktop", width: 1440, height: 900 },
          { name: "Tablet", width: 768, height: 1024 },
          { name: "Mobile", width: 390, height: 844 }
        ]
      }
    };
  });

  app.get<{
    Params: { reconstructionId: string; "*": string };
  }>("/api/reconstructions/:reconstructionId/preview-file/*", async (request, reply) => {
    const reconstruction = database.getReconstructionRun(request.params.reconstructionId);
    if (!reconstruction?.outputPath) {
      return reply.code(404).send({ error: { code: "RECONSTRUCTION_NOT_FOUND", message: "Reconstruction output is unavailable" } });
    }
    const distRoot = path.resolve(reconstruction.outputPath, "dist");
    const requested = String(request.params["*"] || "index.html").replaceAll("\\", "/").replace(/^\/+/, "");
    const resolved = path.resolve(distRoot, requested);
    if (resolved !== distRoot && !resolved.startsWith(`${distRoot}${path.sep}`)) {
      return reply.code(400).send({ error: { code: "INVALID_PREVIEW_PATH", message: "Preview path is invalid" } });
    }
    if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
      return reply.code(404).send({ error: { code: "PREVIEW_FILE_NOT_FOUND", message: "Preview file not found" } });
    }
    const extension = path.extname(resolved).toLowerCase();
    const types: Record<string, string> = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".json": "application/json",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp"
    };
    reply.header("Content-Type", types[extension] ?? "application/octet-stream");
    return reply.send(fs.readFileSync(resolved));
  });

  app.addHook("onClose", async () => database.close());
  return app;
}

if (process.argv[1]?.endsWith("index.ts") || process.argv[1]?.endsWith("index.js")) {
  const app = buildServer();
  app.listen({ host: config.host, port: config.port }).catch((error) => {
    app.log.error(error);
    process.exit(1);
  });
}
