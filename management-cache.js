import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const maxAge = 24 * 60 * 60_000;

export function managementCache(directory, profile, manage) {
  const key = createHash("sha256").update(profile).digest("hex").slice(0, 24);
  const file = join(directory, `oneclaw-usage-preview-${key}.json`);
  const entries = new Map();
  const pending = new Map();
  let daily;
  const saved = readFile(file, "utf8").then(raw => {
    const preview = JSON.parse(raw);
    if (Number.isFinite(preview.readAt) && Date.now() - preview.readAt < maxAge && preview.totals)
      daily ??= preview;
  }).catch(() => {});

  async function remember(result, readAt) {
    const { totals, metrics, models, days, totalRows, unavailable, untrackedSessions } = result;
    daily = {
      readAt, totals, metrics, models: models.slice(0, 15), days: days.slice(-31),
      totalRows, unavailable, untrackedSessions,
    };
    const temporary = file + "." + randomUUID();
    try {
      await writeFile(temporary, JSON.stringify(daily), { mode: 0o600, flag: "wx" });
      await rename(temporary, file);
    } catch {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  async function read(request) {
    const { operation, window, date, offset, query, id, before, refresh } = request;
    const today = window === "today" ? new Date().setHours(0, 0, 0, 0) : undefined;
    const existingKey = JSON.stringify([operation, window, date, today, offset ?? 0, query, id, before]);
    const age = operation === "usage" ? 30_000 : 5_000;
    const entry = entries.get(existingKey);
    if (!refresh && entry && Date.now() - entry.readAt < age) return entry;
    if (pending.has(existingKey)) return pending.get(existingKey);

    const result = (async () => {
      const data = await manage(request);
      const readAt = Date.now();
      if (operation === "usage") {
        // The global ledger never shows prompt context. Keep it in session details.
        data.rows = data.rows.map(({ prompt, ...row }) => row);
      }
      const result = { ...data, readAt };
      entries.delete(existingKey);
      entries.set(existingKey, result);
      if (entries.size > 16) entries.delete(entries.keys().next().value);
      if (operation === "usage" && window === "7d" && !offset) await remember(result, readAt);
      return result;
    })().finally(() => pending.delete(existingKey));
    pending.set(existingKey, result);
    return result;
  }

  const warming = setTimeout(async () => {
    await saved;
    if (daily && Date.now() - daily.readAt > 30_000 && !pending.size)
      read({ operation: "usage", window: "7d", offset: 0 }).catch(() => {});
  }, 20_000);
  warming.unref();
  return {
    read,
    async preview() {
      await saved;
      return daily && Date.now() - daily.readAt < maxAge ? daily : null;
    },
  };
}
