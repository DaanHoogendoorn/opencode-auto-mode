import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createMarkSync, desiredMarks, startMarkLoop } from "./marks.js";

const NOW = 1_000_000;
const HOME = "/Users/tester";

const review = (over = {}) => ({
  reviewID: "r1",
  sessionID: "ses_1",
  phase: "reviewing",
  stage: 1,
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

const marksOf = (activity) => desiredMarks(activity, { now: NOW, home: HOME });

function fakeHost({ failFirst = 0 } = {}) {
  const calls = [];
  let failures = failFirst;
  return {
    calls,
    setMark: async (target, mark) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("429");
      }
      calls.push({ target, mark });
      return { saved: true };
    },
  };
}

describe("desiredMarks", () => {
  it("marks a session that is being reviewed", () => {
    const marks = marksOf(feed(review()));
    assert.deepEqual([...marks.keys()], ["ses_1"]);
    const mark = marks.get("ses_1");
    assert.equal(mark.icon, "robot-2");
    assert.equal(mark.tone, "info");
    assert.equal(mark.text, "Reviewing: shell cargo build");
  });

  it("maps escalations, failures and denials to their own icon and tone", () => {
    const expected = {
      ask: ["question", "warning", /^Needs your decision/],
      failed: ["error-warning", "warning", /^Reviewer failed/],
      deny: ["close-circle", "error", /^Denied/],
    };
    for (const [phase, [icon, tone, text]] of Object.entries(expected)) {
      const mark = marksOf(feed(review({ phase }))).get("ses_1");
      assert.equal(mark.icon, icon);
      assert.equal(mark.tone, tone);
      assert.match(mark.text, text);
    }
  });

  it("shows no mark for an allowed review", () => {
    assert.equal(marksOf(feed(review({ phase: "allow" }))).size, 0);
  });

  it("shows no mark once a finished review has expired or a review went stale", () => {
    assert.equal(marksOf(feed(review({ phase: "deny", updatedAt: NOW - 30_000 }))).size, 0);
    assert.equal(marksOf(feed(review({ updatedAt: NOW - 90_000 }))).size, 0);
  });

  it("gives a session one mark: needs-you beats reviewing beats denied", () => {
    const pick = (...phases) =>
      marksOf(feed(...phases.map((phase, i) => review({ reviewID: `r${i}`, phase }))))
        .get("ses_1").icon;
    assert.equal(pick("reviewing", "ask", "deny"), "question");
    assert.equal(pick("deny", "reviewing"), "robot-2");
    assert.equal(pick("deny", "allow"), "close-circle");
  });

  it("prefers the most recent review of equal rank", () => {
    const marks = marksOf(
      feed(
        review({ reviewID: "old", resources: ["old cmd"], updatedAt: NOW - 5_000 }),
        review({ reviewID: "new", resources: ["new cmd"], updatedAt: NOW - 1_000 }),
      ),
    );
    assert.match(marks.get("ses_1").text, /new cmd/);
  });

  it("keeps sessions separate", () => {
    const marks = marksOf(feed(review({ reviewID: "a", sessionID: "ses_a" }), review({ reviewID: "b", sessionID: "ses_b", phase: "ask" })));
    assert.equal(marks.get("ses_a").icon, "robot-2");
    assert.equal(marks.get("ses_b").icon, "question");
  });

  it("shortens the home directory and stays within the host's 200-character limit", () => {
    const short = marksOf(feed(review({ resources: [`${HOME}/x`] }))).get("ses_1").text;
    assert.match(short, /~\/x$/);
    const long = marksOf(feed(review({ resources: ["y".repeat(900)] }))).get("ses_1").text;
    assert.ok(long.length <= 200);
  });

  it("keeps the text stable while a review progresses, so a re-set is free", () => {
    const a = marksOf(feed(review({ stage: 1, updatedAt: NOW - 3_000 }))).get("ses_1");
    const b = marksOf(feed(review({ stage: 2, updatedAt: NOW - 1_000 }))).get("ses_1");
    assert.deepEqual(a, b);
  });

  it("ignores malformed feeds and records without a session", () => {
    for (const bad of [undefined, null, 42, { version: 2, reviews: {} }, { version: 1, reviews: null }]) {
      assert.equal(marksOf(bad).size, 0);
    }
    assert.equal(marksOf(feed(review({ sessionID: "" }))).size, 0);
    assert.equal(marksOf({ version: 1, reviews: { a: null, b: "x" } }).size, 0);
  });
});

describe("createMarkSync", () => {
  const options = { home: HOME };

  it("sets a mark when a review starts and clears it when it ends", async () => {
    const host = fakeHost();
    const sync = createMarkSync(host, options);

    await sync(feed(review()), NOW);
    assert.equal(host.calls.length, 1);
    assert.deepEqual(host.calls[0].target, { sessionId: "ses_1" });
    assert.equal(host.calls[0].mark.icon, "robot-2");

    await sync(feed(review({ phase: "allow" })), NOW);
    assert.equal(host.calls.length, 2);
    assert.deepEqual(host.calls[1], { target: { sessionId: "ses_1" }, mark: null });

    await sync(feed(review({ phase: "allow" })), NOW);
    assert.equal(host.calls.length, 2, "nothing left to clear");
  });

  it("does not call the host again while nothing changed", async () => {
    const host = fakeHost();
    const sync = createMarkSync(host, options);
    for (let i = 0; i < 5; i++) await sync(feed(review({ stage: i % 2 ? 1 : 2 })), NOW);
    assert.equal(host.calls.length, 1);
  });

  it("replaces the mark when the state changes", async () => {
    const host = fakeHost();
    const sync = createMarkSync(host, options);
    await sync(feed(review()), NOW);
    await sync(feed(review({ phase: "ask" })), NOW);
    assert.deepEqual(host.calls.map((c) => c.mark.icon), ["robot-2", "question"]);
  });

  it("clears the mark when the review disappears from the feed", async () => {
    const host = fakeHost();
    const sync = createMarkSync(host, options);
    await sync(feed(review()), NOW);
    await sync(undefined, NOW);
    assert.equal(host.calls.at(-1).mark, null);
  });

  it("retries on the next tick when the host refuses a call", async () => {
    const host = fakeHost({ failFirst: 1 });
    const logs = [];
    const sync = createMarkSync(host, { ...options, log: (m) => logs.push(m) });
    await sync(feed(review()), NOW);
    assert.equal(host.calls.length, 0);
    assert.match(logs[0], /setMark failed for ses_1/);
    await sync(feed(review()), NOW);
    assert.equal(host.calls.length, 1);
  });

  it("logs successful sets and clears, and the host's error code on a refusal", async () => {
    const logs = [];
    const host = fakeHost();
    const sync = createMarkSync(host, { ...options, log: (m) => logs.push(m) });
    await sync(feed(review()), NOW);
    await sync(undefined, NOW);
    assert.deepEqual(logs, ["mark set for ses_1: robot-2 (info)", "mark cleared for ses_1"]);

    const refusing = {
      setMark: async () => {
        throw Object.assign(new Error("Marks are not approved."), { code: "FORBIDDEN", status: 403 });
      },
    };
    const refusedLogs = [];
    await createMarkSync(refusing, { ...options, log: (m) => refusedLogs.push(m) })(feed(review()), NOW);
    assert.equal(refusedLogs[0], "setMark failed for ses_1: Marks are not approved. [FORBIDDEN 403]");
  });

  it("retries a failed clear instead of forgetting the mark", async () => {
    const host = fakeHost();
    const sync = createMarkSync(host, options);
    await sync(feed(review()), NOW);
    let failing = true;
    const realSetMark = host.setMark;
    host.setMark = async (target, mark) => {
      if (failing) throw new Error("down");
      return realSetMark(target, mark);
    };
    await sync(undefined, NOW);
    failing = false;
    await sync(undefined, NOW);
    assert.equal(host.calls.at(-1).mark, null);
  });

  it("skips a tick that overlaps a slow one", async () => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    let calls = 0;
    const host = {
      setMark: async () => {
        calls += 1;
        await gate;
        return { saved: true };
      },
    };
    const sync = createMarkSync(host, options);
    const first = sync(feed(review()), NOW);
    await sync(feed(review()), NOW);
    release();
    await first;
    assert.equal(calls, 1);
  });
});

describe("startMarkLoop", () => {
  it("syncs on an interval and stops when asked", async () => {
    const host = fakeHost();
    let reads = 0;
    const stop = startMarkLoop({
      host,
      home: HOME,
      intervalMs: 5,
      read: () => {
        reads += 1;
        // the feed uses wall-clock time, so build it against the real clock
        const now = Date.now();
        return feed(review({ startedAt: now, updatedAt: now }));
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    stop();
    const seen = reads;
    assert.ok(host.calls.length >= 1);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(reads, seen, "no reads after stop");
  });

  it("survives a reader that throws", async () => {
    const host = fakeHost();
    const logs = [];
    let reads = 0;
    const stop = startMarkLoop({
      host,
      intervalMs: 5,
      log: (m) => logs.push(m),
      read: () => {
        reads += 1;
        throw new Error("disk gone");
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    stop();
    assert.ok(reads > 1, "loop kept running");
    assert.match(logs[0], /mark sync failed/);
  });
});
