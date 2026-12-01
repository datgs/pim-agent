import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { isChoicePoint } from "./choicepoint";
import { generateOptions } from "./options";

// Next-action quick choices. When the agent's final message reads as a
// decision point — a question, a proposal awaiting confirmation — generate
// 2-4 short reply options with a cheap-model chain and show them as a
// keyboard-accessible bar: ctrl+1..4 submits the reply immediately.
//
// Cost discipline: the choice-point test is mechanical (free); the LLM call
// only happens when it passes, which for typical coding sessions is a
// minority of turns. Options generation caps output at ~120 tokens.
const MAX_OPTIONS = 4;

export default function nextAction(pi: ExtensionAPI): void {
  let options: string[] = [];
  let generating = false;
  let enabled = true;
  // Settled-runs already offered for, keyed by the tail of the transcript:
  // the same final message must not generate twice (e.g. after /reload).
  let lastOfferedFor: string | undefined;

  function clear(ctx: ExtensionContext): void {
    if (options.length > 0) {
      options = [];
      if (ctx.hasUI) {
        ctx.ui.setWidget("next-action", undefined);
      }
    }
  }

  function render(ctx: ExtensionContext): void {
    if (!ctx.hasUI) {
      return;
    }
    if (options.length === 0) {
      ctx.ui.setWidget("next-action", undefined);
      return;
    }
    const theme = ctx.ui.theme;
    const line = options
      .map(
        (opt, i) =>
          `${theme.fg("accent", `^${i + 1}`)} ${theme.fg("muted", opt)}`
      )
      .join(theme.fg("dim", "   "));
    ctx.ui.setWidget("next-action", [line]);
  }

  async function offer(ctx: ExtensionContext): Promise<void> {
    if (!ctx.hasUI || generating || !enabled) {
      return;
    }
    const entries = ctx.sessionManager.getEntries();
    // Find the last assistant text — the message the user is responding to.
    let finalText = "";
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i] as {
        type: string;
        message?: {
          role: string;
          content?: ReadonlyArray<{ type: string; text?: string }>;
        };
      };
      if (entry.type === "message" && entry.message?.role === "assistant") {
        finalText = (entry.message.content ?? [])
          .filter((part) => part.type === "text")
          .map((part) => part.text ?? "")
          .join("\n")
          .trim();
        break;
      }
    }

    if (!finalText || !isChoicePoint(finalText)) {
      return;
    }
    if (lastOfferedFor === finalText) {
      return;
    }

    generating = true;
    try {
      const generated = await generateOptions(finalText, ctx);
      if (generated.length > 0) {
        lastOfferedFor = finalText;
        options = generated.slice(0, MAX_OPTIONS);
        render(ctx);
      }
    } catch {
      // Options are a convenience — never surface generation failures.
    } finally {
      generating = false;
    }
  }

  pi.on("agent_settled", (_event, ctx) => {
    void offer(ctx);
  });

  // Any user input means they're replying their own way — stale options
  // would answer the wrong question.
  pi.on("input", (_event, ctx) => {
    clear(ctx);
    return { action: "continue" };
  });

  pi.on("session_start", (_event, ctx) => {
    options = [];
    lastOfferedFor = undefined;
    clear(ctx);
  });

  for (let i = 0; i < MAX_OPTIONS; i++) {
    const index = i;
    pi.registerShortcut(`ctrl+${index + 1}` as never, {
      description: `Submit next-action option ${index + 1}`,
      handler: async (ctx) => {
        const chosen = options[index];
        if (!chosen) {
          return;
        }
        clear(ctx);
        await pi.sendUserMessage(chosen);
      },
    });
  }

  pi.registerCommand("next-action", {
    description:
      "Show or toggle next-action quick choices: /next-action [on|off]",
    handler: async (args, ctx) => {
      const toggle = args.trim().split(/\s+/)[0] ?? "";
      if (toggle === "on") {
        enabled = true;
      } else if (toggle === "off") {
        enabled = false;
        clear(ctx);
      }
      const message = `next-action: ${enabled ? "on" : "off"} — options appear when the agent ends with a question or proposal; ctrl+1..4 answers`;
      if (ctx.hasUI) {
        ctx.ui.notify(message, "info");
      } else {
        console.log(message);
      }
    },
  });
}
