import { loadConfig } from "./config.js";
import { createLogger } from "./logger.js";
import { runShift } from "./crew/shift.js";

const args = process.argv.slice(2);

function optionValue(name) {
  const index = args.indexOf(name);
  if (index === -1 || index + 1 >= args.length) {
    throw new Error(`Missing value for ${name}`);
  }
  return args[index + 1];
}

async function main() {
  const config = loadConfig();
  const logger = createLogger({ file: config.paths.logFile, mirror: true });
  const options = {};
  if (args.includes("--once") || args.includes("--demo")) {
    options.once = true;
  }
  if (args.includes("--scan-only")) {
    options.scanOnly = true;
  }
  if (args.includes("--fresh")) {
    options.fresh = true;
  }
  if (args.includes("--cycles")) {
    options.maxCycles = Number.parseInt(optionValue("--cycles"), 10);
    if (!Number.isInteger(options.maxCycles) || options.maxCycles < 1) {
      throw new Error("--cycles requires a positive integer");
    }
  }
  await runShift(config, logger, options);
  logger.info("EXIT", "shift finished");
}

main().catch((error) => {
  process.stderr.write(`${error?.stack ?? String(error)}\n`);
  process.exit(1);
});
