/**
 * 商品主图和详情图文。
 * 张数、是否必填、图文是否算富文本，都是待确认，见 PRODUCT_MEDIA_NOTES。
 * 字节存在应用已有的 PostgreSQL，不新建对象存储。
 * 读取和修改都只允许所属供货方。平台和集团仍可按原规则看商品名称、库存和报价，但不能拿图片。
 */
import { randomBytes } from "node:crypto";
import { exec, getPool, one, query, transaction } from "./db";
import {
  PRODUCT_MEDIA_BLOCK_MAX,
  PRODUCT_MEDIA_BYTE_MAX,
  PRODUCT_MEDIA_DETAIL_MAX,
  PRODUCT_MEDIA_MAIN_MAX,
  PRODUCT_MEDIA_PARAGRAPH_MAX,
} from "./rules";
import type { Actor, Err, Result } from "./types";

export type ProductImageKind = "main" | "detail";

export type ProductImageMeta = {
  id: string;
  productId: string;
  kind: ProductImageKind;
  position: number;
  contentType: "image/jpeg" | "image/png" | "image/webp";
  byteSize: number;
  createdAt: string;
};

export type DetailBlock = { type: "paragraph"; text: string } | { type: "image"; imageId: string };

type ImageRow = {
  id: string;
  product_id: string;
  merchant_id: string;
  kind: ProductImageKind;
  position: number;
  content_type: ProductImageMeta["contentType"];
  byte_size: number;
  created_at: Date | string;
};

const META_COLUMNS = "id, product_id, merchant_id, kind, position, content_type, byte_size, created_at";

function nid(prefix: string): string {
  return `${prefix}_${randomBytes(6).toString("hex")}`;
}

function fail(code: string, message: string, httpStatus: number): Err {
  return { ok: false, code, message, httpStatus };
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

function toMeta(row: ImageRow): ProductImageMeta {
  return {
    id: row.id,
    productId: row.product_id,
    kind: row.kind,
    position: row.position,
    contentType: row.content_type,
    byteSize: row.byte_size,
    createdAt: iso(row.created_at),
  };
}

export function sniffImage(bytes: Buffer): ProductImageMeta["contentType"] | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

async function ownProduct(actor: Actor, productId: string): Promise<Result<{ id: string; merchantId: string }>> {
  if (actor.role !== "merchant" || !actor.merchantId) {
    return fail("FORBIDDEN", "待确认：商品图片和详情图文只对所属供货方开放。", 403);
  }
  const product = await one<{ id: string; merchant_id: string }>(getPool(), "SELECT id, merchant_id FROM products WHERE id = $1", [productId]);
  if (!product) return fail("NOT_FOUND", "没有这个商品。", 404);
  if (product.merchant_id !== actor.merchantId) return fail("FORBIDDEN", "不能查看或修改其他商家的商品图片。", 403);
  return { ok: true, data: { id: product.id, merchantId: product.merchant_id } };
}

export async function listProductImages(actor: Actor, productId: string): Promise<Result<{ images: ProductImageMeta[] }>> {
  const owned = await ownProduct(actor, productId);
  if (!owned.ok) return owned;
  const rows = await query<ImageRow>(
    getPool(),
    `SELECT ${META_COLUMNS} FROM product_images WHERE product_id = $1 ORDER BY kind, position, created_at`,
    [productId],
  );
  return { ok: true, data: { images: rows.map(toMeta) } };
}

export async function readProductImage(
  actor: Actor,
  imageId: string,
): Promise<Result<{ contentType: ProductImageMeta["contentType"]; bytes: Buffer }>> {
  if (actor.role !== "merchant" || !actor.merchantId) {
    return fail("FORBIDDEN", "待确认：商品图片只对所属供货方开放。", 403);
  }
  const row = await one<{ content_type: ProductImageMeta["contentType"]; bytes: Buffer; merchant_id: string }>(
    getPool(),
    "SELECT content_type, bytes, merchant_id FROM product_images WHERE id = $1",
    [imageId],
  );
  if (!row) return fail("NOT_FOUND", "没有这张图片。", 404);
  if (row.merchant_id !== actor.merchantId) return fail("FORBIDDEN", "不能查看其他商家的商品图片。", 403);
  const bytes = Buffer.isBuffer(row.bytes) ? row.bytes : Buffer.from(row.bytes);
  return { ok: true, data: { contentType: row.content_type, bytes } };
}

export async function uploadProductImage(
  actor: Actor,
  productId: string,
  kind: unknown,
  bytes: Buffer,
): Promise<Result<{ image: ProductImageMeta }>> {
  if (kind !== "main" && kind !== "detail") return fail("INVALID_INPUT", "请标明这是主图还是详情图。", 400);
  if (bytes.length <= 0 || bytes.length > PRODUCT_MEDIA_BYTE_MAX) {
    return fail("INVALID_INPUT", "待确认：单张图片不超过 512 KB。", 400);
  }
  const contentType = sniffImage(bytes);
  if (!contentType) return fail("INVALID_INPUT", "待确认：只接受 JPEG、PNG、WebP。", 400);
  const owned = await ownProduct(actor, productId);
  if (!owned.ok) return owned;
  const limit = kind === "main" ? PRODUCT_MEDIA_MAIN_MAX : PRODUCT_MEDIA_DETAIL_MAX;
  const id = nid("img");
  let position = 1;
  try {
    await transaction(async (client) => {
      const locked = await one<{ merchant_id: string }>(client, "SELECT merchant_id FROM products WHERE id = $1 FOR UPDATE", [productId]);
      if (!locked || locked.merchant_id !== actor.merchantId) throw new Error("NOT_OWNER");
      const count = await one<{ c: string }>(
        client,
        "SELECT COUNT(*)::text AS c FROM product_images WHERE product_id = $1 AND kind = $2",
        [productId, kind],
      );
      if (Number(count?.c ?? 0) >= limit) throw new Error("LIMIT");
      const max = await one<{ pos: number | null }>(
        client,
        "SELECT MAX(position)::int AS pos FROM product_images WHERE product_id = $1 AND kind = $2",
        [productId, kind],
      );
      position = (max?.pos ?? 0) + 1;
      await exec(
        client,
        `INSERT INTO product_images (id, product_id, merchant_id, kind, position, content_type, byte_size, bytes, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
        [id, productId, actor.merchantId, kind, position, contentType, bytes.length, bytes],
      );
    });
  } catch (error) {
    if (error instanceof Error && error.message === "LIMIT") {
      const label = kind === "main" ? "主图" : "详情图片";
      return fail("IMAGE_LIMIT", `待确认：${label}最多 ${limit} 张。`, 400);
    }
    if (error instanceof Error && error.message === "NOT_OWNER") return fail("FORBIDDEN", "不能修改其他商家的商品图片。", 403);
    throw error;
  }
  const row = await one<ImageRow>(getPool(), `SELECT ${META_COLUMNS} FROM product_images WHERE id = $1`, [id]);
  if (!row) return fail("NOT_FOUND", "图片保存后没有读到。", 500);
  return { ok: true, data: { image: toMeta(row) } };
}

export async function deleteProductImage(actor: Actor, imageId: string): Promise<Result<{ deleted: true }>> {
  const owned = await readProductImage(actor, imageId);
  if (!owned.ok) return owned;
  await transaction(async (client) => {
    const row = await one<{ product_id: string; kind: ProductImageKind }>(
      client,
      "SELECT product_id, kind FROM product_images WHERE id = $1 AND merchant_id = $2 FOR UPDATE",
      [imageId, actor.merchantId],
    );
    if (!row) return;
    await exec(client, "DELETE FROM product_images WHERE id = $1 AND merchant_id = $2", [imageId, actor.merchantId]);
    if (row.kind === "detail") {
      const detail = await one<{ blocks: DetailBlock[] }>(client, "SELECT blocks FROM product_details WHERE product_id = $1 FOR UPDATE", [row.product_id]);
      if (detail) {
        const blocks = (Array.isArray(detail.blocks) ? detail.blocks : []).filter((block) => block.type !== "image" || block.imageId !== imageId);
        await exec(client, "UPDATE product_details SET blocks = $2::jsonb, updated_at = NOW() WHERE product_id = $1", [
          row.product_id,
          JSON.stringify(blocks),
        ]);
      }
    }
  });
  return { ok: true, data: { deleted: true } };
}

function cleanParagraph(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > PRODUCT_MEDIA_PARAGRAPH_MAX) return null;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 9 || code === 10 || code === 13) continue;
    if (code <= 31 || code === 127) return null;
  }
  return text;
}

export async function getProductDetail(actor: Actor, productId: string): Promise<Result<{ blocks: DetailBlock[]; updatedAt: string | null }>> {
  const owned = await ownProduct(actor, productId);
  if (!owned.ok) return owned;
  const row = await one<{ blocks: DetailBlock[]; updated_at: Date | string }>(
    getPool(),
    "SELECT blocks, updated_at FROM product_details WHERE product_id = $1 AND merchant_id = $2",
    [productId, actor.merchantId],
  );
  return { ok: true, data: { blocks: row?.blocks ?? [], updatedAt: row ? iso(row.updated_at) : null } };
}

export async function saveProductDetail(actor: Actor, productId: string, input: unknown): Promise<Result<{ blocks: DetailBlock[] }>> {
  const owned = await ownProduct(actor, productId);
  if (!owned.ok) return owned;
  if (!Array.isArray(input) || input.length > PRODUCT_MEDIA_BLOCK_MAX) {
    return fail("INVALID_INPUT", `待确认：详情最多 ${PRODUCT_MEDIA_BLOCK_MAX} 个文字或图片块。`, 400);
  }
  const blocks: DetailBlock[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object") return fail("INVALID_INPUT", "详情内容无法识别。", 400);
    const record = item as { type?: unknown; text?: unknown; imageId?: unknown };
    if (record.type === "paragraph") {
      const text = cleanParagraph(record.text);
      if (!text) return fail("INVALID_INPUT", `待确认：每一段文字需要有内容，且不超过 ${PRODUCT_MEDIA_PARAGRAPH_MAX} 个字。`, 400);
      blocks.push({ type: "paragraph", text });
    } else if (record.type === "image" && typeof record.imageId === "string") {
      blocks.push({ type: "image", imageId: record.imageId });
    } else {
      return fail("INVALID_INPUT", "待确认：详情只接受文字段落和已上传的详情图片。", 400);
    }
  }
  const images = await query<{ id: string }>(
    getPool(),
    "SELECT id FROM product_images WHERE product_id = $1 AND merchant_id = $2 AND kind = 'detail'",
    [productId, actor.merchantId],
  );
  const allowed = new Set(images.map((image) => image.id));
  if (blocks.some((block) => block.type === "image" && !allowed.has(block.imageId))) {
    return fail("FORBIDDEN", "详情里只能插入这个商品自己的详情图片。", 403);
  }
  await exec(
    getPool(),
    `INSERT INTO product_details (product_id, merchant_id, blocks, updated_at)
     VALUES ($1, $2, $3::jsonb, NOW())
     ON CONFLICT (product_id) DO UPDATE SET blocks = EXCLUDED.blocks, merchant_id = EXCLUDED.merchant_id, updated_at = NOW()`,
    [productId, actor.merchantId, JSON.stringify(blocks)],
  );
  return { ok: true, data: { blocks } };
}
