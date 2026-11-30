import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, test } from "node:test";
import { GET, POST } from "../app/api/cron/judge-due-timeouts/route";
import { exec, one } from "../lib/db";
import { createProduct, createQuote, createSku, getActorByPhone, placeOrder, receiveInbound } from "../lib/domain";
import { PHONES, tempDb } from "./helpers";

const ctxPromise = tempDb();
const secret = "cron-http-test-secret";

after(async () => {
  delete process.env.CRON_SECRET;
  await (await ctxPromise).cleanup();
});

test("真实 HTTP 路径拒绝错误鉴权，正确秘密才执行一次释放", async () => {
  await ctxPromise;
  const actor = await getActorByPhone(PHONES.merchantA);
  if (!actor) throw new Error("缺少示例商家");
  const pool = (await import("../lib/db")).getPool();
  const product = await createProduct(actor, { name: "HTTP 定时青菜", baseUnitLabel: "斤" });
  assert.equal(product.ok, true);
  if (!product.ok) return;
  const sku = await createSku(actor, { productId: product.data.productId, specName: "散装" });
  assert.equal(sku.ok, true);
  if (!sku.ok) return;
  const unit = await one<{ id: string }>(pool, "SELECT id FROM product_units WHERE product_id = $1 AND is_base", [product.data.productId]);
  assert.equal((await receiveInbound(actor, { skuId: sku.data.id, unitId: unit!.id, qty: 9 })).ok, true);
  assert.equal((await createQuote(actor, {
    skuId: sku.data.id,
    floorPriceCents: 80,
    validFrom: new Date(Date.now() - 60_000).toISOString(),
    validUntil: new Date(Date.now() + 86_400_000).toISOString(),
  })).ok, true);
  const order = await placeOrder(actor, { skuId: sku.data.id, unitId: unit!.id, qty: 4, buyerLabel: "HTTP 采购方", idempotencyKey: "cron-http" });
  assert.equal(order.ok, true);
  if (!order.ok) return;
  await exec(pool, "UPDATE orders SET timeout_at = NOW() - INTERVAL '1 minute' WHERE id = $1", [order.data.id]);
  const before = await reserved(order.data.id);
  const server = await listen();
  const base = `http://127.0.0.1:${server.port}/api/cron/judge-due-timeouts`;
  try {
    delete process.env.CRON_SECRET;
    const missing = await fetch(`${base}?secret=${secret}`);
    assert.equal(missing.status, 503);
    assert.equal((await missing.text()).includes(secret), false);
    assert.equal((await reserved(order.data.id)).status, "reserved");

    process.env.CRON_SECRET = secret;
    const wrong = await fetch(base, { method: "POST", headers: { authorization: "Bearer wrong-secret" } });
    assert.equal(wrong.status, 401);
    assert.equal((await wrong.text()).includes(secret), false);
    assert.equal((await reserved(order.data.id)).reserved_base, before.reserved_base);

    const accepted = await fetch(base, { method: "POST", headers: { authorization: `Bearer ${secret}` } });
    assert.equal(accepted.status, 200);
    const body = (await accepted.json()) as { ok: boolean; judged: Array<{ releasedBase: number }> };
    assert.equal(body.ok, true);
    assert.equal(body.judged[0]?.releasedBase, 4);
    assert.equal(JSON.stringify(body).includes(secret), false);
    const once = await reserved(order.data.id);
    assert.equal(once.status, "timed_out");
    assert.equal(once.reserved_base, before.reserved_base - 4);

    const repeated = await fetch(base, { headers: { authorization: `Bearer ${secret}` } });
    assert.equal(repeated.status, 200);
    assert.equal((await reserved(order.data.id)).reserved_base, once.reserved_base);
    const events = await one<{ c: string }>(pool, "SELECT COUNT(*)::text AS c FROM timeout_judge_events WHERE order_id = $1", [order.data.id]);
    assert.equal(events?.c, "1");
  } finally {
    await new Promise<void>((resolve, reject) => server.server.close((error) => (error ? reject(error) : resolve())));
  }
});

function listen(): Promise<{ server: Server; port: number }> {
  const server = createServer(async (req, res) => {
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value === "string") headers.set(key, value);
    }
    const request = new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers });
    const response = req.method === "POST" ? await POST(request) : await GET(request);
    res.statusCode = response.status;
    const payload = Buffer.from(await response.arrayBuffer());
    res.end(payload);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("测试 HTTP 端口不可用");
      resolve({ server, port: address.port });
    });
  });
}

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
