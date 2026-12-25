import type { ToolInfo } from "@earendil-works/pi-coding-agent";
import { expect, test } from "vitest";
import {
  canRunToolInDiscuss,
  canSelectDiscussTool,
  classifyDiscussTool,
  compareDiscussTools,
  defaultDiscussToolNames,
  discussToolAvailability,
  discussToolSelection,
  filterAvailableDiscussToolNames,
  resolveDiscussPolicyToolNames,
  snapshotDiscussSelectedNames,
} from "./tool-policy";

function tool(
  name: string,
  options: { builtin?: boolean; exposure?: ToolInfo["exposure"] } = {},
): ToolInfo {
  const builtin = options.builtin ?? true;
  return {
    name,
    description: `${name} tool`,
    parameters: {},
    exposure: options.exposure ?? "direct",
    sourceInfo: builtin
      ? { path: `builtin:${name}`, source: "builtin", scope: "user", origin: "package" }
      : { path: `/tmp/ext/${name}.ts`, source: "npm:@test/ext", scope: "user", origin: "package" },
  } as ToolInfo;
}

test("classifies safe built-ins, limited bash, blocked built-ins, and user-opt-in extensions", () => {
  expect(classifyDiscussTool(tool("read"))).toBe("read-only");
  expect(classifyDiscussTool(tool("grep"))).toBe("read-only");
  expect(classifyDiscussTool(tool("bash"))).toBe("limited");
  expect(classifyDiscussTool(tool("edit"))).toBe("blocked");
  expect(classifyDiscussTool(tool("write"))).toBe("blocked");
  expect(classifyDiscussTool(tool("update_plan"))).toBe("blocked");
  expect(classifyDiscussTool(tool("powershell"))).toBe("blocked");
  expect(classifyDiscussTool(tool("web_search", { builtin: false }))).toBe("user-opt-in");
  expect(canSelectDiscussTool(tool("edit"))).toBe(false);
  expect(canSelectDiscussTool(tool("web_search", { builtin: false }))).toBe(true);
});

test("hard-blocked tools can never run even when listed", () => {
  const allowed = new Set(["edit", "write", "update_plan", "read", "web_search"]);
  expect(canRunToolInDiscuss("edit", allowed)).toBe(false);
  expect(canRunToolInDiscuss("write", allowed)).toBe(false);
  expect(canRunToolInDiscuss("update_plan", allowed)).toBe(false);
  expect(canRunToolInDiscuss("read", allowed)).toBe(true);
  expect(canRunToolInDiscuss("web_search", allowed)).toBe(true);
  expect(canRunToolInDiscuss("web_fetch", allowed)).toBe(false);
});

test("defaultDiscussToolNames falls back to safe built-ins only when unconfigured", () => {
  const tools = [tool("read"), tool("bash"), tool("edit"), tool("powershell"), tool("web_search", { builtin: false })];
  expect(defaultDiscussToolNames(tools, undefined)).toEqual(["read", "bash"]);
  expect(defaultDiscussToolNames(tools, [])).toEqual([]);
  expect(defaultDiscussToolNames(tools, ["web_search", "web_search"])).toEqual(["web_search"]);
});

test("resolveDiscussPolicyToolNames filters hard-blocked, blocked, and unavailable tools", () => {
  const tools = [
    tool("read"),
    tool("bash"),
    tool("edit"),
    tool("web_search", { builtin: false }),
    tool("web_fetch", { builtin: false }),
  ];
  const active = new Set(["read", "bash", "edit", "web_search"]);
  const resolved = resolveDiscussPolicyToolNames(
    ["read", "bash", "edit", "web_search", "web_fetch", "ghost"],
    tools,
    active,
  );
  expect(resolved).toEqual(["read", "bash", "web_search"]);
});

test("availability mirrors Pi tool exposure", () => {
  const active = new Set(["read", "model_only_active"]);
  expect(discussToolAvailability(tool("read"), active)).toBe("available");
  expect(discussToolAvailability(tool("grep"), active)).toBe("inactive");
  expect(discussToolAvailability(tool("hidden", { exposure: "hidden" }), active)).toBe("hidden");
  expect(discussToolAvailability(tool("model_only_active", { exposure: "model-only" }), active)).toBe("available");
  expect(discussToolAvailability(tool("model_only_active", { exposure: "model-only" }), active, "nested")).toBe(
    "model-only",
  );
  expect(discussToolAvailability(tool("codemode_tool", { exposure: "codemode" }), active)).toBe("available");
  expect(discussToolAvailability(tool("codemode_tool", { exposure: "codemode" }), active, "model")).toBe("inactive");
});

test("filterAvailableDiscussToolNames keeps only selectable active tools", () => {
  const tools = [tool("read"), tool("edit"), tool("web_search", { builtin: false })];
  const active = new Set(["read", "edit", "web_search"]);
  expect(filterAvailableDiscussToolNames(["read", "edit", "web_search", "missing"], tools, active)).toEqual([
    "read",
    "web_search",
  ]);
});

test("selection presentation disables blocked and inactive tools", () => {
  const active = new Set(["read", "web_search"]);
  const blocked = discussToolSelection(tool("edit"), active, false);
  expect(blocked.disabled).toBe(true);
  expect(blocked.disabledReason).toBe("Blocked by Discuss-mode policy");
  const inactive = discussToolSelection(tool("grep"), active, false);
  expect(inactive.disabled).toBe(true);
  const available = discussToolSelection(tool("web_search", { builtin: false }), active, true);
  expect(available.disabled).toBe(false);
  expect(available.description).toContain("user opt-in");
});

test("compareDiscussTools orders built-ins before extensions", () => {
  const sorted = [tool("web_search", { builtin: false }), tool("read"), tool("bash")].sort(compareDiscussTools);
  expect(sorted.map((item) => item.name)).toEqual(["bash", "read", "web_search"]);
});

test("snapshotDiscussSelectedNames prefers session selection over configured default", () => {
  const tools = [tool("read"), tool("bash"), tool("web_search", { builtin: false })];
  expect([...snapshotDiscussSelectedNames(tools, { defaultDiscussTools: ["web_search"] })]).toEqual(["web_search"]);
  expect([...snapshotDiscussSelectedNames(tools, { selectedToolNames: ["read"], defaultDiscussTools: ["web_search"] })]).toEqual(
    ["read"],
  );
});
