import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { handleBridgeRequest } from "./bridge.ts";
import { CallBudget } from "./budget.ts";
import { MediaGate } from "./media-gate.ts";
import { NakaPage } from "./naka-page.ts";
import { NakaSession } from "./naka-session.ts";

/*
 * naka-bridge: lets the Annamour server search Naka and get a title's video
 * link. Reachable only on the Docker network, behind a shared secret.
 */

/** Xvfb listens on /tmp/.X11-unix/X<n> for DISPLAY=:<n>; no DISPLAY (development): nothing to check. */
function screenSocketExists(display: string | undefined): boolean {
  const number = /^:(\d+)$/.exec(display ?? "")?.[1];
  return number === undefined || existsSync(`/tmp/.X11-unix/X${number}`);
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required: set it in Coolify.`);
  return value;
}

function optional(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

const email = optional("NAKA_EMAIL");
const password = optional("NAKA_PASSWORD");
const credentials = email && password ? { email, password } : undefined;
const page = new NakaPage();
const naka = new NakaSession({
  http: page,
  // Without the account's email and password, a pasted token and its profile are the only way in.
  token: credentials ? optional("NAKA_TOKEN") : required("NAKA_TOKEN"),
  profileId: credentials ? optional("NAKA_PROFILE") : required("NAKA_PROFILE"),
  credentials,
  now: Date.now,
});
void naka.connect();
const deps = {
  secret: required("BRIDGE_SECRET"),
  naka,
  // Far below Naka's own limit (30 a minute): a search and a play are two calls.
  budget: new CallBudget({ max: 20, windowMs: 60_000 }),
  media: new MediaGate(),
  now: Date.now,
  screenReady: () => screenSocketExists(process.env.DISPLAY),
};

const server = createServer(async (req, res) => {
  const header = req.headers["x-bridge-secret"];
  const answer = await handleBridgeRequest(
    { method: req.method ?? "GET", target: req.url ?? "/", secret: Array.isArray(header) ? header[0] : header },
    deps,
  );
  res.writeHead(answer.status, { "content-type": answer.contentType ?? "application/json; charset=utf-8" });
  res.end(answer.body);
});

const port = Number(process.env.PORT ?? 3000);
server.listen(port, "0.0.0.0", () => console.info(`naka-bridge on :${port}`));

function shutdown(): void {
  server.close();
  void page.close().finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
