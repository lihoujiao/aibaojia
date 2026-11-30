/**
 * 商家批量导入与对外报价表导出。
 * 已确认：导入表头、归属商家、http(s) 主图链接；对外表只出平台价；过期价不当作当前有效价；只处理本商家；导入不直接改库存。
 * 佣金比例有值时无法按商品落库，整店佣金也不在导入里改写。其余未锁定的取舍写在 CATALOG_EXCHANGE_NOTES。
 */
import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import ExcelJS from "exceljs";
import { exec, getPool, one, transaction } from "./db";
import { listSkus } from "./domain";
import { parseYuanToCents } from "./pricing";
import { sniffImage } from "./product-media";
import { CATALOG_EXCHANGE_NOTES, PRODUCT_MEDIA_BYTE_MAX, PRODUCT_MEDIA_MAIN_MAX } from "./rules";
import type { Actor } from "./types";

export type ImportError = { row: number; field: string; message: string };

export type ImportResult = {
  written: number;
  errors: ImportError[];
  notes: readonly string[];
};

export type CustomerQuoteRow = {
  商品标识: string;
  规格: string;
  单位: string;
  图片: string;
  平台价: string;
  可售状态: string;
  报价开始: string;
  报价结束: string;
};

export const IMPORT_HEADERS = ["归属商家", "商品名称", "商品图片", "规格", "单位", "条码", "底价", "佣金比例", "报价开始", "报价结束"] as const;

export type CatalogImageSource = (url: string) => Promise<Buffer>;

const IMAGE_LINK_MESSAGE = "商品图片只接受 http 或 https 链接，不支持 file:// 或表格里的嵌入图片。";
const IMAGE_PRIVATE_MESSAGE = "商品图片链接不能指向本机或内网地址。";
const COMMISSION_CELL_MESSAGE = "待确认：佣金比例目前只按整店保存。导入不能按这一行另存，也不会改写本店已有佣金。请清空这一格后再导入。";

export const CUSTOMER_QUOTE_HEADERS = ["商品标识", "规格", "单位", "图片", "平台价", "可售状态", "报价开始", "报价结束"] as const;

const CUSTOMER_FORBIDDEN = ["底价", "供货价", "佣金比例", "佣金", "进货价", "成本"];

const TEXT_MAX = 80;
const FILE_BYTE_MAX = 2 * 1024 * 1024;
const ROW_MAX = 500;

type PlannedImage = { contentType: "image/jpeg" | "image/png" | "image/webp"; bytes: Buffer };

type PlannedRow = {
  row: number;
  name: string;
  spec: string;
  unit: string;
  barcode: string | null;
  floorCents: number | null;
  from: Date | null;
  until: Date | null;
  imageUrls: string[];
  imageField: string;
  images: PlannedImage[];
};

function nid(prefix: string): string {
  return `${prefix}_${randomBytes(6).toString("hex")}`;
}

function cleanText(value: string, field: string, row: number, errors: ImportError[]): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    errors.push({ row, field, message: "待确认：本次建档仍需要商品名称、规格和单位。必填清单尚未锁定。" });
    return null;
  }
  if ([...trimmed].length > TEXT_MAX) {
    errors.push({ row, field, message: `待确认：${field}暂按最多 ${TEXT_MAX} 个字符保存，这不是已确认上限。` });
    return null;
  }
  for (let index = 0; index < trimmed.length; index += 1) {
    const code = trimmed.charCodeAt(index);
    if (code <= 31 || code === 127) {
      errors.push({ row, field, message: `${field}不能包含换行或控制字符。` });
      return null;
    }
  }
  return trimmed;
}

export function parseMerchantDate(input: string): Date | null {
  const text = input.trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const date = new Date(`${text}T00:00:00`);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(text)) {
    const [year, month, day] = text.split("/").map(Number);
    const date = new Date(year, month - 1, day, 0, 0, 0);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(text)) {
    const date = new Date(text.replace(" ", "T"));
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const date = new Date(text);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function headerKey(label: string): string | null {
  const text = label.trim();
  const aliases: Record<string, string> = {
    商品名称: "name",
    商品: "name",
    品名: "name",
    规格: "spec",
    单位: "unit",
    条码: "barcode",
    "底价（元）": "floor",
    底价: "floor",
    报价开始: "from",
    开始: "from",
    报价结束: "until",
    结束: "until",
    归属商家: "merchant",
    商家: "merchant",
    商家名称: "merchant",
    库存: "stock",
    商品图片: "image",
    图片: "image",
    类目: "category",
    品牌: "brand",
    供货价: "supply",
    进货价: "supply",
    采购成本: "cost",
    成本: "cost",
    佣金: "commission",
    佣金比例: "commissionRate",
    平台价: "platform",
    商品状态: "status",
    状态: "status",
    正价: "status",
    尾单: "status",
    零保: "status",
    上架: "status",
    下架: "status",
  };
  return aliases[text] ?? null;
}

function cellString(value: unknown): string {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "";
    const cents = Math.round(value * 100);
    if (Math.abs(value * 100 - cents) <= 1e-6) return (cents / 100).toFixed(Number.isInteger(value) ? 0 : 2);
    return String(value);
  }
  if (typeof value === "object") {
    if ("text" in value && value.text != null) return String(value.text);
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((part: { text?: string }) => part.text ?? "").join("");
    }
    if ("result" in value) return cellString(value.result);
  }
  return String(value);
}

export function parseCsv(text: string): string[][] {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
      continue;
    }
    if (char === ",") {
      row.push(cell);
      cell = "";
      continue;
    }
    if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      continue;
    }
    if (char !== "\r") cell += char;
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((item) => item.some((value) => value.trim() !== ""));
}

export function toCsv(headers: readonly string[], rows: string[][]): string {
  const lines = [headers, ...rows].map((line) => line.map(csvCell).join(","));
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function csvCell(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

function isPrivateIp(ip: string): boolean {
  const mapped = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  if (isIP(mapped) === 4) {
    const [a, b] = mapped.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  const lower = ip.toLowerCase();
  if (lower === "::" || lower === "::1") return true;
  if (lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("ff")) return true;
  return false;
}

function publicImageUrl(raw: string): URL | string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return IMAGE_LINK_MESSAGE;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return IMAGE_LINK_MESSAGE;
  if (url.username || url.password) return IMAGE_LINK_MESSAGE;
  if (!url.hostname) return IMAGE_LINK_MESSAGE;
  if (isIP(url.hostname) && isPrivateIp(url.hostname)) return IMAGE_PRIVATE_MESSAGE;
  return url;
}

export function splitImageLinks(input: string): { urls: string[] } | { error: string } {
  const text = input.trim();
  if (!text) return { urls: [] };
  const parts = text.split(/[;,；，]/).map((part) => part.trim()).filter((part) => part.length > 0);
  if (parts.length > PRODUCT_MEDIA_MAIN_MAX) return { error: `主图最多 ${PRODUCT_MEDIA_MAIN_MAX} 张。` };
  const urls: string[] = [];
  for (const part of parts) {
    const checked = publicImageUrl(part);
    if (typeof checked === "string") return { error: checked };
    urls.push(checked.toString());
  }
  return { urls };
}

async function assertPublicHost(url: URL): Promise<void> {
  if (isIP(url.hostname)) {
    if (isPrivateIp(url.hostname)) throw new Error(IMAGE_PRIVATE_MESSAGE);
    return;
  }
  let records: Array<{ address: string }>;
  try {
    records = await lookup(url.hostname, { all: true, verbatim: true });
  } catch {
    throw new Error("商品图片抓取失败。");
  }
  if (records.length === 0 || records.some((record) => isPrivateIp(record.address))) throw new Error(IMAGE_PRIVATE_MESSAGE);
}

async function readLimitedBody(response: Response): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > PRODUCT_MEDIA_BYTE_MAX) throw new Error("单张图片不超过 512 KB。");
  if (!response.body) throw new Error("商品图片抓取失败。");
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      total += step.value.byteLength;
      if (total > PRODUCT_MEDIA_BYTE_MAX) throw new Error("单张图片不超过 512 KB。");
      chunks.push(Buffer.from(step.value));
    }
  } finally {
    reader.releaseLock();
  }
  if (total <= 0) throw new Error("商品图片抓取失败。");
  return Buffer.concat(chunks);
}

export async function fetchCatalogImageBytes(raw: string): Promise<Buffer> {
  let current = publicImageUrl(raw);
  if (typeof current === "string") throw new Error(current);
  for (let hop = 0; hop <= 3; hop += 1) {
    await assertPublicHost(current);
    let response: Response;
    try {
      response = await fetch(current, {
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
        headers: { accept: "image/jpeg,image/png,image/webp,*/*" },
      });
    } catch (error) {
      if (error instanceof Error && (error.message === IMAGE_PRIVATE_MESSAGE || error.message.startsWith("商品图片") || error.message.startsWith("单张"))) {
        throw error;
      }
      throw new Error("商品图片抓取失败。");
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location || hop === 3) throw new Error("商品图片抓取失败。");
      const next = publicImageUrl(new URL(location, current).toString());
      if (typeof next === "string") throw new Error(next);
      current = next;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("商品图片抓取失败。");
    }
    return readLimitedBody(response);
  }
  throw new Error("商品图片抓取失败。");
}

async function loadRowImages(urls: string[], loadImage: CatalogImageSource): Promise<{ images: PlannedImage[] } | { error: string }> {
  const images: PlannedImage[] = [];
  for (const url of urls) {
    let bytes: Buffer;
    try {
      bytes = await loadImage(url);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message.startsWith("商品图片") || message.startsWith("单张") || message.startsWith("只接受") || message.startsWith("主图")) {
        return { error: message };
      }
      return { error: "商品图片抓取失败。" };
    }
    if (!Buffer.isBuffer(bytes) || bytes.length <= 0 || bytes.length > PRODUCT_MEDIA_BYTE_MAX) {
      return { error: "单张图片不超过 512 KB。" };
    }
    const contentType = sniffImage(bytes);
    if (!contentType) return { error: "只接受 JPEG、PNG、WebP。" };
    images.push({ contentType, bytes });
  }
  return { images };
}

export function customerSheetLeaksInternalPrice(headers: readonly string[], rows: string[][]): string[] {
  const hits: string[] = [];
  for (const header of headers) {
    if (CUSTOMER_FORBIDDEN.some((word) => header.includes(word))) hits.push(header);
  }
  // 只拦整格等于内部价格词的单元格。商品名称里的「成本」等字不是价格列，不能因此让整张表导出失败。
  for (const row of rows) {
    for (const cell of row) {
      const text = cell.trim();
      if (CUSTOMER_FORBIDDEN.some((word) => text === word)) hits.push(cell);
    }
  }
  return hits;
}

function planRows(actor: Actor, matrix: string[][]): { planned: PlannedRow[]; errors: ImportError[] } {
  const errors: ImportError[] = [];
  if (matrix.length === 0) {
    errors.push({ row: 1, field: "表头", message: "文件是空的。" });
    return { planned: [], errors };
  }
  const headers = matrix[0].map((header, index) => ({ key: headerKey(header), index, label: header.trim() }));
  const find = (key: string) => headers.find((header) => header.key === key);
  if (!find("name") || !find("spec") || !find("unit")) {
    errors.push({ row: 1, field: "表头", message: "表头需要包含商品名称、规格和单位。" });
    return { planned: [], errors };
  }
  if (matrix.length - 1 > ROW_MAX) {
    errors.push({ row: 1, field: "文件", message: `待确认：单次暂最多 ${ROW_MAX} 行，这不是已确认上限。` });
    return { planned: [], errors };
  }
  const planned: PlannedRow[] = [];
  for (let index = 1; index < matrix.length; index += 1) {
    const line = matrix[index];
    if (line.every((value) => value.trim() === "")) continue;
    const rowNumber = index + 1;
    const read = (key: string) => {
      const header = find(key);
      if (!header) return "";
      return (line[header.index] ?? "").trim();
    };
    const blocked: Array<[string, string, string]> = [
      ["stock", "库存", "待确认：导入不直接改库存，也不会生成入库单。请删掉库存值，到货后走采购入库。"],
      ["category", "类目", "待确认：类目还不是正式字段，本次不写入。"],
      ["brand", "品牌", "待确认：品牌还不是正式字段，本次不写入。"],
      ["supply", "供货价", "供货价、进货价不作为底价导入，本次不写入。"],
      ["cost", "成本", "成本不作为底价导入，本次不写入。"],
      ["commission", "佣金", COMMISSION_CELL_MESSAGE],
      ["platform", "平台价", "平台价不另存一份可改写标价。请填写底价和报价起止时间。"],
      ["status", "商品状态", "待确认：商品三态和上下架尚未接入，本次不导入，也不按这些值筛选。"],
    ];
    let blockedRow = false;
    for (const [key, field, message] of blocked) {
      if (read(key)) {
        errors.push({ row: rowNumber, field, message });
        blockedRow = true;
      }
    }
    const commissionHeader = find("commissionRate");
    const commissionText = read("commissionRate");
    if (commissionText) {
      errors.push({ row: rowNumber, field: commissionHeader?.label || "佣金比例", message: COMMISSION_CELL_MESSAGE });
      blockedRow = true;
    }
    const merchant = read("merchant");
    const merchantField = find("merchant")?.label || "归属商家";
    if (merchant && merchant !== actor.merchantName && merchant !== actor.merchantId) {
      errors.push({ row: rowNumber, field: merchantField, message: "不能导入其他商家的数据。" });
      blockedRow = true;
    }
    const imageField = find("image")?.label || "商品图片";
    const linked = splitImageLinks(read("image"));
    const imageUrls = "urls" in linked ? linked.urls : [];
    if ("error" in linked) {
      errors.push({ row: rowNumber, field: imageField, message: linked.error });
      blockedRow = true;
    }
    const name = cleanText(read("name"), "商品名称", rowNumber, errors);
    const spec = cleanText(read("spec"), "规格", rowNumber, errors);
    const unit = cleanText(read("unit"), "单位", rowNumber, errors);
    let barcode: string | null = null;
    const barcodeText = read("barcode");
    if (barcodeText) {
      if ([...barcodeText].length > 64) {
        errors.push({ row: rowNumber, field: "条码", message: "待确认：条码暂按最多 64 个字符保存，不校验格式，也不要求唯一。" });
      } else {
        barcode = barcodeText;
      }
    }
    const floorText = read("floor");
    const fromText = read("from");
    const untilText = read("until");
    let floorCents: number | null = null;
    let from: Date | null = null;
    let until: Date | null = null;
    if (floorText) {
      floorCents = parseYuanToCents(floorText);
      if (floorCents === null) {
        errors.push({ row: rowNumber, field: "底价", message: "底价需为非负金额，最多两位小数。" });
      }
      if (!fromText || !untilText) {
        errors.push({
          row: rowNumber,
          field: "报价开始",
          message: "待确认：报价有效期格式尚未锁定。本次不补默认天数；填写底价时需要同时给出报价开始和报价结束。",
        });
      } else {
        from = parseMerchantDate(fromText);
        until = parseMerchantDate(untilText);
        if (!from) errors.push({ row: rowNumber, field: "报价开始", message: "报价开始无法识别。待确认：本次不把纯天数当成有效期。" });
        if (!until) errors.push({ row: rowNumber, field: "报价结束", message: "报价结束无法识别。待确认：本次不把纯天数当成有效期。" });
        if (from && until && until <= from) {
          errors.push({ row: rowNumber, field: "报价结束", message: "报价结束时间必须晚于开始时间。" });
        }
      }
    } else if (fromText || untilText) {
      errors.push({ row: rowNumber, field: "底价", message: "写了报价时间但没有底价。本次不会单独保存一段时间。" });
    }
    if (!blockedRow && name && spec && unit && (floorText === "" || (floorCents !== null && from && until && until > from))) {
      planned.push({ row: rowNumber, name, spec, unit, barcode, floorCents, from, until, imageUrls, imageField, images: [] });
    }
  }
  return { planned, errors };
}

export async function importMerchantCatalog(actor: Actor, matrix: string[][], loadImage: CatalogImageSource = fetchCatalogImageBytes): Promise<ImportResult> {
  if (actor.role !== "merchant" || !actor.merchantId) {
    return {
      written: 0,
      errors: [{ row: 0, field: "身份", message: "待确认：本次只有供货方可以导入自己的商品，集团代导不开放。" }],
      notes: CATALOG_EXCHANGE_NOTES,
    };
  }
  const { planned, errors } = planRows(actor, matrix);
  if (errors.length > 0 || planned.length === 0) {
    if (planned.length === 0 && errors.length === 0) {
      errors.push({ row: 1, field: "文件", message: "没有可导入的数据行。" });
    }
    return { written: 0, errors, notes: CATALOG_EXCHANGE_NOTES };
  }
  const imageErrors: ImportError[] = [];
  for (const item of planned) {
    const loaded = await loadRowImages(item.imageUrls, loadImage);
    if ("error" in loaded) imageErrors.push({ row: item.row, field: item.imageField, message: loaded.error });
    else item.images = loaded.images;
  }
  if (imageErrors.length > 0) return { written: 0, errors: imageErrors, notes: CATALOG_EXCHANGE_NOTES };
  await transaction(async (client) => {
    for (const item of planned) {
      const productId = nid("prd");
      const unitId = nid("unit");
      const skuId = nid("sku");
      await exec(
        client,
        "INSERT INTO products (id, merchant_id, name, barcode, note, created_at) VALUES ($1, $2, $3, $4, NULL, NOW())",
        [productId, actor.merchantId, item.name, item.barcode],
      );
      await exec(
        client,
        `INSERT INTO product_units (id, product_id, unit_label, is_base, to_base_numerator, to_base_denominator)
         VALUES ($1, $2, $3, true, 1, 1)`,
        [unitId, productId, item.unit],
      );
      await exec(
        client,
        "INSERT INTO skus (id, product_id, merchant_id, spec_name, note, created_at) VALUES ($1, $2, $3, $4, NULL, NOW())",
        [skuId, productId, actor.merchantId, item.spec],
      );
      await exec(client, "INSERT INTO inventory (sku_id, on_hand_base, reserved_base) VALUES ($1, 0, 0)", [skuId]);
      for (let index = 0; index < item.images.length; index += 1) {
        const image = item.images[index];
        await exec(
          client,
          `INSERT INTO product_images (id, product_id, merchant_id, kind, position, content_type, byte_size, bytes, created_at)
           VALUES ($1, $2, $3, 'main', $4, $5, $6, $7, NOW())`,
          [nid("img"), productId, actor.merchantId, index + 1, image.contentType, image.bytes.length, image.bytes],
        );
      }
      if (item.floorCents !== null && item.from && item.until) {
        await exec(
          client,
          `INSERT INTO quotes (id, sku_id, merchant_id, floor_price_cents, valid_from, valid_until, created_by, created_at, note)
           VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NULL)`,
          [nid("quo"), skuId, actor.merchantId, item.floorCents, item.from.toISOString(), item.until.toISOString(), actor.userId],
        );
      }
    }
  });
  return { written: planned.length, errors: [], notes: CATALOG_EXCHANGE_NOTES };
}

export async function customerQuoteRows(actor: Actor): Promise<{ ok: true; rows: CustomerQuoteRow[] } | { ok: false; status: number; message: string }> {
  if (actor.role !== "merchant" || !actor.merchantId) {
    return { ok: false, status: 403, message: "待确认：本次只有供货方可以导出自己的对外报价表，集团代导不开放。" };
  }
  const listed = await listSkus(actor);
  if (!listed.ok) return { ok: false, status: listed.httpStatus, message: listed.message };
  const rows: CustomerQuoteRow[] = [];
  for (const sku of listed.data.skus) {
    if (sku.merchantId !== actor.merchantId) continue;
    const priced = sku.effective;
    let availability = "暂无有效报价";
    if (priced && sku.availableBase > 0) availability = "可售";
    else if (priced) availability = "不可售";
    let from = "";
    let until = "";
    if (priced) {
      const quote = await one<{ valid_from: Date | string; valid_until: Date | string }>(
        getPool(),
        "SELECT valid_from, valid_until FROM quotes WHERE id = $1 AND merchant_id = $2",
        [priced.quoteId, actor.merchantId],
      );
      from = quote ? new Date(quote.valid_from).toISOString() : "";
      until = quote ? new Date(quote.valid_until).toISOString() : "";
    }
    rows.push({
      商品标识: sku.productName,
      规格: sku.specName,
      单位: sku.unitLabel,
      图片: sku.mainImageId ? "有" : "无",
      平台价: priced ? priced.platformPriceYuan : "",
      可售状态: availability,
      报价开始: from,
      报价结束: until,
    });
  }
  return { ok: true, rows };
}

export function customerRowsToMatrix(rows: CustomerQuoteRow[]): string[][] {
  return rows.map((row) => CUSTOMER_QUOTE_HEADERS.map((header) => row[header]));
}

export async function matrixToXlsx(sheetName: string, headers: readonly string[], rows: string[][], note?: string): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  sheet.addRow([...headers]);
  for (const row of rows) sheet.addRow(row);
  if (note) {
    const notes = workbook.addWorksheet("填写说明");
    notes.addRow(["待确认"]);
    notes.addRow([note]);
  }
  const output = await workbook.xlsx.writeBuffer();
  return Buffer.from(output);
}

export async function xlsxToMatrix(bytes: Buffer): Promise<string[][]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer);
  const sheet = workbook.getWorksheet("商品") ?? workbook.worksheets[0];
  if (!sheet) return [];
  const matrix: string[][] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const values = row.values;
    const cells = Array.isArray(values) ? values.slice(1) : [];
    matrix.push(cells.map((value) => cellString(value).trim()));
  });
  return matrix.filter((row) => row.some((value) => value !== ""));
}

export function templateNote(): string {
  return CATALOG_EXCHANGE_NOTES.join("\n");
}

export function assertUploadSize(byteLength: number): string | null {
  if (byteLength <= 0) return "文件是空的。";
  if (byteLength > FILE_BYTE_MAX) return "待确认：单个导入文件暂不超过 2MB，这不是已确认上限。";
  return null;
}
