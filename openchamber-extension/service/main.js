// Service entry. OpenChamber starts it with a port and a bearer token in the
// environment; it serves the status view the host polls. It only reads the
// activity feed written by the opencode-auto-mode plugin, never writes it.
import http from "node:http";
import { readActivityFile, activityFilePath } from "./activity-file.js";
import { buildStatusView } from "./view.js";

export function createHandler({ token, file = activityFilePath(), now = Date.now } = {}) {
  const json = (res, status, body) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };

  return (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) return json(res, 401, { error: "unauthorized" });

    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/health") return json(res, 200, { ok: true });

    if (url.pathname === "/status" && req.method === "GET") {
      const directory = url.searchParams.get("directory") || undefined;
      return json(res, 200, buildStatusView(readActivityFile(file), { directory, now: now() }));
    }

    // The view has no controls, so a control POST is accepted and ignored.
    if (url.pathname === "/status" && req.method === "POST") return json(res, 200, {});

    return json(res, 404, { error: "not found" });
  };
}

// Only start listening when run as the service, not when imported by tests.
if (import.meta.main) {
  const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
  const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
  if (!port || !token) {
    console.error("OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required");
    process.exit(1);
  }
  http.createServer(createHandler({ token })).listen(port, "127.0.0.1");
}
