import * as fs from "node:fs";

// Must match DEFAULT_ACTIVITY_FILE in ../../src/activity.ts. The host gives a
// service a minimal environment, so the override is read but rarely set.
export const DEFAULT_ACTIVITY_FILE = "/tmp/opencode-auto-mode/activity.json";

export function activityFilePath() {
  return process.env.OPENCODE_AUTO_MODE_ACTIVITY_FILE || DEFAULT_ACTIVITY_FILE;
}

// A missing or half-written/corrupt file reads as undefined, which the view
// renders as "idle" rather than an error.
export function readActivityFile(file = activityFilePath()) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}
