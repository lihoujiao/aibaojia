import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { LOCAL_DEV_DATABASE_URL, allowsDemoSeed, resolveDatabaseLaunch } from "../lib/launch-env";

const injected = "postgres://quoteapp@127.0.0.1:5432/injected_only";

test("生产启动保留已注入的数据库地址，缺失时失败且不回落到示例库", () => {
  const kept = resolveDatabaseLaunch("start", { NODE_ENV: "production", DATABASE_URL: injected });
  assert.equal(kept.ok, true);
  if (kept.ok) assert.equal(kept.databaseUrl, injected);
  const missing = resolveDatabaseLaunch("start", { NODE_ENV: "production" });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.match(missing.message, /不会连接本地或示例库/);
  const unsetMode = resolveDatabaseLaunch("start", {});
  assert.equal(unsetMode.ok, false);
});

test("开发和重置只在非生产且未注入时使用本机示例库", () => {
  const devKept = resolveDatabaseLaunch("dev", { NODE_ENV: "development", DATABASE_URL: injected });
  assert.equal(devKept.ok, true);
  if (devKept.ok) assert.equal(devKept.databaseUrl, injected);
  const devFallback = resolveDatabaseLaunch("dev", { NODE_ENV: "development" });
  assert.equal(devFallback.ok, true);
  if (devFallback.ok) assert.equal(devFallback.databaseUrl, LOCAL_DEV_DATABASE_URL);
  const resetFallback = resolveDatabaseLaunch("reset", { NODE_ENV: "development" });
  assert.equal(resetFallback.ok, true);
  if (resetFallback.ok) assert.equal(resetFallback.databaseUrl, LOCAL_DEV_DATABASE_URL);
  const remote = resolveDatabaseLaunch("reset", { NODE_ENV: "development", DATABASE_URL: "postgres://quoteapp@remote.invalid:5432/not-local" });
  assert.equal(remote.ok, false);
  if (!remote.ok) assert.match(remote.message, /不会连接已注入的远端库/);
  assert.equal(allowsDemoSeed({ NODE_ENV: "production" }), false);
  assert.equal(allowsDemoSeed({ NODE_ENV: "development" }), true);
});

test("生产环境的开发和重置命令在连接前退出", () => {
  const reset = runLaunch("reset", { NODE_ENV: "production", DATABASE_URL: "postgres://quoteapp@127.0.0.1:1/do-not-connect" });
  assert.equal(reset.status, 1);
  assert.match(reset.stderr, /不会连接或修改生产库/);
  assert.equal(reset.stderr.includes("ECONNREFUSED"), false);

  const dev = runLaunch("dev", { NODE_ENV: "production", DATABASE_URL: injected });
  assert.equal(dev.status, 1);
  assert.match(dev.stderr, /不能使用本地示例库/);

  const start = runLaunch("start", { NODE_ENV: "production" }, ["DATABASE_URL"]);
  assert.equal(start.status, 1);
  assert.match(start.stderr, /不会连接本地或示例库/);

  const direct = spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/reset-db.ts"], {
    encoding: "utf8",
    env: { ...process.env, DATABASE_URL: "postgres://quoteapp@remote.invalid:5432/not-local", NODE_ENV: "development" },
  });
  assert.equal(direct.status, 1);
  assert.match(direct.stderr ?? "", /不会连接已注入的远端库/);
  assert.equal((direct.stderr ?? "").includes("getaddrinfo"), false);
});

function runLaunch(mode: string, values: Record<string, string>, remove: string[] = []) {
  const env = { ...process.env };
  for (const key of remove) delete env[key];
  Object.assign(env, values);
  const result = spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/run-with-database.ts", mode], {
    encoding: "utf8",
    env,
  });
  return { status: result.status, stderr: result.stderr ?? "" };
}
