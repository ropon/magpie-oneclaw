import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { managementCommand } from "../oneclaw-installation.js";

test("the installed app provides the runtime, and older builds report an upgrade", async () => {
  const resources = await mkdtemp(join(tmpdir(), "oneclaw-resources-"));
  try {
    const options = { oneclawResources: resources };
    const runtime = join(resources, "oneclaw-runtime");
    const bin = join(resources, "bin");
    const entry = join(runtime, "oneclaw-management.mjs");
    const node = join(bin, process.platform === "win32" ? "node.exe" : "node");
    await expect(managementCommand(options)).rejects.toMatchObject({ code: "oneclaw_build_unsupported" });
    await Promise.all([mkdir(runtime), mkdir(bin)]);
    await Promise.all([writeFile(entry, ""), writeFile(node, "", { mode: 0o700 })]);
    expect(await managementCommand(options)).toEqual([node, entry, resources]);
    await expect(managementCommand({ oneclawResources: join(resources, "missing") }))
      .rejects.toMatchObject({ code: "oneclaw_not_found" });
  } finally {
    await rm(resources, { recursive: true, force: true });
  }
});
