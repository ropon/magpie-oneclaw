import { createHash, randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const intervalMs = 10 * 60_000;
// Magpie starts temporary plugin hosts for some CLI commands as well.
const startupDelayMs = 30_000;

export function autoSync(directory, profile, sync) {
  const key = createHash("sha256").update(profile).digest("hex").slice(0, 24);
  const file = join(directory, `oneclaw-auto-sync-${key}.json`);
  let enabled = false;
  let result, error, controller, timer;
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    enabled = saved.enabled === true;
    result = saved.result;
  } catch (failure) {
    if (failure.code !== "ENOENT") error = "Auto-sync settings could not be read.";
  }

  function save(next) {
    const temporary = file + "." + randomUUID();
    try {
      writeFileSync(temporary, JSON.stringify({ enabled: next, result }), { mode: 0o600, flag: "wx" });
      renameSync(temporary, file);
    } catch {
      rmSync(temporary, { force: true });
      throw Error("Auto-sync settings could not be saved.");
    }
  }

  function schedule(delay = intervalMs) {
    clearTimeout(timer);
    if (enabled) timer = setTimeout(run, delay).unref();
  }

  async function run() {
    if (!enabled || controller) return;
    const current = new AbortController();
    controller = current;
    try {
      const counts = await sync(current.signal);
      if (counts && !current.signal.aborted) {
        result = { time: Date.now(), ...counts };
        error = undefined;
        save(enabled);
      }
    } catch (failure) {
      if (!current.signal.aborted) error = failure.message || "OneClaw usage could not be synced.";
    } finally {
      controller = undefined;
      schedule(current.signal.aborted ? 0 : intervalMs);
    }
  }

  schedule(startupDelayMs);
  return {
    state: () => ({ enabled, running: Boolean(controller && !controller.signal.aborted), result, error }),
    setEnabled(next) {
      if (typeof next !== "boolean") throw Error("Auto-sync needs a boolean value.");
      save(next);
      if (enabled === next) return;
      enabled = next;
      error = undefined;
      if (!next) controller?.abort();
      schedule(0);
    },
  };
}
