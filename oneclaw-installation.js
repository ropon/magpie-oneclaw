import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const bundleId = "app.oneclaw.desktop";
// Electron Builder derives this NSIS key from the production app ID.
const windowsKey = "Software\\9d66d62b-0b2d-54cd-8d64-a3ff62436b06";

export class InstallationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

async function lookup(program, args) {
  try {
    const { stdout } = await execute(program, args, { timeout: 2_500, maxBuffer: 32 * 1024, windowsHide: true });
    return stdout.trim();
  } catch {
    return "";
  }
}

async function* applicationResources() {
  if (process.platform === "darwin") {
    const homeApplications = join(homedir(), "Applications");
    yield join("/Applications", "OneClaw.app", "Contents", "Resources");
    yield join(homeApplications, "OneClaw.app", "Contents", "Resources");
    const bundle = (await lookup("/usr/bin/osascript", [
      "-l", "JavaScript", "-e",
      `ObjC.import("AppKit"); const url = $.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier("${bundleId}"); url.isNil() ? "" : ObjC.unwrap(url.path);`,
    ])).replace(/\/$/, "");
    if (isAbsolute(bundle) && /\.app$/i.test(bundle) && !bundle.startsWith("/Volumes/"))
      yield join(bundle, "Contents", "Resources");
    return;
  }
  if (process.platform !== "win32") return;
  const { LOCALAPPDATA, ProgramFiles, SystemRoot } = process.env;
  if (LOCALAPPDATA && isAbsolute(LOCALAPPDATA)) yield join(LOCALAPPDATA, "Programs", "OneClaw", "resources");
  if (ProgramFiles && isAbsolute(ProgramFiles)) yield join(ProgramFiles, "OneClaw", "resources");
  if (!SystemRoot || !isAbsolute(SystemRoot)) return;
  const registry = join(SystemRoot, "System32", "reg.exe");
  for (const hive of ["HKCU", "HKLM"]) {
    const result = await lookup(registry, ["query", `${hive}\\${windowsKey}`, "/v", "InstallLocation"]);
    const directory = /^\s*InstallLocation\s+REG_SZ\s+(.+)$/im.exec(result)?.[1].trim();
    if (directory && isAbsolute(directory) && await regularFile(join(directory, "OneClaw.exe")))
      yield join(directory, "resources");
  }
}

async function regularFile(path) {
  return (await stat(path).catch(() => undefined))?.isFile() === true;
}

export async function managementCommand(options) {
  if (options.oneclawSource) {
    const source = options.oneclawSource;
    const entry = join(source, "packages", "host", "src", "management.ts");
    if (!await regularFile(entry))
      throw new InstallationError("oneclaw_source_missing", "The development checkout does not have the OneClaw management entry.");
    return [options.nodeExecutable || "node", entry, source];
  }
  const locations = options.oneclawResources ? [options.oneclawResources] : applicationResources();
  let found = false;
  const seen = new Set();
  for await (const resources of locations) {
    if (seen.has(resources)) continue;
    seen.add(resources);
    if (!(await stat(resources).catch(() => undefined))?.isDirectory()) continue;
    found = true;
    const entry = join(resources, "oneclaw-runtime", "oneclaw-management.mjs");
    const node = options.nodeExecutable || join(resources, "bin", process.platform === "win32" ? "node.exe" : "node");
    if (await regularFile(entry) && await regularFile(node) && await access(node, constants.X_OK).then(() => true, () => false))
      return [node, entry, resources];
  }
  if (found)
    throw new InstallationError("oneclaw_build_unsupported", "OneClaw Desktop was found. Update to a build that supports Magpie management, then try again.");
  throw new InstallationError("oneclaw_not_found", "Install OneClaw Desktop, open it once, then return here and try again.");
}
