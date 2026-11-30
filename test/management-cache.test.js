import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { managementCache } from "../management-cache.js";

test("usage reads share a scan, and only the aggregate survives a host restart", async () => {
  const path = await mkdtemp(join(tmpdir(), "oneclaw-preview-"));
  const input = { operation: "usage", window: "7d", offset: 0 };
  let reads = 0;
  const sample = async () => {
    reads++;
    await Bun.sleep(10);
    return {
      totals: { requests: reads }, models: [], days: [], totalRows: 1,
      rows: [{ title: "Private title", prompt: { sources: ["Private context"] } }],
    };
  };
  try {
    const cache = managementCache(path, "profile", sample);
    expect(await cache.preview()).toBeNull();
    const [first, second] = await Promise.all([cache.read(input), cache.read(input)]);
    expect(first).toBe(second);
    expect(reads).toBe(1);
    expect(first.rows).toEqual([{ title: "Private title" }]);
    expect(await cache.read(input)).toBe(first);
    const updated = await cache.read({ ...input, refresh: true });
    expect(updated.totals.requests).toBe(2);
    const restarted = managementCache(path, "profile", sample);
    expect(await restarted.preview()).toMatchObject({ readAt: updated.readAt, totals: { requests: 2 } });
    expect(JSON.stringify(await restarted.preview())).not.toContain("Private");
    expect(await managementCache(path, "another-profile", sample).preview()).toBeNull();
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});
