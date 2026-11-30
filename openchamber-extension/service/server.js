// HTTP handler for the status view the host polls. It only reads the activity
// feed written by the opencode-auto-mode plugin, never writes it. Started by
// entry.js (bundled to main.js); kept separate so tests can import it.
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

