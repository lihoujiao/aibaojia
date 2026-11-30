import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDatabaseLaunch, type LaunchMode } from "../lib/launch-env";

const mode = process.argv[2];
if (mode !== "dev" && mode !== "start" && mode !== "reset") {
  console.error("用法: dev、start 或 reset");
  process.exit(1);
}

const decision = resolveDatabaseLaunch(mode as LaunchMode, process.env);
if (!decision.ok) {
  console.error(decision.message);
  process.exit(1);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
const tsxBin = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
const env = { ...process.env, DATABASE_URL: decision.databaseUrl };
const command =
  mode === "reset"
    ? { bin: process.execPath, args: [tsxBin, path.join(root, "scripts", "reset-db.ts")] }
    : {
        bin: process.execPath,
        args: [nextBin, mode, "--hostname", "0.0.0.0", "--port", "43123"],
      };

const child = spawn(command.bin, command.args, { cwd: root, env, stdio: "inherit" });
child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
