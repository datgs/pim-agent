import type { MemoryItem } from "./store";

export type VerifyOutcome =
  | { readonly status: "pass" }
  | { readonly status: "fail"; readonly output: string }
  | { readonly status: "unverifiable" };

const VERIFY_TIMEOUT_MS = 5_000;

// A memory's verify command runs at recall time with the same authority as
// any bash tool call. It is agent-authored at capture time, so this is the
// same trust level as the agent running the command itself — but bounded by
// a short timeout and never allowed to affect the session when it errors.
export async function runVerify(
  item: MemoryItem,
  cwd: string
): Promise<VerifyOutcome> {
  if (!item.verify) {
    return { status: "unverifiable" };
  }
  try {
    const proc = Bun.spawn(["bash", "-lc", item.verify], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    const timeout = setTimeout(() => proc.kill(), VERIFY_TIMEOUT_MS);
    const exitCode = await proc.exited;
    clearTimeout(timeout);
    if (exitCode === 0) {
      return { status: "pass" };
    }
    const stderr = await new Response(proc.stderr).text();
    const stdout = await new Response(proc.stdout).text();
    return {
      status: "fail",
      output: (stderr || stdout).slice(0, 300),
    };
  } catch {
    // Fail-open: a broken verify must never block recall.
    return { status: "unverifiable" };
  }
}
