// Pure translation of the auto-mode activity feed (see ../../src/activity.ts,
// schema version 1) into an OpenChamber GuestStatusView. Kept free of I/O and
// of any dependency: the host runs this folder as-is, with nothing installed.

export const SUPPORTED_VERSION = 1;
// How long a finished review stays visible after its last update.
export const FINISHED_VISIBLE_MS = 30_000;
// A "reviewing" entry that stopped updating is a crashed/abandoned review.
export const REVIEWING_STALE_MS = 90_000;

const MAX_ROWS = 16;
const MAX_TEXT = 200;
const MAX_LABEL = 60;
// The host's schema caps a line's value at 80 characters.
const MAX_VALUE = 80;

const PHASES = {
  reviewing: { dot: "info", badge: "reviewing", tone: "info" },
  allow: { dot: "success", badge: "allowed", tone: "success" },
  deny: { dot: "error", badge: "denied", tone: "error" },
  ask: { dot: "warning", badge: "needs you", tone: "warning" },
  failed: { dot: "warning", badge: "reviewer failed", tone: "warning" },
};

const truncate = (value, max) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

// Host ids must be lowercase kebab-case, at most 40 characters. The tail of a
// review ID carries its timestamp and counter, so it is the unique part.
function rowID(reviewID) {
  const tail = String(reviewID).toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(-36);
  return `r-${tail.replace(/^-+/, "") || "x"}`;
}

function isActive(review, now) {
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

function elapsed(review, now) {
  const seconds = Math.max(0, Math.round((now - review.startedAt) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function describe(review, now) {
  const phase = PHASES[review.phase];
  const target = Array.isArray(review.resources) && review.resources.length > 0 ? review.resources.join(" ") : review.action;
  const stage = review.phase === "reviewing" && review.stage > 0 ? ` · stage ${review.stage}` : "";
  return {
    kind: "line",
    id: rowID(review.reviewID),
    label: truncate(String(review.action || "request"), MAX_LABEL),
    dot: phase.dot,
    value: truncate(`${target}${stage} · ${elapsed(review, now)}`, MAX_VALUE),
    badge: { label: phase.badge, tone: phase.tone },
    ...(review.reason ? { tooltip: truncate(String(review.reason), MAX_TEXT) } : {}),
  };
}

export function buildStatusView(activity, { directory, now = Date.now() } = {}) {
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

  const rows = visible.slice(0, MAX_ROWS).map((review) => describe(review, now));
  const seen = new Set();
  return { rows: rows.filter((row) => !seen.has(row.id) && seen.add(row.id)) };
}
