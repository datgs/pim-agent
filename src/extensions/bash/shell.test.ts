import { describe, expect, test } from "bun:test";
import { resolveBashExecutable, type ShellProbe } from "./shell";

const GIT_BASH = "C:\\Program Files\\Git\\usr\\bin\\bash.exe";
const WSL_BASH = "C:\\Windows\\System32\\bash.exe";

function probe(overrides: Partial<ShellProbe>): ShellProbe {
  return {
    platform: "win32",
    env: {},
    which: () => null,
    exists: () => false,
    ...overrides,
  };
}

describe("resolveBashExecutable", () => {
  test("uses plain bash off Windows", () => {
    expect(
      resolveBashExecutable(probe({ platform: "linux", which: () => WSL_BASH }))
    ).toBe("bash");
  });

  test("skips the WSL launcher and finds Git for Windows via git", () => {
    const result = resolveBashExecutable(
      probe({
        which: (name) =>
          name === "bash" ? WSL_BASH : "C:\\Program Files\\Git\\cmd\\git.exe",
        exists: (path) => path === GIT_BASH,
      })
    );
    expect(result).toBe(GIT_BASH);
  });

  test("skips the WindowsApps launcher and falls back to Program Files", () => {
    const result = resolveBashExecutable(
      probe({
        env: { ProgramFiles: "C:\\Program Files" },
        which: (name) =>
          name === "bash"
            ? "C:\\Users\\a\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe"
            : null,
        exists: (path) => path === GIT_BASH,
      })
    );
    expect(result).toBe(GIT_BASH);
  });

  test("keeps a non-launcher bash that is already on PATH", () => {
    expect(resolveBashExecutable(probe({ which: () => GIT_BASH }))).toBe(
      GIT_BASH
    );
  });

  test("falls back to bash when no Git for Windows is found", () => {
    expect(resolveBashExecutable(probe({ which: () => WSL_BASH }))).toBe(
      "bash"
    );
  });
});
