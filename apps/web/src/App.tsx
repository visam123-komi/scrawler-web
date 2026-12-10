import { createContext, useContext, useEffect, useState } from "react";
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import {
  Boxes,
  FolderKanban,
  Globe2,
  LayoutDashboard,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Sparkles,
  Trash2
} from "lucide-react";
import type { AiProviderStatus, AiTask, LocalAuthStatus, PlatformStatus, Project } from "@extractor/shared";
import {
  createAiTask,
  createProject,
  deleteProject,
  getAiStatus,
  getAiTasks,
  getLocalAuth,
  getPlatformStatus,
  getProjects
} from "./api";
import { CreateProjectModal } from "./components/CreateProjectModal";
import { Modal } from "./components/Modal";
import { Skeleton } from "./components/Skeleton";
import { ToastProvider, useToast } from "./components/Toast";
import { ProjectDetailPage } from "./pages/ProjectDetailPage";

type TopbarContextValue = {
  projectTitle: string | null;
  setProjectTitle: (title: string | null) => void;
};

const TopbarContext = createContext<TopbarContextValue>({
  projectTitle: null,
  setProjectTitle: () => {}
});

function AppLayout({ children }: { children: React.ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const [projectTitle, setProjectTitle] = useState<string | null>(null);
  const location = useLocation();

  useEffect(() => {
    if (!location.pathname.startsWith("/projects/")) {
      setProjectTitle(null);
    }
  }, [location.pathname]);

  let topbarTitle = "Overview";
  let breadcrumb: Array<{ label: string; to?: string }> = [{ label: "Workspace" }];
  let topbarAction: React.ReactNode = (
    <Link className="secondary-button topbar-cta" to="/projects/new">
      <Plus size={15} />
      <span>New project</span>
    </Link>
  );

  if (location.pathname === "/projects") {
    topbarTitle = "Projects";
    breadcrumb = [{ label: "Workspace", to: "/" }, { label: "Projects" }];
  } else if (location.pathname === "/projects/new") {
    topbarTitle = "New project";
    breadcrumb = [{ label: "Projects", to: "/projects" }, { label: "New project" }];
    topbarAction = (
      <Link className="secondary-button topbar-cta" to="/projects">
        <span>All projects</span>
      </Link>
    );
  } else if (location.pathname.startsWith("/projects/")) {
    topbarTitle = projectTitle ?? "Project detail";
    breadcrumb = [{ label: "Projects", to: "/projects" }, { label: topbarTitle }];
    topbarAction = (
      <Link className="secondary-button topbar-cta" to="/projects">
        <span>All projects</span>
      </Link>
    );
  } else if (location.pathname === "/settings" || location.pathname === "/ai") {
    topbarTitle = "AI Configuration";
    breadcrumb = [{ label: "Workspace", to: "/" }, { label: "AI Configuration" }];
    topbarAction = null;
  }

  return (
    <TopbarContext.Provider value={{ projectTitle, setProjectTitle }}>
      <div className={collapsed ? "app-shell collapsed" : "app-shell"}>
        <aside className="sidebar">
          <Link className="brand" to="/" aria-label="Scrawler overview">
            <span className="brand-name">Scrawler</span>
          </Link>
          <nav className="main-nav" aria-label="Main navigation">
            <NavLink to="/" end title="Overview" aria-label="Overview">
              <LayoutDashboard size={18} />
              <span>Overview</span>
            </NavLink>
            <NavLink to="/projects" title="Projects" aria-label="Projects">
              <FolderKanban size={18} />
              <span>Projects</span>
            </NavLink>
            <NavLink to="/settings" title="AI Configuration" aria-label="AI Configuration">
              <Sparkles size={18} />
              <span>AI Configuration</span>
            </NavLink>
          </nav>
          <button
            type="button"
            className="collapse-button"
            onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
          >
            {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </button>
        </aside>
        <div className="workspace">
          <header className="topbar">
            <div className="topbar-context">
              <nav className="topbar-breadcrumb" aria-label="Breadcrumb">
                {breadcrumb.map((item, index) => (
                  <span key={`${item.label}-${index}`} className="topbar-crumb">
                    {index > 0 && <span aria-hidden="true">/</span>}
                    {item.to ? <Link to={item.to}>{item.label}</Link> : <span>{item.label}</span>}
                  </span>
                ))}
              </nav>
              <strong className="topbar-title">{topbarTitle}</strong>
            </div>
            {topbarAction && <div className="topbar-actions">{topbarAction}</div>}
          </header>
          <main>{children}</main>
        </div>
      </div>
    </TopbarContext.Provider>
  );
}

function Dashboard() {
  const navigate = useNavigate();
  const [projects, setProjects] = useState<Project[]>([]);
  const [platformStatus, setPlatformStatus] = useState<PlatformStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [createOpen, setCreateOpen] = useState(false);

  async function refresh() {
    setLoading(true);
    setError("");
    try {
      const [loadedProjects, loadedStatus] = await Promise.all([getProjects(), getPlatformStatus()]);
      setProjects(loadedProjects);
      setPlatformStatus(loadedStatus);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load overview");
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
        <button type="button" className="primary-button" onClick={() => setCreateOpen(true)}>
          <Plus size={17} /> New project
        </button>
      </div>

      {error && <div className="notice error" role="alert">{error}</div>}

      {loading && (
        <div className="stack-lg">
          <section className="metrics" aria-label="Workspace metrics">
            <article><span className="skeleton-wide" /></article>
            <article><span className="skeleton-wide" /></article>
            <article><span className="skeleton-wide" /></article>
            <article><span className="skeleton-wide" /></article>
          </section>
          <div className="dashboard-grid">
            <section className="panel">
              <div className="panel-heading"><h2>Recent projects</h2></div>
              <div className="skeleton-list">
                <div className="skeleton-row" style={{ height: "64px" }} />
                <div className="skeleton-row" style={{ height: "64px" }} />
                <div className="skeleton-row" style={{ height: "64px" }} />
              </div>
            </section>
            <section className="panel">
              <div className="panel-heading"><h2>Quick actions</h2></div>
              <div className="skeleton-list">
                <div className="skeleton-row" style={{ height: "42px" }} />
                <div className="skeleton-row" style={{ height: "42px" }} />
                <div className="skeleton-row" style={{ height: "42px" }} />
              </div>
            </section>
          </div>
        </div>
      )}

      {!loading && (
        <section className="metrics" aria-label="Workspace metrics">
        <article>
          <span>Projects</span>
          <strong>{loading ? "—" : platformStatus?.projects ?? projects.length}</strong>
          <small>Stored locally</small>
        </article>
        <article>
          <span>Crawl runs</span>
          <strong>{loading ? "—" : platformStatus?.crawlRuns ?? 0}</strong>
          <small>Persisted runs</small>
        </article>
        <article>
          <span>Reconstructions</span>
          <strong>{loading ? "—" : platformStatus?.reconstructionRuns ?? 0}</strong>
          <small>Starter projects</small>
        </article>
        <article>
          <span>Validations</span>
          <strong>{loading ? "—" : platformStatus?.validationRuns ?? 0}</strong>
          <small>Recorded checks</small>
        </article>
      </section>
      )}

      <div className="dashboard-grid">
        <section className="panel">
          <div className="panel-heading">
            <h2>Recent projects</h2>
            <Link className="text-button" to="/projects">View all</Link>
          </div>
          {loading ? (
            <div className="empty-row">Loading projects…</div>
          ) : projects.length === 0 ? (
            <div className="empty-state">
              <span className="empty-icon"><FolderKanban size={22} /></span>
              <div>
                <h3>No projects yet</h3>
                <p>Create a project to inspect an authorized public website.</p>
              </div>
              <button type="button" className="secondary-button" onClick={() => setCreateOpen(true)}>
                Create project
              </button>
            </div>
          ) : (
            <div className="project-list-inner">
              {projects.slice(0, 6).map((project) => (
                <article className="project-row" key={project.id}>
                  <Link className="project-link" to={`/projects/${project.id}`}>
                    <span className="project-icon"><Globe2 size={17} /></span>
                    <div>
                      <strong>{project.name}</strong>
                      <small>{project.targetUrl}</small>
                    </div>
                  </Link>
                  <span className={`status ${project.latestCrawl?.status ?? project.status}`}>
                    {project.latestCrawl?.status ?? project.status}
                  </span>
                  <time>{new Date(project.updatedAt).toLocaleDateString()}</time>
                </article>
              ))}
            </div>
          )}
        </section>

        <section className="panel">
          <div className="panel-heading"><h2>Quick actions</h2></div>
          <div className="quick-actions">
            <button type="button" className="quick-action-btn" onClick={() => setCreateOpen(true)}>
              <span><Plus size={16} /></span> Create project
            </button>
            <Link to="/projects">
              <span><Boxes size={16} /></span> Browse all projects
            </Link>
            <Link to="/settings">
              <span><Sparkles size={16} /></span> AI Configuration
            </Link>
          </div>
        </section>
      </div>

      <CreateProjectModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(project) => {
          setCreateOpen(false);
          navigate(`/projects/${project.id}`);
        }}
      />
    </div>
  );
}

function Projects() {
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function refresh() {
    setLoading(true);
    setError("");
    try {
      setProjects(await getProjects());
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load projects");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void refresh(); }, []);

  async function confirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      const result = await deleteProject(pendingDelete.id);
      setPendingDelete(null);
      setProjects((current) => current.filter((project) => project.id !== pendingDelete.id));
      pushToast(
        result.cleanupWarnings.length > 0
          ? `Deleted "${pendingDelete.name}". ${result.cleanupWarnings.join(" ")}`
          : `Deleted "${pendingDelete.name}"`,
        result.cleanupWarnings.length > 0 ? "info" : "success"
      );
    } catch (requestError) {
      const msg = requestError instanceof Error ? requestError.message : "Could not delete project";
      setError(msg);
      pushToast(msg, "error");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Library</p>
          <h1>Projects</h1>
        </div>
        <button type="button" className="primary-button" onClick={() => setCreateOpen(true)}>
          <Plus size={17} /> New project
        </button>
      </div>

      {error && <div className="notice error" role="alert">{error}</div>}

      {loading ? (
        <div className="project-card-grid" aria-label="Loading projects">
          <div className="panel skeleton-wide" style={{ height: "260px" }} />
          <div className="panel skeleton-wide" style={{ height: "260px" }} />
          <div className="panel skeleton-wide" style={{ height: "260px" }} />
        </div>
      ) : projects.length === 0 ? (
        <div className="panel empty-state">
          <span className="empty-icon"><FolderKanban size={22} /></span>
          <div>
            <h3>No projects yet</h3>
            <p>Create one to begin inspecting an authorized public website.</p>
          </div>
          <button type="button" className="secondary-button" onClick={() => setCreateOpen(true)}>
            Create project
          </button>
        </div>
      ) : (
        <div className="project-card-grid">
          {projects.map((project) => {
            const crawlStatus = project.latestCrawl?.status ?? project.status;
            return (
              <article key={project.id} className="panel project-card">
                <div className="project-card-header">
                  <Link to={`/projects/${project.id}`} className="project-card-title">
                    <span className="project-icon"><Globe2 size={17} /></span>
                    <div>
                      <strong>{project.name}</strong>
                      <small className="mono">{project.targetUrl}</small>
                    </div>
                  </Link>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Delete ${project.name}`}
                    onClick={() => setPendingDelete(project)}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>

                <dl className="project-card-meta">
                  <div>
                    <dt>Last crawl</dt>
                    <dd><span className={`status ${crawlStatus}`}>{crawlStatus}</span></dd>
                  </div>
                  <div>
                    <dt>Pages</dt>
                    <dd>
                      {project.latestCrawl
                        ? `${project.latestCrawl.pagesCrawled} / ${project.latestCrawl.maxPages}`
                        : "No crawls yet"}
                    </dd>
                  </div>
                  <div>
                    <dt>Analysis</dt>
                    <dd>
                      {project.latestAnalysis
                        ? `${project.latestAnalysis.frameworkNames.length > 0 ? project.latestAnalysis.frameworkNames.join(", ") : "Observed tokens"} · ${project.latestAnalysis.evidenceCount} evidence`
                        : "Not analyzed"}
                    </dd>
                  </div>
                </dl>

                <div className="project-card-footer">
                  <time>Updated {new Date(project.updatedAt).toLocaleDateString()}</time>
                  <Link className="secondary-button" to={`/projects/${project.id}`}>Open project</Link>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <CreateProjectModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(project) => {
          setCreateOpen(false);
          navigate(`/projects/${project.id}`);
        }}
      />

      <Modal
        open={Boolean(pendingDelete)}
        title="Delete project"
        onClose={() => setPendingDelete(null)}
      >
        {pendingDelete && (
          <div className="stack-md">
            <p>
              Delete <strong>{pendingDelete.name}</strong> and its local crawl records? This action cannot be undone.
            </p>
            <div className="form-actions">
              <button type="button" className="secondary-button" onClick={() => setPendingDelete(null)}>Cancel</button>
              <button type="button" className="primary-button danger-solid" disabled={deleting} onClick={() => void confirmDelete()}>
                {deleting ? "Deleting…" : "Delete project"}
              </button>
            </div>
          </div>
        )}
      </Modal>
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
      <div className="page-heading">
        <div>
          <p className="eyebrow">New extraction</p>
          <h1>Create project</h1>
        </div>
      </div>
      <form className="panel form-panel" onSubmit={submit}>
        {error && <div className="notice error" role="alert">{error}</div>}
        <label>
          <span>Project name</span>
          <input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} placeholder="Acme website analysis" />
        </label>
        <label>
          <span>Target URL</span>
          <input required type="url" value={targetUrl} onChange={(event) => setTargetUrl(event.target.value)} placeholder="https://example.com" />
        </label>
        <div className="notice">
          <strong>Authorized use only.</strong> Enter a publicly accessible website you own or have permission to inspect.
        </div>
        <div className="form-actions">
          <Link className="secondary-button" to="/projects">Cancel</Link>
          <button className="primary-button" disabled={submitting}>{submitting ? "Creating…" : "Create project"}</button>
        </div>
      </form>
    </div>
  );
}

function ProjectRouteWrapper() {
  const { setProjectTitle } = useContext(TopbarContext);
  return <ProjectDetailPage onProjectLoaded={setProjectTitle} />;
}

function AiSettings() {
  const [status, setStatus] = useState<AiProviderStatus | null>(null);
  const [auth, setAuth] = useState<LocalAuthStatus | null>(null);
  const [tasks, setTasks] = useState<AiTask[]>([]);
  const [prompt, setPrompt] = useState("");
  const [taskType, setTaskType] = useState<"explain" | "diagnose" | "plan">("explain");
  const [sharingEnabled, setSharingEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function refresh() {
    setLoading(true);
    try {
      const [aiStatus, aiTasks, localAuth] = await Promise.all([
        getAiStatus(),
        getAiTasks(),
        getLocalAuth()
      ]);
      setStatus(aiStatus);
      setTasks(aiTasks);
      setAuth(localAuth);
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load AI configuration");
    } finally {
      setLoading(false);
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
      <div className="page-heading">
        <div>
          <p className="eyebrow">Optional server integration</p>
          <h1>AI Configuration</h1>
        </div>
      </div>

      {error && <div className="notice error" role="alert">{error}</div>}

      <section className="panel ai-status" aria-label="AI provider status">
        <div>
          <span>Auth mode</span>
          <strong>{loading ? "Loading…" : auth?.mode ?? "Unavailable"}</strong>
        </div>
        <div>
          <span>Provider</span>
          <strong>{loading ? "Loading…" : status?.configured ? status.provider : "Disabled"}</strong>
        </div>
        <div>
          <span>Model</span>
          <strong>{loading ? "Loading…" : status?.model ?? "Not configured"}</strong>
        </div>
        <div>
          <span>Token usage</span>
          <strong>{status ? `${status.usageTokens.toLocaleString()} / ${status.budgetTokens.toLocaleString()}` : "0 / 0"}</strong>
        </div>
        <div>
          <span>Data sharing</span>
          <strong>{status?.sharingEnabled ? "Opt-in required" : "Disabled"}</strong>
        </div>
      </section>

      <div className="notice ai-note">
        Credentials are configured server-side only and are never exposed in the browser. Supported tasks: Explain, Diagnose, Plan.
      </div>

      <form className="panel form-panel ai-form" onSubmit={submit}>
        <label>
          <span>Task type</span>
          <select value={taskType} onChange={(event) => setTaskType(event.target.value as "explain" | "diagnose" | "plan")}>
            <option value="explain">Explain</option>
            <option value="diagnose">Diagnose</option>
            <option value="plan">Plan</option>
          </select>
        </label>
        <label>
          <span>Prompt</span>
          <textarea
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            minLength={10}
            maxLength={4000}
            placeholder="Ask for a review of the supplied text..."
          />
        </label>
        <label className="checkbox-label">
          <input type="checkbox" checked={sharingEnabled} onChange={(event) => setSharingEnabled(event.target.checked)} />
          <span>I explicitly authorize this prompt to be sent to the server-configured provider</span>
        </label>
        <div className="form-actions">
          <button className="primary-button" disabled={!status?.configured || !sharingEnabled}>
            Create AI task
          </button>
        </div>
      </form>

      <section className="panel ai-history">
        <div className="panel-heading"><h2>Task history</h2></div>
        {tasks.length === 0 ? (
          <div className="empty-row">No AI tasks recorded</div>
        ) : (
          tasks.map((task) => (
            <article key={task.id}>
              <span className={`status ${task.status}`}>{task.status}</span>
              <div>
                <strong>{task.taskType}</strong>
                <small>{task.promptSummary}</small>
                <small>{new Date(task.createdAt).toLocaleString()}</small>
              </div>
              {task.response && <p>{task.response}</p>}
              {task.error && <small className="reconstruction-error">{task.error}</small>}
            </article>
          ))
        )}
      </section>
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <AppLayout>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/projects" element={<Projects />} />
          <Route path="/projects/new" element={<NewProject />} />
          <Route path="/projects/:id" element={<ProjectRouteWrapper />} />
          <Route path="/settings" element={<AiSettings />} />
          <Route path="/ai" element={<AiSettings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AppLayout>
    </ToastProvider>
  );
}
