import { useState } from "react";
import { createProject } from "../api";
import type { Project } from "@extractor/shared";
import { Modal } from "./Modal";

interface CreateProjectModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (project: Project) => void;
}

export function CreateProjectModal({ open, onClose, onCreated }: CreateProjectModalProps) {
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
      setName("");
      setTargetUrl("");
      onCreated(project);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not create project");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal open={open} title="Create project" onClose={onClose}>
      <form className="form-panel modal-form" onSubmit={submit}>
        {error && <div className="notice error" role="alert">{error}</div>}
        <label>
          <span>Project name</span>
          <input
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Acme website analysis"
          />
        </label>
        <label>
          <span>Target URL</span>
          <input
            required
            type="url"
            value={targetUrl}
            onChange={(event) => setTargetUrl(event.target.value)}
            placeholder="https://example.com"
          />
        </label>
        <div className="notice">
          <strong>Authorized use only.</strong> Enter a publicly accessible website you own or have permission to inspect.
        </div>
        <div className="form-actions">
          <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={submitting}>
            {submitting ? "Creating…" : "Create project"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
