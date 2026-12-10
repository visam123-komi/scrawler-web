import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test, { after } from "node:test";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  applyCrawlFileFormatting,
  formatCrawlFiles,
  previewCrawlFileFormatting
} from "../src/formatter.js";

const testRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "formatter-workspaces");
after(async () => fs.rm(testRoot, { recursive: true, force: true }));

async function createWorkspace(): Promise<{ root: string; sourceRoot: string; outputRoot: string }> {
  const root = path.join(testRoot, randomUUID());
  const sourceRoot = path.join(root, "source");
  const outputRoot = path.join(root, "formatted");
  await fs.mkdir(sourceRoot, { recursive: true });
  return { root, sourceRoot, outputRoot };
}

async function removeWorkspace(root: string): Promise<void> {
  await fs.rm(root, { recursive: true, force: true });
}

test("preview returns a diff without writing or changing source files", async () => {
  const workspace = await createWorkspace();
  try {
    const source = "<html><body><h1>Hello</h1></body></html>";
    await fs.mkdir(path.join(workspace.sourceRoot, "pages"), { recursive: true });
    await fs.writeFile(path.join(workspace.sourceRoot, "pages", "index.html"), source);

    const result = await previewCrawlFileFormatting({
      sourceRoot: workspace.sourceRoot,
      outputRoot: workspace.outputRoot,
      relativePath: "pages/index.html"
    });

    assert.equal(result.status, "formatted");
    assert.equal(result.operation, "preview");
    assert.match(result.diff ?? "", /^--- a\/pages\/index\.html/m);
    assert.match(result.formatted ?? "", /<h1>Hello<\/h1>/);
    assert.equal(await fs.readFile(path.join(workspace.sourceRoot, "pages", "index.html"), "utf8"), source);
    await assert.rejects(fs.access(workspace.outputRoot));
  } finally {
    await removeWorkspace(workspace.root);
  }
});

test("apply writes a formatted copy at the same relative path and preserves the source", async () => {
  const workspace = await createWorkspace();
  try {
    const source = '{"hello":"world"}';
    await fs.mkdir(path.join(workspace.sourceRoot, "assets", "data"), { recursive: true });
    await fs.writeFile(path.join(workspace.sourceRoot, "assets", "data", "sample.json"), source);

    const result = await applyCrawlFileFormatting({
      sourceRoot: workspace.sourceRoot,
      outputRoot: workspace.outputRoot,
      relativePath: "assets/data/sample.json"
    });

    assert.equal(result.status, "formatted");
    assert.equal(path.relative(workspace.outputRoot, result.formattedPath!), path.join("assets", "data", "sample.json"));
    assert.equal(await fs.readFile(result.formattedPath!, "utf8"), '{ "hello": "world" }\n');
    assert.equal(await fs.readFile(path.join(workspace.sourceRoot, "assets", "data", "sample.json"), "utf8"), source);
  } finally {
    await removeWorkspace(workspace.root);
  }
});

test("formats the supported CSS, JavaScript, TypeScript, SVG, and XML parsers", async () => {
  const workspace = await createWorkspace();
  try {
    const fixtures: Record<string, string> = {
      "site.css": "body{color:red}",
      "app.js": "const value={hello:'world'}",
      "app.ts": "const value: string='world'",
      "icon.svg": "<svg><title>Icon</title></svg>",
      "feed.xml": "<feed><title>News</title></feed>"
    };
    for (const [relativePath, contents] of Object.entries(fixtures)) {
      await fs.writeFile(path.join(workspace.sourceRoot, relativePath), contents);
    }

    const results = await formatCrawlFiles({
      sourceRoot: workspace.sourceRoot,
      outputRoot: workspace.outputRoot
    });

    assert.equal(results.length, Object.keys(fixtures).length);
    assert.ok(results.every((result) => result.status === "formatted"));
  } finally {
    await removeWorkspace(workspace.root);
  }
});

test("apply preserves existing unformatted output files while refreshing formatted files", async () => {
  const workspace = await createWorkspace();
  try {
    await fs.writeFile(path.join(workspace.sourceRoot, "styles.css"), "body{color:red}");
    await fs.writeFile(path.join(workspace.sourceRoot, "readme.txt"), "source copy");
    await fs.mkdir(workspace.outputRoot, { recursive: true });
    await fs.writeFile(path.join(workspace.outputRoot, "styles.css"), "old formatted copy");
    await fs.writeFile(path.join(workspace.outputRoot, "readme.txt"), "keep existing output");
    await fs.writeFile(path.join(workspace.outputRoot, "user-note.txt"), "unrelated output");

    const results = await formatCrawlFiles({
      sourceRoot: workspace.sourceRoot,
      outputRoot: workspace.outputRoot,
      operation: "apply"
    });

    assert.equal(results.find((result) => result.relativePath === "styles.css")?.status, "formatted");
    assert.equal(await fs.readFile(path.join(workspace.outputRoot, "styles.css"), "utf8"), "body {\n  color: red;\n}\n");
    assert.equal(await fs.readFile(path.join(workspace.outputRoot, "readme.txt"), "utf8"), "keep existing output");
    assert.equal(await fs.readFile(path.join(workspace.outputRoot, "user-note.txt"), "utf8"), "unrelated output");
    assert.equal(await fs.readFile(path.join(workspace.sourceRoot, "styles.css"), "utf8"), "body{color:red}");
  } finally {
    await removeWorkspace(workspace.root);
  }
});

test("selected file and folder applies copy the complete tree but format only selected paths", async () => {
  const workspace = await createWorkspace();
  try {
    const filePage = "<main><h1>One</h1></main>";
    const folderPage = "<main><h1>About</h1></main>";
    const stylesheet = "body{color:red}";
    const binary = Buffer.from([0, 7, 255]);
    await fs.mkdir(path.join(workspace.sourceRoot, "pages"), { recursive: true });
    await fs.mkdir(path.join(workspace.sourceRoot, "assets"), { recursive: true });
    await fs.writeFile(path.join(workspace.sourceRoot, "pages", "index.html"), filePage);
    await fs.writeFile(path.join(workspace.sourceRoot, "pages", "about.html"), folderPage);
    await fs.writeFile(path.join(workspace.sourceRoot, "assets", "theme.css"), stylesheet);
    await fs.writeFile(path.join(workspace.sourceRoot, "assets", "logo.bin"), binary);

    const fileOutput = path.join(workspace.root, "file-output");
    const fileResults = await formatCrawlFiles({
      sourceRoot: workspace.sourceRoot,
      outputRoot: fileOutput,
      operation: "apply",
      relativePaths: ["pages/index.html"]
    });
    assert.deepEqual(fileResults.map((result) => result.relativePath), ["pages/index.html"]);
    assert.equal(fileResults[0]?.status, "formatted");
    assert.notEqual(await fs.readFile(path.join(fileOutput, "pages", "index.html"), "utf8"), filePage);
    assert.equal(await fs.readFile(path.join(fileOutput, "pages", "about.html"), "utf8"), folderPage);
    assert.equal(await fs.readFile(path.join(fileOutput, "assets", "theme.css"), "utf8"), stylesheet);
    assert.deepEqual(await fs.readFile(path.join(fileOutput, "assets", "logo.bin")), binary);

    const folderOutput = path.join(workspace.root, "folder-output");
    const folderResults = await formatCrawlFiles({
      sourceRoot: workspace.sourceRoot,
      outputRoot: folderOutput,
      operation: "apply",
      relativePaths: ["pages/index.html", "pages/about.html"]
    });
    assert.deepEqual(folderResults.map((result) => result.relativePath), ["pages/index.html", "pages/about.html"]);
    assert.ok(folderResults.every((result) => result.status === "formatted"));
    assert.notEqual(await fs.readFile(path.join(folderOutput, "pages", "index.html"), "utf8"), filePage);
    assert.notEqual(await fs.readFile(path.join(folderOutput, "pages", "about.html"), "utf8"), folderPage);
    assert.equal(await fs.readFile(path.join(folderOutput, "assets", "theme.css"), "utf8"), stylesheet);
    assert.deepEqual(await fs.readFile(path.join(folderOutput, "assets", "logo.bin")), binary);
    assert.equal(await fs.readFile(path.join(workspace.sourceRoot, "pages", "index.html"), "utf8"), filePage);
    assert.equal(await fs.readFile(path.join(workspace.sourceRoot, "pages", "about.html"), "utf8"), folderPage);
    assert.equal(await fs.readFile(path.join(workspace.sourceRoot, "assets", "theme.css"), "utf8"), stylesheet);
    assert.deepEqual(await fs.readFile(path.join(workspace.sourceRoot, "assets", "logo.bin")), binary);
  } finally {
    await removeWorkspace(workspace.root);
  }
});

test("batch formatting reports unsupported, binary, oversized, minified vendor, and parse failures", async () => {
  const workspace = await createWorkspace();
  try {
    const binaryBytes = Buffer.from([0, 1, 2]);
    const scriptBinaryBytes = Buffer.from([0, 255, 7]);
    const unsupportedText = "not supported";
    await fs.mkdir(path.join(workspace.sourceRoot, "vendor"), { recursive: true });
    await fs.writeFile(path.join(workspace.sourceRoot, "binary.png"), binaryBytes);
    await fs.writeFile(path.join(workspace.sourceRoot, "binary.js"), scriptBinaryBytes);
    await fs.writeFile(path.join(workspace.sourceRoot, "notes.txt"), unsupportedText);
    await fs.writeFile(path.join(workspace.sourceRoot, "large.json"), '{"payload":"this file exceeds the configured byte limit"}');
    await fs.writeFile(path.join(workspace.sourceRoot, "vendor", "bundle.min.js"), "var x=1");
    await fs.writeFile(path.join(workspace.sourceRoot, "broken.json"), "{not json}");

    const results = await formatCrawlFiles({
      sourceRoot: workspace.sourceRoot,
      outputRoot: workspace.outputRoot,
      operation: "apply",
      maxFileBytes: 16
    });
    const byPath = new Map(results.map((result) => [result.relativePath, result]));

    assert.equal(byPath.get("binary.png")?.reason, "unsupported-format");
    assert.equal(byPath.get("notes.txt")?.reason, "unsupported-format");
    assert.equal(byPath.get("large.json")?.reason, "file-too-large");
    assert.equal(byPath.get("vendor/bundle.min.js")?.reason, "minified-vendor-bundle");
    assert.equal(byPath.get("broken.json")?.reason, "parse-error");
    assert.equal(byPath.get("binary.js")?.reason, "binary-file");
    assert.deepEqual(await fs.readFile(path.join(workspace.outputRoot, "binary.png")), binaryBytes);
    assert.deepEqual(await fs.readFile(path.join(workspace.outputRoot, "binary.js")), scriptBinaryBytes);
    assert.equal(await fs.readFile(path.join(workspace.outputRoot, "notes.txt"), "utf8"), unsupportedText);
    assert.deepEqual(await fs.readFile(path.join(workspace.sourceRoot, "binary.png")), binaryBytes);
    assert.deepEqual(await fs.readFile(path.join(workspace.sourceRoot, "binary.js")), scriptBinaryBytes);
    assert.equal(await fs.readFile(path.join(workspace.sourceRoot, "notes.txt"), "utf8"), unsupportedText);
  } finally {
    await removeWorkspace(workspace.root);
  }
});

test("binary and malformed supported files return explicit skip and parse results", async () => {
  const workspace = await createWorkspace();
  try {
    await fs.writeFile(path.join(workspace.sourceRoot, "binary.js"), Buffer.from([0, 255]));
    await fs.writeFile(path.join(workspace.sourceRoot, "broken.json"), "{not json}");
    const binary = await previewCrawlFileFormatting({
      sourceRoot: workspace.sourceRoot,
      outputRoot: workspace.outputRoot,
      relativePath: "binary.js"
    });
    const malformed = await previewCrawlFileFormatting({
      sourceRoot: workspace.sourceRoot,
      outputRoot: workspace.outputRoot,
      relativePath: "broken.json"
    });

    assert.equal(binary.status, "skipped");
    assert.equal(binary.reason, "binary-file");
    assert.equal(malformed.status, "failed");
    assert.equal(malformed.reason, "parse-error");
  } finally {
    await removeWorkspace(workspace.root);
  }
});

test("rejects traversal and overlapping output roots", async () => {
  const workspace = await createWorkspace();
  try {
    await fs.writeFile(path.join(workspace.root, "outside.json"), '{"safe":true}');
    const traversal = await previewCrawlFileFormatting({
      sourceRoot: workspace.sourceRoot,
      outputRoot: workspace.outputRoot,
      relativePath: "..\\outside.json"
    });
    const overlap = await applyCrawlFileFormatting({
      sourceRoot: workspace.sourceRoot,
      outputRoot: workspace.sourceRoot,
      relativePath: "missing.json"
    });
    const nestedOutput = await applyCrawlFileFormatting({
      sourceRoot: workspace.sourceRoot,
      outputRoot: path.join(workspace.sourceRoot, "formatted-copy"),
      relativePath: "missing.json"
    });

    assert.equal(traversal.status, "failed");
    assert.equal(traversal.reason, "invalid-relative-path");
    assert.equal(overlap.reason, "output-root-overlaps-source");
    assert.equal(nestedOutput.reason, "output-root-overlaps-source");
    await assert.rejects(fs.access(path.join(workspace.sourceRoot, "formatted-copy")));
    assert.equal(await fs.readFile(path.join(workspace.root, "outside.json"), "utf8"), '{"safe":true}');
  } finally {
    await removeWorkspace(workspace.root);
  }
});
