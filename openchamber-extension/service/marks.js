// Sidebar marks: a small icon with a tooltip on a chat's row, so the reviewer's
// state is visible with the Work Status section collapsed. Pure mapping plus a
// diffing sync; the host handle is injected so tests need no OpenChamber.
import { homedir } from "node:os";
import { isActive, shortenHome, SUPPORTED_VERSION } from "./view.js";

export const POLL_MS = 1_000;
const TEXT_MAX = 200;

// Attention order: something waiting on the user beats a review in progress,
// which beats a finished denial. A finished "allow" shows no mark: it is the
// uneventful outcome and would only flicker.
const MARKS = {
  ask: { rank: 4, icon: "question", tone: "warning", prefix: "Needs your decision" },
  failed: { rank: 4, icon: "error-warning", tone: "warning", prefix: "Reviewer failed, needs your decision" },
  reviewing: { rank: 3, icon: "robot-2", tone: "info", prefix: "Reviewing" },
  deny: { rank: 2, icon: "close-circle", tone: "error", prefix: "Denied" },
};

// The SDK's ServiceHostError carries a machine-readable code and HTTP status,
// which is what tells "not approved" from "rate limited" from "host too old".
function errorText(err) {
  if (!(err instanceof Error)) return String(err);
  const { code, status } = /** @type {{ code?: unknown; status?: unknown }} */ (err);
  return code === undefined ? err.message : `${err.message} [${String(code)}${status ? ` ${String(status)}` : ""}]`;
}

const truncate = (value, max) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

function describe(review, home) {
  const spec = MARKS[review.phase];
  const resources = Array.isArray(review.resources) ? review.resources.filter((r) => typeof r === "string") : [];
  const target = shortenHome(resources.join(" ").trim() || String(review.action || "request"), home);
  // No elapsed time or stage here: a mark is only free to re-set while its
  // value is unchanged, and the host allows 60 changes a minute.
  return { icon: spec.icon, tone: spec.tone, text: truncate(`${spec.prefix}: ${review.action || "request"} ${target}`, TEXT_MAX) };
}

// sessionID -> the one mark that session should carry.
export function desiredMarks(activity, { now = Date.now(), home = homedir() } = {}) {
  const desired = new Map();
  if (!activity || activity.version !== SUPPORTED_VERSION || typeof activity.reviews !== "object" || activity.reviews === null) {
    return desired;
  }

  const best = new Map();
  for (const review of Object.values(activity.reviews)) {
    if (!isActive(review, now) || !(review.phase in MARKS) || typeof review.sessionID !== "string" || !review.sessionID) continue;
    const current = best.get(review.sessionID);
    const better =
      !current ||
      MARKS[review.phase].rank > MARKS[current.phase].rank ||
      (MARKS[review.phase].rank === MARKS[current.phase].rank && review.updatedAt > current.updatedAt);
    if (better) best.set(review.sessionID, review);
  }

  for (const [sessionID, review] of best) desired.set(sessionID, describe(review, home));
  return desired;
}

// Applies the difference between what should be marked and what this process
// already marked. Failures are retried on the next tick instead of throwing.
export function createMarkSync(host, { home = homedir(), log = () => {} } = {}) {
  const applied = new Map(); // sessionID -> serialised mark
  let running = false;

  return async function sync(activity, now = Date.now()) {
    if (running) return;
    running = true;
    try {
      const desired = desiredMarks(activity, { now, home });

      for (const [sessionId, mark] of desired) {
        const key = JSON.stringify(mark);
        if (applied.get(sessionId) === key) continue;
        try {
          await host.setMark({ sessionId }, mark);
          applied.set(sessionId, key);
          log(`mark set for ${sessionId}: ${mark.icon} (${mark.tone})`);
        } catch (err) {
          log(`setMark failed for ${sessionId}: ${errorText(err)}`);
        }
      }

      for (const sessionId of [...applied.keys()]) {
        if (desired.has(sessionId)) continue;
        try {
          await host.setMark({ sessionId }, null);
          applied.delete(sessionId);
          log(`mark cleared for ${sessionId}`);
        } catch (err) {
          log(`clearing mark failed for ${sessionId}: ${errorText(err)}`);
        }
      }
    } finally {
      running = false;
    }
  };
}

// Returns a stop function. A throwing reader must not kill the loop.
export function startMarkLoop({ host, read, log = () => {}, home, intervalMs = POLL_MS }) {
  const sync = createMarkSync(host, { home, log });
  const timer = setInterval(() => {
    // Wrapped so a synchronous throw from read() is also contained.
    void (async () => sync(read()))().catch((err) => log(`mark sync failed: ${String(err)}`));
  }, intervalMs);
  return () => clearInterval(timer);
}
