// Service entry. OpenChamber starts the bundled copy (service/main.js) with a
// port and a bearer token in the environment. Rebuild it with `bun run build`:
// the host runs the bundle as-is and installs nothing, so the SDK is inlined.
import http from "node:http";
import { createServiceHost } from "@openchamber/sdk";
import { readActivityFile } from "./activity-file.js";
import { startMarkLoop } from "./marks.js";
import { createHandler } from "./server.js";

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
if (!port || !token) {
  console.error("OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required");
  process.exit(1);
}

http.createServer(createHandler({ token })).listen(port, "127.0.0.1");

// Marks are an extra: if the host refuses them (older host, not approved), the
// status section above keeps working.
try {
  const host = createServiceHost({ env: process.env });
  startMarkLoop({ host, read: () => readActivityFile(), log: (message) => console.error(message) });
} catch (err) {
  console.error(`marks unavailable: ${err instanceof Error ? err.message : String(err)}`);
}
