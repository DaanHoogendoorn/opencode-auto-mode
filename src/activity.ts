import * as fs from "node:fs";
import * as path from "node:path";

// Public activity API: a versioned, documented feed of what the auto-mode
// reviewer is doing right now. Consumers (the OpenChamber extension, scripts)
// read the JSON file or subscribe in-process. Everything here is namespaced
// "auto-mode" on purpose: OpenChamber has its own unrelated "auto-review"
// feature and the two must never collide.

export const ACTIVITY_VERSION = 1;
export const ACTIVITY_FILE_ENV = "OPENCODE_AUTO_MODE_ACTIVITY_FILE";
export const DEFAULT_ACTIVITY_FILE = "/tmp/opencode-auto-mode/activity.json";

const MAX_AGE_MS = 10 * 60 * 1000;
const MAX_RESOURCE_LENGTH = 200;
const MAX_REASON_LENGTH = 500;

export type ReviewPhase = "reviewing" | "allow" | "deny" | "ask" | "failed";
export type ReviewDecision = "allow" | "deny" | "ask";

export interface ReviewActivity {
  reviewID: string;
  sessionID: string;
  // Project directory of the session, when known. Lets consumers that only know
  // a directory (not a session) scope what they show.
  directory?: string;
  phase: ReviewPhase;
  // 0 = not started yet, 1 = fast-path triage, 2 = full review
  stage: 0 | 1 | 2;
  action: string;
  resources: string[];
  reason: string;
  startedAt: number;
  updatedAt: number;
}

export interface ActivityFile {
  version: typeof ACTIVITY_VERSION;
  updatedAt: number;
  reviews: Record<string, ReviewActivity>;
}

export type ActivityEvent =
  | {
      type: "auto-mode.review.started";
      reviewID: string;
      sessionID: string;
      directory?: string;
      action: string;
      resources: readonly string[];
    }
  | { type: "auto-mode.review.stage"; reviewID: string; stage: 1 | 2 }
  | { type: "auto-mode.review.decided"; reviewID: string; decision: ReviewDecision; reason: string }
  // The reviewer could not produce a verdict; the request is escalated to the user.
  | { type: "auto-mode.review.failed"; reviewID: string; reason: string };

export type ActivityListener = (event: ActivityEvent, snapshot: ActivityFile) => void;

const listeners = new Set<ActivityListener>();

export function activityFilePath(): string {
  return process.env[ACTIVITY_FILE_ENV] || DEFAULT_ACTIVITY_FILE;
}

export function onActivity(listener: ActivityListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emptyFile(): ActivityFile {
  return { version: ACTIVITY_VERSION, updatedAt: 0, reviews: {} };
}

// Tolerant reader: a missing, corrupt or foreign-version file reads as empty so
// a consumer can never crash on it.
export function readActivity(file: string = activityFilePath()): ActivityFile {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return emptyFile();
    const candidate = parsed as Partial<ActivityFile>;
    if (candidate.version !== ACTIVITY_VERSION) return emptyFile();
    if (typeof candidate.reviews !== "object" || candidate.reviews === null) return emptyFile();
    return {
      version: ACTIVITY_VERSION,
      updatedAt: typeof candidate.updatedAt === "number" ? candidate.updatedAt : 0,
      reviews: candidate.reviews,
    };
  } catch {
    return emptyFile();
  }
}

export function applyEvent(
  current: ActivityFile,
  event: ActivityEvent,
  now: number = Date.now(),
): ActivityFile {
  const reviews = { ...current.reviews };

  if (event.type === "auto-mode.review.started") {
    reviews[event.reviewID] = {
      reviewID: event.reviewID,
      sessionID: event.sessionID,
      ...(event.directory ? { directory: event.directory } : {}),
      phase: "reviewing",
      stage: 0,
      action: event.action,
      resources: event.resources.map((resource) => resource.slice(0, MAX_RESOURCE_LENGTH)),
      reason: "",
      startedAt: now,
      updatedAt: now,
    };
  } else {
    const existing = reviews[event.reviewID];
    // An update for a review we never saw (pruned, or another process) is dropped.
    if (!existing) return current;
    if (event.type === "auto-mode.review.stage") {
      reviews[event.reviewID] = { ...existing, stage: event.stage, updatedAt: now };
    } else if (event.type === "auto-mode.review.decided") {
      reviews[event.reviewID] = {
        ...existing,
        phase: event.decision,
        reason: event.reason.slice(0, MAX_REASON_LENGTH),
        updatedAt: now,
      };
    } else {
      reviews[event.reviewID] = {
        ...existing,
        phase: "failed",
        reason: event.reason.slice(0, MAX_REASON_LENGTH),
        updatedAt: now,
      };
    }
  }

  const cutoff = now - MAX_AGE_MS;
  for (const [id, review] of Object.entries(reviews)) {
    if (review.updatedAt < cutoff) delete reviews[id];
  }
  return { version: ACTIVITY_VERSION, updatedAt: now, reviews };
}

// Publishing is best-effort observability: it must never throw into, or change
// the outcome of, a permission evaluation.
export function publishActivity(event: ActivityEvent, file: string = activityFilePath()): void {
  let next: ActivityFile;
  try {
    next = applyEvent(readActivity(file), event);
  } catch {
    return;
  }

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Write-then-rename so a reader never observes a half-written file.
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(next, null, 2));
    fs.renameSync(temp, file);
  } catch {
    // best effort
  }

  for (const listener of listeners) {
    try {
      listener(event, next);
    } catch {
      // a broken listener must not affect the others
    }
  }
}
