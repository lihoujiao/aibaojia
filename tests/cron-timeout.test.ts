import assert from "node:assert/strict";
import { after, test } from "node:test";
import { one, exec } from "../lib/db";
import { createProduct, createQuote, createSku, getActorByPhone, placeOrder, receiveInbound } from "../lib/domain";
import { handleJudgeDueTimeouts } from "../lib/cron-timeout";
import { PHONES, tempDb } from "./helpers";

const ctxPromise = tempDb();
const secret = "cron-test-secret";
const endpoint = "http://local/api/cron/judge-due-timeouts";

after(async () => {
  delete process.env.CRON_SECRET;
  await (await ctxPromise).cleanup();
});

test("鉴权缺失或错误时不释放预占，正确和重复调用只释放一次", async () => {
  await ctxPromise;
  const actor = await getActorByPhone(PHONES.merchantA);
  if (!actor) throw new Error("缺少示例商家");
  const pool = (await import("../lib/db")).getPool();
  const product = await createProduct(actor, { name: "定时入口青菜", baseUnitLabel: "斤" });
  assert.equal(product.ok, true);
  if (!product.ok) return;
  const sku = await createSku(actor, { productId: product.data.productId, specName: "散装" });
  assert.equal(sku.ok, true);
  if (!sku.ok) return;
  const unit = await one<{ id: string }>(pool, "SELECT id FROM product_units WHERE product_id = $1 AND is_base", [product.data.productId]);
  assert.equal((await receiveInbound(actor, { skuId: sku.data.id, unitId: unit!.id, qty: 12 })).ok, true);
  assert.equal((await createQuote(actor, {
    skuId: sku.data.id,
    floorPriceCents: 100,
    validFrom: new Date(Date.now() - 60_000).toISOString(),
    validUntil: new Date(Date.now() + 86_400_000).toISOString(),
  })).ok, true);
  const order = await placeOrder(actor, { skuId: sku.data.id, unitId: unit!.id, qty: 6, buyerLabel: "入口采购方", idempotencyKey: "cron-due" });
  assert.equal(order.ok, true);
  if (!order.ok) return;
  await exec(pool, "UPDATE orders SET timeout_at = NOW() - INTERVAL '1 minute' WHERE id = $1", [order.data.id]);
  const before = await reserved(order.data.id);

  delete process.env.CRON_SECRET;
  const missing = await handleJudgeDueTimeouts(new Request(`${endpoint}?secret=${secret}`));
  assert.equal(missing.status, 503);
  const missingText = await missing.text();
  assert.equal(missingText.includes(secret), false);
  assert.equal((await reserved(order.data.id)).reserved_base, before.reserved_base);
  assert.equal((await reserved(order.data.id)).status, "reserved");

  process.env.CRON_SECRET = secret;
  const wrong = await handleJudgeDueTimeouts(new Request(endpoint, { headers: { authorization: "Bearer wrong-secret" } }));
  assert.equal(wrong.status, 401);
  assert.equal((await wrong.text()).includes(secret), false);
  assert.equal((await reserved(order.data.id)).status, "reserved");

  const queryOnly = await handleJudgeDueTimeouts(new Request(`${endpoint}?cron_secret=${secret}`));
  assert.equal(queryOnly.status, 401);
  assert.equal((await reserved(order.data.id)).status, "reserved");

  const [first, second] = await Promise.all([
    handleJudgeDueTimeouts(new Request(endpoint, { method: "POST", headers: { authorization: `Bearer ${secret}` } })),
    handleJudgeDueTimeouts(new Request(endpoint, { headers: { authorization: `Bearer ${secret}` } })),
  ]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const once = await reserved(order.data.id);
  assert.equal(once.status, "timed_out");
  assert.equal(once.reserved_base, before.reserved_base - 6);

  const repeated = await handleJudgeDueTimeouts(new Request(endpoint, { method: "POST", headers: { authorization: `Bearer ${secret}` } }));
  assert.equal(repeated.status, 200);
  const finalState = await reserved(order.data.id);
  assert.equal(finalState.reserved_base, once.reserved_base);
  const events = await one<{ c: string }>(pool, "SELECT COUNT(*)::text AS c FROM timeout_judge_events WHERE order_id = $1", [order.data.id]);
  assert.equal(events?.c, "1");
});

async function reserved(orderId: string): Promise<{ status: string; reserved_base: number }> {
  const pool = (await import("../lib/db")).getPool();
  const row = await one<{ status: string; reserved_base: number }>(
    pool,
    "SELECT o.status, i.reserved_base FROM orders o JOIN inventory i ON i.sku_id = o.sku_id WHERE o.id = $1",
    [orderId],
  );
  if (!row) throw new Error("订单不存在");
  return row;
}
