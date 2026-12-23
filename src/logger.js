import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

function redactText(text, secrets) {
  let clean = String(text ?? "");
  for (const secret of secrets) {
    if (secret !== "") {
      clean = clean.replaceAll(secret, "[REDACTED]");
    }
  }
  return clean;
}

/**
 * Create a synchronous, timestamped append-only logger so every step,
 * handoff, and recovery is persisted to disk even if the process is killed.
 *
 * @param {{ file?: string, mirror?: boolean, redactValues?: string[] }} [options]
 */
export function createLogger({ file, mirror = false, redactValues = [] } = {}) {
  const secrets = [...redactValues];
  if (process.env.SONAR_TOKEN) {
    secrets.push(process.env.SONAR_TOKEN);
  }
  if (file) {
    mkdirSync(dirname(file), { recursive: true });
  }

  function emit(level, message) {
    const safeMessage = redactText(message, secrets);
    const line = `${new Date().toISOString()} [${level}] ${safeMessage}\n`;
    if (file) {
      appendFileSync(file, line, "utf8");
    }
    if (mirror) {
      process.stdout.write(line);
    }
    return line;
  }

  return {
    info(stage, message) {
      return emit("INFO", `[${stage}] ${message}`);
    },
    warn(stage, message) {
      return emit("WARN", `[${stage}] ${message}`);
    },
    error(stage, message) {
      return emit("ERROR", `[${stage}] ${message}`);
    },
    handoff(from, to, message) {
      return emit("HANDOFF", `${from} -> ${to}: ${message}`);
    },
    recovery(message) {
      return emit("RECOVERY", message);
    },
  };
}
