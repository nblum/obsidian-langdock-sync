import { isLanguagePreference, isStoredIssue } from "./i18n.ts";
import type { Issue, LanguagePreference } from "./i18n.ts";
import { supportedAttachmentExtensions } from "./file-formats.ts";

export interface PropertyFilter {
  property: string;
  value: string;
}

export interface FolderMapping {
  path: string;
  folderId: string;
}

export const syncIntervals = [0, 15, 30, 60, 120] as const;

export interface Settings {
  folderMappings: FolderMapping[];
  excludedFolders: string[];
  automatic: boolean;
  syncIntervalMinutes: typeof syncIntervals[number];
  propertyFilters: PropertyFilter[];
  attachmentExtensions: string;
}

export interface SyncStatus {
  lastSuccess: string | null;
  issues: (Issue | string)[];
  consecutiveFailures: number;
}

export type SyncLogRun = { kind: "automatic" | "manual" } | { kind: "file"; path: string };
export type SyncLogEntry = SyncLogRun & { completedAt: string; issues: Issue[] };

export const apiKeySecretId = "langdock-api";
export const emptyStatus: SyncStatus = { lastSuccess: null, issues: [], consecutiveFailures: 0 };
export const syncLogLimit = 50;

export function isClassificationValue(value: string): boolean {
  return Boolean(value.trim()) && value !== "unclassified";
}

export function hasClassificationApproval(filters: readonly PropertyFilter[]): boolean {
  return filters.some(({ property, value }) => property === "classification" && isClassificationValue(value));
}

export function isSyncFailure(issue: Issue | string): boolean {
  if (typeof issue === "string") return Boolean(issue.trim());
  return issue.key !== "errors.staleRun" && issue.key !== "errors.indexPending"
    && issue.key !== "errors.classificationRequired" && issue.key !== "errors.settingsSave"
    && issue.key !== "errors.statusSave" && issue.key !== "errors.keyMigration";
}

export function isVisiblePath(path: string): boolean {
  return path.split("/").every((part) => part.length > 0 && !part.startsWith("."));
}

export function isWithinFolder(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}

export function isExcludedPath(path: string, excludedFolders: readonly string[]): boolean {
  return excludedFolders.some((folder) => isWithinFolder(path, folder));
}

export function isLangdockId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/[^a-zA-Z0-9_-]/u.test(value);
}

export function findFolderMapping(
  path: string, mappings: readonly FolderMapping[], excludedFolders: readonly string[] = [],
): FolderMapping | undefined {
  if (isExcludedPath(path, excludedFolders)) return undefined;
  let best: FolderMapping | undefined;
  for (const mapping of mappings) {
    if (mapping.path === "/" || path.startsWith(`${mapping.path}/`)) {
      if (!best || best.path === "/" || mapping.path.length > best.path.length) {
        best = mapping;
      }
    }
  }
  return best;
}

function readFolderMappings(values: Record<string, unknown>): FolderMapping[] {
  const mappings = new Map<string, FolderMapping>();
  const legacyId = isLangdockId(values.folderId) ? values.folderId : "";
  const entries: unknown[] = Array.isArray(values.folderMappings) ? values.folderMappings
    : Array.isArray(values.folders) ? values.folders.map((path: unknown) => ({ path, folderId: legacyId })) : [];
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const { path, folderId } = entry as Record<string, unknown>;
    if (typeof path !== "string" || (path !== "/" && !isVisiblePath(path)) || mappings.has(path)) continue;
    mappings.set(path, { path, folderId: isLangdockId(folderId) ? folderId : "" });
  }
  return [...mappings.values()];
}

function readFolderExclusions(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set((value as unknown[]).filter((path): path is string => typeof path === "string"
    && path.split("/").every((part) => part.length > 0 && part !== "." && part !== "..")))];
}

function parseAttachmentExtensions(value: string): string {
  const entries = value.split(",").map((entry) => entry.trim().toLowerCase().replace(/^\./u, ""));
  const supported = entries.filter((entry) => supportedAttachmentExtensions.includes(entry));
  return [...new Set(supported)].join(",");
}

function isPropertyFilter(value: unknown): value is PropertyFilter {
  if (typeof value !== "object" || value === null) return false;
  const { property, value: expected } = value as Record<string, unknown>;
  return typeof property === "string" && !!property.trim() && typeof expected === "string" && !!expected.trim();
}

function isSyncTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isSyncLogEntry(value: unknown): value is SyncLogEntry {
  if (typeof value !== "object" || value === null) return false;
  const { kind, path, completedAt, issues } = value as Record<string, unknown>;
  return (kind === "automatic" || kind === "manual" || (kind === "file" && typeof path === "string"))
    && isSyncTimestamp(completedAt) && Array.isArray(issues) && issues.length > 0
    && (issues as unknown[]).every((issue) => typeof issue !== "string" && isStoredIssue(issue));
}

export function readData(data: unknown): {
  settings: Settings;
  status: SyncStatus;
  syncLog: SyncLogEntry[];
  targetNames: Map<string, string>;
  legacySecretId: string | null;
  language: LanguagePreference;
  introductionSeen: boolean;
  showNoteSyncButton: boolean;
} {
  const values = typeof data === "object" && data !== null ? data as Record<string, unknown> : {};
  const folderMappings = readFolderMappings(values);
  const assignedIds = new Set(folderMappings.map(({ folderId }) => folderId).filter(Boolean));
  const targetNames = new Map<string, string>();
  if (typeof values.targetNames === "object" && values.targetNames !== null) {
    for (const [id, name] of Object.entries(values.targetNames)) {
      if (assignedIds.has(id) && typeof name === "string" && name.trim()) targetNames.set(id, name);
    }
  }
  const propertyFilters = Array.isArray(values.propertyFilters) && (values.propertyFilters as unknown[]).every(isPropertyFilter)
    ? values.propertyFilters as PropertyFilter[] : [];
  const issues = Array.isArray(values.issues) ? (values.issues as unknown[]).filter(isStoredIssue)
    : typeof values.error === "string" ? [values.error] : [];
  const { consecutiveFailures } = values;
  return {
    settings: {
      folderMappings,
      excludedFolders: readFolderExclusions(values.excludedFolders),
      automatic: values.automatic === true && folderMappings.length > 0 && folderMappings.every(({ folderId }) => !!folderId),
      syncIntervalMinutes: syncIntervals.find((minutes) => minutes === values.syncIntervalMinutes) ?? 0,
      propertyFilters,
      attachmentExtensions: typeof values.attachmentExtensions === "string"
        ? parseAttachmentExtensions(values.attachmentExtensions) : "",
    },
    targetNames,
    legacySecretId: typeof values.secretId === "string" ? values.secretId : null,
    language: isLanguagePreference(values.language) ? values.language : "auto",
    introductionSeen: values.introductionSeen === true,
    showNoteSyncButton: values.showNoteSyncButton !== false,
    syncLog: Array.isArray(values.syncLog) ? (values.syncLog as unknown[]).filter(isSyncLogEntry).slice(0, syncLogLimit) : [],
    status: {
      lastSuccess: isSyncTimestamp(values.lastSuccess) ? values.lastSuccess : null,
      issues,
      // Older versions saved the last run's issues without a failure count.
      consecutiveFailures: typeof consecutiveFailures === "number"
        && Number.isSafeInteger(consecutiveFailures) && consecutiveFailures >= 0
        ? consecutiveFailures : Number(issues.some(isSyncFailure)),
    },
  };
}
