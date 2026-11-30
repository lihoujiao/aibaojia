import assert from "node:assert/strict";
import { test } from "node:test";
import { one } from "../lib/db";
import { resetReady, ready } from "../lib/runtime";
import { seed } from "../lib/seed";
import { tempDb } from "./helpers";

test("生产空库不生成示例账号，也不删除随后写入的示例数据", async () => {
  const env = process.env as Record<string, string | undefined>;
  const previous = env.NODE_ENV;
  const db = await tempDb({ seed: false });
  try {
    env.NODE_ENV = "production";
    resetReady();
    await seed();
    await ready();
    const pool = (await import("../lib/db")).getPool();
    const empty = await one<{ c: string }>(pool, "SELECT COUNT(*)::text AS c FROM users");
    assert.equal(empty?.c, "0");
    const marker = await one<{ value: string }>(pool, "SELECT value FROM schema_meta WHERE key = 'demo_seed'");
    assert.equal(marker, null);

    env.NODE_ENV = "development";
    resetReady();
    await seed();
    const seeded = await one<{ c: string }>(pool, "SELECT COUNT(*)::text AS c FROM users");
    const demo = await one<{ c: string }>(pool, "SELECT COUNT(*)::text AS c FROM users WHERE phone = '13800000001'");
    assert.equal(Number(seeded?.c), 5);
    assert.equal(demo?.c, "1");

    env.NODE_ENV = "production";
    await seed();
    const still = await one<{ c: string }>(pool, "SELECT COUNT(*)::text AS c FROM users");
    assert.equal(still?.c, seeded?.c);
  } finally {
    if (previous === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = previous;
    await db.cleanup();
  }
});
