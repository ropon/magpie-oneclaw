import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, normalize } from "node:path";

const sessionId = /^[a-z0-9-]{1,80}$/;
const digest = /^[a-f0-9]{64}$/;
const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const legacy = [
  ["state", "desktop"],
  ["state", "background"],
  ["state", "terminal", "sessions"],
  ["state", "terminal", "scheduled"],
];
const maxRequestLine = 1024 * 1024;

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function endpointHash(api, baseUrl) {
  return sha256(JSON.stringify([api, new URL(baseUrl).href.replace(/\/$/, "")]));
}

async function checkPath(root, parts, file = true) {
  let path = root;
  for (const [index, part] of parts.entries()) {
    path = join(path, part);
    const info = await lstat(path).catch(error => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!info) return undefined;
    if (file && index === parts.length - 1 ? !info.isFile() : !info.isDirectory())
      throw Error("Unexpected path in OneClaw profile");
    if (index === parts.length - 1) return { path, info };
  }
}

async function catalog(root, parts) {
  const sql = await checkPath(root, [...parts, "sessions.sqlite"]);
  let deleted = [];
  if (sql?.info.size) {
    for (const suffix of ["-wal", "-shm"])
      await checkPath(root, [...parts, "sessions.sqlite" + suffix]);
    const db = new Database(sql.path, { readonly: true, strict: true });
    try {
      db.exec("PRAGMA busy_timeout=2500; BEGIN");
      const version = db.query("PRAGMA user_version").get()?.user_version;
      if (version !== 1 && version !== 2) throw Error("Unsupported OneClaw session catalog");
      deleted = db.query("SELECT name FROM metadata WHERE name GLOB 'deleted-session:*'").all()
        .map(row => row.name.slice("deleted-session:".length));
      if (db.query("SELECT 1 FROM metadata WHERE name='initialized'").get()) {
        const sessions = db.query("SELECT id,payload FROM sessions").all().map(row => {
          const value = JSON.parse(row.payload);
          if (value?.id !== row.id) throw Error("Invalid OneClaw session catalog entry");
          return value;
        });
        return { sessions, deleted };
      }
    } finally {
      db.close();
    }
  }
  const json = await checkPath(root, [...parts, "sessions.json"]);
  if (!json) return { sessions: [], deleted };
  if (json.info.size > 64 * 1024 * 1024) throw Error("OneClaw session catalog exceeds its size limit");
  const file = await open(json.path, readFlags);
  try {
    const value = JSON.parse(await file.readFile("utf8"));
    if (value?.version !== 1 || !Array.isArray(value.sessions)) throw Error("Invalid OneClaw session catalog");
    return { sessions: value.sessions, deleted };
  } finally {
    await file.close();
  }
}

async function* sessionTree(root, parts, actor, unified, depth = 0) {
  const filename = unified ? "session.jsonl" : actor + ".jsonl";
  const current = await checkPath(root, [...parts, filename]);
  if (!current) return;
  const details = unified ? join(dirname(current.path), "request-details") : current.path + ".request-details";
  yield { ...current, actor, details };
  if (depth >= 16) return;
  for (const kind of ["children", "members"]) {
    const childRoot = [...parts, unified ? kind : filename + "." + kind];
    const directory = await checkPath(root, childRoot, false);
    if (!directory) continue;
    for (const entry of await readdir(directory.path, { withFileTypes: true })) {
      const id = unified ? entry.name : entry.name.endsWith(".jsonl") ? entry.name.slice(0, -6) : "";
      if (!sessionId.test(id) || (unified ? !entry.isDirectory() : !entry.isFile())) continue;
      yield* sessionTree(root, unified ? [...childRoot, id] : childRoot, id, unified, depth + 1);
    }
  }
}

async function* journals(root, id) {
  const unified = ["sessions", id];
  if (await checkPath(root, [...unified, "session.jsonl"])) {
    yield* sessionTree(root, unified, id, true);
    return;
  }
  const present = [];
  for (const directory of legacy) {
    if (await checkPath(root, [...directory, id + ".jsonl"])) present.push(directory);
  }
  if (present.length > 1) throw Error("Multiple legacy journals found for the same OneClaw session");
  if (present.length === 1) yield* sessionTree(root, present[0], id, false);
}

// Process complete lines from a stable byte boundary. A large message or
// attachment is skipped without keeping its body in the usage importer.
async function* requestLines(journal, signal) {
  const file = await open(journal.path, readFlags);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size === 0) return;
    const stream = file.createReadStream({ end: stat.size - 1, encoding: "utf8", autoClose: false });
    let tail = "";
    let oversized = false;
    for await (const chunk of stream) {
      signal.throwIfAborted();
      const lines = chunk.split("\n");
      for (const piece of lines.slice(0, -1)) {
        if (!oversized && tail.length + piece.length <= maxRequestLine) {
          const line = tail + piece;
          if (/"kind"\s*:\s*"request"/.test(line)) yield JSON.parse(line);
        }
        tail = "";
        oversized = false;
      }
      if (!oversized) {
        tail += lines.at(-1);
        if (tail.length > maxRequestLine) {
          tail = "";
          oversized = true;
        }
      }
    }
  } finally {
    await file.close();
  }
}

async function requestEndpoint(journal, row) {
  const value = row.request.context?.encoded?.endpointHash;
  if (row.version === 1) return digest.test(value ?? "") ? value : undefined;
  const detail = row.details;
  if (!detail || !digest.test(detail.encoded ?? "") || !digest.test(detail.digest ?? "") ||
      !Number.isSafeInteger(detail.offset) || detail.offset < 0 ||
      !Number.isSafeInteger(detail.bytes) || detail.bytes < 1 || detail.bytes > maxRequestLine ||
      !Number.isSafeInteger(detail.offset + detail.bytes)) return undefined;
  const file = await open(journal.details, readFlags).catch(error => {
    if (error.code === "ENOENT" || error.code === "ELOOP") return undefined;
    throw error;
  });
  if (!file) return undefined;
  try {
    const info = await file.stat();
    if (!info.isFile() || detail.offset + detail.bytes > info.size) return undefined;
    const bytes = Buffer.alloc(detail.bytes);
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, detail.offset + offset);
      if (!bytesRead) return undefined;
      offset += bytesRead;
    }
    if (sha256(bytes) !== detail.digest) return undefined;
    const result = JSON.parse(bytes.toString("utf8"));
    const endpoint = result?.context?.encoded?.endpointHash;
    return result?.version === 1 && result.requestId === row.request.id && digest.test(endpoint ?? "")
      ? endpoint
      : undefined;
  } finally {
    await file.close();
  }
}

export function profilePath(profile) {
  const home = homedir();
  const configured = profile || process.env.ONECLAW_HOME;
  const rootPath = configured === "~" ? home : /^~[/\\]/.test(configured || "") ? join(home, configured.slice(2))
    : configured || join(home, process.env.ONECLAW_ENV === "development" ? ".oneclaw-dev" : ".oneclaw");
  if (!isAbsolute(rootPath)) throw Error("OneClaw profile must be an absolute local path");
  return normalize(rootPath);
}

export async function* localRequests(profile, bounds, signal) {
  const root = await realpath(profilePath(profile));
  const catalogs = await Promise.all(legacy.map(parts => catalog(root, parts)));
  const deleted = new Set(catalogs.flatMap(item => item.deleted));
  const sessions = new Set(catalogs.flatMap(item => item.sessions)
    .filter(row => sessionId.test(row?.id ?? "") && !row.sideChat && !deleted.has(row.id))
    .map(row => row.id));
  for (const id of sessions) {
    signal.throwIfAborted();
    for await (const journal of journals(root, id)) {
      if (journal.info.mtimeMs < bounds.from) continue;
      for await (const row of requestLines(journal, signal)) {
        const request = row.request;
        if (row.kind !== "request" || ![1, 7].includes(row.version) ||
            !request || !["completed", "failed"].includes(request.status) ||
            !Number.isSafeInteger(request.id) || request.id < 1 ||
            !Number.isSafeInteger(request.startedAt) || request.startedAt < bounds.from ||
            request.startedAt > bounds.through || !Number.isSafeInteger(request.finishedAt) ||
            request.finishedAt < request.startedAt) continue;
        yield {
          session: id,
          actor: journal.actor,
          request,
          endpoint: request.gateway === "magpie" ? undefined : await requestEndpoint(journal, row),
        };
      }
    }
  }
}
