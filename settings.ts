import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const DISCUSS_MODE_SETTINGS_FILE = "pi-discuss-mode.json";
const MAX_SETTINGS_BYTES = 64 * 1024;

export interface DiscussModeSettings {
  defaultDiscussTools?: string[];
}

export interface DiscussModeSettingsPatch {
  defaultDiscussTools?: readonly string[] | null;
}

export type DiscussModeSettingsLoadResult =
  | { kind: "missing"; notice?: string }
  | { kind: "invalid"; reason: string; notice?: string }
  | { kind: "loaded"; settings: DiscussModeSettings; notice?: string };

export interface UpdateDiscussModeSettingsOptions {
  settingsPath?: string;
  signal?: AbortSignal;
}

type SettingsDocument = Record<string, unknown>;

const mutationQueues = new Map<string, Promise<void>>();

export function discussModeSettingsPath(): string {
  return join(getAgentDir(), DISCUSS_MODE_SETTINGS_FILE);
}

export function normalizeDiscussModeSettings(value: unknown): DiscussModeSettings | undefined {
  if (!isSettingsDocument(value)) return undefined;
  const settings: DiscussModeSettings = {};
  if (Object.hasOwn(value, "defaultDiscussTools")) {
    const defaultDiscussTools = normalizeToolNames(value.defaultDiscussTools);
    if (!defaultDiscussTools) return undefined;
    settings.defaultDiscussTools = defaultDiscussTools;
  }
  return settings;
}

function normalizeToolNames(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  if (!value.every((item): item is string => typeof item === "string" && item.trim().length > 0)) return undefined;
  return Array.from(new Set(value));
}

function isSettingsDocument(value: unknown): value is SettingsDocument {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readDocument(
  settingsPath: string,
): Promise<
  | { kind: "missing" }
  | { kind: "invalid"; reason: string }
  | { kind: "loaded"; document: SettingsDocument; settings: DiscussModeSettings }
> {
  let handle;
  try {
    handle = await open(settingsPath, constants.O_RDONLY);
  } catch (error) {
    if (isNotFound(error)) return { kind: "missing" };
    return { kind: "invalid", reason: formatError(error) };
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return { kind: "invalid", reason: "The settings path is not a file." };
    if (info.size > MAX_SETTINGS_BYTES) {
      return { kind: "invalid", reason: `The settings file exceeds ${MAX_SETTINGS_BYTES} bytes.` };
    }
    const text = await handle.readFile({ encoding: "utf8" });
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      return { kind: "invalid", reason: `Invalid JSON: ${formatError(error)}` };
    }
    const settings = normalizeDiscussModeSettings(parsed);
    if (!settings) {
      return { kind: "invalid", reason: "Expected a JSON object with an optional defaultDiscussTools string array." };
    }
    return { kind: "loaded", document: parsed as SettingsDocument, settings };
  } catch (error) {
    return { kind: "invalid", reason: formatError(error) };
  } finally {
    await handle.close().catch(() => {});
  }
}

export async function readDiscussModeSettings(
  settingsPath = discussModeSettingsPath(),
): Promise<DiscussModeSettingsLoadResult> {
  const result = await readDocument(settingsPath);
  if (result.kind === "missing") return { kind: "missing" };
  if (result.kind === "invalid") return { kind: "invalid", reason: result.reason };
  return { kind: "loaded", settings: result.settings };
}

export async function updateDiscussModeSettings(
  patch: DiscussModeSettingsPatch,
  options: UpdateDiscussModeSettingsOptions = {},
): Promise<DiscussModeSettings> {
  const settingsPath = options.settingsPath ?? discussModeSettingsPath();
  const run = async () => {
    if (options.signal?.aborted) throw new Error("Settings update was aborted.");
    const result = await readDocument(settingsPath);
    if (result.kind === "invalid") {
      throw new Error(`The settings file is invalid; refusing to overwrite it: ${result.reason}`);
    }
    const document: SettingsDocument = result.kind === "loaded" ? { ...result.document } : {};
    if (patch.defaultDiscussTools === null) {
      delete document.defaultDiscussTools;
    } else if (patch.defaultDiscussTools !== undefined) {
      const names = normalizeToolNames([...patch.defaultDiscussTools]);
      if (!names) throw new Error("defaultDiscussTools must be an array of non-empty strings.");
      document.defaultDiscussTools = names;
    }
    const settings = normalizeDiscussModeSettings(document);
    if (!settings) throw new Error("The updated settings are invalid.");
    await writeDocument(settingsPath, document, options.signal);
    return settings;
  };
  const previous = mutationQueues.get(settingsPath) ?? Promise.resolve();
  const queued = previous.catch(() => {}).then(run);
  const tracked = queued.then(
    () => {},
    () => {},
  );
  mutationQueues.set(settingsPath, tracked);
  try {
    return await queued;
  } finally {
    if (mutationQueues.get(settingsPath) === tracked) mutationQueues.delete(settingsPath);
  }
}

async function writeDocument(settingsPath: string, document: SettingsDocument, signal?: AbortSignal) {
  const directory = dirname(settingsPath);
  await mkdir(directory, { recursive: true });
  if (signal?.aborted) throw new Error("Settings update was aborted.");
  const temporaryPath = join(directory, `.${process.pid}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporaryPath, `${JSON.stringify(document, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    if (signal?.aborted) throw new Error("Settings update was aborted.");
    await rename(temporaryPath, settingsPath);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
