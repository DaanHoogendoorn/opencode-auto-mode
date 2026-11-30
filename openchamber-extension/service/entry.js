// Service entry. OpenChamber starts the bundled copy (service/main.js) with a
// port and a bearer token in the environment. Rebuild it with `bun run build`:
// the host runs the bundle as-is and installs nothing, so the SDK is inlined.
import * as fs from "node:fs";
import http from "node:http";
import * as path from "node:path";
import { createServiceHost } from "@openchamber/sdk";
import { readActivityFile } from "./activity-file.js";
import { startMarkLoop } from "./marks.js";
import { createHandler } from "./server.js";

// The host discards a service's stderr, so failures would be invisible. Same
// directory as the plugin's own log, outside any project.
const LOG_FILE = process.env.OPENCODE_AUTO_MODE_EXTENSION_LOG || "/tmp/opencode-auto-mode/extension.log";
function log(message) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${message}\n`);
  } catch {
    // best effort
  }
}

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
if (!port || !token) {
  console.error("OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required");
  process.exit(1);
}

http.createServer(createHandler({ token })).listen(port, "127.0.0.1");
log(`service started on ${port}`);

// Marks are an extra: if the host refuses them (older host, not approved), the
// status section above keeps working.
try {
  const host = createServiceHost({ env: process.env });
  startMarkLoop({ host, read: () => readActivityFile(), log });
} catch (err) {
  log(`marks unavailable: ${err instanceof Error ? err.message : String(err)}`);
}
