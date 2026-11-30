// Pure translation of the auto-mode activity feed (see ../../src/activity.ts,
// schema version 1) into an OpenChamber GuestStatusView. Kept free of I/O and
// of any dependency: the host runs this folder as-is, with nothing installed.
import { homedir } from "node:os";

export const SUPPORTED_VERSION = 1;
// How long a finished review stays visible after its last update.
export const FINISHED_VISIBLE_MS = 30_000;
// A "reviewing" entry that stopped updating is a crashed/abandoned review.
export const REVIEWING_STALE_MS = 90_000;
// Each review takes two rows (a line and a note) and the host allows 16 rows.
export const MAX_REVIEWS = 6;

const MAX_LABEL = 60;
const MAX_NOTE = 300;
const MAX_TOOLTIP = 200;
// The host's schema caps a line's value at 80 characters. The status panel is
// narrow, so the value is kept short and the long part goes in a wrapping note.
const MAX_VALUE = 80;

// No badge: the dot carries the colour and the value carries the words, so
// nothing in the line can wrap in a narrow panel.
const PHASES = {
  reviewing: { dot: "info", text: "reviewing" },
  allow: { dot: "success", text: "allowed" },
  deny: { dot: "error", text: "denied" },
  ask: { dot: "warning", text: "needs you" },
  failed: { dot: "warning", text: "reviewer failed" },
};

const truncate = (value, max) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

// Host ids must be lowercase kebab-case, at most 40 characters. The tail of a
// review ID carries its timestamp and counter, so it is the unique part.
function rowID(prefix, reviewID) {
  const tail = String(reviewID).toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(-36);
  return `${prefix}-${tail.replace(/^-+/, "") || "x"}`;
}

export function isActive(review, now) {
  if (!review || typeof review !== "object") return false;
  const age = now - (typeof review.updatedAt === "number" ? review.updatedAt : 0);
  if (review.phase === "reviewing") return age < REVIEWING_STALE_MS;
  return age < FINISHED_VISIBLE_MS && review.phase in PHASES;
}

// A consumer that knows its directory sees only that project's reviews. One that
// does not (or a record without a directory) is not filtered, so nothing is hidden by mistake.
function inScope(review, directory) {
  if (!directory || !review.directory) return true;
  return review.directory === directory;
}

function duration(review, now) {
  // A finished review's time stops at its decision instead of growing forever.
  const end = review.phase === "reviewing" ? now : review.updatedAt;
  const seconds = Math.max(0, Math.round((end - review.startedAt) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function shortenHome(text, home) {
  if (!home || home === "/") return text;
  return text.split(home).join("~");
}

function describe(review, now, home) {
  const phase = PHASES[review.phase];
  const stage = review.phase === "reviewing" && review.stage > 0 ? ` · stage ${review.stage}` : "";
  const resources = Array.isArray(review.resources) ? review.resources.filter((r) => typeof r === "string") : [];
  const target = shortenHome(resources.join(" ").trim() || String(review.action || "request"), home);

  const line = {
    kind: "line",
    id: rowID("r", review.reviewID),
    label: truncate(String(review.action || "request"), MAX_LABEL),
    dot: phase.dot,
    value: truncate(`${phase.text}${stage} · ${duration(review, now)}`, MAX_VALUE),
    ...(review.reason ? { tooltip: truncate(String(review.reason), MAX_TOOLTIP) } : {}),
  };
  const note = {
    kind: "note",
    id: rowID("n", review.reviewID),
    text: truncate(target, MAX_NOTE),
    tone: "muted",
  };
  return [line, note];
}

export function buildStatusView(activity, { directory, now = Date.now(), home = homedir() } = {}) {
  const idle = {
    rows: [{ kind: "line", id: "reviewer-idle", label: "Reviewer", dot: "muted", value: "idle" }],
  };
  if (!activity || activity.version !== SUPPORTED_VERSION || typeof activity.reviews !== "object" || activity.reviews === null) {
    return idle;
  }

  const visible = Object.values(activity.reviews)
    .filter((review) => isActive(review, now) && inScope(review, directory))
    // Reviewing first, then most recently changed.
    .sort((a, b) => Number(b.phase === "reviewing") - Number(a.phase === "reviewing") || b.updatedAt - a.updatedAt);

  if (visible.length === 0) return idle;

  const seen = new Set();
  const rows = [];
  for (const review of visible) {
    if (rows.length >= MAX_REVIEWS * 2) break;
    const pair = describe(review, now, home);
    // Truncated IDs could collide; a duplicate id would invalidate the whole view.
    if (seen.has(pair[0].id)) continue;
    seen.add(pair[0].id);
    rows.push(...pair);
  }
  return { rows };
}
