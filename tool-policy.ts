import type { ToolInfo } from "@earendil-works/pi-coding-agent";

export const SAFE_DISCUSS_TOOLS = ["read", "bash", "grep", "find", "ls"] as const;

// Read-only mode: these tools stay blocked even when named in the config file.
export const HARD_BLOCKED_DISCUSS_TOOLS = new Set(["edit", "write", "update_plan"]);

export type DiscussModeToolPolicy = "read-only" | "limited" | "user-opt-in" | "blocked";
export type DiscussModeToolAvailability = "available" | "inactive" | "hidden" | "model-only" | "unsupported";

function hasNativeToolSource(tool: ToolInfo) {
  const path = tool.sourceInfo?.path;
  return path === `builtin:${tool.name}` || path === `<builtin:${tool.name}>`;
}

export function isBuiltinDiscussTool(tool: ToolInfo) {
  const source = tool.sourceInfo;
  if (source?.source !== "builtin") return false;
  return !source.path || (hasNativeToolSource(tool) && tool.exposure !== "model-only");
}

export function classifyDiscussTool(tool: ToolInfo): DiscussModeToolPolicy {
  if (!tool.sourceInfo?.source) return "blocked";
  if (!isBuiltinDiscussTool(tool)) return "user-opt-in";
  if (HARD_BLOCKED_DISCUSS_TOOLS.has(tool.name)) return "blocked";
  if (tool.name === "bash") return "limited";
  return (SAFE_DISCUSS_TOOLS as readonly string[]).includes(tool.name) ? "read-only" : "blocked";
}

export function canSelectDiscussTool(tool: ToolInfo) {
  return classifyDiscussTool(tool) !== "blocked";
}

/** Pi's active set is model declaration, not the complete callable registry. */
export function discussToolAvailability(
  tool: ToolInfo,
  activeNames: ReadonlySet<string>,
  route: "selection" | "model" | "nested" = "selection",
): DiscussModeToolAvailability {
  switch (tool.exposure) {
    case "hidden":
      return "hidden";
    case "model-only":
      if (route === "nested") return "model-only";
      return activeNames.has(tool.name) ? "available" : "inactive";
    case "codemode":
    case "deferred":
      if (route !== "model") return "available";
      return activeNames.has(tool.name) ? "available" : "inactive";
    case undefined: // Older Pi versions exposed only directly active tools.
    case "direct":
      return activeNames.has(tool.name) ? "available" : "inactive";
    default:
      return "unsupported";
  }
}

export function compareDiscussTools(left: ToolInfo, right: ToolInfo) {
  const leftBuiltin = isBuiltinDiscussTool(left);
  const rightBuiltin = isBuiltinDiscussTool(right);
  if (leftBuiltin !== rightBuiltin) return leftBuiltin ? -1 : 1;
  return left.name.localeCompare(right.name);
}

function toolSourceLabel(tool: ToolInfo) {
  const sourceInfo = tool.sourceInfo;
  const source = `${sourceInfo.scope}/${sourceInfo.source}`;
  return sourceInfo.path ? `${source} ${sourceInfo.path}` : source;
}

export function discussToolPolicyLabel(tool: ToolInfo) {
  const policy = classifyDiscussTool(tool);
  if (policy === "read-only") return "built-in read-only";
  if (policy === "limited") return "built-in limited";
  if (policy === "blocked") return tool.sourceInfo?.source ? "blocked by Discuss-mode policy" : "policy metadata unavailable";
  return `user opt-in: ${toolSourceLabel(tool)}`;
}

export function discussToolSelection(tool: ToolInfo, activeNames: ReadonlySet<string>, retained: boolean) {
  const availability = discussToolAvailability(tool, activeNames);
  const policyBlocked = !canSelectDiscussTool(tool);
  let unavailable: string | undefined;
  switch (availability) {
    case "inactive":
      unavailable = "Not active in Pi; Discuss mode will not activate it";
      if (retained) unavailable += "; retained and resolved before the next discuss session";
      break;
    case "hidden":
      unavailable = "Hidden in Pi; retained selection cannot enable it";
      break;
    case "unsupported":
      unavailable = "Unsupported tool exposure; Discuss mode cannot enable it";
      break;
  }
  const policy =
    (policyBlocked ? undefined : unavailable) ??
    [
      discussToolPolicyLabel(tool),
      ...(tool.exposure === "codemode" || tool.exposure === "deferred" ? ["callable via other tools"] : []),
      ...(tool.exposure === "model-only" ? ["model calls only"] : []),
    ].join(" · ");
  const description = tool.description ?? "No description available";
  const disabledReason = policyBlocked ? "Blocked by Discuss-mode policy" : unavailable;
  let label = tool.name;
  if (policyBlocked) label = `${tool.name} — blocked by Discuss policy`;
  else if (availability === "inactive") label = `${tool.name} — inactive in Pi`;
  return {
    label,
    description: `${policy} · ${description}`,
    searchText: `${policy} ${description}`,
    disabled: disabledReason !== undefined,
    disabledReason,
  };
}

export function unique(values: string[]) {
  return Array.from(new Set(values));
}

export function defaultDiscussToolNames(tools: ToolInfo[], configuredNames: string[] | undefined) {
  if (configuredNames !== undefined) return unique(configuredNames);
  const safe = new Set<string>(SAFE_DISCUSS_TOOLS);
  return tools.filter((tool) => isBuiltinDiscussTool(tool) && safe.has(tool.name)).map((tool) => tool.name);
}

export function filterAvailableDiscussToolNames(
  names: readonly string[],
  tools: ToolInfo[],
  activeNames: ReadonlySet<string> = new Set(tools.map((tool) => tool.name)),
) {
  const availableNames = new Set(
    tools
      .filter((tool) => canSelectDiscussTool(tool) && discussToolAvailability(tool, activeNames) === "available")
      .map((tool) => tool.name),
  );
  return unique([...names].filter((name) => availableNames.has(name)));
}

/** Effective allowlist for a discuss session: selectable, available, and never hard-blocked. */
export function resolveDiscussPolicyToolNames(
  desiredNames: readonly string[],
  tools: ToolInfo[],
  activeNames: ReadonlySet<string>,
) {
  const selected = new Set(desiredNames);
  const hardBlocked = HARD_BLOCKED_DISCUSS_TOOLS;
  return tools
    .filter(
      (tool) =>
        selected.has(tool.name) &&
        !hardBlocked.has(tool.name) &&
        canSelectDiscussTool(tool) &&
        discussToolAvailability(tool, activeNames) === "available",
    )
    .map((tool) => tool.name);
}

/** Fallback when the tool registry is unavailable: still honor hard blocks and the desired names. */
export function fallbackDiscussPolicyToolNames(desiredNames: readonly string[]) {
  return unique([...desiredNames].filter((name) => !HARD_BLOCKED_DISCUSS_TOOLS.has(name)));
}

export function canRunToolInDiscuss(toolName: string, allowedNames: ReadonlySet<string>) {
  if (HARD_BLOCKED_DISCUSS_TOOLS.has(toolName)) return false;
  return allowedNames.has(toolName);
}

export function snapshotDiscussSelectedNames(
  tools: ToolInfo[],
  selection: { selectedToolNames?: string[]; defaultDiscussTools?: string[] },
) {
  const names =
    selection.selectedToolNames === undefined
      ? defaultDiscussToolNames(tools, selection.defaultDiscussTools)
      : unique(selection.selectedToolNames);
  return new Set(names);
}
