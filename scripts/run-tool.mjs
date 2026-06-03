import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const [toolName, ...toolArgs] = process.argv.slice(2);

if (!toolName) {
  console.error("Usage: node scripts/run-tool.mjs <tool> [...args]");
  process.exit(1);
}

const binName = process.platform === "win32" ? `${toolName}.cmd` : toolName;
const localBinPath = join(process.cwd(), "node_modules", ".bin", binName);

const run = (command, args, options = {}) =>
  new Promise((resolve) => {
    const child = spawn(command, args, {
      stdio: "inherit",
      shell: process.platform === "win32",
      ...options,
    });

    child.on("exit", (code, signal) => {
      if (signal) {
        resolve({ code: 1, signal });
        return;
      }

      resolve({ code: code ?? 1, signal: null });
    });
  });

if (!existsSync(localBinPath)) {
  console.log(`Missing local ${toolName}. Installing project dependencies first...`);

  const setup = await run(process.execPath, [join("scripts", "setup.mjs")], {
    env: {
      ...process.env,
      NPM_CONFIG_OFFLINE: "false",
      npm_config_offline: "false",
    },
  });

  if (setup.code !== 0 || !existsSync(localBinPath)) {
    console.error("");
    console.error(`Could not install or find ${toolName}.`);
    console.error("If npm reports certificate errors, retry with:");
    console.error("  npm run setup -- --strict-ssl=false");
    process.exit(setup.code || 1);
  }
}

const result = await run(localBinPath, toolArgs);
process.exit(result.code);
