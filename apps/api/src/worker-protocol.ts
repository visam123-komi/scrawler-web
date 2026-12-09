import type { WorkerEvent, WorkerEventType } from "@extractor/shared";

export const WORKER_PROTOCOL_VERSION = "1";

const workerEventTypes = new Set<WorkerEventType>([
  "worker.ready",
  "crawl.started",
  "crawl.progress",
  "page.discovered",
  "page.extracted",
  "asset.discovered",
  "asset.downloaded",
  "crawl.warning",
  "crawl.error",
  "crawl.cancelled",
  "crawl.completed",
  "worker.error"
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseWorkerEventLine(line: string): WorkerEvent {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new Error("MALFORMED_WORKER_EVENT");
  }
  if (!isRecord(value)) throw new Error("INVALID_WORKER_EVENT");
  if (value.protocol_version !== WORKER_PROTOCOL_VERSION) {
    throw new Error("UNSUPPORTED_WORKER_PROTOCOL");
  }
  if (typeof value.job_id !== "string" || !value.job_id) {
    throw new Error("INVALID_WORKER_JOB_ID");
  }
  if (typeof value.event_type !== "string" || !workerEventTypes.has(value.event_type as WorkerEventType)) {
    throw new Error("INVALID_WORKER_EVENT_TYPE");
  }
  if (typeof value.timestamp !== "string" || !value.timestamp) {
    throw new Error("INVALID_WORKER_TIMESTAMP");
  }
  if (!isRecord(value.payload)) throw new Error("INVALID_WORKER_PAYLOAD");

  return {
    protocolVersion: WORKER_PROTOCOL_VERSION,
    jobId: value.job_id,
    eventType: value.event_type as WorkerEventType,
    timestamp: value.timestamp,
    payload: value.payload
  };
}
