import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import ExcelJS from "exceljs";
import { getPool, one } from "../lib/db";
import { getActorByPhone } from "../lib/domain";
import { handleImportCatalog, handleImportTemplate, handleQuoteExport } from "../lib/http/handlers";
import { customerSheetLeaksInternalPrice, CUSTOMER_QUOTE_HEADERS, importMerchantCatalog } from "../lib/catalog-exchange";
import { authed, login, PHONES, readJson, tempDb } from "./helpers";

const ctxPromise = tempDb();
after(async () => (await ctxPromise).cleanup());

function csvRows(text: string): string[][] {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return source
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => line.split(","));
}

function upload(cookie: string | null, body: File) {
  const form = new FormData();
  form.set("file", body);
  const request = new Request("http://local/api/catalog/import", { method: "POST", body: form });
  if (cookie) request.headers.set("cookie", cookie);
  return request;
}

async function sheetText(bytes: Uint8Array): Promise<string> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer);
  const sheet = workbook.worksheets[0];
  const lines: string[] = [];
  sheet.eachRow((row) => {
    const values = Array.isArray(row.values) ? row.values.slice(1) : [];
    lines.push(values.map((value) => String(value ?? "")).join(","));
  });
  return lines.join("\n");
}

describe("商品导入与对外报价表", { concurrency: 1 }, () => {
test("导入模板可下载，校验失败整批不写入，也不能导入其他商家", async () => {
  await ctxPromise;
  const cookie = await login(PHONES.merchantA);
  const other = await login(PHONES.merchantB);
  const group = await login(PHONES.group);
  const csvTemplate = await handleImportTemplate(authed("/api/catalog/import-template?format=csv", cookie));
  assert.equal(csvTemplate.status, 200);
  const csvText = await csvTemplate.text();
  const expectedHeader = "归属商家,商品名称,商品图片,规格,单位,条码,底价,佣金比例,报价开始,报价结束";
  assert.equal(csvText.replace(/^\uFEFF/, "").split(/\r?\n/)[0], expectedHeader);
  const xlsxTemplate = await handleImportTemplate(authed("/api/catalog/import-template?format=xlsx", cookie));
  assert.equal(xlsxTemplate.status, 200);
  assert.equal((await sheetText(new Uint8Array(await xlsxTemplate.arrayBuffer()))).split("\n")[0], expectedHeader);

  const bad = "商品名称,规格,单位,库存\n好果,一级,斤,\n,一级,斤,8\n";
  const rejected = await readJson(await handleImportCatalog(upload(cookie, new File([bad], "商品.csv", { type: "text/csv" }))));
  assert.equal(rejected.status, 200);
  const rejectedData = rejected.body.data as { written: number; errors: Array<{ row: number; field: string; message: string }> };
  assert.equal(rejectedData.written, 0);
  assert.equal(rejectedData.errors.some((item) => item.row === 3 && item.field === "商品名称"), true);
  assert.equal(rejectedData.errors.some((item) => item.row === 3 && item.field === "库存"), true);
  const absent = await one<{ c: string }>(getPool(), "SELECT COUNT(*)::text AS c FROM products WHERE name = '好果'");
  assert.equal(absent?.c, "0");

  const supply = "商品名称,规格,单位,供货价\n供货果,一级,斤,9.00\n";
  const supplyRejected = await readJson(await handleImportCatalog(upload(cookie, new File([supply], "商品.csv", { type: "text/csv" }))));
  const supplyData = supplyRejected.body.data as { written: number; errors: Array<{ field: string; message: string }> };
  assert.equal(supplyData.written, 0);
  assert.match(supplyData.errors[0]?.message ?? "", /供货价/);
  const supplyCount = await one<{ c: string }>(getPool(), "SELECT COUNT(*)::text AS c FROM products WHERE name = '供货果'");
  assert.equal(supplyCount?.c, "0");

  const official = "归属商家,商品名称,商品图片,规格,单位,条码,底价,佣金比例,报价开始,报价结束";
  const actorEarly = await getActorByPhone(PHONES.merchantA);
  assert.ok(actorEarly?.merchantId);
  const foreign = `${official}\n示例商家乙,越权果,,一级,斤,,,,,\n,同行好果,,一级,斤,,,,,\nmerchant-b,标识越权,,一级,斤,,,,,\n`;
  const blocked = await readJson(await handleImportCatalog(upload(cookie, new File([foreign], "商品.csv", { type: "text/csv" }))));
  const blockedData = blocked.body.data as { written: number; errors: Array<{ field: string; message: string }> };
  assert.equal(blockedData.written, 0);
  assert.equal(blockedData.errors.every((item) => item.field === "归属商家"), true);
  assert.match(blockedData.errors[0]?.message ?? "", /不能导入其他商家/);
  for (const name of ["越权果", "同行好果", "标识越权"]) {
    const foreignCount = await one<{ c: string }>(getPool(), "SELECT COUNT(*)::text AS c FROM products WHERE name = $1", [name]);
    assert.equal(foreignCount?.c, "0");
  }
  const beforeRate = await one<{ merchant_bps: number | null; platform_bps: number | null }>(
    getPool(),
    "SELECT merchant_bps, platform_bps FROM merchant_commission WHERE merchant_id = $1",
    [actorEarly?.merchantId],
  );
  const rated = `${official}\n,佣金果,,一级,斤,,,5%,,\n,旁边果,,一级,斤,,,,,\n`;
  const ratedResult = await readJson(await handleImportCatalog(upload(cookie, new File([rated], "商品.csv", { type: "text/csv" }))));
  const ratedData = ratedResult.body.data as { written: number; errors: Array<{ field: string; message: string }> };
  assert.equal(ratedData.written, 0);
  assert.equal(ratedData.errors[0]?.field, "佣金比例");
  assert.match(ratedData.errors[0]?.message ?? "", /待确认/);
  assert.match(ratedData.errors[0]?.message ?? "", /不会改写本店已有佣金/);
  const afterRate = await one<{ merchant_bps: number | null; platform_bps: number | null }>(
    getPool(),
    "SELECT merchant_bps, platform_bps FROM merchant_commission WHERE merchant_id = $1",
    [actorEarly?.merchantId],
  );
  assert.equal(afterRate?.merchant_bps ?? null, beforeRate?.merchant_bps ?? null);
  assert.equal(afterRate?.platform_bps ?? null, beforeRate?.platform_bps ?? null);
  for (const name of ["佣金果", "旁边果"]) {
    const ratedCount = await one<{ c: string }>(getPool(), "SELECT COUNT(*)::text AS c FROM products WHERE name = $1", [name]);
    assert.equal(ratedCount?.c, "0");
  }
  const localImage = `${official}\n,本地图,file:///tmp/a.png,一级,斤,,,,,\n`;
  const localResult = await readJson(await handleImportCatalog(upload(cookie, new File([localImage], "商品.csv", { type: "text/csv" }))));
  const localData = localResult.body.data as { written: number; errors: Array<{ message: string }> };
  assert.equal(localData.written, 0);
  assert.match(localData.errors[0]?.message ?? "", /file:\/\//);
  const ownedBlank = `${official}\n,空图果,,一级,斤,,,,,\n${actorEarly?.merchantId},标识果,,二级,斤,,,,,\n示例商家甲,名称果,,三级,斤,,,,,\n`;
  const ownedResult = await readJson(await handleImportCatalog(upload(cookie, new File([ownedBlank], "商品.csv", { type: "text/csv" }))));
  const ownedData = ownedResult.body.data as { written: number; errors: unknown[] };
  assert.equal(ownedData.errors.length, 0);
  assert.equal(ownedData.written, 3);
  for (const name of ["空图果", "标识果", "名称果"]) {
    const row = await one<{ merchant_id: string; images: string }>(
      getPool(),
      `SELECT p.merchant_id, COUNT(i.id)::text AS images
       FROM products p LEFT JOIN product_images i ON i.product_id = p.id
       WHERE p.name = $1 GROUP BY p.merchant_id`,
      [name],
    );
    assert.equal(row?.merchant_id, actorEarly?.merchantId);
    assert.equal(row?.images, "0");
  }

  const from = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const until = new Date(Date.now() + 5 * 86_400_000).toISOString();
  const expiredUntil = new Date(Date.now() - 60_000).toISOString();
  const ok = `商品名称,规格,单位,条码,底价（元）,报价开始,报价结束\n导入苹果,一级,斤,99001,10.00,${from},${until}\n导入梨,二级,箱,,,,\n过期果,一级,斤,,3.00,${from},${expiredUntil}\n`;
  const imported = await readJson(await handleImportCatalog(upload(cookie, new File([ok], "商品.csv", { type: "text/csv" }))));
  const importedData = imported.body.data as { written: number; errors: unknown[] };
  assert.equal(importedData.errors.length, 0);
  assert.equal(importedData.written, 3);
  const stock = await one<{ on_hand_base: number }>(
    getPool(),
    `SELECT i.on_hand_base FROM inventory i JOIN skus s ON s.id = i.sku_id JOIN products p ON p.id = s.product_id WHERE p.name = '导入苹果'`,
  );
  assert.equal(stock?.on_hand_base, 0);
  const actor = await getActorByPhone(PHONES.merchantA);
  assert.ok(actor);
  const owned = await one<{ merchant_id: string }>(getPool(), "SELECT merchant_id FROM products WHERE name = '导入苹果'");
  assert.equal(owned?.merchant_id, actor?.merchantId);

  const anon = await handleImportCatalog(upload(null, new File([ok], "商品.csv", { type: "text/csv" })));
  assert.equal(anon.status, 401);
  const groupDenied = await readJson(await handleQuoteExport(authed("/api/catalog/quote-export?format=csv", group)));
  assert.equal(groupDenied.status, 403);
  const otherExport = await handleQuoteExport(authed("/api/catalog/quote-export?format=csv", other));
  const otherText = await otherExport.text();
  assert.equal(otherText.includes("导入苹果"), false);
  assert.equal(otherText.includes("云南苹果"), false);
});

test("对外报价表只有平台价，过期价不会冒充当前有效价", async () => {
  await ctxPromise;
  const cookie = await login(PHONES.merchantA);
  const platform = await login(PHONES.platform);
  const csv = await handleQuoteExport(authed("/api/catalog/quote-export?format=csv", cookie));
  assert.equal(csv.status, 200);
  const text = await csv.text();
  assert.match(text, /商品标识,规格,单位,图片,平台价,可售状态,报价开始,报价结束/);
  assert.equal(text.includes("底价"), false);
  assert.equal(text.includes("供货价"), false);
  assert.equal(text.includes("佣金"), false);
  assert.match(text, /云南苹果,一级果,两,(有|无),0\.71,可售/);
  const priced = csvRows(text);
  const priceColumn = priced[0]?.indexOf("平台价") ?? -1;
  assert.equal(priceColumn >= 0, true);
  const apple = priced.find((row) => row[0] === "云南苹果");
  assert.equal(apple?.[priceColumn], "0.71");
  assert.equal(priced.some((row) => row.includes("0.68") || row.includes("0.62")), false);
  assert.equal(text.includes("优质大米"), false);
  assert.match(text, /导入苹果,一级,斤,(有|无),10\.50,不可售/);
  assert.match(text, /过期果,一级,斤,(有|无),,暂无有效报价/);
  const leaks = customerSheetLeaksInternalPrice(CUSTOMER_QUOTE_HEADERS, text.split("\n").slice(1).map((line) => line.split(",")));
  assert.deepEqual(leaks, []);

  const xlsx = await handleQuoteExport(authed("/api/catalog/quote-export?format=xlsx", cookie));
  const exportedSheet = await sheetText(new Uint8Array(await xlsx.arrayBuffer()));
  assert.match(exportedSheet, /商品标识,规格,单位,图片,平台价,可售状态,报价开始,报价结束/);
  assert.equal(exportedSheet.includes("底价"), false);
  assert.equal(exportedSheet.includes("佣金"), false);
  assert.match(exportedSheet, /0\.71/);
  const platformDenied = await readJson(await handleQuoteExport(authed("/api/catalog/quote-export?format=csv", platform)));
  assert.equal(platformDenied.status, 403);
  const service = await login(PHONES.service);
  const serviceDenied = await readJson(await handleQuoteExport(authed("/api/catalog/quote-export?format=xlsx", service)));
  assert.equal(serviceDenied.status, 403);
  const guest = await handleQuoteExport(new Request("http://local/api/catalog/quote-export?format=csv"));
  assert.equal(guest.status, 401);

  const from = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const until = new Date(Date.now() + 5 * 86_400_000).toISOString();
  const book = new ExcelJS.Workbook();
  const inputSheet = book.addWorksheet("商品");
  inputSheet.addRow(["商品名称", "规格", "单位", "底价（元）", "报价开始", "报价结束"]);
  inputSheet.addRow(["表格苹果", "一级", "斤", 6.8, from, until]);
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  const fromFile = new File([bytes], "商品.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const fromXlsx = await readJson(await handleImportCatalog(upload(cookie, fromFile)));
  const fromData = fromXlsx.body.data as { written: number; errors: unknown[] };
  assert.equal(fromData.errors.length, 0);
  assert.equal(fromData.written, 1);
  const again = await handleQuoteExport(authed("/api/catalog/quote-export?format=csv", cookie));
  const againText = await again.text();
  assert.match(againText, /表格苹果,一级,斤,(有|无),7\.14,不可售/);
  const sheetRows = csvRows(againText);
  const sheetPrice = sheetRows[0]?.indexOf("平台价") ?? -1;
  const importedApple = sheetRows.find((row) => row[0] === "表格苹果");
  assert.equal(importedApple?.[sheetPrice], "7.14");
  assert.equal(importedApple?.includes("6.80") ?? false, false);
  assert.equal(importedApple?.includes("6.8") ?? false, false);
});

test("商品图片链接按主图保存，失败则整批不写入", async () => {
  await ctxPromise;
  const actor = await getActorByPhone(PHONES.merchantA);
  assert.ok(actor);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const header = ["归属商家", "商品名称", "商品图片", "规格", "单位", "条码", "底价", "佣金比例", "报价开始", "报价结束"];
  let calls = 0;
  const saved = await importMerchantCatalog(
    actor,
    [header, ["", "链接果", "https://cdn.example/a.png; https://cdn.example/b.png", "一级", "斤", "", "", "", "", ""], ["", "无图果", "", "二级", "斤", "", "", "", "", ""]],
    async () => {
      calls += 1;
      return png;
    },
  );
  assert.equal(saved.errors.length, 0);
  assert.equal(saved.written, 2);
  assert.equal(calls, 2);
  const images = await one<{ c: string; merchant_id: string }>(
    getPool(),
    `SELECT COUNT(*)::text AS c, MIN(i.merchant_id) AS merchant_id
     FROM product_images i JOIN products p ON p.id = i.product_id
     WHERE p.name = '链接果' AND i.kind = 'main' AND i.content_type = 'image/png'`,
  );
  assert.equal(images?.c, "2");
  assert.equal(images?.merchant_id, actor.merchantId);
  const bare = await one<{ c: string }>(
    getPool(),
    "SELECT COUNT(*)::text AS c FROM product_images i JOIN products p ON p.id = i.product_id WHERE p.name = '无图果'",
  );
  assert.equal(bare?.c, "0");

  let failedCalls = 0;
  const failed = await importMerchantCatalog(
    actor,
    [header, ["", "坏图果", "https://cdn.example/missing.png", "一级", "斤", "", "", "", "", ""], ["", "不该写入", "", "一级", "斤", "", "", "", "", ""]],
    async () => {
      failedCalls += 1;
      throw new Error("down");
    },
  );
  assert.equal(failed.written, 0);
  assert.match(failed.errors[0]?.message ?? "", /抓取失败/);
  assert.equal(failedCalls, 1);
  for (const name of ["坏图果", "不该写入"]) {
    const count = await one<{ c: string }>(getPool(), "SELECT COUNT(*)::text AS c FROM products WHERE name = $1", [name]);
    assert.equal(count?.c, "0");
  }

  let tooManyCalls = 0;
  const links = [1, 2, 3, 4, 5, 6, 7].map((item) => `https://cdn.example/${item}.png`).join(",");
  const tooMany = await importMerchantCatalog(actor, [header, ["", "七张果", links, "一级", "斤", "", "", "", "", ""]], async () => {
    tooManyCalls += 1;
    return png;
  });
  assert.equal(tooMany.written, 0);
  assert.match(tooMany.errors[0]?.message ?? "", /最多 6 张/);
  assert.equal(tooManyCalls, 0);

  const oversized = await importMerchantCatalog(actor, [header, ["", "超大图", "https://cdn.example/big.png", "一级", "斤", "", "", "", "", ""]], async () => Buffer.alloc(512 * 1024 + 1));
  assert.equal(oversized.written, 0);
  assert.match(oversized.errors[0]?.message ?? "", /512 KB/);
  const wrongType = await importMerchantCatalog(actor, [header, ["", "文本图", "https://cdn.example/note.txt", "一级", "斤", "", "", "", "", ""]], async () => Buffer.from("hello"));
  assert.equal(wrongType.written, 0);
  assert.match(wrongType.errors[0]?.message ?? "", /JPEG、PNG、WebP/);
  const internal = await importMerchantCatalog(actor, [header, ["", "内网果", "http://127.0.0.1/secret.png", "一级", "斤", "", "", "", "", ""]]);
  assert.equal(internal.written, 0);
  assert.match(internal.errors[0]?.message ?? "", /内网/);
  for (const name of ["七张果", "超大图", "文本图", "内网果"]) {
    const count = await one<{ c: string }>(getPool(), "SELECT COUNT(*)::text AS c FROM products WHERE name = $1", [name]);
    assert.equal(count?.c, "0");
  }
});
});
