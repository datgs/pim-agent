import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type {
  ExtensionAPI,
  ExtensionToolContext,
  Theme,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import registerSkill, {
  collectClaudeSkillPaths,
  findSkill,
  parseSkillEntries,
  transformSkillCommand,
  type SkillEntry,
} from "./index";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const entries: SkillEntry[] = [
  {
    name: "agent-browser",
    description: "Automate browser tasks",
    filePath: "/skills/agent-browser/SKILL.md",
  },
  {
    name: "tldraw-offline",
    description: "Operate a tldraw canvas",
    filePath: "/skills/tldraw-offline/SKILL.md",
  },
];

function registeredTool(): ToolDefinition {
  let tool: ToolDefinition | undefined;
  registerSkill({
    on(): void {},
    registerTool(def: ToolDefinition): void {
      tool = def;
    },
  } as unknown as ExtensionAPI);
  if (!tool) {
    throw new Error("skill tool was not registered");
  }
  return tool;
}

function skillPrompt(filePath: string): string {
  return `<available_skills>
  <skill>
    <name>agent-browser</name>
    <description>Automate browser tasks</description>
    <location>${filePath}</location>
  </skill>
</available_skills>`;
}

function context(
  systemPrompt: string,
  sessionManager: object
): ExtensionToolContext {
  return {
    getSystemPrompt: () => systemPrompt,
    sessionManager,
  } as ExtensionToolContext;
}

function makeSkill(): string {
  const dir = mkdtempSync(join(tmpdir(), "pim-skill-"));
  tempDirs.push(dir);
  const path = join(dir, "SKILL.md");
  writeFileSync(
    path,
    "---\nname: agent-browser\ndescription: Automate browser tasks\n---\n\n# Browser workflow\nRun the browser workflow.\n"
  );
  return path;
}

const stubTheme = {
  bold: (text: string) => text,
  fg: (_color: string, text: string) => text,
} as unknown as Theme;

const renderContext = {
  args: { name: "agent beowser" },
  state: {},
  toolCallId: "skill-1",
  cwd: "/repo",
  executionStarted: true,
  argsComplete: true,
  isPartial: false,
  expanded: false,
  showImages: true,
  isError: false,
  durationMs: undefined,
  outputPad: 0,
  keyText: (_kb: unknown) => "",
  keyHint: (_kb: unknown, _d: string) => "",
  lastComponent: undefined,
  invalidate: () => {},
};

describe("skill discovery", () => {
  function writeSkill(
    dir: string,
    name: string,
    mtimeSeconds?: number
  ): string {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "SKILL.md");
    writeFileSync(
      path,
      [
        "---",
        `name: ${name}`,
        `description: ${name} instructions`,
        "---",
        "",
        `# ${name}`,
        "",
      ].join("\n")
    );
    if (mtimeSeconds !== undefined) {
      utimesSync(path, mtimeSeconds, mtimeSeconds);
    }
    return path;
  }

  test("collects skill files from project ancestors before global", () => {
    const root = mkdtempSync(join(tmpdir(), "pim-claude-skills-"));
    tempDirs.push(root);
    const home = join(root, "home");
    const repo = join(root, "repo");
    const nested = join(repo, "packages", "app");
    mkdirSync(join(repo, ".git"), { recursive: true });

    const nestedSkill = writeSkill(
      join(nested, ".claude", "skills", "nested-skill"),
      "nested-skill"
    );
    const repoSkill = writeSkill(
      join(repo, ".claude", "skills", "repo-skill"),
      "repo-skill"
    );
    const globalSkill = writeSkill(
      join(home, ".claude", "skills", "global-skill"),
      "global-skill"
    );

    expect(
      collectClaudeSkillPaths(nested, home, true, join(root, "no-shipped"))
    ).toEqual([nestedSkill, repoSkill, globalSkill]);
    expect(
      collectClaudeSkillPaths(nested, home, false, join(root, "no-shipped"))
    ).toEqual([globalSkill]);
  });

  test("prefers a project skill over the global skill of the same name", () => {
    const root = mkdtempSync(join(tmpdir(), "pim-claude-skills-"));
    tempDirs.push(root);
    const home = join(root, "home");
    const repo = join(root, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });

    writeSkill(join(home, ".claude", "skills", "shared"), "shared");
    const projectSkill = writeSkill(
      join(repo, ".claude", "skills", "shared"),
      "shared"
    );

    expect(
      collectClaudeSkillPaths(repo, home, true, join(root, "no-shipped"))
    ).toEqual([projectSkill]);
  });

  test("skips names already shipped by hd-agent", () => {
    const root = mkdtempSync(join(tmpdir(), "pim-claude-skills-"));
    tempDirs.push(root);
    const home = join(root, "home");
    const repo = join(root, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    const shipped = join(root, "shipped", "skills");
    mkdirSync(shipped, { recursive: true });

    writeSkill(join(shipped, "team-orchestration"), "team-orchestration");
    writeSkill(
      join(home, ".claude", "skills", "team-orchestration"),
      "team-orchestration"
    );
    const kept = writeSkill(join(home, ".claude", "skills", "pdf"), "pdf");

    expect(collectClaudeSkillPaths(repo, home, true, shipped)).toEqual([kept]);
  });

  test("keeps the newest copy of a skill synced into several buckets", () => {
    const root = mkdtempSync(join(tmpdir(), "pim-claude-skills-"));
    tempDirs.push(root);
    const home = join(root, "home");
    const synced = join(home, ".claude", "skills", "synced");

    writeSkill(join(synced, "bucket-a", "docx"), "docx", 1_000);
    const newest = writeSkill(join(synced, "bucket-b", "docx"), "docx", 3_000);
    writeSkill(join(synced, "bucket-c", "docx"), "docx", 2_000);
    const unique = writeSkill(
      join(synced, "bucket-c", "morning"),
      "morning",
      1_500
    );

    expect(
      collectClaudeSkillPaths(home, home, true, join(root, "no-shipped"))
    ).toEqual([newest, unique]);
  });

  test("parses available skill entries from the system prompt", () => {
    expect(
      parseSkillEntries(`<available_skills>
        <skill>
          <name>agent-browser</name>
          <description>Automate browser tasks\nand Electron apps</description>
          <location>/skills/agent-browser/SKILL.md</location>
        </skill>
      </available_skills>`)
    ).toEqual([
      {
        name: "agent-browser",
        description: "Automate browser tasks\nand Electron apps",
        filePath: "/skills/agent-browser/SKILL.md",
      },
    ]);
  });

  test("matches spaces, partial names, and small typos", () => {
    expect(findSkill("agent browser", entries)?.name).toBe("agent-browser");
    expect(findSkill("tldraw", entries)?.name).toBe("tldraw-offline");
    expect(findSkill("agent beowser", entries)?.name).toBe("agent-browser");
    expect(findSkill("daw office", entries)).toBeUndefined();
  });
});

describe("skill slash command", () => {
  test("prefixes /skill:name with a space to bypass pi core expansion", () => {
    expect(transformSkillCommand("/skill:agent-browser")).toBe(
      " /skill:agent-browser"
    );
    expect(
      transformSkillCommand("/skill:agent-browser open the dashboard")
    ).toBe(" /skill:agent-browser open the dashboard");
    expect(transformSkillCommand("load skill agent-browser")).toBeUndefined();
  });
});

describe("skill tool", () => {
  test("registers invocation guidance for the model", () => {
    const tool = registeredTool();
    expect(tool.name).toBe("skill");
    expect(tool.executionMode).toBe("parallel");
    expect(tool.promptSnippet).toBe("Invoke an installed skill");
    expect(tool.description).toContain("Do not use read on SKILL.md directly");
    expect(tool.promptGuidelines).toContain(
      "When a task matches an entry in <available_skills>, call the skill tool before acting."
    );
  });

  test("loads once per session but loads independently in another session", async () => {
    const tool = registeredTool();
    const filePath = makeSkill();
    const prompt = skillPrompt(filePath);
    const parentSession = {};
    const subagentSession = {};

    const first = await tool.execute(
      "1",
      { name: "agent beowser" },
      undefined,
      undefined,
      context(prompt, parentSession)
    );
    const repeated = await tool.execute(
      "2",
      { name: "agent-browser" },
      undefined,
      undefined,
      context(prompt, parentSession)
    );
    const subagent = await tool.execute(
      "3",
      { name: "agent-browser" },
      undefined,
      undefined,
      context(prompt, subagentSession)
    );

    expect(first.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("# Browser workflow"),
    });
    expect(repeated.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("already active in this session"),
    });
    expect(subagent.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("# Browser workflow"),
    });
  });

  test("caps an oversized SKILL.md and points at the read tool", async () => {
    const tool = registeredTool();
    const dir = mkdtempSync(join(tmpdir(), "pim-skill-big-"));
    tempDirs.push(dir);
    const filePath = join(dir, "SKILL.md");
    writeFileSync(
      filePath,
      `---\nname: agent-browser\n---\n\n${"instruction line\n".repeat(4000)}`
    );

    const result = await tool.execute(
      "1",
      { name: "agent-browser" },
      undefined,
      undefined,
      context(skillPrompt(filePath), {})
    );

    const content = result.content[0];
    if (!content || content.type !== "text") {
      throw new Error("expected text content");
    }
    expect(Buffer.byteLength(content.text, "utf8")).toBeLessThan(33 * 1024);
    expect(content.text).toContain("[skill tool: SKILL.md is ");
    expect(content.text).toContain(filePath);
  });

  test("returns suggestions without reading a skill file", async () => {
    const tool = registeredTool();
    const result = await tool.execute(
      "1",
      { name: "daw office" },
      undefined,
      undefined,
      context(
        `<available_skills>
          <skill><name>agent-browser</name><description>Automate browser apps</description><location>/missing/browser.md</location></skill>
          <skill><name>tldraw-offline</name><description>Operate tldraw</description><location>/missing/tldraw.md</location></skill>
        </available_skills>`,
        {}
      )
    );

    const content = result.content[0];
    expect(content?.type).toBe("text");
    if (!content || content.type !== "text") {
      throw new Error("expected text content");
    }
    expect(content.text).toContain("Did you mean:");
    expect(content.text).toContain("tldraw-offline");
  });

  test("renders the resolved invocation name", async () => {
    const tool = registeredTool();
    const filePath = makeSkill();
    const state = {};
    const call = tool.renderCall!({ name: "agent beowser" }, stubTheme, {
      ...renderContext,
      state,
    });
    expect(call.render(120).join("\n")).toContain(
      "✓ Invoked skill agent beowser"
    );

    const result = await tool.execute(
      "1",
      { name: "agent beowser" },
      undefined,
      undefined,
      context(skillPrompt(filePath), {})
    );
    tool.renderResult!(
      result,
      { expanded: false, isPartial: false },
      stubTheme,
      { ...renderContext, state }
    );
    const rendered = call
      .render(120)
      .join("\n")
      .replace(/\x1b\[[0-9;]*m|\x1b\]8;;[^\x1b]*\x1b\\/g, "");
    expect(rendered).toContain("✓ Invoked skill agent-browser");
  });

  test("renders a spinner while running and a cross on error", () => {
    const tool = registeredTool();
    const partial = tool.renderCall!({ name: "agent-browser" }, stubTheme, {
      ...renderContext,
      state: {},
      isPartial: true,
      invalidate: () => {},
    });
    expect(partial.render(120).join("\n")).toContain(
      "⣿ Invoked skill agent-browser"
    );

    const failed = tool.renderCall!({ name: "agent-browser" }, stubTheme, {
      ...renderContext,
      state: {},
      isError: true,
    });
    expect(failed.render(120).join("\n")).toContain(
      "✗ Invoked skill agent-browser"
    );
  });
});
