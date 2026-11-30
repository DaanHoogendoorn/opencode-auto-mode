// service/entry.js
import * as fs2 from "node:fs";
import http from "node:http";
import * as path from "node:path";
// node_modules/@openchamber/sdk/dist/scrollbar-style.js
var GUEST_SCROLLING_ATTRIBUTE = "data-oc-scrolling";
var GUEST_SCROLLBAR_CSS = `
:root {
  /* Quiet at rest like the app's own thumbs; hover gives a clear grab target. */
  --oc-scrollbar-thumb: color-mix(in srgb, var(--oc-muted, currentColor) 18%, transparent);
  --oc-scrollbar-thumb-hover: color-mix(in srgb, var(--oc-muted, currentColor) 36%, transparent);
  scrollbar-gutter: stable;
}
* {
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
:hover, [${GUEST_SCROLLING_ATTRIBUTE}] {
  scrollbar-color: var(--oc-scrollbar-thumb) transparent;
}
/* Chromium's standard scrollbar properties otherwise override its pseudo-elements. */
@supports selector(::-webkit-scrollbar) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-width: auto; scrollbar-color: auto; }
  ::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
    min-width: 24px;
    min-height: 24px;
  }
  :hover::-webkit-scrollbar-thumb, [${GUEST_SCROLLING_ATTRIBUTE}]::-webkit-scrollbar-thumb { background: var(--oc-scrollbar-thumb); }
  ::-webkit-scrollbar-thumb:hover { background: var(--oc-scrollbar-thumb-hover); }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
}
@media (forced-colors: active) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-color: auto; }
  ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-thumb:hover { background: CanvasText; }
}
`;
function installGuestScrollbarActivity(doc) {
  const root = doc.documentElement;
  if (root.hasAttribute("data-oc-scrollbar-activity"))
    return;
  root.setAttribute("data-oc-scrollbar-activity", "");
  const timers = new WeakMap;
  doc.addEventListener("scroll", (event) => {
    const target = event.target === doc ? root : event.target;
    if (!(target instanceof Element))
      return;
    if (!target.hasAttribute("data-oc-scrolling"))
      target.setAttribute("data-oc-scrolling", "");
    const pending = timers.get(target);
    if (pending !== undefined)
      clearTimeout(pending);
    timers.set(target, setTimeout(() => {
      timers.delete(target);
      target.removeAttribute("data-oc-scrolling");
    }, 1000));
  }, { capture: true, passive: true });
}
var GUEST_SCROLLBAR_SCRIPT = `(${installGuestScrollbarActivity.toString()})(document);`;
// node_modules/@openchamber/sdk/dist/manifest.js
var GUEST_PROVIDER_LOGO_BYTES_MAX = 1024 * 1024;
var TRACKER_URL_TOKENS = ["{id}", "{segment}", "{segments+}"];
var TRACKER_URL_TOKEN_SET = new Set(TRACKER_URL_TOKENS);
// node_modules/@openchamber/sdk/dist/session-events.js
var GUEST_SESSION_EVENT_TYPES = [
  "turn-finished",
  "turn-failed",
  "permission-asked",
  "question-asked",
  "turn-started",
  "session-created",
  "session-archived",
  "session-deleted"
];
var SESSION_EVENTS_IDLE_MS = 10 * 60000;
var EVENT_TYPES = new Set(GUEST_SESSION_EVENT_TYPES);
// node_modules/@openchamber/sdk/dist/service-host.js
var SERVICE_HOST_PATH = "/service/call";
var OPENCHAMBER_HOST_CALLBACK_URL_ENV = "OPENCHAMBER_HOST_CALLBACK_URL";
var SERVICE_HOST_TIMEOUT_MS = 30000;
var SERVICE_SCHEDULE_IDLE_MS = 10 * 60000;
var MENTIONS_IDLE_MS = 10 * 60000;
class ServiceHostError extends Error {
  code;
  status;
  constructor(message, code, status) {
    super(message);
    this.name = "ServiceHostError";
    this.code = code;
    this.status = status;
  }
}
var createServiceHost = ({ env }) => {
  const call = async (method, input) => {
    const base = env[OPENCHAMBER_HOST_CALLBACK_URL_ENV];
    const token = env.OPENCHAMBER_SERVICE_TOKEN;
    if (!base || !token)
      throw new ServiceHostError("This service was not started by OpenChamber.", "HOST_UNAVAILABLE", 0);
    let response;
    try {
      response = await fetch(`${base.replace(/\/+$/, "")}${SERVICE_HOST_PATH}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ method, input }),
        signal: AbortSignal.timeout(SERVICE_HOST_TIMEOUT_MS)
      });
    } catch {
      throw new ServiceHostError("OpenChamber did not answer.", "HOST_UNAVAILABLE", 0);
    }
    const body = await response.json().catch(() => null);
    if (response.ok && body?.result !== undefined)
      return body.result;
    throw new ServiceHostError(body?.error?.message ?? `OpenChamber answered HTTP ${response.status}.`, body?.error?.code ?? "HOST_UNAVAILABLE", response.status);
  };
  return {
    sessions: {
      start: (input) => call("sessions.start", input),
      send: (sessionId, prompt) => call("sessions.send", { sessionId, prompt }),
      retry: (sessionId) => call("sessions.retry", { sessionId }),
      status: (sessionId) => call("sessions.status", { sessionId }),
      lastReply: (sessionId) => call("sessions.lastReply", { sessionId }),
      stop: (sessionId) => call("sessions.stop", { sessionId }),
      answerPermission: (sessionId, requestId, answer) => call("sessions.answerPermission", { sessionId, requestId, ...answer }),
      answerForm: (sessionId, formId, values, message) => call("sessions.answerForm", { sessionId, formId, values, ...message === undefined ? {} : { message } })
    },
    setInstructions: (directory, text) => call("instructions.set", { directory, text }),
    emit: (topic, data) => call("panels.emit", { topic, data }),
    readSettings: () => call("settings.read", {}).then(({ settings }) => settings),
    needsConfiguration: (message) => call("status.set", { needsConfiguration: message }),
    setMark: (target, mark) => call("marks.set", { target, mark })
  };
};
// node_modules/@openchamber/sdk/dist/file-editor.js
var patternExpressions = new Map;
// node_modules/@openchamber/sdk/dist/contract.js
var GUEST_FILE_STAT_KINDS = ["file", "directory", "other", "missing"];
var GUEST_GENERATE_LATE_KEEP_MS = 60 * 60000;
var HOST_REQUEST_ERROR_CODES = [
  "HOST_UNAVAILABLE",
  "HOST_TIMEOUT",
  "HOST_REJECTED",
  "DISCONNECTED",
  "DISABLED",
  "BAD_PATH",
  "NO_INTEGRATION",
  "NO_SERVICE",
  "SERVICE_FAILED",
  "REQUEST_FAILED",
  "RESPONSE_TOO_LARGE",
  "NO_SESSION",
  "SESSION_BUSY",
  "NOT_GRANTED",
  "NO_DIRECTORY",
  "NOT_FOUND",
  "FILE_TOO_LARGE",
  "DENIED",
  "NO_MODEL",
  "MODEL_FAILED",
  "UNSUPPORTED"
];
var SERVICE_STATUS_VALUES = ["stopped", "starting", "ready", "failed"];
var hostRequestErrorCodeSet = new Set(HOST_REQUEST_ERROR_CODES);
var serviceStatusSet = new Set(SERVICE_STATUS_VALUES);
var fileStatKindSet = new Set(GUEST_FILE_STAT_KINDS);
var HOST_PUSH_TYPES = new Set([
  "workspace",
  "shells",
  "ready",
  "directory",
  "session",
  "connection",
  "settings",
  "session-lifecycle",
  "item",
  "resolve",
  "action",
  "service-event",
  "status-control-event",
  "popover-closed",
  "file-open",
  "file-snapshot",
  "file-saved",
  "generate-late",
  "microphone-audio",
  "microphone-ended"
]);
// node_modules/@openchamber/sdk/dist/service-providers.js
var BROWSER_CONTROL_ACTIONS = [
  "browser.open",
  "browser.snapshot",
  "browser.click",
  "browser.type",
  "browser.select",
  "browser.scroll",
  "browser.back",
  "browser.forward",
  "browser.inspect",
  "browser.capture",
  "browser.resize",
  "browser.close"
];
var BROWSER_PROVIDER_IDLE_MS = 10 * 60000;
var CONTROL_ACTIONS = new Set(BROWSER_CONTROL_ACTIONS);
var SOURCE_CONTROL_PROVIDER_IDLE_MS = 10 * 60000;
var NOTIFICATIONS_PROVIDER_IDLE_MS = 10 * 60000;
var TRACKER_PROVIDER_IDLE_MS = 10 * 60000;
var QUOTA_PROVIDER_IDLE_MS = 10 * 60000;
// node_modules/@openchamber/sdk/dist/service-surface.js
var SURFACE_CONTROLLERS = ["none", "agent", "user"];
var CONTROLLERS = new Set(SURFACE_CONTROLLERS);
// service/activity-file.js
import * as fs from "node:fs";
var DEFAULT_ACTIVITY_FILE = "/tmp/opencode-auto-mode/activity.json";
function activityFilePath() {
  return process.env.OPENCODE_AUTO_MODE_ACTIVITY_FILE || DEFAULT_ACTIVITY_FILE;
}
function readActivityFile(file = activityFilePath()) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return;
  }
}

// service/marks.js
import { homedir as homedir2 } from "node:os";

// service/view.js
import { homedir } from "node:os";
var SUPPORTED_VERSION = 1;
var FINISHED_VISIBLE_MS = 30000;
var REVIEWING_STALE_MS = 90000;
var MAX_REVIEWS = 6;
var MAX_LABEL = 60;
var MAX_NOTE = 300;
var MAX_TOOLTIP = 200;
var MAX_VALUE = 80;
var PHASES = {
  reviewing: { dot: "info", text: "reviewing" },
  allow: { dot: "success", text: "allowed" },
  deny: { dot: "error", text: "denied" },
  ask: { dot: "warning", text: "needs you" },
  failed: { dot: "warning", text: "reviewer failed" }
};
var truncate = (value, max) => value.length > max ? `${value.slice(0, max - 1)}…` : value;
function rowID(prefix, reviewID) {
  const tail = String(reviewID).toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(-36);
  return `${prefix}-${tail.replace(/^-+/, "") || "x"}`;
}
function isActive(review, now) {
  if (!review || typeof review !== "object")
    return false;
  const age = now - (typeof review.updatedAt === "number" ? review.updatedAt : 0);
  if (review.phase === "reviewing")
    return age < REVIEWING_STALE_MS;
  return age < FINISHED_VISIBLE_MS && review.phase in PHASES;
}
function inScope(review, directory) {
  if (!directory || !review.directory)
    return true;
  return review.directory === directory;
}
function duration(review, now) {
  const end = review.phase === "reviewing" ? now : review.updatedAt;
  const seconds = Math.max(0, Math.round((end - review.startedAt) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
function shortenHome(text, home) {
  if (!home || home === "/")
    return text;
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
    ...review.reason ? { tooltip: truncate(String(review.reason), MAX_TOOLTIP) } : {}
  };
  const note = {
    kind: "note",
    id: rowID("n", review.reviewID),
    text: truncate(target, MAX_NOTE),
    tone: "muted"
  };
  return [line, note];
}
function buildStatusView(activity, { directory, now = Date.now(), home = homedir() } = {}) {
  const idle = {
    rows: [{ kind: "line", id: "reviewer-idle", label: "Reviewer", dot: "muted", value: "idle" }]
  };
  if (!activity || activity.version !== SUPPORTED_VERSION || typeof activity.reviews !== "object" || activity.reviews === null) {
    return idle;
  }
  const visible = Object.values(activity.reviews).filter((review) => isActive(review, now) && inScope(review, directory)).sort((a, b) => Number(b.phase === "reviewing") - Number(a.phase === "reviewing") || b.updatedAt - a.updatedAt);
  if (visible.length === 0)
    return idle;
  const seen = new Set;
  const rows = [];
  for (const review of visible) {
    if (rows.length >= MAX_REVIEWS * 2)
      break;
    const pair = describe(review, now, home);
    if (seen.has(pair[0].id))
      continue;
    seen.add(pair[0].id);
    rows.push(...pair);
  }
  return { rows };
}

// service/marks.js
var POLL_MS = 1000;
var TEXT_MAX = 200;
var MARKS = {
  ask: { rank: 4, icon: "question", tone: "warning", prefix: "Needs your decision" },
  failed: { rank: 4, icon: "error-warning", tone: "warning", prefix: "Reviewer failed, needs your decision" },
  reviewing: { rank: 3, icon: "robot-2", tone: "info", prefix: "Reviewing" },
  deny: { rank: 2, icon: "close-circle", tone: "error", prefix: "Denied" }
};
function errorText(err) {
  if (!(err instanceof Error))
    return String(err);
  const { code, status } = err;
  return code === undefined ? err.message : `${err.message} [${String(code)}${status ? ` ${String(status)}` : ""}]`;
}
var truncate2 = (value, max) => value.length > max ? `${value.slice(0, max - 1)}…` : value;
function describe2(review, home) {
  const spec = MARKS[review.phase];
  const resources = Array.isArray(review.resources) ? review.resources.filter((r) => typeof r === "string") : [];
  const target = shortenHome(resources.join(" ").trim() || String(review.action || "request"), home);
  return { icon: spec.icon, tone: spec.tone, text: truncate2(`${spec.prefix}: ${review.action || "request"} ${target}`, TEXT_MAX) };
}
function desiredMarks(activity, { now = Date.now(), home = homedir2() } = {}) {
  const desired = new Map;
  if (!activity || activity.version !== SUPPORTED_VERSION || typeof activity.reviews !== "object" || activity.reviews === null) {
    return desired;
  }
  const best = new Map;
  for (const review of Object.values(activity.reviews)) {
    if (!isActive(review, now) || !(review.phase in MARKS) || typeof review.sessionID !== "string" || !review.sessionID)
      continue;
    const current = best.get(review.sessionID);
    const better = !current || MARKS[review.phase].rank > MARKS[current.phase].rank || MARKS[review.phase].rank === MARKS[current.phase].rank && review.updatedAt > current.updatedAt;
    if (better)
      best.set(review.sessionID, review);
  }
  for (const [sessionID, review] of best)
    desired.set(sessionID, describe2(review, home));
  return desired;
}
function createMarkSync(host, { home = homedir2(), log = () => {} } = {}) {
  const applied = new Map;
  let running = false;
  return async function sync(activity, now = Date.now()) {
    if (running)
      return;
    running = true;
    try {
      const desired = desiredMarks(activity, { now, home });
      for (const [sessionId, mark] of desired) {
        const key = JSON.stringify(mark);
        if (applied.get(sessionId) === key)
          continue;
        try {
          await host.setMark({ sessionId }, mark);
          applied.set(sessionId, key);
          log(`mark set for ${sessionId}: ${mark.icon} (${mark.tone})`);
        } catch (err) {
          log(`setMark failed for ${sessionId}: ${errorText(err)}`);
        }
      }
      for (const sessionId of [...applied.keys()]) {
        if (desired.has(sessionId))
          continue;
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
function startMarkLoop({ host, read, log = () => {}, home, intervalMs = POLL_MS }) {
  const sync = createMarkSync(host, { home, log });
  const timer = setInterval(() => {
    (async () => sync(read()))().catch((err) => log(`mark sync failed: ${String(err)}`));
  }, intervalMs);
  return () => clearInterval(timer);
}

// service/server.js
function createHandler({ token, file = activityFilePath(), now = Date.now } = {}) {
  const json = (res, status, body) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  return (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`)
      return json(res, 401, { error: "unauthorized" });
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/health")
      return json(res, 200, { ok: true });
    if (url.pathname === "/status" && req.method === "GET") {
      const directory = url.searchParams.get("directory") || undefined;
      return json(res, 200, buildStatusView(readActivityFile(file), { directory, now: now() }));
    }
    if (url.pathname === "/status" && req.method === "POST")
      return json(res, 200, {});
    return json(res, 404, { error: "not found" });
  };
}

// service/entry.js
var LOG_FILE = process.env.OPENCODE_AUTO_MODE_EXTENSION_LOG || "/tmp/opencode-auto-mode/extension.log";
function log(message) {
  try {
    fs2.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs2.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${message}
`);
  } catch {}
}
var port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
var token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
if (!port || !token) {
  console.error("OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required");
  process.exit(1);
}
http.createServer(createHandler({ token })).listen(port, "127.0.0.1");
log(`service started on ${port}`);
try {
  const host = createServiceHost({ env: process.env });
  startMarkLoop({ host, read: () => readActivityFile(), log });
} catch (err) {
  log(`marks unavailable: ${err instanceof Error ? err.message : String(err)}`);
}
