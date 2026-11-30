import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { guestStatusViewSchema } from "@openchamber/sdk/schemas";
import { publishActivity } from "../../src/activity.ts";

// Runs the committed bundle (what OpenChamber really executes) against a fake
// OpenChamber host, so a stale bundle or a changed wire format fails here.
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const BUNDLE = path.join(here, "main.js");
const TOKEN = "svc-token";

let dir;
let feed;
let hostServer;
let hostCalls;
let child;
let port;

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port: p } = s.address();
      s.close(() => resolve(p));
    });
  });

const until = async (predicate, ms = 5_000) => {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("timed out waiting for condition");
};

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "auto-mode-bundle-"));
  feed = path.join(dir, "activity.json");
  hostCalls = [];

  hostServer = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      hostCalls.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ result: { saved: true } }));
    });
  });
  await new Promise((resolve) => hostServer.listen(0, "127.0.0.1", resolve));

  port = await freePort();
  child = spawn(process.execPath, [BUNDLE], {
    env: {
      PATH: process.env.PATH,
      OPENCHAMBER_SERVICE_PORT: String(port),
      OPENCHAMBER_SERVICE_TOKEN: TOKEN,
      OPENCHAMBER_HOST_CALLBACK_URL: `http://127.0.0.1:${hostServer.address().port}`,
      OPENCODE_AUTO_MODE_ACTIVITY_FILE: feed,
      OPENCODE_AUTO_MODE_EXTENSION_LOG: path.join(dir, "extension.log"),
    },
    stdio: "ignore",
  });
  await until(() => child.exitCode === null && fs.existsSync(BUNDLE));
  // wait for the port to answer
  await until(() => {
    try {
      return spawnSync("curl", ["-s", "-o", "/dev/null", "-H", `Authorization: Bearer ${TOKEN}`, `127.0.0.1:${port}/health`]).status === 0;
    } catch {
      return false;
    }
  });
});

afterEach(async () => {
  child.kill();
  await new Promise((resolve) => hostServer.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

const status = async (query = "") =>
  (await fetch(`http://127.0.0.1:${port}/status${query}`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json();

describe("bundled service (service/main.js)", () => {
  it("is built from the current sources", () => {
    const out = path.join(dir, "rebuilt.js");
    const result = spawnSync("bunx", ["openchamber-guest-bundle", "--node", "service/entry.js", out], { cwd: root });
    assert.equal(result.status, 0, String(result.stderr));
    assert.equal(
      fs.readFileSync(out, "utf8"),
      fs.readFileSync(BUNDLE, "utf8"),
      "service/main.js is stale: run `bun run build` in openchamber-extension/",
    );
  });

  it("serves a schema-valid status view from the plugin's feed", async () => {
    publishActivity(
      { type: "auto-mode.review.started", reviewID: "review-1-0", sessionID: "ses_9", directory: "/work/a", action: "shell", resources: ["cargo build"] },
      feed,
    );
    const view = await status("?directory=/work/a");
    guestStatusViewSchema.parse(view);
    assert.match(view.rows[0].value, /^reviewing/);
  });

  it("sets a sidebar mark through the host while a review runs, then clears it", async () => {
    publishActivity(
      { type: "auto-mode.review.started", reviewID: "review-1-0", sessionID: "ses_9", action: "shell", resources: ["cargo build"] },
      feed,
    );
    await until(() => hostCalls.some((c) => c.body.input.mark !== null));

    const set = hostCalls.find((c) => c.body.input.mark !== null);
    assert.equal(set.url, "/service/call");
    assert.equal(set.auth, `Bearer ${TOKEN}`);
    assert.equal(set.body.method, "marks.set");
    assert.deepEqual(set.body.input.target, { sessionId: "ses_9" });
    assert.equal(set.body.input.mark.icon, "robot-2");
    assert.equal(set.body.input.mark.tone, "info");

    publishActivity({ type: "auto-mode.review.decided", reviewID: "review-1-0", decision: "allow", reason: "ok" }, feed);
    await until(() => hostCalls.some((c) => c.body.input.mark === null));
    assert.deepEqual(hostCalls.at(-1).body.input.target, { sessionId: "ses_9" });

    // The host discards stderr, so the service keeps its own log of what it did.
    const log = fs.readFileSync(path.join(dir, "extension.log"), "utf8");
    assert.match(log, /service started on \d+/);
    assert.match(log, /mark set for ses_9: robot-2 \(info\)/);
    assert.match(log, /mark cleared for ses_9/);
  });
});
