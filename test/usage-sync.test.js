import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endpointHash } from "../oneclaw-journal.js";
import { syncUsage, usageBounds } from "../usage-sync.js";

const api = "openai-completions";
const baseUrl = "https://fixture.example/v1";
const prompt = "Fixture prompt that must stay in OneClaw.";
const count = { inputTokens: 60, outputTokens: 12, cachedTokens: 25, cacheWriteTokens: 5 };

test("only proven direct usage reaches the ledger and repeated syncs retain one copy", async () => {
  const profile = await mkdtemp(join(tmpdir(), "oneclaw-sync-"));
  const saved = new Map();
  const finishedAt = Date.now() - 5_000;
  const gateway = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url);
    expect(url.pathname).toBe("/v1/magpie/usage/requests");
    if (request.method === "GET") {
      expect(url.searchParams.get("agent")).toBe("oneclaw");
      return Response.json({ total: 1, rows: [{
        t: new Date(finishedAt).toISOString(), session: "kept", agent: "oneclaw",
        model: "fixture", in: 30, out: 12, cache_read: 25, cache_write: 5, status: 200,
      }] });
    }
    const rows = await request.json();
    let accepted = 0;
    for (const row of rows) {
      expect(JSON.stringify(row)).not.toContain(prompt);
      expect(row.agent).toBe("oneclaw");
      expect(row.rid).toMatch(/^oneclaw-direct:[a-f0-9]{64}$/);
      if (saved.has(row.rid)) continue;
      accepted++;
      saved.set(row.rid, row);
    }
    return Response.json({ accepted, skipped: rows.length - accepted });
  } });
  try {
    const desktop = join(profile, "state", "desktop");
    const session = join(profile, "sessions", "kept");
    await mkdir(desktop, { recursive: true });
    await mkdir(session, { recursive: true });
    await writeFile(join(desktop, "sessions.json"), JSON.stringify({
      version: 1, sessions: [{ id: "kept" }, { id: "hidden", sideChat: {} }],
    }));
    const request = { startedAt: finishedAt - 1000, finishedAt, model: "fixture", api, status: "completed", usage: count };
    const directEndpoint = endpointHash(api, baseUrl);
    const directContext = { encoded: { endpointHash: directEndpoint } };
    const body = JSON.stringify({ version: 1, requestId: 2, context: directContext }) + "\n";
    const hash = value => createHash("sha256").update(value).digest("hex");
    const journal = [
      { version: 1, message: { role: "user", content: prompt } },
      { version: 1, kind: "request", request: { ...request, id: 1, gateway: "magpie", context: directContext } },
      { version: 7, kind: "request", request: { ...request, id: 2 },
        details: { offset: 0, bytes: Buffer.byteLength(body), digest: hash(body), encoded: hash(JSON.stringify(directContext.encoded)) } },
      { version: 1, kind: "request", request: { ...request, id: 3,
        context: { encoded: { endpointHash: endpointHash(api, new URL("/v1", gateway.url).href) } } } },
      // Legacy call with no origin matched by the existing gateway ledger.
      { version: 1, kind: "request", request: { ...request, id: 4 } },
      { version: 1, kind: "request", request: { ...request, id: 5, model: "unresolved" } },
      { version: 1, kind: "request", request: { ...request, id: 6, status: "failed", usage: undefined,
        failure: { status: 429 }, context: directContext } },
    ].map(row => JSON.stringify(row)).join("\n") + "\n";
    await writeFile(join(session, "session.jsonl"), journal);
    // A stale legacy copy must not shadow or duplicate the unified journal.
    await writeFile(join(desktop, "kept.jsonl"), journal);
    await writeFile(join(session, "request-details"), body);
    const options = { profile, gateway: gateway.url, accounts: [{ vendorId: "custom", label: "Direct", baseUrl }],
      bounds: usageBounds("today", undefined), signal: AbortSignal.timeout(5000) };
    expect(await syncUsage(options)).toEqual({ accepted: 2, skipped: 0, covered: 3, unknown: 1 });
    expect(await syncUsage(options)).toEqual({ accepted: 0, skipped: 2, covered: 3, unknown: 1 });
    const rows = [...saved.values()];
    expect(rows[0]).toMatchObject({ provider: "oneclaw-direct", status: 200, in: 30, out: 12, cache_read: 25, cache_write: 5 });
    expect(rows[1]).toMatchObject({ status: 429, model: "fixture" });
    expect(rows[0]).not.toHaveProperty("session");
  } finally {
    gateway.stop(true);
    await rm(profile, { recursive: true, force: true });
  }
});

test("a failed Magpie history read can be retried without writing a partial guess", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    expect(request.method).toBe("GET");
    return new Response("", { status: 503 });
  } });
  try {
    await expect(syncUsage({ gateway: server.url, accounts: [], bounds: usageBounds("all"), signal: AbortSignal.timeout(5000) }))
      .rejects.toThrow("HTTP 503");
  } finally { server.stop(true); }
});
