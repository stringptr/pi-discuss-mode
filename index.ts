/**
 * Discuss Mode Extension
 *
 * Read-only discussion mode for code review, architecture discussion, and analysis.
 * When enabled, edit/write tools are blocked and bash is restricted to safe commands.
 *
 * Features:
 * - /discuss command or Ctrl+Alt+D to toggle
 * - before_agent_start injects a message (only on mode switch)
 * - tool_call interception as safety net (always active)
 * - Bash restricted to allowlisted read-only commands
 */

import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Key, visibleWidth } from "@earendil-works/pi-tui";
import { EditorStatusWidget, type EditorStatusWidgetState } from "@narumitw/pi-tui-kit/editor-status-widget";
import { isSafeCommand, wrapGroups } from "./utils.ts";

// === Prompt constants (hardcoded, no external templates) ===

const DISCUSS_MODE_ENTER_PROMPT = `[DISCUSS MODE]
We are now in discuss mode. This is a read-only discussion for code review, architecture discussion and analysis.

You CAN use:
- read
- bash (only read-only commands like cat, grep, git status, curl, etc.)

You CANNOT use:
- edit, write (file modifications are disabled)
- destructive bash commands (rm, mv, sudo, npm install, git push, etc.)

Please do NOT attempt to modify any files. If changes are needed, describe what should be done.`;

const DISCUSS_MODE_EXIT_PROMPT = `[DISCUSS MODE ENDED]
The discussion is over. You now have full access again.
You can use edit, write, and all bash commands normally.`;

// === Error message constants (no mention of /discuss) ===

const DISCUSS_MODE_PREFIX = "Discuss mode";

function discussModeBlockReason(toolName: string): string {
  return `${DISCUSS_MODE_PREFIX}: cannot use ${toolName}. File modifications are disabled.`;
}

const DISCUSS_MODE_COMMAND_NOT_ALLOWED = `${DISCUSS_MODE_PREFIX}: command not allowed.`;

// === UI constants (mirror pi-plan-mode's status + editor widget) ===

const STATUS_KEY = "discuss-mode";
const WIDGET_KEY = "discuss-mode-widget";
const PLAIN_WIDGET_LINES = [
  "Discuss mode active",
  "File edits are blocked; bash is limited to safe commands.",
  "Use /discuss or Ctrl+Alt+D to toggle.",
];

function renderWidgetBody(theme: Theme, width: number): string[] {
  const contentWidth = width - 2;
  const status = [theme.fg("text", "Files read-only"), theme.fg("muted", "Bash: read-only commands only")];
  const rows = wrapGroups(status, theme.fg("muted", " · "), contentWidth, visibleWidth);
  const actions = [
    [theme.fg("accent", "/discuss"), theme.fg("muted", "Toggle read-only mode")],
    [theme.fg("accent", "Ctrl+Alt+D"), theme.fg("muted", "Toggle")],
  ].flatMap(([key, label]) => wrapGroups([key, label], "  ", contentWidth, visibleWidth));
  rows.push(...wrapGroups(actions, "    ", contentWidth, visibleWidth));
  return rows.map((row) => `  ${row}`);
}

// === Extension entry point ===

export default function discussModeExtension(pi: ExtensionAPI): void {
  let discussMode = false;
  let pendingEnterMessage = false;
  let pendingExitMessage = false;
  const widgetState: EditorStatusWidgetState = { collapsed: false };

  // ── Flag: --discuss ──

  pi.registerFlag("discuss", {
    description: "Start in discuss mode (read-only discussion)",
    type: "boolean",
    default: false,
  });

  // ── UI helpers ──

  function updateUi(ctx: ExtensionContext): void {
    if (!discussMode) {
      ctx.ui.setStatus(STATUS_KEY, undefined);
      ctx.ui.setWidget(WIDGET_KEY, undefined);
      return;
    }
    ctx.ui.setStatus(STATUS_KEY, "discuss active");
    if (ctx.mode !== "tui") {
      ctx.ui.setWidget(WIDGET_KEY, PLAIN_WIDGET_LINES);
      return;
    }
    ctx.ui.setWidget(
      WIDGET_KEY,
      (_tui, theme) =>
        new EditorStatusWidget({
          theme,
          name: "Discuss mode",
          summary: "Read-only",
          state: widgetState,
          renderBody: (width) => renderWidgetBody(theme, width),
        }),
    );
  }

  // ── Toggle logic ──

  function toggleDiscussMode(ctx: ExtensionContext): void {
    if (discussMode) {
      // After exiting discuss mode: LLM still thinks it's in readonly mode
      // Set pendingExitMessage so before_agent_start injects
      // [DISCUSS MODE ENDED] on the next agent request
      discussMode = false;
      pendingExitMessage = true;
      pendingEnterMessage = false;
      ctx.ui.notify("Discuss mode disabled. Full access restored.", "info");
    } else {
      // After entering discuss mode: set pendingEnterMessage so
      // before_agent_start injects [DISCUSS MODE] on the next request
      discussMode = true;
      pendingEnterMessage = true;
      pendingExitMessage = false;
      ctx.ui.notify("Discuss mode enabled. Project files remain read-only.", "info");
    }
    updateUi(ctx);
  }

  // ── /discuss command ──

  pi.registerCommand("discuss", {
    description: "Toggle discuss mode (read-only discussion)",
    handler: async (_args, ctx) => toggleDiscussMode(ctx),
  });

  // ── Ctrl+Alt+D shortcut ──

  pi.registerShortcut(Key.ctrlAlt("d"), {
    description: "Toggle discuss mode",
    handler: async (ctx) => toggleDiscussMode(ctx),
  });

  // ── Layer 1: before_agent_start — injects a message (only on switch) ──
  // Cue the model at the end of the conversation so the prompt cache is unaffected.

  pi.on("before_agent_start", async () => {
    if (pendingEnterMessage) {
      pendingEnterMessage = false;
      return {
        message: {
          customType: "discuss-mode-context",
          content: DISCUSS_MODE_ENTER_PROMPT,
          display: false,
        },
      };
    }

    if (pendingExitMessage) {
      pendingExitMessage = false;
      return {
        message: {
          customType: "discuss-mode-context",
          content: DISCUSS_MODE_EXIT_PROMPT,
          display: false,
        },
      };
    }
  });

  // ── Layer 2: tool_call — safety net (always active) ──

  pi.on("tool_call", async (event) => {
    if (!discussMode) return;

    if (event.toolName === "edit" || event.toolName === "write") {
      return {
        block: true,
        reason: discussModeBlockReason(event.toolName),
      };
    }

    if (event.toolName === "bash") {
      const command = event.input.command as string;
      if (!isSafeCommand(command)) {
        return {
          block: true,
          reason: DISCUSS_MODE_COMMAND_NOT_ALLOWED,
        };
      }
    }
  });

  // ── Session start: restore state and handle --discuss flag ──

  pi.on("session_start", async (_event, ctx) => {
    if (pi.getFlag("discuss") === true) {
      discussMode = true;
      pendingEnterMessage = true;
      pendingExitMessage = false;
      updateUi(ctx);
    }
  });
}
