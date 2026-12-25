import type { ExtensionContext, ToolInfo } from "@earendil-works/pi-coding-agent";
import { defineMenu, type RunMenuResult, runMenu, runMultiSelect, sanitizeTerminalText } from "@narumitw/pi-tui-kit";
import {
  type DiscussModeSettings,
  type DiscussModeSettingsLoadResult,
  type DiscussModeSettingsPatch,
  discussModeSettingsPath,
  readDiscussModeSettings,
  type UpdateDiscussModeSettingsOptions,
  updateDiscussModeSettings,
} from "./settings.ts";
import {
  compareDiscussTools,
  defaultDiscussToolNames,
  discussToolAvailability,
  discussToolSelection,
  canSelectDiscussTool,
} from "./tool-policy.ts";

interface SettingsMenuState {
  kind: "valid" | "invalid";
  settings: DiscussModeSettings;
  notice?: string;
  reason?: string;
}

export interface DiscussModeSettingsMenuOptions {
  tools: readonly ToolInfo[];
  activeToolNames?: readonly string[];
  signal: AbortSignal;
  isCurrent(): boolean;
  settingsPath?: string;
  readSettings?: (settingsPath?: string) => Promise<DiscussModeSettingsLoadResult>;
  updateSettings?: (
    patch: DiscussModeSettingsPatch,
    options?: UpdateDiscussModeSettingsOptions,
  ) => Promise<DiscussModeSettings>;
  onSaved?(settings: DiscussModeSettings): void;
}

export interface DiscussLaunchToolsOptions {
  tools: readonly ToolInfo[];
  activeToolNames?: readonly string[];
  initialSelectedNames: Iterable<string>;
  signal: AbortSignal;
  isCurrent(): boolean;
  onStart(names: string[]): void | Promise<void>;
}

export async function showDiscussModeSettings(
  ctx: ExtensionContext,
  options: DiscussModeSettingsMenuOptions,
): Promise<RunMenuResult> {
  const settingsPath = options.settingsPath ?? discussModeSettingsPath();
  const readSettings = options.readSettings ?? readDiscussModeSettings;
  const updateSettings = options.updateSettings ?? updateDiscussModeSettings;
  const activeToolNames = new Set(options.activeToolNames ?? options.tools.map((tool) => tool.name));
  const tools = [...options.tools].sort(compareDiscussTools);
  const toolItemIds = new Map(tools.map((tool, index) => [tool.name, `discuss-settings-tool:${index}`]));
  const toolsByItemId = new Map(tools.map((tool) => [toolItemIds.get(tool.name) as string, tool]));

  const loadState = async (): Promise<SettingsMenuState> => {
    const loaded = await readSettings(options.settingsPath);
    if (loaded.kind === "invalid") {
      return {
        kind: "invalid",
        settings: {},
        notice: loaded.notice,
        reason: loaded.reason,
      };
    }
    return {
      kind: "valid",
      settings: loaded.kind === "loaded" ? loaded.settings : {},
      notice: loaded.notice,
    };
  };

  const menu = defineMenu<SettingsMenuState, "settings" | "tools", "open-tools" | "toggle-tool" | "reset-tools", ExtensionContext>({
    start: "settings",
    screens: {
      settings: ({ state }) =>
        state.kind === "invalid"
          ? invalidScreen(settingsPath, state)
          : {
              kind: "settings",
              title: "Discuss Mode Settings",
              lines: settingsLines(settingsPath, state.notice),
              items: [
                {
                  id: "defaultDiscussTools",
                  label: "Allowed tools",
                  description: "Choose tools Discuss mode may use. edit, write, and update_plan stay blocked.",
                  currentValue: defaultToolsValue(state.settings.defaultDiscussTools),
                  action: "open-tools",
                },
              ],
            },
      tools: ({ state }) => ({
        kind: "multiSelect",
        title: "Default Discuss allowlist",
        lines: [
          "Changes apply when the next discuss session starts; model-visible tools stay unchanged.",
          "edit, write, and update_plan stay blocked regardless of this list.",
          "Discuss mode never activates tools; tools outside its reviewed core policy run at user risk.",
        ],
        enableSearch: true,
        viewportSize: 10,
        items: defaultToolItems(tools, state.settings.defaultDiscussTools, activeToolNames, toolItemIds),
        action: "toggle-tool",
        actions: [
          {
            id: "reset-tools",
            label: "Use automatic safe built-ins",
            action: "reset-tools",
          },
        ],
        hint: "back",
      }),
    },
    actions: {
      "open-tools": async () => ({ kind: "to", screen: "tools" }),
      "toggle-tool": async ({ ctx: actionCtx, state, itemId, selected, signal }) => {
        const tool = itemId ? toolsByItemId.get(itemId) : undefined;
        if (
          !tool ||
          discussToolAvailability(tool, activeToolNames) !== "available" ||
          !canSelectDiscussTool(tool)
        ) {
          return { kind: "rejected" };
        }
        const names = explicitToolNames(tools, state.settings.defaultDiscussTools);
        const next = selected ? Array.from(new Set([...names, tool.name])) : names.filter((name) => name !== tool.name);
        return savePatch(
          actionCtx,
          { defaultDiscussTools: next },
          signal,
          `Default Discuss policy: ${next.length === 0 ? "no optional tools" : `${next.length} allowed`}.`,
        );
      },
      "reset-tools": async ({ ctx: actionCtx, state, signal }) => {
        if (state.settings.defaultDiscussTools === undefined) return { kind: "stay" };
        return savePatch(
          actionCtx,
          { defaultDiscussTools: null },
          signal,
          "Default Discuss-mode tools: automatic safe built-ins.",
        );
      },
    },
  });

  return runMenu(ctx, menu, {
    getState: loadState,
    signal: options.signal,
    isCurrent: options.isCurrent,
  });

  async function savePatch(
    actionCtx: ExtensionContext,
    patch: DiscussModeSettingsPatch,
    signal: AbortSignal,
    successMessage: string,
  ) {
    if (signal.aborted || !options.isCurrent()) return { kind: "rejected" as const };
    try {
      const saved = await updateSettings(patch, { settingsPath: options.settingsPath, signal });
      if (options.isCurrent()) options.onSaved?.(saved);
      if (signal.aborted || !options.isCurrent()) return { kind: "rejected" as const };
      actionCtx.ui.notify(successMessage, "info");
      return { kind: "stay" as const };
    } catch (error) {
      if (!signal.aborted && options.isCurrent()) {
        actionCtx.ui.notify(
          `Could not save Discuss mode settings; the previous value remains: ${sanitizeTerminalText(formatError(error))}`,
          "error",
        );
      }
      return { kind: "rejected" as const };
    }
  }
}

export async function showDiscussLaunchTools(ctx: ExtensionContext, options: DiscussLaunchToolsOptions): Promise<boolean> {
  const activeToolNames = new Set(options.activeToolNames ?? options.tools.map((tool) => tool.name));
  const tools = [...options.tools].sort(compareDiscussTools);
  const itemIds = new Map(tools.map((tool, index) => [tool.name, `discuss-tools:${index}`]));
  const toolsByItemId = new Map(tools.map((tool) => [itemIds.get(tool.name) as string, tool]));
  const initial = new Set(options.initialSelectedNames);
  const registeredNames = new Set(tools.map((tool) => tool.name));
  const items = tools.map((tool) => {
    const presentation = discussToolSelection(tool, activeToolNames, initial.has(tool.name));
    return {
      id: itemIds.get(tool.name) as string,
      label: sanitizeTerminalText(presentation.label),
      description: sanitizeTerminalText(presentation.description),
      searchText: sanitizeTerminalText(presentation.searchText),
      selected: initial.has(tool.name) && !presentation.disabled,
      disabled: presentation.disabled,
      disabledReason: presentation.disabledReason ? sanitizeTerminalText(presentation.disabledReason) : undefined,
    };
  });
  for (const [index, name] of [...initial].entries()) {
    if (registeredNames.has(name)) continue;
    const label = sanitizeTerminalText(name);
    items.push({
      id: `discuss-tools-pending:${index}`,
      label,
      description: "pending registration · Retained and resolved before the next discuss session",
      searchText: `${label} pending registration retained next discuss session`,
      selected: true,
      disabled: true,
      disabledReason: "Not registered yet; Discuss mode will not activate it and will resolve it before the next session",
    });
  }
  const result = await runMultiSelect(ctx, {
    title: "Choose tools, then start Discuss mode",
    lines: [
      "Selected tools apply to this session and override defaultDiscussTools.",
      "edit, write, and update_plan stay blocked; bash stays limited to read-only commands.",
    ],
    items,
    enableSearch: true,
    viewportSize: 12,
    completionLabel: "Start discuss mode with selected tools",
    hint: "close",
    signal: options.signal,
    isCurrent: options.isCurrent,
  });
  if (result.kind !== "completed") return false;
  const names = result.selectedItemIds
    .map((id) => toolsByItemId.get(id)?.name)
    .filter((name): name is string => name !== undefined);
  await options.onStart(names);
  return true;
}

function settingsLines(settingsPath: string, notice: string | undefined) {
  return [
    `User settings · ${sanitizeTerminalText(settingsPath)}`,
    "Defaults apply when the next discuss session starts; /discuss tools overrides them per session.",
    ...(notice ? [sanitizeTerminalText(notice)] : []),
  ];
}

function invalidScreen(settingsPath: string, state: SettingsMenuState) {
  return {
    kind: "detail" as const,
    title: "Discuss Mode Settings · Read only",
    lines: [
      `Invalid settings file. Fix ${sanitizeTerminalText(settingsPath)} before saving.`,
      sanitizeTerminalText(state.reason ?? "The settings file is invalid."),
      ...(state.notice ? [sanitizeTerminalText(state.notice)] : []),
    ],
    hint: "back" as const,
  };
}

function defaultToolsValue(configured: string[] | undefined) {
  if (configured === undefined) return "Automatic safe built-ins";
  if (configured.length === 0) return "No optional tools";
  return `${configured.length} selected`;
}

function explicitToolNames(tools: readonly ToolInfo[], configured: string[] | undefined) {
  return configured === undefined ? defaultDiscussToolNames([...tools], undefined) : [...configured];
}

function defaultToolItems(
  tools: readonly ToolInfo[],
  configured: string[] | undefined,
  activeToolNames: ReadonlySet<string>,
  toolItemIds: ReadonlyMap<string, string>,
) {
  const selected = new Set(explicitToolNames(tools, configured));
  const availableNames = new Set(tools.map((tool) => tool.name));
  const items = tools.map((tool) => {
    const presentation = discussToolSelection(tool, activeToolNames, selected.has(tool.name));
    return {
      id: toolItemIds.get(tool.name) as string,
      selected: selected.has(tool.name),
      label: sanitizeTerminalText(presentation.label),
      description: sanitizeTerminalText(presentation.description),
      searchText: sanitizeTerminalText(presentation.searchText),
      disabled: presentation.disabled,
      disabledReason: presentation.disabledReason ? sanitizeTerminalText(presentation.disabledReason) : undefined,
    };
  });
  for (const [index, name] of (configured ?? []).entries()) {
    if (availableNames.has(name)) continue;
    const label = sanitizeTerminalText(name);
    items.push({
      id: `discuss-settings-pending:${index}`,
      label,
      description: "pending registration · Retained and resolved before the next discuss session",
      searchText: `${label} pending registration retained settings next discuss session`,
      selected: true,
      disabled: true,
      disabledReason: "Not registered yet; reset defaults to remove retained names",
    });
  }
  return items;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
