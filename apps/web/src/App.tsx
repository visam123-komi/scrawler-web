import { useEffect, useState } from "react";
import { Link, Navigate, NavLink, Route, Routes, useNavigate, useParams } from "react-router-dom";
import {
  Activity,
  Bell,
  Boxes,
  ChevronDown,
  Download,
  FolderKanban,
  Globe2,
  History,
  LayoutDashboard,
  Menu,
  Plus,
  Search,
  Settings,
  Sparkles,
  Trash2
} from "lucide-react";
import type { AiProviderStatus, AiTask, AnalysisReport, AssetCategory, AssetDownloadStatus, CrawledPage, CrawlRun, LocalAuthStatus, Notification, PlatformStatus, Project, ReconstructionRun, StudioCheckpoint, StudioFile, ValidationRun } from "@extractor/shared";
import {
  buildStudio,
  cancelCrawl,
  createAiTask,
  createCheckpoint,
  createProject,
  deleteProject,
  generateAnalysis,
  getPlatformStatus,
  getNotifications,
  getLocalAuth,
  getGitStatus,
  getPreview,
  initGit,
  markNotificationRead,
  getAnalysis,
  getAiStatus,
  getAiTasks,
  getCheckpoints,
  getCrawlRun,
  getCrawlAssets,
  getCrawlRuns,
  fetchCrawlArchive,
  getProject,
  getProjects,
  getReconstructions,
  getStudioFile,
  getStudioFiles,
  getValidations,
  searchProjects,
  restoreCheckpoint,
  saveStudioFile,
  startCrawl,
  startReconstruction,
  validateReconstruction
} from "./api";

type SaveFilePickerWindow = Window & {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<{
    createWritable: () => Promise<WritableStream<Uint8Array>>;
  }>;
};

function AppLayout({ children }: { children: React.ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [searchText, setSearchText] = useState("");
  const [searchResults, setSearchResults] = useState<Array<{ type: string; id: string; title: string; detail: string }>>([]);
  useEffect(() => {
    void getNotifications().then(setNotifications).catch(() => setNotifications([]));
  }, []);
  useEffect(() => {
    if (!searchText.trim()) {
      setSearchResults([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void searchProjects(searchText).then(setSearchResults).catch(() => setSearchResults([]));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchText]);
  return (
    <div className={collapsed ? "app-shell collapsed" : "app-shell"}>
      <aside className="sidebar">
        <Link className="brand" to="/" aria-label="Scrawler dashboard">
          <span className="brand-name">Scrawler</span>
        </Link>
        <nav className="main-nav" aria-label="Main navigation">
          <NavLink to="/" end><LayoutDashboard size={18} /><span>Overview</span></NavLink>
          <NavLink to="/projects"><FolderKanban size={18} /><span>Projects</span></NavLink>
          <NavLink to="/activity"><Activity size={18} /><span>Activity</span></NavLink>
          <NavLink to="/history"><History size={18} /><span>History</span></NavLink>
        </nav>
        <div className="sidebar-divider" />
        <nav className="main-nav" aria-label="Workspace navigation">
          <NavLink to="/settings"><Settings size={18} /><span>Settings</span></NavLink>
        </nav>
        <button className="collapse-button" onClick={() => setCollapsed((value) => !value)} aria-label="Toggle sidebar">
          <Menu size={17} />
        </button>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <button className="project-picker" aria-label="Choose workspace">
            <span>Personal workspace</span><ChevronDown size={15} />
          </button>
          <div className="topbar-actions">
            <label className="search">
              <Search size={15} />
              <input aria-label="Global search" placeholder="Search" value={searchText} onChange={(event) => setSearchText(event.target.value)} />
              <kbd>⌘ K</kbd>
            </label>
            <button className="icon-button" aria-label="Notifications" onClick={() => void getNotifications().then(setNotifications)}><Bell size={17} />{notifications.some((item) => !item.read) && <span className="notification-dot" />}</button>
            <button className="avatar" aria-label="Account menu">RM</button>
          </div>
          {searchResults.length > 0 && (
            <div className="global-results">
              {searchResults.map((result) => (
                <Link key={result.id} to={`/projects/${result.id}`} onClick={() => setSearchText("")}>
                  <strong>{result.title}</strong><small>{result.detail}</small>
                </Link>
              ))}
            </div>
          )}
        </header>
        <main>{children}</main>
      </div>
    </div>
  );
}

function Dashboard() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [platformStatus, setPlatformStatus] = useState<PlatformStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function refresh() {
    setLoading(true);
    setError("");
    try {
      setProjects(await getProjects());
      setPlatformStatus(await getPlatformStatus());
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load dashboard");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void refresh(); }, []);

  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Workspace</p>
          <h1>Overview</h1>
        </div>
        <Link className="primary-button" to="/projects/new"><Plus size={17} /> New project</Link>
      </div>

      {error && <div className="notice error">{error}</div>}

      <section className="metrics" aria-label="Workspace metrics">
        <article><span>Projects</span><strong>{loading ? "—" : platformStatus?.projects ?? projects.length}</strong><small>Stored locally</small></article>
        <article><span>Crawl runs</span><strong>{loading ? "—" : platformStatus?.crawlRuns ?? 0}</strong><small>Persisted runs</small></article>
        <article><span>Reconstructions</span><strong>{loading ? "—" : platformStatus?.reconstructionRuns ?? 0}</strong><small>Generated projects</small></article>
        <article><span>Notifications</span><strong>{loading ? "—" : platformStatus?.unreadNotifications ?? 0}</strong><small>Unread items</small></article>
      </section>

      <div className="section-heading">
        <h2>Recent projects</h2>
        <Link to="/projects">View all</Link>
      </div>
      <ProjectList projects={projects} loading={loading} onChange={refresh} />

      <div className="dashboard-grid">
        <section className="panel">
          <div className="panel-heading"><h2>Crawl activity</h2><button className="text-button">Live</button></div>
          {loading ? <div className="empty-row">Loading activity…</div> : <div className="empty-row">
            <Activity size={20} /><span>No crawl activity yet</span>
          </div>}
        </section>
        <section className="panel">
          <div className="panel-heading"><h2>Quick actions</h2></div>
          <div className="quick-actions">
            <Link to="/projects/new"><span><Plus size={16} /></span> Create project</Link>
            <Link to="/projects"><span><Boxes size={16} /></span> Inspect results</Link>
            <Link to="/settings"><span><Sparkles size={16} /></span> Configure providers</Link>
          </div>
        </section>
      </div>
    </div>
  );
}

function ProjectList({ projects, loading, onChange }: { projects: Project[]; loading: boolean; onChange: () => void }) {
  const [deleting, setDeleting] = useState("");
  async function remove(id: string) {
    setDeleting(id);
    try {
      await deleteProject(id);
      onChange();
    } finally {
      setDeleting("");
    }
  }
  if (loading) return <div className="panel empty-row">Loading projects…</div>;
  if (projects.length === 0) return (
    <div className="panel empty-state">
      <span className="empty-icon"><FolderKanban size={22} /></span>
      <div><h3>No projects yet</h3><p>Create one to begin inspecting an authorized public website.</p></div>
      <Link className="secondary-button" to="/projects/new">Create project</Link>
    </div>
  );
  return (
    <div className="project-list">
      {projects.map((project) => (
        <article className="project-row" key={project.id}>
          <Link className="project-link" to={`/projects/${project.id}`}>
            <span className="project-icon"><Globe2 size={17} /></span>
            <div><strong>{project.name}</strong><small>{project.targetUrl}</small></div>
          </Link>
          <span className={`status ${project.status}`}>{project.status}</span>
          <time>{new Date(project.updatedAt).toLocaleDateString()}</time>
          <button className="icon-button" disabled={deleting === project.id} onClick={() => void remove(project.id)} aria-label={`Delete ${project.name}`}>
            <Trash2 size={16} />
          </button>
        </article>
      ))}
    </div>
  );
}

function Projects() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const refresh = async () => {
    setLoading(true);
    setProjects(await getProjects());
    setLoading(false);
  };
  useEffect(() => { void refresh(); }, []);
  return (
    <div className="page">
      <div className="page-heading">
        <div><p className="eyebrow">Library</p><h1>Projects</h1></div>
        <Link className="primary-button" to="/projects/new"><Plus size={17} /> New project</Link>
      </div>
      <ProjectList projects={projects} loading={loading} onChange={refresh} />
    </div>
  );
}

function NewProject() {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [targetUrl, setTargetUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const project = await createProject(name, targetUrl);
      navigate(`/projects/${project.id}`);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not create project");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="page narrow">
      <div className="page-heading"><div><p className="eyebrow">New extraction</p><h1>Create project</h1></div></div>
      <form className="panel form-panel" onSubmit={submit}>
        {error && <div className="notice error">{error}</div>}
        <label><span>Project name</span><input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} placeholder="Acme website analysis" /></label>
        <label><span>Target URL</span><input required type="url" value={targetUrl} onChange={(event) => setTargetUrl(event.target.value)} placeholder="https://example.com" /></label>
        <div className="notice"><strong>Authorized use only.</strong> Enter a publicly accessible website you own or have permission to inspect.</div>
        <div className="form-actions">
          <Link className="secondary-button" to="/projects">Cancel</Link>
          <button className="primary-button" disabled={submitting}>{submitting ? "Creating…" : "Create project"}</button>
        </div>
      </form>
    </div>
  );
}

function formatAssetBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let size = value;
  let unitIndex = -1;
  do {
    size /= 1024;
    unitIndex++;
  } while (size >= 1024 && unitIndex < units.length - 1);
  return `${size.toFixed(size < 10 ? 1 : 0)} ${units[unitIndex]}`;
}

function AssetInventory({ runId, runStatus }: { runId: string; runStatus: CrawlRun["status"] }) {
  const pageSize = 25;
  const [category, setCategory] = useState<AssetCategory | "all">("all");
  const [status, setStatus] = useState<AssetDownloadStatus | "all">("all");
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<typeof getCrawlAssets>> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    let loadedOnce = false;
    const load = async () => {
      if (!loadedOnce) {
        setLoading(true);
        setResult(null);
      }
      try {
        const inventory = await getCrawlAssets(runId, {
          limit: pageSize,
          offset: page * pageSize,
          ...(category === "all" ? {} : { category }),
          ...(status === "all" ? {} : { status })
        });
        if (active) {
          setResult(inventory);
          setError("");
        }
      } catch (requestError) {
        if (active) setError(requestError instanceof Error ? requestError.message : "Could not load asset inventory");
      } finally {
        if (active) {
          loadedOnce = true;
          setLoading(false);
        }
      }
    };
    void load();
    const timer = runStatus === "pending" || runStatus === "running"
      ? window.setInterval(() => { void load(); }, 2000)
      : null;
    return () => {
      active = false;
      if (timer !== null) window.clearInterval(timer);
    };
  }, [runId, runStatus, category, status, page]);

  const report = result?.report;
  const totalPages = Math.max(1, Math.ceil((result?.pagination.total ?? 0) / pageSize));
  const uncaptured = report
    ? report.failedAssets + report.skippedAssets + report.blockedAssets + report.pendingAssets
    : 0;

  return (
    <section className="panel asset-inventory" aria-labelledby="asset-inventory-title" aria-busy={loading}>
      <div className="panel-heading asset-inventory-heading">
        <div>
          <h2 id="asset-inventory-title">Asset inventory</h2>
          <small>{report ? `${report.discoveredAssets.toLocaleString()} discovered` : "Images, media, scripts, stylesheets, and more"}</small>
        </div>
        <div className="asset-filters">
          <label>
            <span className="visually-hidden">Filter by category</span>
            <select value={category} onChange={(event) => {
              setCategory(event.target.value as AssetCategory | "all");
              setPage(0);
            }}>
              <option value="all">All categories</option>
              <option value="image">Images</option>
              <option value="font">Fonts</option>
              <option value="stylesheet">Stylesheets</option>
              <option value="script">Scripts</option>
              <option value="media">Media</option>
              <option value="data">Data</option>
              <option value="model">3D models</option>
              <option value="document">Documents</option>
              <option value="other">Other</option>
              <option value="unknown">Unknown</option>
            </select>
          </label>
          <label>
            <span className="visually-hidden">Filter by download status</span>
            <select value={status} onChange={(event) => {
              setStatus(event.target.value as AssetDownloadStatus | "all");
              setPage(0);
            }}>
              <option value="all">All statuses</option>
              <option value="downloaded">Downloaded</option>
              <option value="failed">Failed</option>
              <option value="skipped">Skipped</option>
              <option value="blocked">Blocked</option>
              <option value="pending">Pending</option>
            </select>
          </label>
        </div>
      </div>
      {error && <div className="notice error asset-error">{error}</div>}
      {report && (
        <div className="asset-summary">
          <article><span>Captured</span><strong>{report.downloadedAssets.toLocaleString()}</strong></article>
          <article><span>Not captured</span><strong className={uncaptured > 0 ? "asset-warning" : ""}>{uncaptured.toLocaleString()}</strong></article>
          <article><span>Downloaded size</span><strong>{formatAssetBytes(report.totalDownloadedBytes)}</strong></article>
          <article><span>Duplicate content</span><strong>{report.duplicateContentAssets.toLocaleString()}</strong></article>
        </div>
      )}
      {loading && !result ? (
        <div className="empty-row">Loading asset inventory…</div>
      ) : result && result.assets.length > 0 ? (
        <div className="asset-list">
          {result.assets.map((asset) => (
            <article key={asset.id} className="asset-row">
              <span className={`asset-kind ${asset.category}`} aria-hidden="true">{asset.category.slice(0, 3)}</span>
              <div className="asset-main">
                <strong title={asset.filename ?? asset.url}>{asset.filename ?? asset.url}</strong>
                <a href={asset.url} target="_blank" rel="noreferrer" title={asset.url}>{asset.url}</a>
                <small>
                  {asset.mimeType ?? asset.extension?.toUpperCase() ?? "Type unavailable"}
                  {" · "}
                  {asset.referenceCount.toLocaleString()} reference{asset.referenceCount === 1 ? "" : "s"}
                  {asset.discoveryMethods.length > 0 ? ` · ${asset.discoveryMethods.join(", ")}` : ""}
                </small>
                {asset.errorMessage && <small className="asset-error-text">{asset.errorMessage}</small>}
              </div>
              <span className={`asset-status ${asset.downloadStatus}`}>{asset.downloadStatus}</span>
              <span className="asset-size">{asset.sizeBytes === null ? "—" : formatAssetBytes(asset.sizeBytes)}</span>
            </article>
          ))}
        </div>
      ) : result ? (
        <div className="empty-row">
          {result.report.discoveredAssets === 0 ? "No assets have been discovered for this crawl" : "No assets match these filters"}
        </div>
      ) : null}
      {result && result.pagination.total > 0 && (
        <div className="asset-pagination">
          <span>
            Showing {result.pagination.offset + 1}–{Math.min(result.pagination.offset + result.assets.length, result.pagination.total)}
            {" of "}
            {result.pagination.total.toLocaleString()}
          </span>
          <div>
            <button className="secondary-button" disabled={page === 0 || loading} onClick={() => setPage((value) => Math.max(0, value - 1))}>Previous</button>
            <small>Page {page + 1} of {totalPages}</small>
            <button className="secondary-button" disabled={page + 1 >= totalPages || loading} onClick={() => setPage((value) => value + 1)}>Next</button>
          </div>
        </div>
      )}
    </section>
  );
}

function ProjectOverview() {
  const { id } = useParams();
  const [project, setProject] = useState<Project | null>(null);
  const [runs, setRuns] = useState<CrawlRun[]>([]);
  const [selected, setSelected] = useState<{ run: CrawlRun; pages: CrawledPage[] } | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisReport | null>(null);
  const [reconstructions, setReconstructions] = useState<ReconstructionRun[]>([]);
  const [studioFiles, setStudioFiles] = useState<StudioFile[]>([]);
  const [selectedFile, setSelectedFile] = useState("");
  const [fileContent, setFileContent] = useState("");
  const [checkpoints, setCheckpoints] = useState<StudioCheckpoint[]>([]);
  const [buildOutput, setBuildOutput] = useState("");
  const [validations, setValidations] = useState<ValidationRun[]>([]);
  const [gitStatus, setGitStatus] = useState<{ initialized: boolean; output: string; remoteConfigured: boolean } | null>(null);
  const [preview, setPreview] = useState<{ available: boolean; indexPath: string; viewports: Array<{ name: string; width: number; height: number }> } | null>(null);
  const [maxPages, setMaxPages] = useState(10);
  const [maxDepth, setMaxDepth] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [downloadingArchive, setDownloadingArchive] = useState(false);

  async function refresh() {
    if (!id) return;
    setLoading(true);
    setError("");
    try {
      const [loadedProject, loadedRuns] = await Promise.all([getProject(id), getCrawlRuns(id)]);
      setProject(loadedProject);
      setRuns(loadedRuns);
      if (loadedRuns[0]) {
        setSelected(await getCrawlRun(loadedRuns[0].id));
        setAnalysis(await getAnalysis(loadedRuns[0].id));
        setReconstructions(await getReconstructions(loadedRuns[0].id));
      }
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load project");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void refresh(); }, [id]);
  useEffect(() => {
    const shouldPoll = runs.some((run) => run.status === "pending" || run.status === "running")
      || reconstructions.some((run) => run.status === "pending" || run.status === "building");
    if (!shouldPoll) return;
    const timer = window.setInterval(() => { void refresh(); }, 2000);
    return () => window.clearInterval(timer);
  }, [runs]);

  async function start() {
    if (!id) return;
    setError("");
    try {
      await startCrawl(id, maxPages, maxDepth);
      await refresh();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not start crawl");
    }
  }

  async function selectRun(runId: string) {
    try {
      setSelected(await getCrawlRun(runId));
      setAnalysis(await getAnalysis(runId));
      setReconstructions(await getReconstructions(runId));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load run");
    }
  }

  async function downloadArchive() {
    if (!selected) return;
    const runId = selected.run.id;
    const filename = `scrawler-crawl-${runId}.zip`;
    setError("");
    setDownloadingArchive(true);
    try {
      const pickerWindow = window as SaveFilePickerWindow;
      if (pickerWindow.showSaveFilePicker) {
        const fileHandle = await pickerWindow.showSaveFilePicker({ suggestedName: filename });
        const response = await fetchCrawlArchive(runId);
        if (!response.body) throw new Error("The archive response did not contain a file stream");
        await response.body.pipeTo(await fileHandle.createWritable());
        return;
      }

      const response = await fetchCrawlArchive(runId);
      const objectUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    } catch (requestError) {
      if (requestError instanceof DOMException && requestError.name === "AbortError") return;
      setError(requestError instanceof Error ? requestError.message : "Could not download crawl archive");
    } finally {
      setDownloadingArchive(false);
    }
  }

  async function cancel() {
    if (!selected) return;
    try {
      await cancelCrawl(selected.run.id);
      await refresh();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not cancel crawl");
    }
  }

  async function analyze() {
    if (!selected) return;
    setError("");
    try {
      setAnalysis(await generateAnalysis(selected.run.id));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not analyze crawl");
    }
  }

  async function reconstruct() {
    if (!selected) return;
    setError("");
    try {
      await startReconstruction(selected.run.id);
      setReconstructions(await getReconstructions(selected.run.id));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not start reconstruction");
    }
  }

  async function openStudio(reconstructionId: string) {
    try {
      const files = await getStudioFiles(reconstructionId);
      setStudioFiles(files);
      setCheckpoints(await getCheckpoints(reconstructionId));
      setValidations(await getValidations(reconstructionId));
      const preferred = files.find((file) => file.path.endsWith("src/App.tsx")) ?? files[0];
      if (preferred) {
        setSelectedFile(preferred.path);
        setFileContent(await getStudioFile(reconstructionId, preferred.path));
      }
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not open studio");
    }
  }

  async function chooseStudioFile(reconstructionId: string, filePath: string) {
    try {
      setSelectedFile(filePath);
      setFileContent(await getStudioFile(reconstructionId, filePath));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load file");
    }
  }

  async function saveFile(reconstructionId: string) {
    try {
      await saveStudioFile(reconstructionId, selectedFile, fileContent);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not save file");
    }
  }

  async function checkpoint(reconstructionId: string) {
    try {
      await createCheckpoint(reconstructionId, "Studio checkpoint");
      setCheckpoints(await getCheckpoints(reconstructionId));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not create checkpoint");
    }
  }

  async function restore(reconstructionId: string, checkpointId: string) {
    try {
      await restoreCheckpoint(reconstructionId, checkpointId);
      await openStudio(reconstructionId);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not restore checkpoint");
    }
  }

  async function buildReconstruction(reconstructionId: string) {
    try {
      const result = await buildStudio(reconstructionId);
      setBuildOutput(result.output);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not build reconstruction");
    }
  }

  async function runValidation(reconstructionId: string) {
    try {
      await validateReconstruction(reconstructionId);
      setValidations(await getValidations(reconstructionId));
      setTimeout(() => {
        void getValidations(reconstructionId).then(setValidations).catch(() => undefined);
      }, 3000);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not start validation");
    }
  }

  async function refreshGit(reconstructionId: string) {
    try {
      setGitStatus(await getGitStatus(reconstructionId));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not read Git status");
    }
  }

  async function initializeGit(reconstructionId: string) {
    try {
      setGitStatus(await initGit(reconstructionId));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not initialize Git");
    }
  }

  async function openPreview(reconstructionId: string) {
    try {
      setPreview(await getPreview(reconstructionId));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Preview is not available");
    }
  }

  if (loading && !project) return <div className="page"><div className="panel empty-row">Loading project…</div></div>;
  if (!project) return <div className="page"><div className="notice error">{error || "Project not found"}</div></div>;

  return (
    <div className="page">
      <div className="page-heading">
        <div><p className="eyebrow">Extraction project</p><h1>{project.name}</h1></div>
        <span className={`status ${project.status}`}>{project.status}</span>
      </div>
      {error && <div className="notice error">{error}</div>}
      <section className="panel form-panel project-inspector">
        <div className="target-row"><span className="project-icon"><Globe2 size={17} /></span><div><small>Target</small><strong>{project.targetUrl}</strong></div></div>
        <div className="crawl-controls">
          <label><span>Maximum pages</span><input type="number" min={1} max={25} value={maxPages} onChange={(event) => setMaxPages(Number(event.target.value))} /></label>
          <label><span>Maximum depth</span><input type="number" min={0} max={3} value={maxDepth} onChange={(event) => setMaxDepth(Number(event.target.value))} /></label>
          <button className="primary-button" onClick={() => void start()} disabled={runs.some((run) => run.status === "pending" || run.status === "running")}>Start crawl</button>
        </div>
      </section>

      <div className="crawl-grid">
        <section className="panel">
          <div className="panel-heading"><h2>Crawl runs</h2></div>
          {runs.length === 0 ? <div className="empty-row">No crawl runs</div> : (
            <div className="run-list">
              {runs.map((run) => (
                <button key={run.id} className={selected?.run.id === run.id ? "run-row active" : "run-row"} onClick={() => void selectRun(run.id)}>
                  <span><strong>{run.pagesCrawled} pages</strong><small>{new Date(run.createdAt).toLocaleString()}</small></span>
                  <span className={`status ${run.status}`}>{run.status}</span>
                </button>
              ))}
            </div>
          )}
        </section>
        <section className="panel">
          <div className="panel-heading crawl-result-heading">
            <h2>Discovered pages</h2>
            <div className="panel-actions">
              {selected && (selected.run.status === "pending" || selected.run.status === "running") && <button className="text-button" onClick={() => void cancel()}>Cancel</button>}
              {selected && selected.run.status !== "pending" && selected.run.status !== "running" && (
                <button className="archive-download-button" onClick={() => void downloadArchive()} disabled={downloadingArchive} aria-busy={downloadingArchive}>
                  <Download size={15} />
                  <span>{downloadingArchive ? "Saving ZIP…" : "Download archive"}</span>
                  <strong>ZIP</strong>
                </button>
              )}
              {selected?.run.status === "completed" && <button className="text-button" onClick={() => void analyze()}>{analysis ? "Refresh analysis" : "Analyze"}</button>}
            </div>
          </div>
          {!selected ? <div className="empty-row">Select a run to inspect pages</div> : selected.pages.length === 0 ? (
            <div className="empty-row">{selected.run.status === "running" ? "Crawl in progress…" : "No pages recorded"}</div>
          ) : (
            <div className="page-table">
              {selected.pages.map((page) => (
                <article key={page.id}>
                  <span className="depth-badge">D{page.depth}</span>
                  <div>
                    <strong>{page.title}</strong>
                    <a href={page.url} target="_blank" rel="noreferrer">{page.url}</a>
                    {page.crawlError && <small className="crawl-error">{page.crawlError}</small>}
                  </div>
                  <span className={`status ${page.crawlError ? "failed" : ""}`}>{page.statusCode ?? "error"}</span>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
      {selected && <AssetInventory key={selected.run.id} runId={selected.run.id} runStatus={selected.run.status} />}
      {analysis && (
        <>
          <div className="section-heading reconstruction-heading">
            <h2>Reconstruction</h2>
            <button className="primary-button" onClick={() => void reconstruct()} disabled={reconstructions.some((run) => run.status === "pending" || run.status === "building")}>
              Build React/Vite project
            </button>
          </div>
          {reconstructions.length > 0 && (
            <div className="panel reconstruction-list">
              {reconstructions.map((reconstruction) => (
                <article key={reconstruction.id}>
                  <span className={`status ${reconstruction.status}`}>{reconstruction.status}</span>
                  <div>
                    <strong>React + Vite reconstruction</strong>
                    {reconstruction.outputPath && <small>{reconstruction.outputPath}</small>}
                    {reconstruction.error && <small className="reconstruction-error">{reconstruction.error}</small>}
                  </div>
                  {reconstruction.buildOutput && <details><summary>Build output</summary><pre>{reconstruction.buildOutput}</pre></details>}
                </article>
              ))}
            </div>
          )}
          {reconstructions.some((reconstruction) => reconstruction.status === "completed") && (
            <section className="panel studio">
              {reconstructions.filter((reconstruction) => reconstruction.status === "completed").map((reconstruction) => (
                <div key={reconstruction.id}>
                  <div className="panel-heading">
                    <h2>Reconstruction Studio</h2>
                    <div className="studio-actions">
                      <button className="text-button" onClick={() => void openStudio(reconstruction.id)}>Open</button>
                      <button className="text-button" onClick={() => void checkpoint(reconstruction.id)}>Checkpoint</button>
                      <button className="text-button" onClick={() => void buildReconstruction(reconstruction.id)}>Build</button>
                      <button className="text-button" onClick={() => void runValidation(reconstruction.id)}>Validate</button>
                      <button className="text-button" onClick={() => void refreshGit(reconstruction.id)}>Git</button>
                      <button className="text-button" onClick={() => void openPreview(reconstruction.id)}>Preview</button>
                    </div>
                    {validations.length > 0 && (
                      <div className="validation-panel">
                        {validations.slice(0, 5).map((validation) => (
                          <article key={validation.id}>
                            <div className="validation-summary">
                              <span className={`status ${validation.status}`}>{validation.status}</span>
                              <strong>{validation.score}/100</strong>
                            </div>
                            <div className="validation-issues">
                              {validation.issues.map((issue, index) => (
                                <div key={`${issue.category}-${index}`} className={`issue ${issue.severity}`}>
                                  <span>{issue.severity}</span>
                                  <div><strong>{issue.message}</strong><small>{issue.evidence}</small><p>{issue.suggestion}</p></div>
                                </div>
                              ))}
                            </div>
                          </article>
                        ))}
                      </div>
                    )}
                  </div>
                  {gitStatus && (
                    <div className="notice studio-notice">
                      <strong>{gitStatus.initialized ? "Git initialized" : "Git not initialized"}</strong>
                      <pre>{gitStatus.output}</pre>
                      {!gitStatus.initialized && <button className="secondary-button" onClick={() => void initializeGit(reconstruction.id)}>Initialize local Git</button>}
                    </div>
                  )}
                  {preview && (
                    <div className="preview-panel">
                      <strong>Responsive preview presets</strong>
                      {preview.viewports.map((viewport) => (
                        <span key={viewport.name}>{viewport.name}: {viewport.width} × {viewport.height}</span>
                      ))}
                      <small>Artifact: {preview.indexPath}</small>
                    </div>
                  )}
                  <div className="studio-grid">
                    <aside>
                      <strong>Files</strong>
                      {studioFiles.map((file) => (
                        <button key={file.path} className={selectedFile === file.path ? "active" : ""} onClick={() => void chooseStudioFile(reconstruction.id, file.path)}>
                          {file.path}
                        </button>
                      ))}
                    </aside>
                    <div className="studio-editor">
                      <div className="editor-title">{selectedFile || "Select a file"}</div>
                      <textarea aria-label="Source editor" value={fileContent} onChange={(event) => setFileContent(event.target.value)} spellCheck={false} />
                      <button className="secondary-button" disabled={!selectedFile} onClick={() => void saveFile(reconstruction.id)}>Save file</button>
                    </div>
                    <aside>
                      <strong>Checkpoints</strong>
                      {checkpoints.map((item) => (
                        <button key={item.id} onClick={() => void restore(reconstruction.id, item.id)}>
                          {item.label}
                        </button>
                      ))}
                      {buildOutput && <pre className="studio-output">{buildOutput}</pre>}
                    </aside>
                  </div>
                </div>
              ))}
            </section>
          )}
        <div className="dashboard-grid analysis-grid">
          <section className="panel">
            <div className="panel-heading"><h2>Technology evidence</h2></div>
            {analysis.frameworkDetections.length === 0 ? <div className="empty-row">No framework markers detected</div> : (
              <div className="token-list">
                {analysis.frameworkDetections.map((detection) => (
                  <article key={detection.name}>
                    <strong>{detection.name}</strong>
                    <span>{Math.round(detection.confidence * 100)}% confidence</span>
                  </article>
                ))}
              </div>
            )}
          </section>
          <section className="panel">
            <div className="panel-heading"><h2>Design tokens</h2></div>
            <div className="token-list">
              <article><strong>Colors</strong><span>{analysis.designTokens.colors.length} observed</span></article>
              <article><strong>Font families</strong><span>{analysis.designTokens.fonts.length} observed</span></article>
              <article><strong>Font sizes</strong><span>{analysis.designTokens.fontSizes.length} observed</span></article>
              <article><strong>Spacing values</strong><span>{analysis.designTokens.spacing.length} observed</span></article>
            </div>
          </section>
          <section className="panel">
            <div className="panel-heading"><h2>Components and layout</h2></div>
            <div className="token-list">
              {analysis.componentSummary.map((component) => (
                <article key={component.kind}><strong>{component.kind}</strong><span>{component.count} observed</span></article>
              ))}
              <article><strong>Flex containers</strong><span>{analysis.layoutSummary.flexContainers} observed</span></article>
              <article><strong>Grid containers</strong><span>{analysis.layoutSummary.gridContainers} observed</span></article>
            </div>
          </section>
          <section className="panel">
            <div className="panel-heading"><h2>Evidence</h2></div>
            <div className="evidence-list">
              {analysis.evidence.slice(0, 12).map((item) => (
                <article key={item.id}>
                  <span className={`status ${item.kind}`}>{item.kind}</span>
                  <div><strong>{item.subject}</strong><small>{item.detail}</small></div>
                  <span>{Math.round(item.confidence * 100)}%</span>
                </article>
              ))}
            </div>
          </section>
        </div>
        </>
      )}
    </div>
  );
}

function AiSettings() {
  const [status, setStatus] = useState<AiProviderStatus | null>(null);
  const [auth, setAuth] = useState<LocalAuthStatus | null>(null);
  const [tasks, setTasks] = useState<AiTask[]>([]);
  const [prompt, setPrompt] = useState("");
  const [taskType, setTaskType] = useState<"explain" | "diagnose" | "plan">("explain");
  const [sharingEnabled, setSharingEnabled] = useState(false);
  const [error, setError] = useState("");

  async function refresh() {
    try {
      setStatus(await getAiStatus());
      setTasks(await getAiTasks());
      setAuth(await getLocalAuth());
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load AI settings");
    }
  }

  useEffect(() => { void refresh(); }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    try {
      await createAiTask({ taskType, prompt, sharingEnabled });
      setPrompt("");
      await refresh();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not create AI task");
    }
  }

  return (
    <div className="page">
      <div className="page-heading"><div><p className="eyebrow">Optional integration</p><h1>AI configuration</h1></div></div>
      {error && <div className="notice error">{error}</div>}
      <section className="panel ai-status">
        <div><span>Auth mode</span><strong>{auth?.mode ?? "Loading"}</strong></div>
        <div><span>Provider</span><strong>{status?.configured ? status.provider : "Disabled"}</strong></div>
        <div><span>Model</span><strong>{status?.model ?? "Not configured"}</strong></div>
        <div><span>Token usage</span><strong>{status?.usageTokens ?? 0} / {status?.budgetTokens ?? 0}</strong></div>
        <div><span>Sharing</span><strong>{status?.sharingEnabled ? "Enabled" : "Opt-in only"}</strong></div>
      </section>
      <form className="panel form-panel ai-form" onSubmit={submit}>
        <label><span>Task type</span><select value={taskType} onChange={(event) => setTaskType(event.target.value as "explain" | "diagnose" | "plan")}><option value="explain">Explain</option><option value="diagnose">Diagnose</option><option value="plan">Plan</option></select></label>
        <label><span>Prompt</span><textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} minLength={10} maxLength={4000} placeholder="Ask for a review of the supplied text..." /></label>
        <label className="checkbox-label"><input type="checkbox" checked={sharingEnabled} onChange={(event) => setSharingEnabled(event.target.checked)} /><span>I explicitly authorize this prompt to be sent to the configured provider</span></label>
        <button className="primary-button" disabled={!status?.configured || !sharingEnabled}>Create AI task</button>
      </form>
      <section className="panel ai-history">
        <div className="panel-heading"><h2>Task history</h2></div>
        {tasks.length === 0 ? <div className="empty-row">No AI tasks</div> : tasks.map((task) => (
          <article key={task.id}>
            <span className={`status ${task.status}`}>{task.status}</span>
            <div><strong>{task.taskType}</strong><small>{task.promptSummary}</small></div>
            {task.response && <p>{task.response}</p>}
            {task.error && <small className="reconstruction-error">{task.error}</small>}
          </article>
        ))}
      </section>
    </div>
  );
}

function HistoryPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    void getProjects().then(setProjects).catch((requestError: unknown) =>
      setError(requestError instanceof Error ? requestError.message : "Could not load history")
    );
  }, []);
  return (
    <div className="page">
      <div className="page-heading"><div><p className="eyebrow">Local workspace</p><h1>History</h1></div></div>
      {error && <div className="notice error">{error}</div>}
      {projects.length === 0 ? <div className="panel empty-row">No project history</div> : (
        <div className="panel history-list">
          {projects.map((project) => (
            <Link key={project.id} to={`/projects/${project.id}`}>
              <span className={`status ${project.status}`}>{project.status}</span>
              <div><strong>{project.name}</strong><small>{project.targetUrl}</small></div>
              <time>{new Date(project.updatedAt).toLocaleString()}</time>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function Placeholder({ title, description }: { title: string; description: string }) {
  return (
    <div className="page narrow">
      <div className="page-heading"><div><p className="eyebrow">Workspace</p><h1>{title}</h1></div></div>
      <div className="panel empty-state"><div><h3>{description}</h3><p>This capability is not yet implemented. No simulated data is shown.</p></div></div>
    </div>
  );
}

export default function App() {
  return (
    <AppLayout>
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/projects" element={<Projects />} />
        <Route path="/projects/new" element={<NewProject />} />
        <Route path="/projects/:id" element={<ProjectOverview />} />
        <Route path="/activity" element={<Placeholder title="Activity" description="No background jobs have been started." />} />
        <Route path="/history" element={<HistoryPage />} />
        <Route path="/settings" element={<AiSettings />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppLayout>
  );
}
