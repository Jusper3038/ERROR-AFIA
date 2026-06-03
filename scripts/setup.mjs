import { spawn } from "node:child_process";
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";

delete process.env.NPM_CONFIG_OFFLINE;
delete process.env.npm_config_offline;

const nodeModulesPath = join(process.cwd(), "node_modules");
const packageLockPath = join(process.cwd(), "package-lock.json");
const projectCachePath = join(process.cwd(), ".npm-cache");

if (existsSync(nodeModulesPath)) {
  const backupPath = join(process.cwd(), `node_modules.partial.${Date.now()}`);
  console.log(`Moving existing node_modules to ${backupPath}`);
  renameSync(nodeModulesPath, backupPath);
}

const npmArgs = [
  existsSync(packageLockPath) ? "ci" : "install",
  "--offline=false",
  "--prefer-offline=false",
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
  "--cache",
  projectCachePath,
  ...process.argv.slice(2),
];
const npmExecPath = process.env.npm_execpath;
const command = npmExecPath ? process.execPath : process.platform === "win32" ? "npm.cmd" : "npm";
const args = npmExecPath ? [npmExecPath, ...npmArgs] : npmArgs;
const useShell = !npmExecPath && process.platform === "win32";

const child = spawn(
  command,
  args,
  {
    env: {
      ...process.env,
      NPM_CONFIG_OFFLINE: "false",
      npm_config_offline: "false",
      NPM_CONFIG_CACHE: projectCachePath,
      npm_config_cache: projectCachePath,
    },
    shell: useShell,
    stdio: "inherit",
  },
);

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }

  process.exit(code ?? 1);
});
