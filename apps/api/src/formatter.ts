import fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { format } from "prettier";
import xmlPlugin from "@prettier/plugin-xml";

export type FormatterOperation = "preview" | "apply";
export type FormatterStatus = "formatted" | "skipped" | "failed";

export interface FormatterOptions {
  sourceRoot: string;
  outputRoot: string;
  relativePath: string;
  maxFileBytes?: number;
  includeMinifiedVendorBundles?: boolean;
}

export interface FormatterBatchOptions extends Omit<FormatterOptions, "relativePath"> {
  operation?: FormatterOperation;
  relativePaths?: string[];
}

export interface FormatterResult {
  relativePath: string;
  operation: FormatterOperation;
  status: FormatterStatus;
  reason?: string;
  message?: string;
  formattedPath?: string;
  original?: string;
  formatted?: string;
  diff?: string;
}

const defaultMaxFileBytes = 1024 * 1024;
const maxConcurrentFormats = 4;
const parsers: Record<string, string> = {
  ".html": "html",
  ".htm": "html",
  ".css": "css",
  ".js": "babel",
  ".jsx": "babel",
  ".mjs": "babel",
  ".cjs": "babel",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".json": "json",
  ".svg": "xml",
  ".xml": "xml"
};

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function normalizedRelativePath(value: string): string | null {
  if (!value || path.isAbsolute(value) || /^[a-zA-Z]:/.test(value)) return null;
  const segments = value.replace(/[\\/]+/g, path.sep).split(path.sep);
  if (segments.some((segment) => segment === ".." || segment === ".")) return null;
  return path.join(...segments);
}

async function assertNoSymlinkComponents(root: string, target: string, includeTarget: boolean): Promise<void> {
  const relative = path.relative(root, target);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("path-outside-root");
  }
  const components = relative ? relative.split(path.sep) : [];
  const end = includeTarget ? components.length : Math.max(0, components.length - 1);
  let current = root;
  for (let index = 0; index < end; index += 1) {
    current = path.join(current, components[index]!);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) throw new Error("symbolic-link-path");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }
}

function rootsOverlap(sourceRoot: string, outputRoot: string): boolean {
  return sourceRoot === outputRoot || isWithin(sourceRoot, outputRoot) || isWithin(outputRoot, sourceRoot);
}

async function canonicalOutputRoot(outputRoot: string, create: boolean): Promise<string> {
  const resolved = path.resolve(outputRoot);
  let existing = resolved;
  const missing: string[] = [];
  let canonicalExisting: string;
  while (true) {
    try {
      canonicalExisting = await fs.realpath(existing);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw error;
      missing.unshift(path.basename(existing));
      existing = parent;
    }
  }
  const prospective = path.resolve(canonicalExisting, ...missing);
  if (create) {
    await fs.mkdir(resolved, { recursive: true });
    return fs.realpath(resolved);
  }
  return prospective;
}

function diffText(original: string, formatted: string, relativePath: string): string {
  if (original === formatted) return "";
  const before = original.split(/\r?\n/);
  const after = formatted.split(/\r?\n/);
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) suffix += 1;

  const oldLines = before.slice(prefix, before.length - suffix);
  const newLines = after.slice(prefix, after.length - suffix);
  const oldCount = oldLines.length;
  const newCount = newLines.length;
  const oldStart = oldCount === 0 ? prefix : prefix + 1;
  const newStart = newCount === 0 ? prefix : prefix + 1;
  return [
    `--- a/${relativePath}`,
    `+++ b/${relativePath}`,
    `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
    ...oldLines.map((line) => `-${line}`),
    ...newLines.map((line) => `+${line}`)
  ].join("\n");
}

function vendorMinified(relativePath: string, content: string): boolean {
  const isVendor = /(^|[\\/])(?:vendor|vendors|node_modules)([\\/]|$)/i.test(relativePath) ||
    /vendor/i.test(path.basename(relativePath));
  if (!isVendor) return false;
  if (/\.min\.(?:js|mjs|cjs|css)$/i.test(relativePath)) return true;
  const lines = content.split(/\r?\n/);
  return content.length > 10_000 && lines.length <= 3 && lines.some((line) => line.length > 10_000);
}

function diffResult(
  relativePath: string,
  operation: FormatterOperation,
  original: string,
  formatted: string
): FormatterResult {
  const diff = diffText(original, formatted, relativePath);
  return {
    relativePath,
    operation,
    status: "formatted",
    original,
    formatted,
    ...(operation === "preview" ? { diff } : {})
  };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index]!, index);
    }
  }));
  return results;
}

async function formatOne(options: FormatterOptions, operation: FormatterOperation): Promise<FormatterResult> {
  const relativePath = options.relativePath;
  let resultPath = relativePath.replace(/\\/g, "/");
  const skipped = (reason: string): FormatterResult => ({ relativePath: resultPath, operation, status: "skipped", reason });
  const failed = (reason: string, message?: string): FormatterResult => ({
    relativePath: resultPath,
    operation,
    status: "failed",
    reason,
    ...(message ? { message } : {})
  });

  try {
    const normalized = normalizedRelativePath(relativePath);
    if (!normalized) return failed("invalid-relative-path");
    resultPath = normalized.split(path.sep).join("/");

    const sourceRoot = await fs.realpath(path.resolve(options.sourceRoot));
    const initialOutputRoot = await canonicalOutputRoot(options.outputRoot, false);
    if (rootsOverlap(sourceRoot, initialOutputRoot)) return failed("output-root-overlaps-source");
    const sourcePath = path.resolve(sourceRoot, normalized);
    if (!isWithin(sourceRoot, sourcePath)) return failed("path-outside-root");
    await assertNoSymlinkComponents(sourceRoot, sourcePath, true);
    const sourceStat = await fs.lstat(sourcePath);
    if (!sourceStat.isFile()) return skipped("not-a-regular-file");

    const extension = path.extname(sourcePath).toLowerCase();
    const parser = parsers[extension];
    if (!parser) return skipped("unsupported-format");
    const maxFileBytes = options.maxFileBytes ?? defaultMaxFileBytes;
    if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes <= 0) return failed("invalid-size-limit");
    if (sourceStat.size > maxFileBytes) return skipped("file-too-large");
    if (!options.includeMinifiedVendorBundles) {
      const isVendor = /(^|[\\/])(?:vendor|vendors|node_modules)([\\/]|$)/i.test(normalized) ||
        /vendor/i.test(path.basename(normalized));
      if (isVendor && /\.min\.(?:js|mjs|cjs|css)$/i.test(normalized)) {
        return skipped("minified-vendor-bundle");
      }
    }

    const buffer = await fs.readFile(sourcePath);
    if (buffer.includes(0)) return skipped("binary-file");
    let original: string;
    try {
      original = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      return skipped("binary-file");
    }
    if (!options.includeMinifiedVendorBundles && vendorMinified(normalized, original)) {
      return skipped("minified-vendor-bundle");
    }

    let formatted: string;
    try {
      formatted = await format(original, {
        parser,
        filepath: sourcePath,
        plugins: [xmlPlugin]
      });
    } catch (error) {
      return failed("parse-error", error instanceof Error ? error.message : String(error));
    }

    const result = diffResult(resultPath, operation, original, formatted);
    if (operation === "preview") return result;

    const outputRoot = await canonicalOutputRoot(options.outputRoot, true);
    if (rootsOverlap(sourceRoot, outputRoot)) return failed("output-root-overlaps-source");
    const outputPath = path.resolve(outputRoot, normalized);
    if (!isWithin(outputRoot, outputPath)) return failed("path-outside-output-root");
    await assertNoSymlinkComponents(outputRoot, outputPath, false);
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await assertNoSymlinkComponents(outputRoot, outputPath, false);

    try {
      const outputStat = await fs.lstat(outputPath);
      if (outputStat.isSymbolicLink()) return failed("symbolic-link-output");
      if (outputStat.isFile() && outputStat.dev === sourceStat.dev && outputStat.ino === sourceStat.ino) {
        return failed("output-is-source");
      }
      if (!outputStat.isFile()) return failed("output-not-a-regular-file");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const temporaryPath = `${outputPath}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporaryPath, formatted, { encoding: "utf8", flag: "wx" });
      await fs.rename(temporaryPath, outputPath);
    } finally {
      await fs.rm(temporaryPath, { force: true });
    }
    return { ...result, formattedPath: outputPath };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "path-outside-root") return failed("path-outside-root");
    if (message === "symbolic-link-path") return failed("symbolic-link-path");
    const code = (error as NodeJS.ErrnoException).code;
    return failed(code === "ENOENT" ? "file-not-found" : "filesystem-error", message);
  }
}

export function previewCrawlFileFormatting(options: FormatterOptions): Promise<FormatterResult> {
  return formatOne(options, "preview");
}

export function applyCrawlFileFormatting(options: FormatterOptions): Promise<FormatterResult> {
  return formatOne(options, "apply");
}

interface SourceTree {
  directories: string[];
  files: string[];
  symlinks: string[];
}

async function collectSourceTree(root: string): Promise<SourceTree> {
  const tree: SourceTree = { directories: [], files: [], symlinks: [] };
  const visit = async (directory: string): Promise<void> => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolutePath = path.join(directory, entry.name);
      const relativePath = path.relative(root, absolutePath);
      if (entry.isSymbolicLink()) {
        tree.symlinks.push(relativePath);
      } else if (entry.isDirectory()) {
        tree.directories.push(relativePath);
        await visit(absolutePath);
      } else {
        tree.files.push(relativePath);
      }
    }
  };
  await visit(root);
  tree.directories.sort((left, right) => left.split(path.sep).length - right.split(path.sep).length || left.localeCompare(right));
  tree.files.sort();
  tree.symlinks.sort();
  return tree;
}

function failedCopyResult(relativePath: string, operation: FormatterOperation, reason: string, message?: string): FormatterResult {
  return {
    relativePath: relativePath.split(path.sep).join("/"),
    operation,
    status: "failed",
    reason,
    ...(message ? { message } : {})
  };
}

async function ensureOutputDirectory(outputRoot: string, directoryPath: string): Promise<void> {
  const absolutePath = path.resolve(outputRoot, directoryPath);
  if (directoryPath && !isWithin(outputRoot, absolutePath)) throw new Error("path-outside-output-root");
  await assertNoSymlinkComponents(outputRoot, absolutePath, false);
  await fs.mkdir(absolutePath, { recursive: true });
  await assertNoSymlinkComponents(outputRoot, absolutePath, true);
  if (!(await fs.lstat(absolutePath)).isDirectory()) throw new Error("output-not-a-directory");
}

async function copySourceFile(
  sourceRoot: string,
  outputRoot: string,
  relativePath: string,
  operation: FormatterOperation
): Promise<FormatterResult | null> {
  const displayPath = relativePath.split(path.sep).join("/");
  try {
    const sourcePath = path.resolve(sourceRoot, relativePath);
    if (!isWithin(sourceRoot, sourcePath)) return failedCopyResult(relativePath, operation, "path-outside-root");
    await assertNoSymlinkComponents(sourceRoot, sourcePath, true);
    const sourceStat = await fs.lstat(sourcePath);
    if (sourceStat.isSymbolicLink()) {
      return { relativePath: displayPath, operation, status: "skipped", reason: "symbolic-link-source" };
    }
    if (!sourceStat.isFile()) {
      return { relativePath: displayPath, operation, status: "skipped", reason: "not-a-regular-file" };
    }

    const outputPath = path.resolve(outputRoot, relativePath);
    if (!isWithin(outputRoot, outputPath)) return failedCopyResult(relativePath, operation, "path-outside-output-root");
    const outputDirectory = path.dirname(outputPath);
    await ensureOutputDirectory(outputRoot, path.relative(outputRoot, outputDirectory));

    try {
      const existing = await fs.lstat(outputPath);
      if (existing.isSymbolicLink()) return failedCopyResult(relativePath, operation, "symbolic-link-output");
      if (existing.isFile()) return null;
      return failedCopyResult(relativePath, operation, "output-not-a-regular-file");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    try {
      await fs.copyFile(sourcePath, outputPath, fsConstants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        const existing = await fs.lstat(outputPath);
        if (existing.isFile() && !existing.isSymbolicLink()) return null;
        return failedCopyResult(relativePath, operation, existing.isSymbolicLink() ? "symbolic-link-output" : "output-not-a-regular-file");
      }
      throw error;
    }
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "path-outside-root" || message === "path-outside-output-root") {
      return failedCopyResult(relativePath, operation, message);
    }
    if (message === "symbolic-link-path") return failedCopyResult(relativePath, operation, message);
    const code = (error as NodeJS.ErrnoException).code;
    return failedCopyResult(relativePath, operation, code === "ENOENT" ? "file-not-found" : "filesystem-error", message);
  }
}

export async function formatCrawlFiles(options: FormatterBatchOptions): Promise<FormatterResult[]> {
  const operation = options.operation ?? "preview";
  const sourceRoot = await fs.realpath(path.resolve(options.sourceRoot));
  let outputRoot = await canonicalOutputRoot(options.outputRoot, false);
  if (rootsOverlap(sourceRoot, outputRoot)) {
    return [{
      relativePath: "",
      operation,
      status: "failed",
      reason: "output-root-overlaps-source"
    }];
  }
  if (operation === "apply") {
    outputRoot = await canonicalOutputRoot(options.outputRoot, true);
    if (rootsOverlap(sourceRoot, outputRoot)) {
      return [{
        relativePath: "",
        operation,
        status: "failed",
        reason: "output-root-overlaps-source"
      }];
    }
  }
  const tree = await collectSourceTree(sourceRoot);
  const copyResults = new Map<string, FormatterResult>();

  if (operation === "apply") {
    for (const relativePath of tree.directories) {
      try {
        await ensureOutputDirectory(outputRoot, relativePath);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        copyResults.set(relativePath, failedCopyResult(
          relativePath,
          operation,
          message === "symbolic-link-path" || message === "path-outside-output-root"
            ? message
            : "filesystem-error",
          message
        ));
      }
    }
    for (const relativePath of tree.files) {
      const result = await copySourceFile(sourceRoot, outputRoot, relativePath, operation);
      if (result) copyResults.set(relativePath, result);
    }
  }

  const symlinkResults = tree.symlinks.map((relativePath): FormatterResult => ({
    relativePath: relativePath.split(path.sep).join("/"),
    operation,
    status: "skipped",
    reason: "symbolic-link-source"
  }));
  const directoryResults = tree.directories
    .map((relativePath) => copyResults.get(relativePath))
    .filter((result): result is FormatterResult => result !== undefined);
  const requestedPaths = options.relativePaths ?? tree.files;
  const selectedKeys = new Set(requestedPaths
    .filter((relativePath): relativePath is string => typeof relativePath === "string")
    .map(normalizedRelativePath)
    .filter((relativePath): relativePath is string => relativePath !== null));
  const unselectedCopyErrors = tree.files
    .filter((relativePath) => copyResults.has(relativePath) && !selectedKeys.has(relativePath))
    .map((relativePath) => copyResults.get(relativePath)!);
  const fileResults = await mapWithConcurrency(requestedPaths, maxConcurrentFormats, async (relativePath) => {
    if (typeof relativePath !== "string") {
      return failedCopyResult("", operation, "invalid-relative-path");
    }
    const normalized = normalizedRelativePath(relativePath);
    const copyResult = normalized ? copyResults.get(normalized) : undefined;
    return copyResult ?? formatOne({ ...options, relativePath }, operation);
  });
  return [...directoryResults, ...symlinkResults, ...unselectedCopyErrors, ...fileResults];
}
