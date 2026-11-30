import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { guestStatusViewSchema } from "@openchamber/sdk/schemas";
import { DEFAULT_ACTIVITY_FILE, readActivityFile } from "./activity-file.js";
import { createHandler } from "./server.js";
// Contract tests run the real producer against this consumer, so a schema
// change in the plugin cannot silently break the extension.
import { DEFAULT_ACTIVITY_FILE as PRODUCER_DEFAULT, publishActivity } from "../../src/activity.ts";

const TOKEN = "secret-token";
let dir;
let file;
let server;
let base;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "auto-mode-ext-"));
  file = path.join(dir, "activity.json");
  server = http.createServer(createHandler({ token: TOKEN, file }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

const get = (pathname, token = TOKEN) =>
  fetch(`${base}${pathname}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });

describe("service", () => {
  it("rejects requests without the bearer token", async () => {
    assert.equal((await get("/health", null)).status, 401);
    assert.equal((await get("/status", "wrong")).status, 401);
  });

  it("answers /health", async () => {
    const res = await get("/health");
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  });

  it("serves an idle, schema-valid view when no feed exists", async () => {
    const body = await (await get("/status?locale=en&directory=/x")).json();
    assert.equal(body.rows[0].value, "idle");
    guestStatusViewSchema.parse(body);
  });

  it("accepts a control POST without error", async () => {
    const res = await fetch(`${base}/status`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "x" }),
    });
    assert.equal(res.status, 200);
  });

  it("returns 404 for unknown paths", async () => {
    assert.equal((await get("/nope")).status, 404);
  });

  it("survives a corrupt feed", async () => {
    fs.writeFileSync(file, "{broken");
    const body = await (await get("/status")).json();
    assert.equal(body.rows[0].value, "idle");
  });
});

describe("contract with the plugin's activity feed", () => {
  it("agrees with the producer on the default feed location", () => {
    assert.equal(DEFAULT_ACTIVITY_FILE, PRODUCER_DEFAULT);
  });

  it("shows a review the plugin just started, then its decision", async () => {
    publishActivity(
      { type: "auto-mode.review.started", reviewID: "r1", sessionID: "ses_1", directory: "/work/a", action: "shell", resources: ["cargo build"] },
      file,
    );
    publishActivity({ type: "auto-mode.review.stage", reviewID: "r1", stage: 1 }, file);

    let body = await (await get("/status?directory=/work/a")).json();
    guestStatusViewSchema.parse(body);
    assert.match(body.rows[0].value, /^reviewing · stage 1/);
    assert.equal(body.rows[1].text, "cargo build");

    publishActivity({ type: "auto-mode.review.decided", reviewID: "r1", decision: "deny", reason: "exfiltration" }, file);
    body = await (await get("/status?directory=/work/a")).json();
    guestStatusViewSchema.parse(body);
    assert.match(body.rows[0].value, /^denied/);
    assert.equal(body.rows[0].tooltip, "exfiltration");

    body = await (await get("/status?directory=/work/other")).json();
    assert.equal(body.rows[0].value, "idle");
  });

  it("readActivityFile returns the producer's JSON", () => {
    publishActivity({ type: "auto-mode.review.started", reviewID: "r1", sessionID: "s", action: "shell", resources: [] }, file);
    assert.equal(readActivityFile(file).version, 1);
  });
});
