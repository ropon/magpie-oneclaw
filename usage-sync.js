import { createHash } from "node:crypto";
import { endpointHash, localRequests } from "./oneclaw-journal.js";

const usagePath = "/v1/magpie/usage/requests";
const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
const protocols = ["openai-completions", "openai-responses", "openai-codex-responses", "anthropic-messages", "google-generative-ai"];
const pageSize = 500;
const matchTolerance = 2_000;
const dayMs = 86_400_000;

function localGateway(gateway) {
  if (!loopback.has(gateway.hostname) || gateway.username || gateway.password || gateway.pathname !== "/" ||
      gateway.search || gateway.hash) throw Error("Usage can only be synced to the local Magpie gateway");
}

export function usageBounds(window, date, now = Date.now()) {
  if (window === "day" && typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const start = new Date(date + "T00:00:00");
    const from = start.getTime();
    if (!Number.isNaN(from) && start.getFullYear() === Number(date.slice(0, 4)) &&
        start.getMonth() + 1 === Number(date.slice(5, 7)) && start.getDate() === Number(date.slice(8)) && from <= now) {
      start.setDate(start.getDate() + 1);
      return { from, through: Math.min(now, start.getTime() - 1) };
    }
  }
  if (date === undefined) {
    if (window === "all") return { from: 0, through: now };
    if (window === "today") return { from: new Date(now).setHours(0, 0, 0, 0), through: now };
    if (window === "7d" || window === "30d") return { from: now - Number(window.slice(0, -1)) * dayMs, through: now };
  }
  throw Error("Invalid OneClaw usage time range");
}

function cleanName(value) {
  return typeof value === "string" && value.trim() && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value)
    ? value.trim() : undefined;
}

function configuredEndpoints(accounts, gateway) {
  const direct = new Map();
  const owned = new Set();
  // The Agent integration uses /v1. Configured accounts can also name
  // the gateway through another loopback spelling or API prefix.
  for (const host of loopback) {
    for (const scheme of ["http", "https"]) {
      const base = new URL(gateway.href);
      base.hostname = host;
      base.protocol = scheme + ":";
      for (const prefix of ["/", "/v1", "/anthropic", "/anthropic/v1"]) {
        base.pathname = prefix;
        for (const api of protocols) owned.add(endpointHash(api, base.href));
      }
    }
  }
  for (const account of accounts) {
    let base;
    try { base = new URL(account.baseUrl); } catch { continue; }
    if (!["http:", "https:"].includes(base.protocol)) continue;
    const throughMagpie = (loopback.has(base.hostname) && base.port === gateway.port) ||
      account.vendorId === "magpie" || account.vendorId === "oneclaw-magpie" ||
      /^magpie(?:$|[\s-])/i.test(account.label?.trim() ?? "");
    for (const api of protocols) {
      const signature = endpointHash(api, base.href);
      if (throughMagpie) {
        owned.add(signature);
      } else {
        const vendor = account.vendorId;
        const provider = typeof vendor === "string" && /^[a-z0-9][a-z0-9._-]{0,79}$/.test(vendor) && vendor !== "custom"
          ? vendor : "oneclaw-direct";
        const existing = direct.get(signature);
        direct.set(signature, existing && existing !== provider ? "oneclaw-direct" : provider);
      }
    }
  }
  return { direct, owned };
}

function tokens(usage) {
  const valid = value => Number.isSafeInteger(value) && value >= 0 && value <= 100_000_000;
  if (!usage) return undefined;
  const cacheRead = usage.cachedTokens ?? 0, cacheWrite = usage.cacheWriteTokens ?? 0;
  if (![usage.inputTokens, usage.outputTokens, cacheRead, cacheWrite].every(valid) ||
      cacheRead + cacheWrite > usage.inputTokens) return undefined;
  const split = usage.cacheWrites?.["3600"];
  return { in: usage.inputTokens - cacheRead - cacheWrite, out: usage.outputTokens,
    cache_read: cacheRead, cache_write: cacheWrite, ...(valid(split) && split <= cacheWrite ? { cache_write_1h: split } : {}) };
}

function sameRecordedCall(candidate, record, time) {
  const req = candidate.request;
  if (!Number.isFinite(time) || time < req.startedAt - matchTolerance || time > req.finishedAt + matchTolerance) return false;
  if (record.session !== candidate.session && record.session !== candidate.actor) return false;
  const names = [record.req, record.model, record.served].filter(name => typeof name === "string" && name);
  if (![req.model, req.reportedModel].some(name => name && names.includes(name))) return false;
  const count = tokens(req.usage);
  if (!count) return req.status === "failed" && record.status >= 400;
  return count.in === (record.in ?? 0) && count.out === (record.out ?? 0) &&
    count.cache_read === (record.cache_read ?? 0) && count.cache_write === (record.cache_write ?? 0);
}

async function magpieJSON(gateway, query, signal, body) {
  const target = new URL(usagePath, gateway);
  target.search = query;
  const response = await fetch(target, {
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    redirect: "error",
  });
  if (!response.ok) throw Error(`Magpie usage API returned HTTP ${response.status}`);
  return response.json();
}

async function existingCalls(gateway, from, signal) {
  const bySession = new Map();
  for (let offset = 0;;) {
    const query = new URLSearchParams({ period: "all", agent: "oneclaw", offset: String(offset), limit: String(pageSize) });
    const data = await magpieJSON(gateway, query, signal);
    if (!Array.isArray(data.rows) || !Number.isSafeInteger(data.total) || data.total < 0)
      throw Error("Magpie returned an invalid usage page");
    for (const row of data.rows) {
      if (!row.session || row.source === "reported") continue;
      const time = Date.parse(row.t);
      if (!Number.isFinite(time) || time < from - matchTolerance) continue;
      const rows = bySession.get(row.session) ?? [];
      rows.push({ row, time });
      bySession.set(row.session, rows);
    }
    offset += data.rows.length;
    if (offset >= data.total) return bySession;
    if (!data.rows.length) throw Error("Magpie usage pagination ended early");
    if (data.rows.every(row => Date.parse(row.t) < from - matchTolerance)) return bySession;
  }
}

function recordOf(candidate, provider) {
  const req = candidate.request;
  const actual = cleanName(req.reportedModel);
  const requested = cleanName(req.model);
  const model = actual || requested;
  const count = tokens(req.usage);
  const failed = req.status === "failed";
  const status = failed ? req.failure?.status : 200;
  if (!model || (!count && !failed) || !Number.isInteger(status) ||
      (failed && (status < 400 || status > 599)) || req.startedAt < Date.UTC(2000, 0, 1)) return undefined;
  const elapsed = req.finishedAt - req.startedAt;
  const ms = elapsed <= dayMs ? elapsed : undefined;
  const first = req.timing?.firstContentMs;
  const cost = req.usage?.reportedCost;
  const usd = cost && !["usage", "clawrouters-header"].includes(cost.source) &&
    !["estimated", "allocated"].includes(cost.basis) && Number.isFinite(cost.usd) && cost.usd >= 0 && cost.usd <= 10_000
    ? cost.usd : undefined;
  const rid = createHash("sha256").update(JSON.stringify([candidate.session, candidate.actor, req.id, req.startedAt])).digest("hex");
  return {
    t: new Date(req.startedAt).toISOString(), agent: "oneclaw", provider, model,
    rid: "oneclaw-direct:" + rid, status, ...count,
    ...(requested ? { req: requested } : {}), ...(actual ? { served: actual } : {}),
    ...(ms !== undefined ? { ms } : {}),
    ...(Number.isSafeInteger(first) && first >= 0 && first <= (ms ?? dayMs) ? { ttft_ms: first } : {}),
    ...(usd !== undefined ? { cost: usd } : {}),
  };
}

export async function syncUsage({ gateway, profile, accounts, bounds, signal }) {
  localGateway(gateway);
  const existing = await existingCalls(gateway, bounds.from, signal);
  const { direct, owned } = configuredEndpoints(accounts, gateway);
  const result = { accepted: 0, skipped: 0, covered: 0, unknown: 0 };
  const seen = new Set();
  let batch = [];
  async function send() {
    if (!batch.length) return;
    const reply = await magpieJSON(gateway, "", signal, batch);
    if (!Number.isSafeInteger(reply.accepted) || !Number.isSafeInteger(reply.skipped) ||
        reply.accepted < 0 || reply.skipped < 0 || reply.accepted + reply.skipped !== batch.length)
      throw Error("Magpie returned an invalid sync result");
    result.accepted += reply.accepted;
    result.skipped += reply.skipped;
    batch = [];
  }
  for await (const candidate of localRequests(profile, bounds, signal)) {
    const provider = direct.get(candidate.endpoint);
    const matches = existing.get(candidate.session) ?? [];
    const actorMatches = candidate.actor === candidate.session ? [] : (existing.get(candidate.actor) ?? []);
    if (candidate.request.gateway === "magpie" || owned.has(candidate.endpoint) ||
        [...matches, ...actorMatches].some(({ row, time }) => {
          // A verified direct call can overlap a different gateway call, even in
          // the same session. Only an already-indexed local row can cover it.
          const local = row.source === "log" || row.source === "session";
          return (!provider || local && time === candidate.request.finishedAt) && sameRecordedCall(candidate, row, time);
        })) {
      result.covered++;
      continue;
    }
    const record = provider && recordOf(candidate, provider);
    if (!record) {
      result.unknown++;
      continue;
    }
    if (seen.has(record.rid)) {
      result.skipped++;
      continue;
    }
    seen.add(record.rid);
    batch.push(record);
    if (batch.length === pageSize) await send();
  }
  await send();
  return result;
}
