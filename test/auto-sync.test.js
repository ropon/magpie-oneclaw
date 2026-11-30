import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autoSync } from "../auto-sync.js";

test("auto-sync is opt-in, scoped to a profile, and remembers the last result", async () => {
  const folder = await mkdtemp(join(tmpdir(), "oneclaw-auto-sync-"));
  const profile = join(folder, "oneclaw");
  const counts = { accepted: 2, skipped: 1, covered: 0, unknown: 0 };
  const sync = autoSync(folder, profile, async () => counts);
  try {
    expect(sync.state().enabled).toBe(false);
    expect(sync.state().result).toBeUndefined();
    sync.setEnabled(true);
    for (let i = 0; i < 100 && !sync.state().result; i++) await Bun.sleep(5);
    expect(sync.state().result).toMatchObject({ time: expect.any(Number), ...counts });
    expect(autoSync(folder, join(folder, "other"), () => {}).state().enabled).toBe(false);
    sync.setEnabled(false);
    expect(autoSync(folder, profile, () => {}).state()).toMatchObject({ enabled: false, result: counts });
  } finally {
    sync.setEnabled(false);
    await rm(folder, { recursive: true, force: true });
  }
});

test("turning auto-sync off cancels an in-progress scan", async () => {
  const folder = await mkdtemp(join(tmpdir(), "oneclaw-auto-sync-"));
  const started = Promise.withResolvers();
  const sync = autoSync(folder, folder, signal => new Promise(resolve => {
    signal.addEventListener("abort", resolve, { once: true });
    started.resolve(signal);
  }));
  try {
    sync.setEnabled(true);
    const signal = await started.promise;
    expect(sync.state().running).toBe(true);
    sync.setEnabled(false);
    expect(signal.aborted).toBe(true);
    expect(sync.state().running).toBe(false);
  } finally {
    sync.setEnabled(false);
    await rm(folder, { recursive: true, force: true });
  }
});
