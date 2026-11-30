import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { guestStatusViewSchema } from "@openchamber/sdk/schemas";
import { buildStatusView, FINISHED_VISIBLE_MS, REVIEWING_STALE_MS } from "./view.js";

const NOW = 1_000_000;

const review = (over = {}) => ({
  reviewID: "r1",
  sessionID: "ses_1",
  phase: "reviewing",
  stage: 0,
  action: "shell",
  resources: ["cargo build"],
  reason: "",
  startedAt: NOW - 5_000,
  updatedAt: NOW - 1_000,
  ...over,
});

const feed = (...reviews) => ({
  version: 1,
  updatedAt: NOW,
  reviews: Object.fromEntries(reviews.map((r) => [r.reviewID, r])),
});

const valid = (view) => assert.doesNotThrow(() => guestStatusViewSchema.parse(view));

describe("buildStatusView", () => {
  it("renders idle for a missing, foreign-version or malformed feed", () => {
    for (const bad of [undefined, null, 42, { version: 2, reviews: {} }, { version: 1 }, { version: 1, reviews: null }]) {
      const view = buildStatusView(bad, { now: NOW });
      assert.equal(view.rows.length, 1);
      assert.equal(view.rows[0].value, "idle");
      valid(view);
    }
  });

  it("renders idle when there are no reviews", () => {
    assert.equal(buildStatusView(feed(), { now: NOW }).rows[0].id, "reviewer-idle");
  });

  it("shows an in-progress review with its stage and elapsed time", () => {
    const view = buildStatusView(feed(review({ stage: 2 })), { now: NOW });
    const row = view.rows[0];
    assert.equal(row.label, "shell");
    assert.equal(row.badge.label, "reviewing");
    assert.equal(row.dot, "info");
    assert.equal(row.value, "cargo build · stage 2 · 5s");
    valid(view);
  });

  it("formats long elapsed times in minutes", () => {
    const view = buildStatusView(feed(review({ startedAt: NOW - 125_000 })), { now: NOW });
    assert.match(view.rows[0].value, /2m 5s$/);
  });

  it("maps every decision phase to a distinct badge and tone", () => {
    const expected = {
      allow: ["allowed", "success"],
      deny: ["denied", "error"],
      ask: ["needs you", "warning"],
      failed: ["reviewer failed", "warning"],
    };
    for (const [phase, [label, tone]] of Object.entries(expected)) {
      const view = buildStatusView(feed(review({ phase, reason: "because" })), { now: NOW });
      assert.equal(view.rows[0].badge.label, label);
      assert.equal(view.rows[0].dot, tone);
      assert.equal(view.rows[0].tooltip, "because");
      valid(view);
    }
  });

  it("keeps a finished review visible only for the grace period", () => {
    const done = review({ phase: "allow", updatedAt: NOW - FINISHED_VISIBLE_MS + 1 });
    assert.equal(buildStatusView(feed(done), { now: NOW }).rows[0].badge.label, "allowed");
    const gone = review({ phase: "allow", updatedAt: NOW - FINISHED_VISIBLE_MS });
    assert.equal(buildStatusView(feed(gone), { now: NOW }).rows[0].id, "reviewer-idle");
  });

  it("drops a reviewing entry that stopped updating", () => {
    const stale = review({ updatedAt: NOW - REVIEWING_STALE_MS });
    assert.equal(buildStatusView(feed(stale), { now: NOW }).rows[0].id, "reviewer-idle");
  });

  it("lists reviewing first, then most recently changed", () => {
    const view = buildStatusView(
      feed(
        review({ reviewID: "old-done", phase: "allow", updatedAt: NOW - 10_000 }),
        review({ reviewID: "new-done", phase: "deny", updatedAt: NOW - 2_000 }),
        review({ reviewID: "running", updatedAt: NOW - 20_000 }),
      ),
      { now: NOW },
    );
    assert.deepEqual(
      view.rows.map((r) => r.id),
      ["r-running", "r-new-done", "r-old-done"],
    );
  });

  it("scopes to the requested directory but never hides records without one", () => {
    const view = buildStatusView(
      feed(
        review({ reviewID: "mine", directory: "/work/a" }),
        review({ reviewID: "theirs", directory: "/work/b" }),
        review({ reviewID: "unknown" }),
      ),
      { directory: "/work/a", now: NOW },
    );
    assert.deepEqual(view.rows.map((r) => r.id).sort(), ["r-mine", "r-unknown"]);
  });

  it("shows everything when no directory is requested", () => {
    const view = buildStatusView(
      feed(review({ reviewID: "a", directory: "/work/a" }), review({ reviewID: "b", directory: "/work/b" })),
      { now: NOW },
    );
    assert.equal(view.rows.length, 2);
  });

  it("falls back to the action when there are no resources", () => {
    const view = buildStatusView(feed(review({ resources: [], action: "task" })), { now: NOW });
    assert.match(view.rows[0].value, /^task · /);
  });

  it("stays schema-valid with hostile sizes and ids", () => {
    const reviews = Array.from({ length: 40 }, (_, i) =>
      review({
        reviewID: `${"id".repeat(50)}-${i}`,
        action: "a".repeat(300),
        resources: ["r".repeat(500)],
        reason: "x".repeat(1_000),
        updatedAt: NOW - i,
      }),
    );
    const view = buildStatusView(feed(...reviews), { now: NOW });
    assert.ok(view.rows.length <= 16);
    assert.equal(new Set(view.rows.map((r) => r.id)).size, view.rows.length);
    valid(view);
  });

  it("ignores entries that are not objects", () => {
    const view = buildStatusView({ version: 1, updatedAt: NOW, reviews: { a: null, b: "x", c: review({ reviewID: "c" }) } }, { now: NOW });
    assert.deepEqual(view.rows.map((r) => r.id), ["r-c"]);
  });
});
