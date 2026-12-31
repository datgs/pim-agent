import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";

export type MemoryItem = {
  readonly id: string;
  readonly created: string;
  readonly project: string | null;
  readonly kind: "decision" | "constraint" | "convention" | "fix" | "gotcha";
  readonly text: string;
  readonly files: readonly string[];
  readonly verify: string | null;
  readonly recalls: number;
  readonly lastVerified: string | null;
};

function itemsPath(): string {
  return (
    process.env["HD_MEMORY_ITEMS_PATH"] ??
    join(homedir(), ".hd", "memory", "items.jsonl")
  );
}

export class MemoryStore {
  private readonly path: string;
  private items: MemoryItem[] | undefined;

  constructor(path?: string) {
    this.path = path ?? itemsPath();
  }

  private load(): MemoryItem[] {
    if (this.items) {
      return this.items;
    }
    let lines: string[] = [];
    try {
      lines = readFileSync(this.path, "utf8").split("\n").filter(Boolean);
    } catch {
      this.items = [];
      return this.items;
    }
    // Per-line parse: one corrupt entry must not take down the whole store.
    this.items = lines.flatMap((line) => {
      try {
        return [JSON.parse(line) as MemoryItem];
      } catch {
        return [];
      }
    });
    return this.items;
  }

  private persist(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(
      this.path,
      this.load()
        .map((item) => JSON.stringify(item))
        .join("\n") + (this.load().length > 0 ? "\n" : "")
    );
  }

  add(input: {
    readonly kind: MemoryItem["kind"];
    readonly text: string;
    readonly project: string | null;
    readonly files?: readonly string[];
    readonly verify?: string | null;
  }): MemoryItem {
    const items = this.load();
    const id = `mem_${createHash("sha1")
      .update(`${input.text}${input.project ?? ""}${Date.now()}`)
      .digest("hex")
      .slice(0, 8)}`;
    const item: MemoryItem = {
      id,
      created: new Date().toISOString(),
      project: input.project,
      kind: input.kind,
      text: input.text,
      files: input.files ?? [],
      verify: input.verify ?? null,
      recalls: 0,
      lastVerified: null,
    };
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, JSON.stringify(item) + "\n");
    items.push(item);
    return item;
  }

  search(query: string, cwd: string, limit: number): MemoryItem[] {
    const terms = query
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length > 1);
    if (terms.length === 0) {
      return [];
    }
    const scored = this.load()
      .map((item) => {
        const haystack =
          `${item.text} ${item.kind} ${item.files.join(" ")}`.toLowerCase();
        const hits = terms.filter((t) => haystack.includes(t)).length;
        const projectBoost =
          item.project !== null &&
          (cwd === item.project || cwd.startsWith(item.project + "/"))
            ? 2
            : item.project === null
              ? 0.5
              : 0;
        return { item, score: hits + projectBoost };
      })
      .filter((s) => s.score > 0);
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((s) => s.item);
  }

  recordRecall(id: string): void {
    const items = this.load();
    const idx = items.findIndex((i) => i.id === id);
    if (idx === -1) {
      return;
    }
    const cur = items[idx];
    if (!cur) {
      return;
    }
    items[idx] = { ...cur, recalls: cur.recalls + 1 };
    this.persist();
  }

  markVerified(id: string): void {
    const items = this.load();
    const idx = items.findIndex((i) => i.id === id);
    if (idx === -1) {
      return;
    }
    const cur = items[idx];
    if (!cur) {
      return;
    }
    items[idx] = { ...cur, lastVerified: new Date().toISOString() };
    this.persist();
  }

  evict(id: string): boolean {
    const items = this.load();
    const idx = items.findIndex((i) => i.id === id);
    if (idx === -1) {
      return false;
    }
    items.splice(idx, 1);
    this.persist();
    return true;
  }

  count(): number {
    return this.load().length;
  }

  // Test hook: drop the in-memory cache so the next load re-reads the file.
  reload(): void {
    this.items = undefined;
  }
}
