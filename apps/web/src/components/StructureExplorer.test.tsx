import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StructureExplorer } from "./StructureExplorer";
import { ToastProvider } from "./Toast";

const api = vi.hoisted(() => ({
  formatCrawlProject: vi.fn(),
  getCrawlFormattedArchiveUrl: vi.fn(() => "/api/crawl-runs/run-1/formatted.zip"),
  getCrawlPreviewAssetUrl: vi.fn(() => "/api/crawl-runs/run-1/preview-assets/asset-1"),
  getCrawlPreviewPageUrl: vi.fn(() => "/api/crawl-runs/run-1/preview-pages/page-1"),
  getCrawlStructure: vi.fn()
}));

vi.mock("../api", () => api);

function mount(): { container: HTMLDivElement; root: Root } {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(
    <ToastProvider>
      <StructureExplorer runId="run-1" runStatus="completed" />
    </ToastProvider>
  ));
  return { container, root };
}

describe("StructureExplorer", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("loads captured files and renders the selected page in an isolated frame", async () => {
    api.getCrawlStructure.mockResolvedValue({
      runId: "run-1",
      files: [{
        path: "index.html",
        name: "index.html",
        kind: "page",
        mimeType: "text/html",
        sizeBytes: 120,
        sourceUrl: "https://example.test/",
        pageId: "page-1"
      }],
      pages: [{ id: "page-1", url: "https://example.test/", title: "Example", depth: 0 }],
      pagination: { offset: 0, limit: 500, total: 1 },
      fileCount: 1,
      totalBytes: 120
    });
    const app = mount();
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      await Promise.resolve();
    });

    expect(api.getCrawlStructure).toHaveBeenCalledWith("run-1", {
      limit: 500,
      offset: 0,
      query: ""
    });
    const pageButton = Array.from(app.container.querySelectorAll("button"))
      .find((button) => button.textContent?.includes("index.html"));
    expect(pageButton).toBeDefined();
    await act(async () => pageButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));

    const frame = app.container.querySelector("iframe");
    expect(frame?.getAttribute("src")).toBe("/api/crawl-runs/run-1/preview-pages/page-1");
    expect(frame?.getAttribute("sandbox")).toBe("");
    act(() => app.root.unmount());
  });

  it("previews formatting without source contents and offers the separate copy for export after apply", async () => {
    api.getCrawlStructure.mockResolvedValue({
      runId: "run-1",
      files: [{
        path: "index.html",
        name: "index.html",
        kind: "page",
        mimeType: "text/html",
        sizeBytes: 120,
        sourceUrl: "https://example.test/",
        pageId: "page-1"
      }],
      pages: [{ id: "page-1", url: "https://example.test/", title: "Example", depth: 0 }],
      pagination: { offset: 0, limit: 500, total: 1 },
      fileCount: 1,
      totalBytes: 120
    });
    api.formatCrawlProject
      .mockResolvedValueOnce({
        operation: "preview",
        mode: "project",
        results: [{ relativePath: "index.html", operation: "preview", status: "formatted", diff: "+ <h1>Example</h1>" }],
        totalFiles: 1,
        summary: { formatted: 1, skipped: 0, failed: 0 },
        formattedProjectAvailable: false
      })
      .mockResolvedValueOnce({
        operation: "apply",
        mode: "project",
        results: [{ relativePath: "index.html", operation: "apply", status: "formatted" }],
        totalFiles: 1,
        summary: { formatted: 1, skipped: 0, failed: 0 },
        formattedProjectAvailable: true
      });
    const app = mount();
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      await Promise.resolve();
    });

    const formatButton = Array.from(app.container.querySelectorAll("button"))
      .find((button) => button.textContent?.includes("Format copy"));
    await act(async () => formatButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const previewButton = Array.from(app.container.querySelectorAll("button"))
      .find((button) => button.textContent?.includes("Preview changes"));
    await act(async () => {
      previewButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(app.container.textContent).toContain("+ <h1>Example</h1>");
    expect(api.formatCrawlProject).toHaveBeenLastCalledWith("run-1", {
      operation: "preview",
      mode: "project"
    });

    const applyButton = Array.from(app.container.querySelectorAll("button"))
      .find((button) => button.textContent?.includes("Create formatted copy"));
    await act(async () => {
      applyButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(app.container.querySelector('a[href="/api/crawl-runs/run-1/formatted.zip"]')).not.toBeNull();
    expect(api.formatCrawlProject).toHaveBeenLastCalledWith("run-1", {
      operation: "apply",
      mode: "project"
    });
    act(() => app.root.unmount());
  });
});
