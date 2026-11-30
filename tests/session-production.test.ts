import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { getSessionSecret, sessionClearCookie, sessionSetCookie, signSession } from "../lib/session";

test("生产缺少 SESSION_SECRET 时失败，不读取或写入本地文件", () => {
  const env = process.env as Record<string, string | undefined>;
  const previousEnv = env.NODE_ENV;
  const previousSecret = env.SESSION_SECRET;
  const cwd = process.cwd();
  const scratch = mkdtempSync(path.join(tmpdir(), "session-secret-"));
  const file = path.join(scratch, "data", "dev-session-secret");
  try {
    process.chdir(scratch);
    writeFileSync(path.join(scratch, "data-marker"), "keep", "utf8");
    env.NODE_ENV = "production";
    delete env.SESSION_SECRET;
    assert.throws(() => getSessionSecret(), /不会写入本地文件/);
    assert.equal(exists(file), false);

    env.SESSION_SECRET = "injected-session-secret";
    assert.equal(getSessionSecret(), "injected-session-secret");
    assert.equal(exists(file), false);

    env.NODE_ENV = "development";
    const devCookie = sessionSetCookie(signSession("user-demo", "injected-session-secret"));
    assert.equal(devCookie.includes("Secure"), false);
    env.NODE_ENV = "production";
    const prodCookie = sessionSetCookie(signSession("user-demo", "injected-session-secret"));
    const cleared = sessionClearCookie();
    assert.match(prodCookie, /Secure/);
    assert.match(cleared, /Secure/);
    assert.equal(prodCookie.includes("injected-session-secret"), false);
  } finally {
    process.chdir(cwd);
    rmSync(scratch, { recursive: true, force: true });
    if (previousEnv === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = previousEnv;
    if (previousSecret === undefined) delete env.SESSION_SECRET;
    else env.SESSION_SECRET = previousSecret;
  }
});

function exists(file: string): boolean {
  try {
    readFileSync(file);
    return true;
  } catch {
    return false;
  }
}
