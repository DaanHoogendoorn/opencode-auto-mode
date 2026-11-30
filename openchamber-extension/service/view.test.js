import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { guestStatusViewSchema } from "@openchamber/sdk/schemas";
import { buildStatusView, FINISHED_VISIBLE_MS, MAX_REVIEWS, REVIEWING_STALE_MS } from "./view.js";

const NOW = 1_000_000;
const HOME = "/Users/tester";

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

const build = (activity, opts = {}) => buildStatusView(activity, { now: NOW, home: HOME, ...opts });
const valid = (view) => assert.doesNotThrow(() => guestStatusViewSchema.parse(view));
const lines = (view) => view.rows.filter((r) => r.kind === "line");
const notes = (view) => view.rows.filter((r) => r.kind === "note");

describe("buildStatusView", () => {
  it("renders idle for a missing, foreign-version or malformed feed", () => {
    for (const bad of [undefined, null, 42, { version: 2, reviews: {} }, { version: 1 }, { version: 1, reviews: null }]) {
      const view = build(bad);
      assert.equal(view.rows.length, 1);
      assert.equal(view.rows[0].value, "idle");
      valid(view);
    }
  });

  it("renders idle when there are no reviews", () => {
    assert.equal(build(feed()).rows[0].id, "reviewer-idle");
  });

  it("shows a review as a short line plus a note with what is being reviewed", () => {
    const view = build(feed(review({ stage: 2 })));
    assert.equal(view.rows.length, 2);
    const [line, note] = view.rows;
    assert.equal(line.label, "shell");
    assert.equal(line.dot, "info");
    assert.equal(line.value, "reviewing · stage 2 · 5s");
    assert.equal("badge" in line, false);
    assert.equal(note.kind, "note");
    assert.equal(note.text, "cargo build");
    assert.equal(note.tone, "muted");
    valid(view);
  });

  it("keeps the line value short enough not to wrap in a narrow panel", () => {
    const view = build(feed(review({ phase: "failed", stage: 2, resources: ["x".repeat(500)] })));
    assert.ok(lines(view)[0].value.length <= 30);
  });

  it("measures a running review against now, and a finished one against its decision", () => {
    const running = build(feed(review({ startedAt: NOW - 125_000 })));
    assert.match(lines(running)[0].value, /2m 5s$/);

    const finished = build(feed(review({ phase: "allow", startedAt: NOW - 20_000, updatedAt: NOW - 10_000 })));
    assert.equal(lines(finished)[0].value, "allowed · 10s");
  });

  it("maps every decision phase to words and a tone", () => {
    const expected = {
      allow: ["allowed", "success"],
      deny: ["denied", "error"],
      ask: ["needs you", "warning"],
      failed: ["reviewer failed", "warning"],
    };
    for (const [phase, [text, tone]] of Object.entries(expected)) {
      const view = build(feed(review({ phase, reason: "because" })));
      assert.match(lines(view)[0].value, new RegExp(`^${text} · `));
      assert.equal(lines(view)[0].dot, tone);
      assert.equal(lines(view)[0].tooltip, "because");
      valid(view);
    }
  });

  it("shows the home directory as ~ in the note", () => {
    const view = build(feed(review({ resources: [`${HOME}/Documents/Dev/app`, `cat ${HOME}/x`] })));
    assert.equal(notes(view)[0].text, "~/Documents/Dev/app cat ~/x");
  });

  it("leaves paths alone when the home directory is unknown", () => {
    const view = build(feed(review({ resources: ["/Users/tester/x"] })), { home: "" });
    assert.equal(notes(view)[0].text, "/Users/tester/x");
  });

  it("keeps a finished review visible only for the grace period", () => {
    const done = review({ phase: "allow", updatedAt: NOW - FINISHED_VISIBLE_MS + 1 });
    assert.match(lines(build(feed(done)))[0].value, /^allowed/);
    const gone = review({ phase: "allow", updatedAt: NOW - FINISHED_VISIBLE_MS });
    assert.equal(build(feed(gone)).rows[0].id, "reviewer-idle");
  });

  it("drops a reviewing entry that stopped updating", () => {
    const stale = review({ updatedAt: NOW - REVIEWING_STALE_MS });
    assert.equal(build(feed(stale)).rows[0].id, "reviewer-idle");
  });

  it("lists reviewing first, then most recently changed", () => {
    const view = build(
      feed(
        review({ reviewID: "old-done", phase: "allow", updatedAt: NOW - 10_000 }),
        review({ reviewID: "new-done", phase: "deny", updatedAt: NOW - 2_000 }),
        review({ reviewID: "running", updatedAt: NOW - 20_000 }),
      ),
    );
    assert.deepEqual(
      lines(view).map((r) => r.id),
      ["r-running", "r-new-done", "r-old-done"],
    );
  });

  it("puts each note directly under its own line", () => {
    const view = build(
      feed(review({ reviewID: "a", resources: ["first"] }), review({ reviewID: "b", resources: ["second"], updatedAt: NOW - 2_000 })),
    );
    assert.deepEqual(
      view.rows.map((r) => [r.kind, r.kind === "note" ? r.text : r.id]),
      [["line", "r-a"], ["note", "first"], ["line", "r-b"], ["note", "second"]],
    );
  });

  it("scopes to the requested directory but never hides records without one", () => {
    const view = build(
      feed(
        review({ reviewID: "mine", directory: "/work/a" }),
        review({ reviewID: "theirs", directory: "/work/b" }),
        review({ reviewID: "unknown" }),
      ),
      { directory: "/work/a" },
    );
    assert.deepEqual(lines(view).map((r) => r.id).sort(), ["r-mine", "r-unknown"]);
  });

  it("shows everything when no directory is requested", () => {
    const view = build(feed(review({ reviewID: "a", directory: "/work/a" }), review({ reviewID: "b", directory: "/work/b" })));
    assert.equal(lines(view).length, 2);
  });

  it("falls back to the action when there are no resources", () => {
    const view = build(feed(review({ resources: [], action: "task" })));
    assert.equal(notes(view)[0].text, "task");
  });

  it("caps the number of reviews and stays under the host's row limit", () => {
    const reviews = Array.from({ length: 20 }, (_, i) => review({ reviewID: `rev-${i}`, updatedAt: NOW - i }));
    const view = build(feed(...reviews));
    assert.equal(lines(view).length, MAX_REVIEWS);
    assert.ok(view.rows.length <= 16);
    valid(view);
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
    const view = build(feed(...reviews));
    assert.ok(view.rows.length <= 16);
    assert.equal(new Set(view.rows.map((r) => r.id)).size, view.rows.length);
    valid(view);
  });

  it("ignores entries that are not objects", () => {
    const view = build({ version: 1, updatedAt: NOW, reviews: { a: null, b: "x", c: review({ reviewID: "c" }) } });
    assert.deepEqual(lines(view).map((r) => r.id), ["r-c"]);
  });
});
