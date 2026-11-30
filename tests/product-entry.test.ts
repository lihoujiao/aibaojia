import assert from "node:assert/strict";
import { after, test } from "node:test";
import { getPool, one } from "../lib/db";
import { getActorByPhone } from "../lib/domain";
import { handleCreateSku, handleGetSku, handleListSkus, handleUpdateSku, handleUploadProductImage } from "../lib/http/handlers";
import { authed, login, PHONES, readJson, tempDb } from "./helpers";

const ctxPromise = tempDb();
after(async () => (await ctxPromise).cleanup());

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function create(cookie: string, body: Record<string, unknown>) {
  return authed("/api/skus", cookie, { method: "POST", body });
}

function patch(cookie: string | null, skuId: string, body: Record<string, unknown>) {
  const request = authed(`/api/skus/${skuId}`, cookie ?? "", { method: "PATCH", body });
  if (!cookie) request.headers.delete("cookie");
  return request;
}

test("条码可以不填、可以重复，也不按格式拒绝", async () => {
  await ctxPromise;
  const cookie = await login(PHONES.merchantA);
  const first = await readJson(await handleCreateSku(create(cookie, { productName: "条码苹果", specName: "一级", unitLabel: "斤", barcode: "货-001" })));
  const second = await readJson(await handleCreateSku(create(cookie, { productName: "条码梨", specName: "一级", unitLabel: "斤", barcode: "货-001" })));
  const blank = await readJson(await handleCreateSku(create(cookie, { productName: "无条码菜", specName: "把", unitLabel: "把", barcode: "  " })));
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(blank.status, 200);
  const firstSku = first.body.data as { id: string; barcode: string | null; productId: string };
  assert.equal(typeof firstSku.productId, "string");
  assert.ok(firstSku.productId);
  assert.equal(firstSku.barcode, "货-001");
  assert.equal((second.body.data as { barcode: string | null }).barcode, "货-001");
  assert.equal((blank.body.data as { barcode: string | null }).barcode, null);
  const listed = await readJson(await handleListSkus(authed("/api/skus", cookie)));
  const row = (listed.body.data as { skus: Array<{ id: string; barcode: string | null; mainImageId: string | null }> }).skus.find((item) => item.id === firstSku.id);
  assert.equal(row?.barcode, "货-001");
  assert.equal(row?.mainImageId, null);
  const form = new FormData();
  form.set("kind", "main");
  form.set("file", new File([new Uint8Array(PNG)], "a.png", { type: "image/png" }));
  const upload = new Request(`http://local/api/products/${firstSku.productId}/images`, { method: "POST", body: form });
  upload.headers.set("cookie", cookie);
  assert.equal((await handleUploadProductImage(upload, firstSku.productId)).status, 200);
  const withImage = await readJson(await handleListSkus(authed("/api/skus", cookie)));
  const imaged = (withImage.body.data as { skus: Array<{ id: string; mainImageId: string | null }> }).skus.find((item) => item.id === firstSku.id);
  assert.ok(imaged?.mainImageId);
  const platform = await login(PHONES.platform);
  const hidden = await readJson(await handleListSkus(authed("/api/skus", platform)));
  const platformRow = (hidden.body.data as { skus: Array<{ id: string; mainImageId: string | null }> }).skus.find((item) => item.id === firstSku.id);
  assert.equal(platformRow?.mainImageId, null);
  const tooLong = "货".repeat(65);
  const rejected = await readJson(await handleCreateSku(create(cookie, { productName: "超长条码", specName: "一级", unitLabel: "斤", barcode: tooLong })));
  assert.equal(rejected.status, 400);
  const count = await one<{ c: string }>(getPool(), "SELECT COUNT(*)::text AS c FROM products WHERE name = '超长条码'");
  assert.equal(count?.c, "0");
});

test("商品页底价新增报价，不填不产生报价，再次填写不改写旧报价", async () => {
  await ctxPromise;
  const cookie = await login(PHONES.merchantA);
  const other = await login(PHONES.merchantB);
  const from = new Date(Date.now() - 60_000).toISOString();
  const until = new Date(Date.now() + 86_400_000).toISOString();
  const bare = await readJson(await handleCreateSku(create(cookie, { productName: "无底价果", specName: "一级", unitLabel: "斤" })));
  assert.equal(bare.status, 200);
  const bareId = (bare.body.data as { id: string }).id;
  const bareDetail = await readJson(await handleGetSku(authed(`/api/skus/${bareId}`, cookie), bareId));
  assert.equal((bareDetail.body.data as { effective: unknown }).effective, null);

  const priced = await readJson(
    await handleCreateSku(create(cookie, { productName: "有底价果", specName: "一级", unitLabel: "斤", barcode: "88001", floorPriceYuan: "6.80", validFrom: from, validUntil: until })),
  );
  assert.equal(priced.status, 200);
  const sku = priced.body.data as { id: string; barcode: string; onHand: number };
  assert.equal(sku.barcode, "88001");
  assert.equal(sku.onHand, 0);
  const detail = await readJson(await handleGetSku(authed(`/api/skus/${sku.id}`, cookie), sku.id));
  const effective = (detail.body.data as { effective: { floorPriceCents: number; platformPriceCents: number; commissionBps: number } | null; quotes: Array<{ floorPriceCents: number; note: string | null }> }).effective;
  assert.equal(effective?.floorPriceCents, 680);
  assert.equal(effective?.commissionBps, 500);
  assert.equal(effective?.platformPriceCents, 714);

  const badDate = await readJson(
    await handleCreateSku(create(cookie, { productName: "坏日期果", specName: "一级", unitLabel: "斤", floorPriceYuan: "1.00", validFrom: until, validUntil: from })),
  );
  assert.equal(badDate.status, 400);
  const missing = await one<{ c: string }>(getPool(), "SELECT COUNT(*)::text AS c FROM products WHERE name = '坏日期果'");
  assert.equal(missing?.c, "0");

  const renamed = await readJson(
    await handleUpdateSku(patch(cookie, sku.id, { productName: "改名果", specName: "二级", unitLabel: "箱", barcode: "88002" }), sku.id),
  );
  assert.equal(renamed.status, 200);
  const renamedSku = renamed.body.data as { productName: string; specName: string; unitLabel: string; barcode: string; onHand: number };
  assert.equal(renamedSku.productName, "改名果");
  assert.equal(renamedSku.specName, "二级");
  assert.equal(renamedSku.unitLabel, "箱");
  assert.equal(renamedSku.barcode, "88002");
  assert.equal(renamedSku.onHand, 0);
  const still = await readJson(await handleGetSku(authed(`/api/skus/${sku.id}`, cookie), sku.id));
  assert.equal((still.body.data as { effective: { floorPriceCents: number } }).effective.floorPriceCents, 680);

  const laterFrom = new Date(Date.now() - 30_000).toISOString();
  const again = await readJson(
    await handleUpdateSku(patch(cookie, sku.id, { productName: "改名果", specName: "二级", unitLabel: "箱", barcode: "88002", floorPriceYuan: "8.00", validFrom: laterFrom, validUntil: until }), sku.id),
  );
  assert.equal(again.status, 200);
  const after = await readJson(await handleGetSku(authed(`/api/skus/${sku.id}`, cookie), sku.id));
  const afterData = after.body.data as { effective: { floorPriceCents: number; platformPriceCents: number }; quotes: Array<{ floorPriceCents: number }> };
  assert.equal(afterData.effective.floorPriceCents, 800);
  assert.equal(afterData.effective.platformPriceCents, 840);
  assert.equal(afterData.quotes.some((quote) => quote.floorPriceCents === 680), true);
  assert.equal(afterData.quotes.some((quote) => quote.floorPriceCents === 800), true);

  const actor = await getActorByPhone(PHONES.merchantB);
  assert.ok(actor);
  const denied = await readJson(await handleUpdateSku(patch(other, sku.id, { productName: "越权", specName: "二级", unitLabel: "箱", barcode: "999" }), sku.id));
  assert.equal(denied.status, 403);
  const anon = await readJson(await handleUpdateSku(patch(null, sku.id, { productName: "越权", specName: "二级", unitLabel: "箱" }), sku.id));
  assert.equal(anon.status, 401);
  const kept = await one<{ barcode: string }>(getPool(), "SELECT barcode FROM products WHERE name = '改名果'");
  assert.equal(kept?.barcode, "88002");
});
