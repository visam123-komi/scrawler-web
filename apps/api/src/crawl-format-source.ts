import fs from "node:fs";
import path from "node:path";
import type { CrawlAsset, CrawledPage } from "@extractor/shared";
import {
  crawlAssetArchivePath,
  crawlPageArchivePath,
  crawlPageKey,
  crawlSourcePath,
  rewriteCrawlPreviewCss,
  rewriteCrawlPreviewHtml,
  rewriteCrawlPreviewJavaScript
} from "./crawl-archive.js";

function artifactFile(artifactsPath: string, candidate: string | null): string | null {
  if (!candidate) return null;
  try {
    const root = fs.realpathSync(path.resolve(artifactsPath));
    const resolved = path.resolve(path.isAbsolute(candidate) ? candidate : path.join(root, candidate));
    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) return null;
    let current = root;
    for (const segment of path.relative(root, resolved).split(path.sep).filter(Boolean)) {
      current = path.join(current, segment);
      if (fs.lstatSync(current).isSymbolicLink()) return null;
    }
    const stat = fs.lstatSync(resolved);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const realPath = fs.realpathSync(resolved);
    return realPath === root || realPath.startsWith(`${root}${path.sep}`) ? realPath : null;
  } catch {
    return null;
  }
}

function normalizedUrl(input: string, base: string): string | null {
  try {
    const url = new URL(input, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

function addAliases(targets: Map<string, string>, input: string, targetPath: string): void {
  const url = normalizedUrl(input, input);
  if (!url) return;
  targets.set(url, targetPath);
  const trailing = new URL(url);
  if (trailing.pathname !== "/") {
    trailing.pathname = trailing.pathname.endsWith("/") ? trailing.pathname.slice(0, -1) : `${trailing.pathname}/`;
    targets.set(trailing.toString(), targetPath);
  }
}

export async function materializeCrawlRunForFormatting(
  runId: string,
  pages: CrawledPage[],
  assets: CrawlAsset[],
  artifactsPath: string,
  sourceRoot: string
): Promise<string[]> {
  fs.mkdirSync(sourceRoot, { recursive: true });
  const downloadedAssets = assets.filter((asset) =>
    asset.runId === runId && asset.downloadStatus === "downloaded" && artifactFile(artifactsPath, asset.storagePath)
  );
  const assetPaths = new Map<string, string>();
  const assetEntries: Array<{ asset: CrawlAsset; source: string; relativePath: string }> = [];
  for (const asset of downloadedAssets) {
    const source = artifactFile(artifactsPath, asset.storagePath);
    if (!source) continue;
    let relativePath: string;
    try {
      relativePath = crawlAssetArchivePath(asset.canonicalUrl || asset.url);
    } catch {
      continue;
    }
    const target = `/${relativePath.split("/").map(encodeURIComponent).join("/")}`;
    for (const alias of [asset.url, asset.canonicalUrl, asset.finalUrl].filter((value): value is string => Boolean(value))) {
      addAliases(assetPaths, alias, target);
    }
    assetEntries.push({ asset, source, relativePath });
  }

  const pagePaths = new Map<string, string>();
  const pageEntries: Array<{ page: CrawledPage; source: string; relativePath: string }> = [];
  for (const page of pages.filter((item) => item.runId === runId)) {
    let relativePath: string;
    try {
      relativePath = page.depth === 0 ? "index.html" : crawlPageArchivePath(page.url);
    } catch {
      relativePath = `pages/${page.id}.html`;
    }
    const target = `/${relativePath.split("/").map(encodeURIComponent).join("/")}`;
    addAliases(pagePaths, page.url, target);
    const source = artifactFile(artifactsPath, page.domSnapshotPath)
      ?? artifactFile(artifactsPath, crawlSourcePath(artifactsPath, runId, crawlPageKey(page.url)));
    if (source) pageEntries.push({ page, source, relativePath });
  }

  const written = new Set<string>();
  for (const { page, source, relativePath } of pageEntries) {
    if (written.has(relativePath)) continue;
    const destination = path.join(sourceRoot, ...relativePath.split("/"));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const html = fs.readFileSync(source, "utf8");
    fs.writeFileSync(destination, rewriteCrawlPreviewHtml(html, page.url, relativePath, pagePaths, assetPaths), "utf8");
    written.add(relativePath);
  }

  for (const { asset, source, relativePath } of assetEntries) {
    if (written.has(relativePath)) continue;
    const destination = path.join(sourceRoot, ...relativePath.split("/"));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const mime = (asset.mimeType ?? "").split(";")[0]?.trim().toLowerCase();
    const size = fs.statSync(source).size;
    if (mime === "text/css" && size <= 5 * 1024 * 1024) {
      const css = rewriteCrawlPreviewCss(
        fs.readFileSync(source, "utf8"),
        asset.finalUrl ?? asset.canonicalUrl ?? asset.url,
        assetPaths
      );
      fs.writeFileSync(destination, css, "utf8");
    } else if ((mime === "text/javascript" || mime === "application/javascript") && size <= 5 * 1024 * 1024) {
      const script = await rewriteCrawlPreviewJavaScript(
        fs.readFileSync(source, "utf8"),
        asset.finalUrl ?? asset.canonicalUrl ?? asset.url,
        assetPaths
      );
      fs.writeFileSync(destination, script, "utf8");
    } else {
      fs.copyFileSync(source, destination);
    }
    written.add(relativePath);
  }
  return [...written].sort();
}
