import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { autoSync } from "./auto-sync.js";
import { managementCache } from "./management-cache.js";
import { profilePath } from "./oneclaw-journal.js";
import { syncUsage, usageBounds } from "./usage-sync.js";

const dashboard = new URL("./dashboard/", import.meta.url);
const icon = new URL("./page/oneclaw.png", import.meta.url);
const operations = new Set(["models", "save-model", "default-model", "usage", "sessions", "session"]);
const limit = 6;
const packagedResources = process.platform === "darwin"
  ? ["/Applications/OneClaw.app/Contents/Resources", join(homedir(), "Applications/OneClaw.app/Contents/Resources")]
  : process.platform === "win32" && process.env.LOCALAPPDATA
    ? [join(process.env.LOCALAPPDATA, "Programs", "OneClaw", "resources")]
    : [];

async function command(options) {
  if (options.oneclawSource) {
    const source = options.oneclawSource;
    return [options.nodeExecutable || "node", join(source, "packages/host/src/management.ts"), source];
  }
  const locations = options.oneclawResources ? [options.oneclawResources] : packagedResources;
  for (const resources of locations) {
    const entry = join(resources, "oneclaw-runtime", "oneclaw-management.mjs");
    try {
      await access(entry);
      return [options.nodeExecutable || join(resources, "bin", process.platform === "win32" ? "node.exe" : "node"), entry, resources];
    } catch { /* Try the next installed app. */ }
  }
  throw Error("OneClaw management was not found. Install a build with oneclaw-management or set oneclawSource in the plugin options.");
}

function oneclaw([node, entry, cwd], options, request) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^NODE_OPTIONS$|^ELECTRON_RUN_AS_NODE$/i.test(key)) delete env[key];
  }
  if (options.profile) env.ONECLAW_HOME = options.profile;
  // The chosen runtime interprets ONECLAW_HOME / ONECLAW_ENV; installed builds default to production.
  return new Promise((resolve, reject) => {
    const child = execFile(node, [entry], {
      cwd, env, windowsHide: true, timeout: 40_000, maxBuffer: 5 * 1024 * 1024,
    }, (error, stdout) => {
      if (error) {
        reject(Error(error.code === "ENOENT" ? "Node was not found. Set nodeExecutable to Node 22.19 or newer." : "The OneClaw management process did not finish."));
        return;
      }
      try {
        const response = JSON.parse(stdout);
        if (response.ok !== true) reject(Error(typeof response.error === "string" ? response.error : "OneClaw could not complete the request"));
        else resolve(response.result);
      } catch {
        reject(Error("Invalid response from the OneClaw management process"));
      }
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(request));
  });
}

export default async function oneclawPage(input, options = {}) {
  const port = Number(options.port ?? 3479);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid OneClaw page port");
  for (const key of ["oneclawResources", "oneclawSource", "nodeExecutable", "profile"]) {
    if (options[key] && (typeof options[key] !== "string" || !isAbsolute(options[key]))) throw Error(`${key} must be an absolute path`);
  }
  const profile = profilePath(options.profile);
  const host = `127.0.0.1:${port}`;
  const token = randomBytes(32).toString("hex");
  const capability = Buffer.from(token);
  const gateway = new URL(`http://${process.env.MAGPIE_ADDR || "127.0.0.1:3425"}`);
  const headers = {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };
  const policy = `default-src 'none'; script-src 'self' http://${host}; style-src 'self' http://${host}; img-src 'self' http://${host}; connect-src 'self' http://${host}; frame-ancestors 'self' wails://localhost http://wails.localhost; form-action 'none'; base-uri 'none'`;
  const index = (await Bun.file(new URL("index.html", dashboard)).text()).replace("__ONECLAW_CAPABILITY__", token);
  let active = 0;
  let syncing = false;
  const manage = async operation => oneclaw(await command(options), options, operation);
  const cache = managementCache(input.directory, profile, manage);

  async function sync(bounds, cancellation) {
    if (syncing) return;
    syncing = true;
    try {
      const { accounts } = await manage({ operation: "models" });
      if (!Array.isArray(accounts)) throw Error("Invalid OneClaw model accounts");
      const timeout = AbortSignal.timeout(40_000);
      const signal = cancellation ? AbortSignal.any([cancellation, timeout]) : timeout;
      signal.throwIfAborted();
      return await syncUsage({ gateway, profile, accounts, bounds, signal });
    } finally {
      syncing = false;
    }
  }

  Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 55,
    maxRequestBodySize: 64 * 1024,
    async fetch(request) {
      const url = new URL(request.url);
      const origin = request.headers.get("origin");
      if (request.headers.get("host") !== host || (origin && origin !== "null" && origin !== url.origin))
        return new Response("Forbidden", { status: 403, headers });

      if (url.pathname === "/api/manage") {
        const cors = origin === "null" ? { "Access-Control-Allow-Origin": "null" } : {};
        const apiHeaders = { ...headers, ...cors, Vary: "Origin" };
        if (request.method === "OPTIONS" && origin === "null") {
          return new Response(null, { status: 204, headers: {
            ...apiHeaders, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type, X-OneClaw-Capability",
          } });
        }
        const presented = Buffer.from(request.headers.get("x-oneclaw-capability") || "");
        if (request.method !== "POST" || presented.length !== capability.length || !timingSafeEqual(presented, capability))
          return Response.json({ error: "Forbidden" }, { status: 403, headers: apiHeaders });
        if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || ""))
          return Response.json({ error: "Expected JSON" }, { status: 415, headers: apiHeaders });
        if (active >= limit) return Response.json({ error: "OneClaw is busy. Try again." }, { status: 429, headers: apiHeaders });
        active++;
        try {
          const input = await request.json();
          if (input?.operation === "usage-preview")
            return Response.json(await cache.preview(), { headers: apiHeaders });
          if (input?.operation === "sync-state" || input?.operation === "set-auto-sync") {
            if (input.operation === "set-auto-sync") automatic.setEnabled(input.enabled);
            return Response.json(automatic.state(), { headers: apiHeaders });
          }
          if (input?.operation === "sync-usage") {
            const bounds = usageBounds(input.window, input.date);
            const result = await sync(bounds);
            if (!result) return Response.json({ error: "OneClaw usage is already syncing" }, { status: 409, headers: apiHeaders });
            return Response.json(result, { headers: apiHeaders });
          }
          if (input?.operation === "gateway-models") {
            const upstream = await fetch(new URL("/v1/models", gateway), {
              headers: { Authorization: "Bearer magpie-oneclaw" }, signal: AbortSignal.timeout(5000), redirect: "error",
            });
            if (!upstream.ok) throw Error("Magpie gateway could not list models");
            const result = await upstream.json();
            if (!Array.isArray(result.data)) throw Error("Invalid Magpie model catalog");
            return Response.json({ baseUrl: new URL("/v1", gateway).href,
              models: result.data.filter(model => typeof model.id === "string").map(model => ({
                id: model.id, name: typeof model.display_name === "string" ? model.display_name : model.id,
              })) }, { headers: apiHeaders });
          }
          if (!operations.has(input?.operation)) return Response.json({ error: "Unknown operation" }, { status: 400, headers: apiHeaders });
          const read = input.operation === "usage" || input.operation === "sessions" || input.operation === "session";
          return Response.json(await (read ? cache.read(input) : manage(input)), { headers: apiHeaders });
        } catch (error) {
          return Response.json({ error: error.message || "OneClaw is unavailable" }, { status: 422, headers: apiHeaders });
        } finally {
          active--;
        }
      }

      if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers });
      const contentHeaders = { ...headers, "Content-Security-Policy": policy };
      if (url.pathname === "/") return new Response(index, { headers: { ...contentHeaders, "Content-Type": "text/html; charset=utf-8" } });
      if (url.pathname === "/oneclaw.png") return new Response(Bun.file(icon), { headers: contentHeaders });
      if (url.pathname === "/app.js" || url.pathname === "/style.css")
        return new Response(Bun.file(new URL(url.pathname.slice(1), dashboard)), { headers: contentHeaders });
      return new Response("Not found", { status: 404, headers });
    },
  });

  const automatic = autoSync(input.directory, profile, signal => sync(usageBounds("7d"), signal));
  return {};
}
