import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  ACTIVITY_VERSION,
  activityFilePath,
  ACTIVITY_FILE_ENV,
  applyEvent,
  onActivity,
  publishActivity,
  readActivity,
  type ActivityEvent,
  type ActivityFile,
} from "./activity.js";

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "auto-mode-activity-"));
  file = path.join(dir, "nested", "activity.json");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const started = (reviewID = "r1", sessionID = "ses_1"): ActivityEvent => ({
  type: "auto-mode.review.started",
  reviewID,
  sessionID,
  action: "shell",
  resources: ["cargo build"],
});

describe("applyEvent", () => {
  const empty: ActivityFile = { version: ACTIVITY_VERSION, updatedAt: 0, reviews: {} };

  it("starts a review in the reviewing phase at stage 0", () => {
    const next = applyEvent(empty, started(), 1_000);
    assert.deepEqual(next.reviews.r1, {
      reviewID: "r1",
      sessionID: "ses_1",
      phase: "reviewing",
      stage: 0,
      action: "shell",
      resources: ["cargo build"],
      reason: "",
      startedAt: 1_000,
      updatedAt: 1_000,
    });
    assert.equal(next.version, ACTIVITY_VERSION);
  });

  it("stores the directory when given and omits the key otherwise", () => {
    const withDir = applyEvent(
      empty,
      { ...(started() as Extract<ActivityEvent, { type: "auto-mode.review.started" }>), directory: "/work/proj" },
      1_000,
    );
    assert.equal(withDir.reviews.r1.directory, "/work/proj");
    assert.equal("directory" in applyEvent(empty, started(), 1_000).reviews.r1, false);
  });

  it("tracks stages and keeps the original start time", () => {
    let state = applyEvent(empty, started(), 1_000);
    state = applyEvent(state, { type: "auto-mode.review.stage", reviewID: "r1", stage: 1 }, 1_500);
    state = applyEvent(state, { type: "auto-mode.review.stage", reviewID: "r1", stage: 2 }, 2_000);
    assert.equal(state.reviews.r1.stage, 2);
    assert.equal(state.reviews.r1.startedAt, 1_000);
    assert.equal(state.reviews.r1.updatedAt, 2_000);
  });

  it("records each decision outcome", () => {
    for (const decision of ["allow", "deny", "ask"] as const) {
      const state = applyEvent(
        applyEvent(empty, started(), 1_000),
        { type: "auto-mode.review.decided", reviewID: "r1", decision, reason: "because" },
        1_100,
      );
      assert.equal(state.reviews.r1.phase, decision);
      assert.equal(state.reviews.r1.reason, "because");
    }
  });

  it("records a reviewer failure as its own phase", () => {
    const state = applyEvent(
      applyEvent(empty, started(), 1_000),
      { type: "auto-mode.review.failed", reviewID: "r1", reason: "timed out" },
      1_100,
    );
    assert.equal(state.reviews.r1.phase, "failed");
    assert.equal(state.reviews.r1.reason, "timed out");
  });

  it("ignores updates for an unknown review", () => {
    const state = applyEvent(empty, { type: "auto-mode.review.stage", reviewID: "ghost", stage: 1 }, 1_000);
    assert.equal(state, empty);
  });

  it("truncates long resources and reasons", () => {
    const state = applyEvent(
      empty,
      { ...(started() as Extract<ActivityEvent, { type: "auto-mode.review.started" }>), resources: ["x".repeat(500)] },
      1_000,
    );
    assert.equal(state.reviews.r1.resources[0].length, 200);
    const decided = applyEvent(
      state,
      { type: "auto-mode.review.decided", reviewID: "r1", decision: "deny", reason: "y".repeat(2_000) },
      1_100,
    );
    assert.equal(decided.reviews.r1.reason.length, 500);
  });

  it("prunes reviews that have not changed for 10 minutes", () => {
    const old = applyEvent(empty, started("old"), 1_000);
    const next = applyEvent(old, started("fresh"), 1_000 + 10 * 60 * 1000 + 1);
    assert.equal(next.reviews.old, undefined);
    assert.ok(next.reviews.fresh);
  });

  it("does not mutate its input", () => {
    const before = applyEvent(empty, started(), 1_000);
    const snapshot = JSON.stringify(before);
    applyEvent(before, { type: "auto-mode.review.stage", reviewID: "r1", stage: 1 }, 1_100);
    assert.equal(JSON.stringify(before), snapshot);
  });
});

describe("readActivity", () => {
  it("reads a missing file as empty", () => {
    assert.deepEqual(readActivity(file).reviews, {});
  });

  it("reads corrupt JSON as empty", () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{not json");
    assert.deepEqual(readActivity(file).reviews, {});
  });

  it("reads a foreign schema version as empty", () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 999, reviews: { r1: {} } }));
    assert.deepEqual(readActivity(file).reviews, {});
  });

  it("reads non-object JSON as empty", () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "42");
    assert.deepEqual(readActivity(file).reviews, {});
  });
});

describe("publishActivity", () => {
  it("creates the directory and a version-1 file", () => {
    publishActivity(started(), file);
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(parsed.version, 1);
    assert.equal(parsed.reviews.r1.phase, "reviewing");
  });

  it("accumulates events across calls", () => {
    publishActivity(started("a"), file);
    publishActivity(started("b", "ses_2"), file);
    publishActivity({ type: "auto-mode.review.decided", reviewID: "a", decision: "allow", reason: "ok" }, file);
    const state = readActivity(file);
    assert.equal(state.reviews.a.phase, "allow");
    assert.equal(state.reviews.b.phase, "reviewing");
  });

  it("leaves no temp files behind", () => {
    publishActivity(started(), file);
    publishActivity({ type: "auto-mode.review.stage", reviewID: "r1", stage: 1 }, file);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ["activity.json"]);
  });

  it("never exposes a half-written file to readers", () => {
    publishActivity(started(), file);
    for (let i = 0; i < 200; i++) {
      publishActivity({ type: "auto-mode.review.stage", reviewID: "r1", stage: i % 2 ? 1 : 2 }, file);
      assert.doesNotThrow(() => JSON.parse(fs.readFileSync(file, "utf8")));
    }
  });

  it("does not throw when the file cannot be written", () => {
    const blocker = path.join(dir, "blocker");
    fs.writeFileSync(blocker, "a file, not a directory");
    assert.doesNotThrow(() => publishActivity(started(), path.join(blocker, "activity.json")));
  });

  it("notifies listeners with the event and the new snapshot", () => {
    const seen: Array<{ type: string; phase?: string }> = [];
    const off = onActivity((event, snapshot) => {
      seen.push({ type: event.type, phase: snapshot.reviews.r1?.phase });
    });
    publishActivity(started(), file);
    publishActivity({ type: "auto-mode.review.decided", reviewID: "r1", decision: "deny", reason: "no" }, file);
    off();
    publishActivity(started("r2"), file);
    assert.deepEqual(seen, [
      { type: "auto-mode.review.started", phase: "reviewing" },
      { type: "auto-mode.review.decided", phase: "deny" },
    ]);
  });

  it("isolates a throwing listener from other listeners and the caller", () => {
    let reached = false;
    const offBad = onActivity(() => {
      throw new Error("bad listener");
    });
    const offGood = onActivity(() => {
      reached = true;
    });
    assert.doesNotThrow(() => publishActivity(started(), file));
    offBad();
    offGood();
    assert.ok(reached);
  });
});

describe("activityFilePath", () => {
  const previous = process.env[ACTIVITY_FILE_ENV];
  afterEach(() => {
    if (previous === undefined) delete process.env[ACTIVITY_FILE_ENV];
    else process.env[ACTIVITY_FILE_ENV] = previous;
  });

  it("defaults to the shared temp location", () => {
    delete process.env[ACTIVITY_FILE_ENV];
    assert.equal(activityFilePath(), "/tmp/opencode-auto-mode/activity.json");
  });

  it("honours the environment override", () => {
    process.env[ACTIVITY_FILE_ENV] = "/somewhere/else.json";
    assert.equal(activityFilePath(), "/somewhere/else.json");
  });
});
