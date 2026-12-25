import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { normalizeDiscussModeSettings, readDiscussModeSettings, updateDiscussModeSettings } from "./settings";

const dirs: string[] = [];

async function tempSettingsPath() {
  const dir = await mkdtemp(join(tmpdir(), "pi-discuss-mode-settings-"));
  dirs.push(dir);
  return join(dir, "pi-discuss-mode.json");
}

afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop() as string, { recursive: true, force: true });
});

test("normalize accepts an empty object", () => {
  expect(normalizeDiscussModeSettings({})).toEqual({});
});

test("normalize dedupes defaultDiscussTools in first-seen order", () => {
  expect(normalizeDiscussModeSettings({ defaultDiscussTools: ["read", "read", "bash"] })).toEqual({
    defaultDiscussTools: ["read", "bash"],
  });
});

test("normalize keeps an explicit empty allowlist", () => {
  expect(normalizeDiscussModeSettings({ defaultDiscussTools: [] })).toEqual({ defaultDiscussTools: [] });
});

test("normalize rejects non-array, empty-string, and non-object values", () => {
  expect(normalizeDiscussModeSettings({ defaultDiscussTools: "read" })).toBeUndefined();
  expect(normalizeDiscussModeSettings({ defaultDiscussTools: ["read", ""] })).toBeUndefined();
  expect(normalizeDiscussModeSettings({ defaultDiscussTools: [42] })).toBeUndefined();
  expect(normalizeDiscussModeSettings([])).toBeUndefined();
  expect(normalizeDiscussModeSettings("read")).toBeUndefined();
});

test("read returns missing when the file does not exist", async () => {
  const path = await tempSettingsPath();
  expect(await readDiscussModeSettings(path)).toEqual({ kind: "missing" });
});

test("read returns invalid for malformed JSON", async () => {
  const path = await tempSettingsPath();
  await writeFile(path, "{not json", "utf8");
  const result = await readDiscussModeSettings(path);
  expect(result.kind).toBe("invalid");
});

test("update writes defaultDiscussTools and preserves unknown keys", async () => {
  const path = await tempSettingsPath();
  await writeFile(path, JSON.stringify({ theme: "dark" }), "utf8");
  const saved = await updateDiscussModeSettings({ defaultDiscussTools: ["read", "web_search"] }, { settingsPath: path });
  expect(saved).toEqual({ defaultDiscussTools: ["read", "web_search"] });
  const raw = JSON.parse(await readFile(path, "utf8"));
  expect(raw.theme).toBe("dark");
  expect(raw.defaultDiscussTools).toEqual(["read", "web_search"]);
  expect(await readDiscussModeSettings(path)).toEqual({
    kind: "loaded",
    settings: { defaultDiscussTools: ["read", "web_search"] },
  });
});

test("update with null removes defaultDiscussTools", async () => {
  const path = await tempSettingsPath();
  await updateDiscussModeSettings({ defaultDiscussTools: ["read"] }, { settingsPath: path });
  const saved = await updateDiscussModeSettings({ defaultDiscussTools: null }, { settingsPath: path });
  expect(saved).toEqual({});
  const raw = JSON.parse(await readFile(path, "utf8"));
  expect(raw).toEqual({});
});

test("update refuses to overwrite an invalid settings file", async () => {
  const path = await tempSettingsPath();
  await writeFile(path, "{not json", "utf8");
  await expect(
    updateDiscussModeSettings({ defaultDiscussTools: ["read"] }, { settingsPath: path }),
  ).rejects.toThrow();
  expect(await readFile(path, "utf8")).toBe("{not json");
});
