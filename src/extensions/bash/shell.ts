import { existsSync } from "node:fs";
import { join, win32 } from "node:path";

export type ShellProbe = {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly which: (name: string) => string | null;
  readonly exists: (path: string) => boolean;
};

// `bash.exe` in System32 and WindowsApps is the WSL launcher, not a shell: it
// runs /bin/bash inside the default distro, which may be missing or cannot see
// Windows tools and credentials.
function isWslLauncher(path: string): boolean {
  const normalized = path.replaceAll("/", "\\").toLowerCase();
  return (
    normalized.includes("\\windows\\system32\\") ||
    normalized.includes("\\windows\\sysnative\\") ||
    normalized.includes("\\windowsapps\\")
  );
}

function gitForWindowsRoots(probe: ShellProbe): string[] {
  const roots: string[] = [];
  const git = probe.which("git");
  if (git) {
    // <root>\cmd\git.exe (or <root>\bin\git.exe)
    roots.push(win32.dirname(win32.dirname(git)));
  }
  for (const key of ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"]) {
    const base = probe.env[key];
    if (base) {
      roots.push(join(base, "Git"));
    }
  }
  const localAppData = probe.env.LOCALAPPDATA;
  if (localAppData) {
    roots.push(join(localAppData, "Programs", "Git"));
  }
  return roots;
}

/**
 * Pick the executable that runs agent commands. Off Windows this is plain
 * `bash`. On Windows a bare `bash` often resolves to the WSL launcher, so
 * prefer a bash found on PATH that is not the launcher, then Git for Windows.
 */
export function resolveBashExecutable(probe: ShellProbe): string {
  if (probe.platform !== "win32") {
    return "bash";
  }
  const onPath = probe.which("bash");
  if (onPath && !isWslLauncher(onPath)) {
    return onPath;
  }
  for (const root of gitForWindowsRoots(probe)) {
    for (const sub of ["usr\\bin", "bin"]) {
      const candidate = win32.join(root, sub, "bash.exe");
      if (probe.exists(candidate)) {
        return candidate;
      }
    }
  }
  return "bash";
}

let cached: string | undefined;

export function bashExecutable(): string {
  cached ??= resolveBashExecutable({
    platform: process.platform,
    env: process.env,
    which: (name) => Bun.which(name),
    exists: existsSync,
  });
  return cached;
}
