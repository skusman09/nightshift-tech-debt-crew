import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

const TRANSIENT_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_MAX_ATTEMPTS = 5;
const RENAME_BACKOFF_MS = 15;
const WAIT_BUFFER = new Int32Array(new SharedArrayBuffer(4));

let tmpCounter = 0;

function pauseSync(ms) {
  Atomics.wait(WAIT_BUFFER, 0, 0, ms);
}

function renameWithRetry(source, target) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      renameSync(source, target);
      return;
    } catch (error) {
      const retryable = TRANSIENT_RENAME_CODES.has(error?.code) && attempt < RENAME_MAX_ATTEMPTS;
      if (!retryable) {
        throw error;
      }
      pauseSync(RENAME_BACKOFF_MS * attempt);
    }
  }
}

/**
 * Atomically write JSON data to `file` using a sibling temp file, fsync, and
 * rename so a crash mid-write never leaves a truncated target file.
 *
 * @param {string} file
 * @param {unknown} data
 */
export function writeJsonAtomic(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  tmpCounter += 1;
  const tmpFile = `${file}.${process.pid}.${tmpCounter}.tmp`;
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  let fd;
  try {
    fd = openSync(tmpFile, "w");
    writeFileSync(fd, payload, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameWithRetry(tmpFile, file);
  } catch (error) {
    if (fd !== undefined) {
      closeSync(fd);
    }
    if (existsSync(tmpFile)) {
      unlinkSync(tmpFile);
    }
    throw error;
  }
}

/**
 * Crash-safe checkpoint store backed by atomic JSON writes and an optional
 * append-only JSONL history log.
 *
 * @param {{ file: string, historyFile?: string|null }} options
 */
export function createStateStore({ file, historyFile = null }) {
  let cached = null;

  function read() {
    if (!existsSync(file)) {
      cached = null;
      return { state: null, recovery: null };
    }
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      cached = parsed;
      return { state: parsed, recovery: null };
    } catch (error) {
      const backup = `${file}.corrupt-${Date.now()}`;
      try {
        renameWithRetry(file, backup);
      } catch {
        // Leave the unreadable file in place if moving it aside fails.
      }
      cached = null;
      return {
        state: null,
        recovery: `checkpoint ${file} was unreadable (${error.message}); starting fresh`,
      };
    }
  }

  function write(nextState) {
    writeJsonAtomic(file, nextState);
    cached = nextState;
    return cached;
  }

  function mutate(updater) {
    const current = cached ?? read().state;
    const nextState = updater(current);
    return write(nextState);
  }

  function snapshot() {
    return cached;
  }

  function appendHistory(entry) {
    if (!historyFile) {
      return;
    }
    mkdirSync(dirname(historyFile), { recursive: true });
    const record = { timestamp: new Date().toISOString(), ...entry };
    appendFileSync(historyFile, `${JSON.stringify(record)}\n`, "utf8");
  }

  return { read, write, mutate, snapshot, appendHistory };
}
