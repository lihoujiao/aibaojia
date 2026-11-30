import assert from "node:assert/strict";
import { after, test } from "node:test";
import { getPool, one } from "../lib/db";
import { createProduct, getActorByPhone } from "../lib/domain";
import {
  handleDeleteProductImage,
  handleGetProductDetail,
  handleListProductImages,
  handlePutProductDetail,
  handleReadProductImage,
  handleUploadProductImage,
} from "../lib/http/handlers";
import { PRODUCT_MEDIA_BYTE_MAX, PRODUCT_MEDIA_MAIN_MAX } from "../lib/rules";
import { authed, login, PHONES, readJson, tempDb } from "./helpers";

const ctxPromise = tempDb();
after(async () => (await ctxPromise).cleanup());

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function upload(productId: string, cookie: string | null, bytes: Buffer, kind: string, name = "a.png", type = "image/png") {
  const form = new FormData();
  form.set("kind", kind);
  form.set("file", new File([new Uint8Array(bytes)], name, { type }));
  const request = new Request(`http://local/api/products/${productId}/images`, { method: "POST", body: form });
  if (cookie) request.headers.set("cookie", cookie);
  return request;
}

test("所属商家可以上传多张主图并读回，其他商家、平台和未登录不能访问", async () => {
  await ctxPromise;
  const actorA = await getActorByPhone(PHONES.merchantA);
  const actorB = await getActorByPhone(PHONES.merchantB);
  assert.ok(actorA && actorB);
  const productA = await createProduct(actorA, { name: "图片苹果", baseUnitLabel: "斤" });
  const productB = await createProduct(actorB, { name: "图片梨", baseUnitLabel: "斤" });
  assert.equal(productA.ok, true);
  assert.equal(productB.ok, true);
  if (!productA.ok || !productB.ok) return;

  const cookieA = await login(PHONES.merchantA);
  const cookieB = await login(PHONES.merchantB);
  const platform = await login(PHONES.platform);
  const first = await readJson(await handleUploadProductImage(upload(productA.data.productId, cookieA, PNG, "main", "one.png"), productA.data.productId));
  const second = await readJson(await handleUploadProductImage(upload(productA.data.productId, cookieA, PNG, "main", "two.png"), productA.data.productId));
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const firstId = (first.body.data as { image: { id: string; kind: string; position: number } }).image.id;
  const secondId = (second.body.data as { image: { id: string; position: number } }).image.id;
  assert.equal((first.body.data as { image: { kind: string } }).image.kind, "main");
  assert.equal((first.body.data as { image: { position: number } }).image.position, 1);
  assert.equal((second.body.data as { image: { position: number } }).image.position, 2);
  assert.equal(JSON.stringify(first.body).includes("bytes"), false);

  const listed = await readJson(await handleListProductImages(authed(`/api/products/${productA.data.productId}/images`, cookieA), productA.data.productId));
  assert.equal(listed.status, 200);
  const images = (listed.body.data as { images: Array<{ id: string; kind: string }> }).images;
  assert.deepEqual(
    images.filter((image) => image.kind === "main").map((image) => image.id),
    [firstId, secondId],
  );

  const bytes = await handleReadProductImage(authed(`/api/product-images/${firstId}`, cookieA), firstId);
  assert.equal(bytes.status, 200);
  assert.equal(bytes.headers.get("content-type"), "image/png");
  assert.equal(bytes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), PNG);

  const outsider = await readJson(await handleListProductImages(authed(`/api/products/${productA.data.productId}/images`, cookieB), productA.data.productId));
  assert.equal(outsider.status, 403);
  const stolen = await handleReadProductImage(authed(`/api/product-images/${firstId}`, cookieB), firstId);
  assert.equal(stolen.status, 403);
  assert.equal((await stolen.json() as { ok: boolean }).ok, false);
  const planted = await readJson(await handleUploadProductImage(upload(productA.data.productId, cookieB, PNG, "main"), productA.data.productId));
  assert.equal(planted.status, 403);
  const removed = await readJson(await handleDeleteProductImage(authed(`/api/product-images/${firstId}`, cookieB, { method: "DELETE" }), firstId));
  assert.equal(removed.status, 403);
  const stillThere = await one<{ c: string }>(getPool(), "SELECT COUNT(*)::text AS c FROM product_images WHERE id = $1", [firstId]);
  assert.equal(stillThere?.c, "1");

  const anonymous = await readJson(await handleUploadProductImage(upload(productA.data.productId, null, PNG, "main"), productA.data.productId));
  assert.equal(anonymous.status, 401);
  const anonymousRead = await handleReadProductImage(new Request(`http://local/api/product-images/${firstId}`), firstId);
  assert.equal(anonymousRead.status, 401);

  const platformRead = await handleReadProductImage(authed(`/api/product-images/${firstId}`, platform), firstId);
  assert.equal(platformRead.status, 403);
  const platformList = await readJson(await handleListProductImages(authed(`/api/products/${productA.data.productId}/images`, platform), productA.data.productId));
  assert.equal(platformList.status, 403);

  const ownOther = await readJson(await handleListProductImages(authed(`/api/products/${productB.data.productId}/images`, cookieB), productB.data.productId));
  assert.equal(ownOther.status, 200);
  assert.deepEqual((ownOther.body.data as { images: unknown[] }).images, []);
});

test("详情图文只接受这个商品自己的详情图片", async () => {
  await ctxPromise;
  const actorA = await getActorByPhone(PHONES.merchantA);
  const actorB = await getActorByPhone(PHONES.merchantB);
  assert.ok(actorA && actorB);
  const productA = await createProduct(actorA, { name: "详情苹果", baseUnitLabel: "斤" });
  const productB = await createProduct(actorB, { name: "详情梨", baseUnitLabel: "斤" });
  assert.equal(productA.ok && productB.ok, true);
  if (!productA.ok || !productB.ok) return;
  const cookieA = await login(PHONES.merchantA);
  const cookieB = await login(PHONES.merchantB);
  const detailImage = await readJson(await handleUploadProductImage(upload(productA.data.productId, cookieA, PNG, "detail"), productA.data.productId));
  const mainImage = await readJson(await handleUploadProductImage(upload(productA.data.productId, cookieA, PNG, "main"), productA.data.productId));
  const foreign = await readJson(await handleUploadProductImage(upload(productB.data.productId, cookieB, PNG, "detail"), productB.data.productId));
  assert.equal(detailImage.status, 200);
  const detailId = (detailImage.body.data as { image: { id: string } }).image.id;
  const mainId = (mainImage.body.data as { image: { id: string } }).image.id;
  const foreignId = (foreign.body.data as { image: { id: string } }).image.id;

  const saved = await readJson(
    await handlePutProductDetail(
      authed(`/api/products/${productA.data.productId}/detail`, cookieA, {
        method: "PUT",
        body: { blocks: [{ type: "paragraph", text: "果园现摘" }, { type: "image", imageId: detailId }] },
      }),
      productA.data.productId,
    ),
  );
  assert.equal(saved.status, 200);
  const loaded = await readJson(await handleGetProductDetail(authed(`/api/products/${productA.data.productId}/detail`, cookieA), productA.data.productId));
  assert.equal(loaded.status, 200);
  assert.deepEqual((loaded.body.data as { blocks: unknown[] }).blocks, [
    { type: "paragraph", text: "果园现摘" },
    { type: "image", imageId: detailId },
  ]);

  const hidden = await readJson(await handleGetProductDetail(authed(`/api/products/${productA.data.productId}/detail`, cookieB), productA.data.productId));
  assert.equal(hidden.status, 403);
  const mixed = await readJson(
    await handlePutProductDetail(
      authed(`/api/products/${productA.data.productId}/detail`, cookieA, {
        method: "PUT",
        body: { blocks: [{ type: "image", imageId: foreignId }] },
      }),
      productA.data.productId,
    ),
  );
  assert.equal(mixed.status, 403);
  const mainInDetail = await readJson(
    await handlePutProductDetail(
      authed(`/api/products/${productA.data.productId}/detail`, cookieA, {
        method: "PUT",
        body: { blocks: [{ type: "image", imageId: mainId }] },
      }),
      productA.data.productId,
    ),
  );
  assert.equal(mainInDetail.status, 403);
  const unchanged = await readJson(await handleGetProductDetail(authed(`/api/products/${productA.data.productId}/detail`, cookieA), productA.data.productId));
  assert.equal((unchanged.body.data as { blocks: Array<{ type: string }> }).blocks[0]?.type, "paragraph");
});

test("非图片和超过待确认张数不会写入", async () => {
  await ctxPromise;
  const actor = await getActorByPhone(PHONES.merchantA);
  assert.ok(actor);
  const product = await createProduct(actor, { name: "限制苹果", baseUnitLabel: "斤" });
  assert.equal(product.ok, true);
  if (!product.ok) return;
  const cookie = await login(PHONES.merchantA);
  const text = await readJson(
    await handleUploadProductImage(upload(product.data.productId, cookie, Buffer.from("not an image"), "main", "note.txt", "text/plain"), product.data.productId),
  );
  assert.equal(text.status, 400);
  const huge = Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(PRODUCT_MEDIA_BYTE_MAX)]);
  const tooBig = await readJson(await handleUploadProductImage(upload(product.data.productId, cookie, huge, "main"), product.data.productId));
  assert.equal(tooBig.status, 400);
  for (let index = 0; index < PRODUCT_MEDIA_MAIN_MAX; index += 1) {
    const saved = await readJson(await handleUploadProductImage(upload(product.data.productId, cookie, PNG, "main", `${index}.png`), product.data.productId));
    assert.equal(saved.status, 200);
  }
  const extra = await readJson(await handleUploadProductImage(upload(product.data.productId, cookie, PNG, "main", "extra.png"), product.data.productId));
  assert.equal(extra.status, 400);
  assert.equal(extra.body.code, "IMAGE_LIMIT");
  const count = await one<{ c: string }>(getPool(), "SELECT COUNT(*)::text AS c FROM product_images WHERE product_id = $1", [product.data.productId]);
  assert.equal(count?.c, String(PRODUCT_MEDIA_MAIN_MAX));
});
