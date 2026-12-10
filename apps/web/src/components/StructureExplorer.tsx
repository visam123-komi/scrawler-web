import { useEffect, useMemo, useState } from "react";
import {
  ChevronRight,
  Code2,
  Download,
  FileCode2,
  File,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  Monitor,
  RefreshCw,
  Smartphone,
  Tablet,
  ZoomIn,
  ZoomOut
} from "lucide-react";
import type { CrawlStructureFile, CrawlStructureResponse } from "@extractor/shared";
import {
  formatCrawlProject,
  getCrawlFormattedArchiveUrl,
  getCrawlPreviewAssetUrl,
  getCrawlPreviewPageUrl,
  getCrawlStructure
} from "../api";
import type { CrawlFormattingResponse } from "../api";
import { Modal } from "./Modal";
import { useToast } from "./Toast";

interface StructureExplorerProps {
  runId: string;
  runStatus: string;
  reconstructionId?: string;
  onOpenInStudio?: () => void;
}

interface TreeNode {
  name: string;
  path: string;
  children: Map<string, TreeNode>;
  file?: CrawlStructureFile;
  sizeBytes: number;
}

const STRUCTURE_PAGE_SIZE = 500;
const VIEWPORTS = [
  { name: "Desktop", width: 1440, icon: Monitor },
  { name: "Tablet", width: 768, icon: Tablet },
  { name: "Mobile", width: 390, icon: Smartphone }
] as const;

function makeTree(files: CrawlStructureFile[]): TreeNode {
  const root: TreeNode = { name: "root", path: "", children: new Map(), sizeBytes: 0 };
  for (const file of files) {
    let node = root;
    for (const segment of file.path.split("/").filter(Boolean)) {
      const currentPath = node.path ? `${node.path}/${segment}` : segment;
      let child = node.children.get(segment);
      if (!child) {
        child = { name: segment, path: currentPath, children: new Map(), sizeBytes: 0 };
        node.children.set(segment, child);
      }
      node = child;
    }
    node.file = file;
    node.sizeBytes = file.sizeBytes;
  }
  const setDirectorySizes = (node: TreeNode): number => {
    if (node.file) return node.file.sizeBytes;
    node.sizeBytes = [...node.children.values()].reduce((total, child) => total + setDirectorySizes(child), 0);
    return node.sizeBytes;
  };
  setDirectorySizes(root);
  return root;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes;
  let index = -1;
  do {
    value /= 1024;
    index++;
  } while (value >= 1024 && index < units.length - 1);
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[index]}`;
}

function fileIcon(file: CrawlStructureFile) {
  if (file.mimeType.startsWith("image/")) return <FileImage size={14} />;
  if (file.mimeType === "text/html") return <FileText size={14} />;
  if (file.mimeType === "text/css" || /javascript|json|xml/.test(file.mimeType)) return <Code2 size={14} />;
  return <File size={14} />;
}

function TreeBranch({
  node,
  selectedPath,
  onSelect,
  depth = 0
}: {
  node: TreeNode;
  selectedPath: string;
  onSelect: (file: CrawlStructureFile) => void;
  depth?: number;
}) {
  const entries = [...node.children.values()].sort((left, right) => {
    if (Boolean(left.file) !== Boolean(right.file)) return left.file ? 1 : -1;
    return left.name.localeCompare(right.name);
  });
  return (
    <ul className="structure-tree-list" role={depth === 0 ? "tree" : "group"}>
      {entries.map((entry) => entry.file ? (
        <li key={entry.path} role="treeitem" aria-selected={selectedPath === entry.path}>
          <button
            type="button"
            className={selectedPath === entry.path ? "structure-tree-file selected" : "structure-tree-file"}
            style={{ "--tree-depth": depth } as React.CSSProperties}
            onClick={() => onSelect(entry.file!)}
            title={`${entry.path} · ${formatBytes(entry.sizeBytes)}`}
          >
            {fileIcon(entry.file)}
            <span>{entry.name}</span>
          </button>
        </li>
      ) : (
        <li key={entry.path} className="structure-tree-directory">
          <details>
            <summary style={{ "--tree-depth": depth } as React.CSSProperties}>
              <ChevronRight className="tree-chevron" size={13} />
              <Folder className="tree-folder" size={14} />
              <FolderOpen className="tree-folder-open" size={14} />
              <span>{entry.name}</span>
              <small>{formatBytes(entry.sizeBytes)}</small>
            </summary>
            <TreeBranch node={entry} selectedPath={selectedPath} onSelect={onSelect} depth={depth + 1} />
          </details>
        </li>
      ))}
    </ul>
  );
}

export function StructureExplorer({ runId, runStatus, reconstructionId, onOpenInStudio }: StructureExplorerProps) {
  const [query, setQuery] = useState("");
  const [structure, setStructure] = useState<CrawlStructureResponse | null>(null);
  const [files, setFiles] = useState<CrawlStructureFile[]>([]);
  const [selectedFile, setSelectedFile] = useState<CrawlStructureFile | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [viewport, setViewport] = useState<(typeof VIEWPORTS)[number]["name"]>("Desktop");
  const [zoom, setZoom] = useState(100);
  const [refreshKey, setRefreshKey] = useState(0);
  const [formatOpen, setFormatOpen] = useState(false);
  const [formatMode, setFormatMode] = useState<"file" | "folder" | "project">("project");
  const [formatPath, setFormatPath] = useState("");
  const [formatting, setFormatting] = useState(false);
  const [formatResult, setFormatResult] = useState<CrawlFormattingResponse | null>(null);
  const [formattedAvailable, setFormattedAvailable] = useState(false);
  const { pushToast } = useToast();

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError("");
      void getCrawlStructure(runId, { limit: STRUCTURE_PAGE_SIZE, offset: 0, query })
        .then((result) => {
          if (cancelled) return;
          setStructure(result);
          setFiles(result.files);
          setSelectedFile((current) => result.files.find((file) => file.path === current?.path) ?? null);
        })
        .catch((requestError: unknown) => {
          if (!cancelled) setError(requestError instanceof Error ? requestError.message : "Could not load crawl structure");
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, query ? 220 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [runId, query]);

  const tree = useMemo(() => makeTree(files), [files]);
  const selectedPage = selectedFile?.pageId && structure
    ? structure.pages.find((page) => page.id === selectedFile.pageId)
    : undefined;
  const selectedImage = Boolean(selectedFile?.mimeType.startsWith("image/"));
  const imageUrl = selectedFile?.kind === "screenshot" && selectedFile.pageId
    ? `/api/crawl-runs/${encodeURIComponent(runId)}/preview-screenshots/${encodeURIComponent(selectedFile.pageId)}`
    : selectedFile?.kind === "asset" && selectedFile.assetId
      ? getCrawlPreviewAssetUrl(runId, selectedFile.assetId)
      : "";
  const selectedHtml = selectedFile?.kind === "page" && selectedPage;
  const activeViewport = VIEWPORTS.find((item) => item.name === viewport) ?? VIEWPORTS[0];
  const previewUrl = selectedHtml && selectedFile.pageId
    ? getCrawlPreviewPageUrl(runId, selectedFile.pageId)
    : "";
  const canLoadMore = Boolean(structure && files.length < structure.pagination.total);

  async function loadMore() {
    if (!structure || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const result = await getCrawlStructure(runId, {
        limit: STRUCTURE_PAGE_SIZE,
        offset: files.length,
        query
      });
      setFiles((current) => [...current, ...result.files]);
      setStructure(result);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load more files");
    } finally {
      setLoadingMore(false);
    }
  }

  function openFormatter() {
    setFormatMode(selectedFile ? "file" : "project");
    setFormatPath(selectedFile?.path ?? "");
    setFormatResult(null);
    setFormatOpen(true);
  }

  async function runFormatting(operation: "preview" | "apply") {
    if (formatting) return;
    setFormatting(true);
    setError("");
    try {
      const result = await formatCrawlProject(runId, {
        operation,
        mode: formatMode,
        ...(formatMode !== "project" ? { path: formatPath } : {})
      });
      setFormatResult(result);
      setFormattedAvailable(result.formattedProjectAvailable);
      if (operation === "apply") {
        pushToast(
          `Formatted copy ready: ${result.summary.formatted} formatted, ${result.summary.skipped} skipped, ${result.summary.failed} failed.`,
          result.summary.failed ? "info" : "success"
        );
      }
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : "Could not format project";
      setError(message);
      pushToast(message, "error");
    } finally {
      setFormatting(false);
    }
  }

  return (
    <section className="structure-workspace" aria-label="Crawled website structure and preview">
      <header className="panel structure-toolbar">
        <div>
          <strong>Captured website</strong>
          <small>
            {loading ? "Loading file inventory…" : structure
              ? `${structure.fileCount.toLocaleString()} files · ${formatBytes(structure.totalBytes)}`
              : runStatus === "running" ? "Crawl is still running" : "No captured files"}
          </small>
        </div>
        <label className="structure-search">
          <span className="sr-only">Search files</span>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search files…" />
        </label>
        <div className="structure-format-actions">
          <button type="button" className="secondary-button" onClick={openFormatter} disabled={!structure?.fileCount}>
            <FileCode2 size={15} /> Format copy
          </button>
          {formattedAvailable && (
            <a className="secondary-button" href={getCrawlFormattedArchiveUrl(runId)} download>
              <Download size={15} /> Export formatted
            </a>
          )}
        </div>
      </header>

      {error && <div className="notice error" role="alert">{error}</div>}

      <div className="structure-columns">
        <section className="panel structure-explorer" aria-label="Project file explorer">
          <div className="structure-panel-heading">
            <h2>Files</h2>
            <span>{structure ? `${files.length}/${structure.fileCount}` : "—"}</span>
          </div>
          {loading ? (
            <div className="empty-row" role="status" aria-busy="true">Loading captured files…</div>
          ) : files.length === 0 ? (
            <div className="structure-empty">
              <Folder size={22} />
              <strong>{query ? "No matching files" : "No captured files yet"}</strong>
              <span>{query ? "Try another search." : "Complete a crawl to populate this structure."}</span>
            </div>
          ) : (
            <>
              <div className="structure-tree-scroll">
                <TreeBranch node={tree} selectedPath={selectedFile?.path ?? ""} onSelect={setSelectedFile} />
                {canLoadMore && (
                  <button className="structure-load-more" type="button" disabled={loadingMore} onClick={() => void loadMore()}>
                    {loadingMore ? "Loading…" : `Load more (${files.length} of ${structure?.fileCount ?? 0})`}
                  </button>
                )}
              </div>
            </>
          )}
        </section>

        <section className="panel structure-preview" aria-label="Website preview">
          <div className="structure-panel-heading structure-preview-heading">
            <div className="structure-preview-title">
              <h2>Website Preview</h2>
              <small title={selectedFile?.sourceUrl}>{selectedFile?.path ?? "Select a captured HTML page or image"}</small>
            </div>
            <div className="structure-preview-actions">
              {VIEWPORTS.map(({ name, icon: Icon }) => (
                <button
                  type="button"
                  className={viewport === name ? "icon-button active" : "icon-button"}
                  key={name}
                  aria-label={`${name} viewport`}
                  aria-pressed={viewport === name}
                  onClick={() => setViewport(name)}
                >
                  <Icon size={15} />
                </button>
              ))}
              <button
                type="button"
                className="icon-button"
                aria-label="Zoom out"
                disabled={zoom <= 50}
                onClick={() => setZoom((value) => Math.max(50, value - 10))}
              ><ZoomOut size={15} /></button>
              <span className="structure-zoom-label">{zoom}%</span>
              <button
                type="button"
                className="icon-button"
                aria-label="Zoom in"
                disabled={zoom >= 125}
                onClick={() => setZoom((value) => Math.min(125, value + 10))}
              ><ZoomIn size={15} /></button>
              <button
                type="button"
                className="icon-button"
                aria-label="Refresh preview"
                disabled={!selectedHtml && !selectedImage}
                onClick={() => setRefreshKey((value) => value + 1)}
              ><RefreshCw size={15} /></button>
              {previewUrl && (
                <a className="icon-button" href={previewUrl} target="_blank" rel="noopener noreferrer" aria-label="Open preview in a new tab">
                  <File size={15} />
                </a>
              )}
            </div>
          </div>
          {selectedHtml ? (
            <div className="structure-viewport-stage">
              <iframe
                key={`${previewUrl}:${refreshKey}`}
                title={`Isolated preview: ${selectedPage.title}`}
                src={previewUrl}
                sandbox=""
                referrerPolicy="no-referrer"
                loading="eager"
                style={{ width: `${activeViewport.width}px`, transform: `scale(${zoom / 100})` }}
              />
            </div>
          ) : selectedFile && selectedImage && imageUrl ? (
            <div className="structure-image-preview" key={`${selectedFile.path}:${refreshKey}`}>
              <img src={imageUrl} alt={`Captured ${selectedFile.name}`} />
            </div>
          ) : selectedFile ? (
            <div className="structure-file-details">
              <div className="structure-file-icon">{fileIcon(selectedFile)}</div>
              <h3>{selectedFile.name}</h3>
              <dl>
                <div><dt>Path</dt><dd>{selectedFile.path}</dd></div>
                <div><dt>Type</dt><dd>{selectedFile.mimeType}</dd></div>
                <div><dt>Size</dt><dd>{formatBytes(selectedFile.sizeBytes)}</dd></div>
                <div><dt>Source</dt><dd>{selectedFile.sourceUrl}</dd></div>
              </dl>
              {reconstructionId && onOpenInStudio && /\.(css|m?js|tsx?|json|xml)$/i.test(selectedFile.name) && (
                <button type="button" className="secondary-button" onClick={onOpenInStudio}>
                  Open Studio workspace
                </button>
              )}
              <p className="muted-note">
                Captured source files are read-only here. Studio edits the separate reconstruction workspace.
              </p>
            </div>
          ) : (
            <div className="structure-preview-empty">
              <Monitor size={25} />
              <strong>Select a page to preview</strong>
              <span>HTML is rendered in a sandboxed frame with page scripts disabled.</span>
            </div>
          )}
        </section>
      </div>

      <Modal open={formatOpen} title="Format a separate project copy" onClose={() => !formatting && setFormatOpen(false)}>
        <div className="stack-md formatter-dialog">
          <p className="muted-note">
            Original crawl files are read-only. Prettier writes formatted files into a separate exportable copy.
          </p>
          <label>
            <span>Formatting scope</span>
            <select
              value={formatMode}
              onChange={(event) => setFormatMode(event.target.value as "file" | "folder" | "project")}
              disabled={formatting}
            >
              <option value="file">Single file</option>
              <option value="folder">Folder</option>
              <option value="project">Entire project</option>
            </select>
          </label>
          {formatMode !== "project" && (
            <label>
              <span>{formatMode === "file" ? "File path" : "Folder path"}</span>
              <input
                value={formatPath}
                onChange={(event) => setFormatPath(event.target.value)}
                placeholder={formatMode === "file" ? "index.html" : "assets"}
                disabled={formatting}
              />
            </label>
          )}
          {formatResult && (
            <div className="formatter-results" aria-live="polite">
              <strong>
                {formatResult.summary.formatted} formatted · {formatResult.summary.skipped} skipped · {formatResult.summary.failed} failed
              </strong>
              <div className="formatter-result-list">
                {formatResult.results.slice(0, 40).map((result) => (
                  <details key={result.relativePath} className={`formatter-result ${result.status}`}>
                    <summary>
                      <span>{result.relativePath || "Project"}</span>
                      <small>{result.status}{result.reason ? ` · ${result.reason}` : ""}</small>
                    </summary>
                    {result.message && <pre>{result.message}</pre>}
                    {result.diff && <pre>{result.diff}</pre>}
                  </details>
                ))}
                {formatResult.totalFiles > formatResult.results.length && (
                  <small>Showing the first {formatResult.results.length} of {formatResult.totalFiles} file results.</small>
                )}
              </div>
            </div>
          )}
          <div className="form-actions">
            <button type="button" className="secondary-button" disabled={formatting} onClick={() => void runFormatting("preview")}>
              {formatting ? "Working…" : "Preview changes"}
            </button>
            <button type="button" className="primary-button" disabled={formatting} onClick={() => void runFormatting("apply")}>
              {formatting ? "Formatting…" : "Create formatted copy"}
            </button>
          </div>
        </div>
      </Modal>
    </section>
  );
}
