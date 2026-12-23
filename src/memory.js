import { existsSync, readFileSync } from "node:fs";
import { FileMemoryStore } from "@future-agi/omega-memory";
import { writeJsonAtomic } from "./state.js";

const FALLBACK_BACKEND = "json-fallback";
const MEMORY_SCOPE = "global";
const MEMORY_IMPORTANCE = 0.8;

/**
 * Detect Windows symlink permission errors thrown by FileMemoryStore when
 * creating lock symlinks without Developer Mode or elevated privileges.
 */
export function isSymlinkEpermError(error) {
  if (!error) {
    return false;
  }
  const message = String(error.message ?? "");
  const code = String(error.code ?? "");
  if (code === "EPERM" && (/symlink/i.test(message) || process.platform === "win32")) {
    return true;
  }
  return /\bEPERM\b/i.test(message) && /symlink/i.test(message);
}

function readFallbackFile(file) {
  if (!existsSync(file)) {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed?.backend === FALLBACK_BACKEND && Array.isArray(parsed.records)) {
      return parsed.records;
    }
  } catch {
    return null;
  }
  return null;
}

function toRecordView(record) {
  return {
    content: record.content,
    tags: Array.isArray(record.tags) ? record.tags : [],
    createdAt: record.createdAt ?? new Date().toISOString(),
  };
}

/**
 * Wrap `@future-agi/omega-memory`'s `FileMemoryStore` with a Windows-safe
 * fallback: if symlink creation fails with `EPERM`, transparently switch to
 * atomic JSON persistence so unattended Windows runs never crash.
 *
 * @param {{ file: string, logger?: { warn?: Function, info?: Function } }} options
 * @param {{ storeFactory?: (file: string) => { load: Function, put: Function, list: Function } }} [deps]
 */
export function createMemoryStore(
  { file, logger },
  { storeFactory = (path) => new FileMemoryStore(path) } = {}
) {
  const siblingFallback = `${file}.fallback.json`;
  let mode = "omega-file";
  let omegaStore = null;
  let fallbackTarget = file;
  let fallbackRecords = [];
  let warnedFallback = false;

  function activateFallback(reason) {
    if (mode !== FALLBACK_BACKEND) {
      fallbackTarget =
        existsSync(file) && readFallbackFile(file) === null ? siblingFallback : file;
    }
    mode = FALLBACK_BACKEND;
    if (!warnedFallback) {
      warnedFallback = true;
      logger?.warn?.(
        "MEMORY",
        `FileMemoryStore unavailable (${reason}); falling back to atomic JSON at ${fallbackTarget}`
      );
    }
  }

  function persistFallback() {
    writeJsonAtomic(fallbackTarget, {
      version: 1,
      backend: FALLBACK_BACKEND,
      records: fallbackRecords,
    });
  }

  async function load() {
    const primaryFallback = readFallbackFile(file);
    if (primaryFallback !== null) {
      fallbackTarget = file;
      fallbackRecords = primaryFallback;
      mode = FALLBACK_BACKEND;
      return fallbackRecords;
    }
    const secondaryFallback = readFallbackFile(siblingFallback);
    if (secondaryFallback !== null) {
      fallbackTarget = siblingFallback;
      fallbackRecords = secondaryFallback;
      mode = FALLBACK_BACKEND;
      return fallbackRecords;
    }

    try {
      omegaStore = storeFactory(file);
      await omegaStore.load();
      const loaded = await omegaStore.list(MEMORY_SCOPE);
      fallbackRecords = loaded.map(toRecordView);
      return fallbackRecords;
    } catch (error) {
      if (!isSymlinkEpermError(error)) {
        throw error;
      }
      activateFallback(error.code || "EPERM symlink");
      return fallbackRecords;
    }
  }

  async function put(fact) {
    const entry = {
      scope: MEMORY_SCOPE,
      content: JSON.stringify(fact),
      tags: ["night-shift", String(fact?.outcome ?? "note")],
      importance: MEMORY_IMPORTANCE,
    };

    if (mode !== FALLBACK_BACKEND) {
      try {
        if (!omegaStore) {
          omegaStore = storeFactory(file);
          await omegaStore.load();
        }
        const saved = await omegaStore.put(entry);
        const view = toRecordView(saved ?? entry);
        fallbackRecords.push(view);
        return view;
      } catch (error) {
        if (!isSymlinkEpermError(error)) {
          throw error;
        }
        activateFallback(error.code || "EPERM symlink");
      }
    }

    const view = toRecordView({ ...entry, createdAt: new Date().toISOString() });
    fallbackRecords.push(view);
    persistFallback();
    return view;
  }

  async function list() {
    if (mode !== FALLBACK_BACKEND && omegaStore) {
      try {
        const records = await omegaStore.list(MEMORY_SCOPE);
        fallbackRecords = records.map(toRecordView);
        return fallbackRecords;
      } catch (error) {
        if (!isSymlinkEpermError(error)) {
          throw error;
        }
        activateFallback(error.code || "EPERM symlink");
      }
    }
    return [...fallbackRecords];
  }

  return {
    load,
    put,
    list,
    get mode() {
      return mode;
    },
    get fallbackPath() {
      return fallbackTarget;
    },
  };
}
