/**
 * Discuss Mode Extension
 *
 * Read-only discussion mode for code review, architecture discussion, and analysis.
 * When enabled, tools are limited to the Discuss-mode allowlist: edit/write stay blocked,
 * bash is restricted to safe commands, and other tools require explicit opt-in.
 *
 * Features:
 * - /discuss command or Ctrl+Alt+D to toggle
 * - /discuss settings — edit default allowed tools (pi-discuss-mode.json)
 * - /discuss tools — choose session tools, then start discuss mode
 * - before_agent_start injects a message (only on mode switch)
 * - tool_call interception as safety net (always active)
 * - Bash restricted to allowlisted read-only commands
 */

import type { ExtensionAPI, ExtensionContext, Theme, ToolInfo } from "@earendil-works/pi-coding-agent";
import { Key, visibleWidth } from "@earendil-works/pi-tui";
import { EditorStatusWidget, type EditorStatusWidgetState } from "@narumitw/pi-tui-kit/editor-status-widget";
import { readDiscussModeSettings } from "./settings.ts";
import { showDiscussLaunchTools, showDiscussModeSettings } from "./settings-menu.ts";
import {
  SAFE_DISCUSS_TOOLS,
  HARD_BLOCKED_DISCUSS_TOOLS,
  defaultDiscussToolNames,
  fallbackDiscussPolicyToolNames,
  resolveDiscussPolicyToolNames,
  snapshotDiscussSelectedNames,
} from "./tool-policy.ts";
import { isSafeCommand, wrapGroups } from "./utils.ts";

// === Prompt constants ===

const DISCUSS_MODE_ENTER_PROMPT_HEADER = `[DISCUSS MODE]
We are now in discuss mode. This is a read-only discussion for code review, architecture discussion and analysis.`;

const DISCUSS_MODE_EXIT_PROMPT = `[DISCUSS MODE ENDED]
The discussion is over. You now have full access again.
You can use edit, write, and all bash commands normally.`;

// === Error message constants (no mention of /discuss) ===

const DISCUSS_MODE_PREFIX = "Discuss mode";

function discussModeBlockReason(toolName: string): string {
  return `${DISCUSS_MODE_PREFIX}: cannot use ${toolName}. File modifications are disabled.`;
}

function discussModePolicyBlockReason(toolName: string): string {
  return `${DISCUSS_MODE_PREFIX} blocks tool '${toolName}' because it is not selected in the Discuss-mode tool policy. Exit Discuss mode, then enable it with /discuss tools or defaultDiscussTools before starting again.`;
}

const DISCUSS_MODE_COMMAND_NOT_ALLOWED = `${DISCUSS_MODE_PREFIX}: command not allowed.`;

// === Session state ===

const STATE_ENTRY_TYPE = "discuss-mode-state";

interface DiscussModeStateEntry {
  enabled?: boolean;
  selectedToolNames?: string[];
}

// === UI constants (mirror pi-plan-mode's status + editor widget) ===

const STATUS_KEY = "discuss-mode";
const WIDGET_KEY = "discuss-mode-widget";

// === Extension entry point ===

export default function discussModeExtension(pi: ExtensionAPI): void {
  let discussMode = false;
  let pendingEnterMessage = false;
  let pendingExitMessage = false;
  let selectedToolNames: string[] | undefined;
  let activeAllowedNames: string[] = [];
  let sessionGeneration = 0;
  let menuController = new AbortController();
  const widgetState: EditorStatusWidgetState = { collapsed: false };

  function safeGetAllTools(): ToolInfo[] {
    try {
      return pi.getAllTools();
    } catch {
      return [];
    }
  }

  function safeGetActiveTools(): string[] {
    const tools = safeGetAllTools();
    try {
      return pi.getActiveTools();
    } catch {
      return tools.map((tool) => tool.name);
    }
  }

  function persistState(): void {
    pi.appendEntry<DiscussModeStateEntry>(STATE_ENTRY_TYPE, {
      enabled: discussMode,
      selectedToolNames,
    });
  }

  async function currentDefaultTools(): Promise<string[] | undefined> {
    const loaded = await readDiscussModeSettings();
    return loaded.kind === "loaded" ? loaded.settings.defaultDiscussTools : undefined;
  }

  function desiredToolsForEntry(configured: string[] | undefined): string[] {
    if (selectedToolNames !== undefined) return [...selectedToolNames];
    if (configured !== undefined) return [...configured];
    const defaults = defaultDiscussToolNames(safeGetAllTools(), undefined);
    return defaults.length > 0 ? defaults : [...SAFE_DISCUSS_TOOLS];
  }

  function resolveAllowedNames(desired: string[]): string[] {
    const tools = safeGetAllTools();
    if (tools.length === 0) return fallbackDiscussPolicyToolNames(desired);
    return resolveDiscussPolicyToolNames(desired, tools, new Set(safeGetActiveTools()));
  }

  function policySummary(): string {
    return activeAllowedNames.length > 0 ? activeAllowedNames.join(", ") : "none";
  }

  function enterPrompt(): string {
    return `${DISCUSS_MODE_ENTER_PROMPT_HEADER}

You may use only these tools: ${policySummary()}
- bash: only read-only commands (cat, grep, git status, curl, etc.)

You CANNOT use:
- edit, write (file modifications are disabled)
- update_plan
- destructive bash commands (rm, mv, sudo, npm install, git push, etc.)
- any tool not listed above

Please do NOT attempt to modify any files. If changes are needed, describe what should be done.`;
  }

  function plainWidgetLines(): string[] {
    return [
      "Discuss mode active",
      "File edits are blocked; bash is limited to safe commands.",
      `Tools: ${policySummary()}`,
      "Use /discuss or Ctrl+Alt+D to toggle.",
    ];
  }

  function renderWidgetBody(theme: Theme, width: number): string[] {
    const contentWidth = width - 2;
    const status = [
      theme.fg("text", "Files read-only"),
      theme.fg("muted", "Bash: read-only commands only"),
      theme.fg("muted", `Tools: ${policySummary()}`),
    ];
    const rows = wrapGroups(status, theme.fg("muted", " · "), contentWidth, visibleWidth);
    const actions = [
      [theme.fg("accent", "/discuss"), theme.fg("muted", "Toggle read-only mode")],
      [theme.fg("accent", "Ctrl+Alt+D"), theme.fg("muted", "Toggle")],
    ].flatMap(([key, label]) => wrapGroups([key, label], "  ", contentWidth, visibleWidth));
    rows.push(...wrapGroups(actions, "    ", contentWidth, visibleWidth));
    return rows.map((row) => `  ${row}`);
  }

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
      ctx.ui.setWidget(WIDGET_KEY, plainWidgetLines());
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

  async function enableDiscussMode(ctx: ExtensionContext, selection?: string[]): Promise<void> {
    if (selection !== undefined) selectedToolNames = selection;
    const configured = await currentDefaultTools();
    activeAllowedNames = resolveAllowedNames(desiredToolsForEntry(configured));
    discussMode = true;
    pendingEnterMessage = true;
    pendingExitMessage = false;
    persistState();
    ctx.ui.notify("Discuss mode enabled. Project files remain read-only.", "info");
    updateUi(ctx);
  }

  function disableDiscussMode(ctx: ExtensionContext): void {
    discussMode = false;
    activeAllowedNames = [];
    pendingExitMessage = true;
    pendingEnterMessage = false;
    persistState();
    ctx.ui.notify("Discuss mode disabled. Full access restored.", "info");
    updateUi(ctx);
  }

  async function toggleDiscussMode(ctx: ExtensionContext): Promise<void> {
    if (discussMode) disableDiscussMode(ctx);
    else await enableDiscussMode(ctx);
  }

  function restoreFromBranch(ctx: ExtensionContext): boolean {
    let sawState = false;
    let restoredEnabled = false;
    let restoredSelection: string[] | undefined;
    const branch = ctx.sessionManager.getBranch() as Array<{
      type?: string;
      customType?: string;
      data?: unknown;
    }>;
    for (const entry of branch) {
      if (entry.type !== "custom" || entry.customType !== STATE_ENTRY_TYPE) continue;
      if (typeof entry.data !== "object" || entry.data === null) continue;
      sawState = true;
      const data = entry.data as DiscussModeStateEntry;
      restoredEnabled = data.enabled === true;
      const names = data.selectedToolNames;
      restoredSelection =
        Array.isArray(names) && names.every((name): name is string => typeof name === "string") ? [...names] : undefined;
    }
    if (!sawState) return false;
    discussMode = restoredEnabled;
    selectedToolNames = restoredSelection;
    return true;
  }

  function captureMenuLifecycle() {
    const generation = sessionGeneration;
    return {
      signal: menuController.signal,
      isCurrent: () => generation === sessionGeneration && !menuController.signal.aborted,
    };
  }

  // ── /discuss command ──

  pi.registerCommand("discuss", {
    description: "Toggle discuss mode (read-only discussion)",
    getArgumentCompletions: (prefix) => {
      const items = [
        { value: "settings", label: "settings", description: "Edit default allowed tools" },
        { value: "tools", label: "tools", description: "Choose tools, then start discuss mode" },
      ];
      const normalized = prefix.trim().toLowerCase();
      return items.filter((item) => item.value.startsWith(normalized));
    },
    handler: async (args, ctx) => {
      const prompt = args.trim().toLowerCase();
      if (prompt === "settings") {
        if (!ctx.hasUI) throw new Error("/discuss settings requires TUI or RPC mode and is unavailable here.");
        const lifecycle = captureMenuLifecycle();
        await showDiscussModeSettings(ctx, {
          tools: safeGetAllTools(),
          activeToolNames: safeGetActiveTools(),
          signal: lifecycle.signal,
          isCurrent: lifecycle.isCurrent,
        });
        return;
      }
      if (prompt === "tools") {
        if (discussMode) {
          ctx.ui.notify(
            "Discuss-mode tools are locked while Discuss mode is active. Exit Discuss mode and choose tools before starting again.",
            "warning",
          );
          return;
        }
        if (!ctx.hasUI) throw new Error("/discuss tools requires TUI or RPC mode and is unavailable here.");
        const lifecycle = captureMenuLifecycle();
        const configured = await currentDefaultTools();
        const tools = safeGetAllTools();
        const initialSelectedNames = snapshotDiscussSelectedNames(tools, {
          selectedToolNames,
          defaultDiscussTools: configured,
        });
        await showDiscussLaunchTools(ctx, {
          tools,
          activeToolNames: safeGetActiveTools(),
          initialSelectedNames,
          signal: lifecycle.signal,
          isCurrent: lifecycle.isCurrent,
          onStart: async (names) => {
            if (!lifecycle.isCurrent()) return;
            await enableDiscussMode(ctx, names);
          },
        });
        return;
      }
      if (prompt) {
        ctx.ui.notify("Usage: /discuss [settings|tools]", "warning");
        return;
      }
      await toggleDiscussMode(ctx);
    },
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
          content: enterPrompt(),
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

    if (HARD_BLOCKED_DISCUSS_TOOLS.has(event.toolName)) {
      return {
        block: true,
        reason:
          event.toolName === "update_plan"
            ? "Discuss mode blocks update_plan because discussion does not track execution progress."
            : discussModeBlockReason(event.toolName),
      };
    }

    if (!activeAllowedNames.includes(event.toolName)) {
      return {
        block: true,
        reason: discussModePolicyBlockReason(event.toolName),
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
    sessionGeneration += 1;
    if (menuController.signal.aborted) menuController = new AbortController();
    const restored = restoreFromBranch(ctx);
    if (restored) {
      if (discussMode) {
        const configured = await currentDefaultTools();
        activeAllowedNames = resolveAllowedNames(desiredToolsForEntry(configured));
        pendingEnterMessage = true;
        pendingExitMessage = false;
      } else {
        activeAllowedNames = [];
        pendingEnterMessage = false;
        pendingExitMessage = false;
      }
      updateUi(ctx);
      return;
    }
    if (pi.getFlag("discuss") === true) {
      discussMode = true;
      const configured = await currentDefaultTools();
      activeAllowedNames = resolveAllowedNames(desiredToolsForEntry(configured));
      pendingEnterMessage = true;
      pendingExitMessage = false;
      updateUi(ctx);
    }
  });

  pi.on("session_tree", async (_event, ctx) => {
    if (!restoreFromBranch(ctx)) return;
    if (discussMode) {
      const configured = await currentDefaultTools();
      activeAllowedNames = resolveAllowedNames(desiredToolsForEntry(configured));
    } else {
      activeAllowedNames = [];
    }
    updateUi(ctx);
  });

  pi.on("session_shutdown", () => {
    menuController.abort(new DOMException("Session closed", "AbortError"));
  });
}
