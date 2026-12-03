import { useEffect, useState } from "react";
import {
  CheckCircle2,
  FolderTree,
  GitBranch,
  History,
  Monitor,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Play,
  Save
} from "lucide-react";
import type { ReconstructionRun, StudioCheckpoint, StudioFile, ValidationRun } from "@extractor/shared";
import {
  buildStudio,
  createCheckpoint,
  getCheckpoints,
  getGitStatus,
  getPreview,
  getStudioFile,
  getStudioFiles,
  getValidations,
  initGit,
  restoreCheckpoint,
  saveStudioFile,
  validateReconstruction
} from "../api";
import { Modal } from "./Modal";
import { useToast } from "./Toast";

interface StudioWorkspaceProps {
  reconstruction: ReconstructionRun;
  onError: (message: string) => void;
}

export function StudioWorkspace({ reconstruction, onError }: StudioWorkspaceProps) {
  const [studioFiles, setStudioFiles] = useState<StudioFile[]>([]);
  const [selectedFile, setSelectedFile] = useState("");
  const [fileContent, setFileContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [checkpoints, setCheckpoints] = useState<StudioCheckpoint[]>([]);
  const [validations, setValidations] = useState<ValidationRun[]>([]);
  const [buildOutput, setBuildOutput] = useState("");
  const [gitStatus, setGitStatus] = useState<{ initialized: boolean; output: string; remoteConfigured: boolean } | null>(null);
  const [preview, setPreview] = useState<{ available: boolean; indexPath: string; viewports: Array<{ name: string; width: number; height: number }> } | null>(null);
  const [statusMessage, setStatusMessage] = useState("");

  const { pushToast } = useToast();
  const [showExplorer, setShowExplorer] = useState(() => (typeof window !== "undefined" ? window.innerWidth > 760 : true));
  const [showInspector, setShowInspector] = useState(() => (typeof window !== "undefined" ? window.innerWidth > 960 : true));
  const [showConsole, setShowConsole] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<StudioCheckpoint | null>(null);
  const [busyAction, setBusyAction] = useState("");

  async function loadWorkspace() {
    setBusyAction("load");
    try {
      const [files, loadedCheckpoints, loadedValidations] = await Promise.all([
        getStudioFiles(reconstruction.id),
        getCheckpoints(reconstruction.id),
        getValidations(reconstruction.id)
      ]);
      setStudioFiles(files);
      setCheckpoints(loadedCheckpoints);
      setValidations(loadedValidations);
      const preferred = files.find((file) => file.path.endsWith("src/App.tsx")) ?? files[0];
      if (preferred) {
        setSelectedFile(preferred.path);
        const content = await getStudioFile(reconstruction.id, preferred.path);
        setFileContent(content);
        setSavedContent(content);
      }
      setStatusMessage("Loaded reconstruction workspace.");
    } catch (requestError) {
      onError(requestError instanceof Error ? requestError.message : "Could not open studio");
    } finally {
      setBusyAction("");
    }
  }

  useEffect(() => {
    void loadWorkspace();
  }, [reconstruction.id]);

  async function chooseFile(filePath: string) {
    try {
      setSelectedFile(filePath);
      const content = await getStudioFile(reconstruction.id, filePath);
      setFileContent(content);
      setSavedContent(content);
      setStatusMessage(`Opened ${filePath}`);
    } catch (requestError) {
      onError(requestError instanceof Error ? requestError.message : "Could not load file");
    }
  }

  async function handleSave() {
    if (!selectedFile) return;
    setBusyAction("save");
    try {
      await saveStudioFile(reconstruction.id, selectedFile, fileContent);
      setSavedContent(fileContent);
      setStatusMessage(`Saved ${selectedFile}`);
      pushToast(`Saved ${selectedFile}`, "success");
    } catch (requestError) {
      onError(requestError instanceof Error ? requestError.message : "Could not save file");
    } finally {
      setBusyAction("");
    }
  }

  async function handleCheckpoint() {
    setBusyAction("checkpoint");
    try {
      await createCheckpoint(reconstruction.id, `Checkpoint ${new Date().toLocaleTimeString()}`);
      setCheckpoints(await getCheckpoints(reconstruction.id));
      setStatusMessage("Created checkpoint.");
      pushToast("Checkpoint created.", "success");
    } catch (requestError) {
      onError(requestError instanceof Error ? requestError.message : "Could not create checkpoint");
    } finally {
      setBusyAction("");
    }
  }

  async function confirmRestore() {
    if (!pendingRestore) return;
    setBusyAction("restore");
    try {
      await restoreCheckpoint(reconstruction.id, pendingRestore.id);
      setPendingRestore(null);
      await loadWorkspace();
      setStatusMessage(`Restored checkpoint "${pendingRestore.label}".`);
      pushToast(`Restored checkpoint "${pendingRestore.label}".`, "success");
    } catch (requestError) {
      onError(requestError instanceof Error ? requestError.message : "Could not restore checkpoint");
    } finally {
      setBusyAction("");
    }
  }

  async function handleBuild() {
    setBusyAction("build");
    setShowConsole(true);
    try {
      const result = await buildStudio(reconstruction.id);
      setBuildOutput(result.output || (result.success ? "Build completed with no output." : "Build failed."));
      setStatusMessage(result.success ? "Build succeeded." : "Build failed — see console.");
      pushToast(result.success ? "Studio build succeeded." : "Studio build failed.", result.success ? "success" : "error");
    } catch (requestError) {
      onError(requestError instanceof Error ? requestError.message : "Could not build reconstruction");
    } finally {
      setBusyAction("");
    }
  }

  async function handleValidate() {
    setBusyAction("validate");
    setShowConsole(true);
    try {
      await validateReconstruction(reconstruction.id);
      const updated = await getValidations(reconstruction.id);
      setValidations(updated);
      setStatusMessage("Validation started.");
      window.setTimeout(() => {
        void getValidations(reconstruction.id).then(setValidations).catch(() => undefined);
      }, 3000);
    } catch (requestError) {
      onError(requestError instanceof Error ? requestError.message : "Could not start validation");
    } finally {
      setBusyAction("");
    }
  }

  async function handleGit() {
    setBusyAction("git");
    try {
      setGitStatus(await getGitStatus(reconstruction.id));
      setShowInspector(true);
    } catch (requestError) {
      onError(requestError instanceof Error ? requestError.message : "Could not read Git status");
    } finally {
      setBusyAction("");
    }
  }

  async function handleInitGit() {
    setBusyAction("git-init");
    try {
      setGitStatus(await initGit(reconstruction.id));
      setStatusMessage("Initialized local Git repository.");
    } catch (requestError) {
      onError(requestError instanceof Error ? requestError.message : "Could not initialize Git");
    } finally {
      setBusyAction("");
    }
  }

  async function handlePreview() {
    setBusyAction("preview");
    try {
      setPreview(await getPreview(reconstruction.id));
      setShowInspector(true);
    } catch (requestError) {
      onError(requestError instanceof Error ? requestError.message : "Preview is not available");
    } finally {
      setBusyAction("");
    }
  }

  const isDirty = fileContent !== savedContent;
  const gridClass = [
    "studio-ide-body",
    showExplorer ? "with-left" : "no-left",
    showInspector ? "with-right" : "no-right"
  ].join(" ");

  return (
    <section className="panel studio-ide" aria-label="Reconstruction Studio">
      <div className="studio-toolbar">
        <div className="studio-toolbar-group">
          <button
            type="button"
            className={showExplorer ? "icon-button active-toggle" : "icon-button"}
            onClick={() => setShowExplorer((v) => !v)}
            aria-label="Toggle file explorer"
            aria-expanded={showExplorer}
            title="Toggle file explorer"
          >
            <PanelLeft size={15} />
          </button>
          <button
            type="button"
            className="secondary-button studio-btn"
            disabled={!selectedFile || busyAction === "save"}
            onClick={() => void handleSave()}
          >
            <Save size={14} />
            <span>{isDirty ? "Save*" : "Save"}</span>
          </button>
          <button
            type="button"
            className="secondary-button studio-btn"
            disabled={busyAction === "checkpoint"}
            onClick={() => void handleCheckpoint()}
          >
            <History size={14} />
            <span>Checkpoint</span>
          </button>
          <button
            type="button"
            className="secondary-button studio-btn"
            disabled={busyAction === "build"}
            onClick={() => void handleBuild()}
          >
            <Play size={14} />
            <span>{busyAction === "build" ? "Building…" : "Build"}</span>
          </button>
          <button
            type="button"
            className="secondary-button studio-btn"
            disabled={busyAction === "validate"}
            onClick={() => void handleValidate()}
          >
            <CheckCircle2 size={14} />
            <span>Validate</span>
          </button>
          <button
            type="button"
            className="secondary-button studio-btn"
            disabled={busyAction === "git"}
            onClick={() => void handleGit()}
          >
            <GitBranch size={14} />
            <span>Git</span>
          </button>
          <button
            type="button"
            className="secondary-button studio-btn"
            disabled={busyAction === "preview"}
            onClick={() => void handlePreview()}
          >
            <Monitor size={14} />
            <span>Preview</span>
          </button>
        </div>
        <div className="studio-toolbar-group">
          {statusMessage && <span className="studio-status-note">{statusMessage}</span>}
          <button
            type="button"
            className={showConsole ? "icon-button active-toggle" : "icon-button"}
            onClick={() => setShowConsole((v) => !v)}
            aria-label="Toggle console output"
            aria-expanded={showConsole}
            title="Toggle console"
          >
            <PanelBottom size={15} />
          </button>
          <button
            type="button"
            className={showInspector ? "icon-button active-toggle" : "icon-button"}
            onClick={() => setShowInspector((v) => !v)}
            aria-label="Toggle inspector panel"
            aria-expanded={showInspector}
            title="Toggle inspector"
          >
            <PanelRight size={15} />
          </button>
        </div>
      </div>

      <div className={gridClass}>
        {showExplorer && (
          <aside className="studio-pane studio-explorer" aria-label="File explorer">
            <div className="studio-pane-header">
              <FolderTree size={13} />
              <strong>Files ({studioFiles.length})</strong>
            </div>
            <div className="studio-file-list">
              {studioFiles.length === 0 ? (
                <p className="muted-note">No editable files found.</p>
              ) : (
                studioFiles.map((file) => (
                  <button
                    type="button"
                    key={file.path}
                    className={selectedFile === file.path ? "active" : ""}
                    onClick={() => void chooseFile(file.path)}
                    title={file.path}
                  >
                    {file.path}
                  </button>
                ))
              )}
            </div>
          </aside>
        )}

        <div className="studio-editor">
          <div className="editor-title">
            <span>{selectedFile || "Select a file"}</span>
            <small className="muted-note">Plain-text source editor</small>
          </div>
          <textarea
            aria-label="Source editor"
            value={fileContent}
            onChange={(event) => setFileContent(event.target.value)}
            spellCheck={false}
          />
        </div>

        {showInspector && (
          <aside className="studio-pane studio-inspector" aria-label="Workspace info and checkpoints">
            <div className="studio-pane-section">
              <strong>Checkpoints ({checkpoints.length})</strong>
              {checkpoints.length === 0 ? (
                <p className="muted-note">No checkpoints yet.</p>
              ) : (
                <div className="studio-checkpoint-list">
                  {checkpoints.map((item) => (
                    <button
                      type="button"
                      key={item.id}
                      onClick={() => setPendingRestore(item)}
                      title={`Restore ${item.label}`}
                    >
                      <span>{item.label}</span>
                      <small>{new Date(item.createdAt).toLocaleTimeString()}</small>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {gitStatus && (
              <div className="studio-pane-section">
                <strong>Local Git ({gitStatus.initialized ? "Initialized" : "Not initialized"})</strong>
                <pre className="studio-mini-pre">{gitStatus.output || "No output"}</pre>
                {!gitStatus.initialized && (
                  <button type="button" className="secondary-button studio-btn" onClick={() => void handleInitGit()}>
                    Initialize local Git
                  </button>
                )}
              </div>
            )}

            {preview && (
              <div className="studio-pane-section">
                <strong>Preview metadata</strong>
                <div className="preview-chips">
                  {preview.viewports.map((viewport) => (
                    <span key={viewport.name}>{viewport.name}: {viewport.width}×{viewport.height}</span>
                  ))}
                </div>
                <small className="muted-note mono-wrap">{preview.indexPath}</small>
              </div>
            )}

            <div className="studio-pane-section">
              <strong>Validations ({validations.length})</strong>
              {validations.length === 0 ? (
                <p className="muted-note">Run Validate to check build &amp; HTML.</p>
              ) : (
                <div className="validation-mini-list">
                  {validations.slice(0, 3).map((validation) => (
                    <div key={validation.id} className="validation-mini-card">
                      <div className="validation-mini-head">
                        <span className={`status ${validation.status}`}>{validation.status}</span>
                        <strong>{validation.score}/100</strong>
                      </div>
                      {validation.issues.slice(0, 4).map((issue, idx) => (
                        <div key={`${issue.category}-${idx}`} className={`issue ${issue.severity}`}>
                          <span>{issue.severity}</span>
                          <div>
                            <strong>{issue.message}</strong>
                            <small>{issue.evidence}</small>
                          </div>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {showConsole && (
        <div className="studio-console" role="region" aria-label="Build and validation console">
          <div className="studio-console-header">
            <strong>Console</strong>
            <button type="button" className="text-button" onClick={() => setShowConsole(false)}>Hide</button>
          </div>
          <pre className="studio-output">
            {buildOutput || (validations[0]?.buildOutput ?? "No build or validation output yet.")}
          </pre>
        </div>
      )}

      <Modal
        open={Boolean(pendingRestore)}
        title="Restore checkpoint"
        onClose={() => setPendingRestore(null)}
      >
        {pendingRestore && (
          <div className="stack-md">
            <p>
              Restore checkpoint <strong>{pendingRestore.label}</strong> created at{" "}
              {new Date(pendingRestore.createdAt).toLocaleString()}? Unsaved edits in the current workspace will be overwritten.
            </p>
            <div className="form-actions">
              <button type="button" className="secondary-button" onClick={() => setPendingRestore(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={busyAction === "restore"}
                onClick={() => void confirmRestore()}
              >
                {busyAction === "restore" ? "Restoring…" : "Restore checkpoint"}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
}
