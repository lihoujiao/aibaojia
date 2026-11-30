"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ApiError, api } from "@/components/api";
import { fromLocalInput, toLocalInput } from "@/components/format";
import { ProductThumb } from "@/components/product-media";
import { useRemote } from "@/components/use-remote";
import { useSession } from "@/components/session";
import { EmptyBlock, ErrorBlock, LoadingBlock } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CATALOG_EXCHANGE_NOTES, PRODUCT_ENTRY_NOTES, PRODUCT_MEDIA_MAIN_MAX, UNIT_RULE } from "@/lib/rules";
import type { PriceBreakdown, SkuRecord } from "@/lib/types";

type SkuCard = SkuRecord & { effective: PriceBreakdown | null; mainImageId: string | null };

export default function ProductsPage() {
  const session = useSession();
  const skuQuery = useRemote<{ skus: SkuCard[] }>("/api/skus");
  const skus = skuQuery.data?.skus ?? null;
  const error = skuQuery.error;
  const [productName, setProductName] = useState("");
  const [specName, setSpecName] = useState("");
  const [unitLabel, setUnitLabel] = useState("斤");
  const [barcode, setBarcode] = useState("");
  const [floorPriceYuan, setFloorPriceYuan] = useState("");
  const [validFrom, setValidFrom] = useState(() => toLocalInput(new Date()));
  const [validUntil, setValidUntil] = useState(() => toLocalInput(new Date(Date.now() + 7 * 86_400_000)));
  const [mainFiles, setMainFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [savedHref, setSavedHref] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importSummary, setImportSummary] = useState<string | null>(null);
  const [importErrors, setImportErrors] = useState<Array<{ row: number; field: string; message: string }>>([]);
  const previewsRef = useRef<string[]>([]);

  useEffect(() => {
    return () => {
      for (const url of previewsRef.current) URL.revokeObjectURL(url);
    };
  }, []);

  function replaceMainFiles(files: File[]) {
    for (const url of previewsRef.current) URL.revokeObjectURL(url);
    const next = files.map((file) => URL.createObjectURL(file));
    previewsRef.current = next;
    setPreviews(next);
    setMainFiles(files);
  }

  async function createSku() {
    setSaving(true);
    setFormError(null);
    setSavedHref(null);
    try {
      const created = await api<SkuRecord>("/api/skus", {
        method: "POST",
        body: JSON.stringify({
          productName,
          specName,
          unitLabel,
          barcode,
          floorPriceYuan,
          validFrom: floorPriceYuan.trim() ? fromLocalInput(validFrom) : "",
          validUntil: floorPriceYuan.trim() ? fromLocalInput(validUntil) : "",
          note: "示例商品，非真实货源",
        }),
      });
      const failures: string[] = [];
      if (mainFiles.length > 0 && !created.productId) {
        failures.push("没有返回商品编号");
      } else {
        for (const file of mainFiles) {
          try {
            const form = new FormData();
            form.set("kind", "main");
            form.set("file", file);
            await api(`/api/products/${created.productId}/images`, { method: "POST", body: form });
          } catch (reason) {
            failures.push(reason instanceof ApiError ? reason.message : "没有上传");
          }
        }
      }
      setProductName("");
      setSpecName("");
      setBarcode("");
      setFloorPriceYuan("");
      replaceMainFiles([]);
      skuQuery.reload();
      if (failures.length > 0) {
        setSavedHref(`/products/${created.id}`);
        setFormError(`商品已保存。主图没有全部上传：${failures[0]}。可以打开该商品继续上传。（待确认）`);
      }
    } catch (reason) {
      setFormError(reason instanceof ApiError ? reason.message : "没有创建");
    } finally {
      setSaving(false);
    }
  }

  async function importCatalog(file: File | null) {
    if (!file) return;
    setImporting(true);
    setImportSummary(null);
    setImportErrors([]);
    try {
      const form = new FormData();
      form.set("file", file);
      const result = await api<{ written: number; errors: Array<{ row: number; field: string; message: string }> }>("/api/catalog/import", {
        method: "POST",
        body: form,
      });
      setImportErrors(result.errors);
      setImportSummary(
        result.errors.length > 0
          ? `待确认：有 ${result.errors.length} 行未通过，整批没有写入。`
          : `已导入 ${result.written} 行。库存仍是 0，加货请走采购入库。`,
      );
      if (result.written > 0) skuQuery.reload();
    } catch (reason) {
      setImportSummary(reason instanceof ApiError ? reason.message : "没有导入");
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">商品与规格</h1>
        <p className="mt-1 text-sm leading-6 text-[#5c6f64]">{UNIT_RULE}</p>
      </div>
      {session.permissions.canWriteStock ? (
        <>
        <form
          className="space-y-3 rounded-xl bg-white p-4 ring-1 ring-[#d5e3d8]"
          onSubmit={(event) => {
            event.preventDefault();
            void createSku();
          }}
        >
          <h2 className="font-medium">新建规格</h2>
          <p className="text-sm text-[#5c6f64]">新建后库存为 0。要增加现货，请走采购入库。</p>
          <ul className="list-disc space-y-1 pl-5 text-sm leading-6 text-[#5c6f64]">
            {PRODUCT_ENTRY_NOTES.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
          <p className="text-sm text-[#5c6f64]">待确认：主图可以在这里选择，商品保存成功后再上传，不是必填。详情图文仍在打开商品之后编辑。</p>
          <div className="space-y-2">
            <label className="block text-sm" htmlFor="create-main-images">
              上传主图（待确认）
            </label>
            <input
              id="create-main-images"
              className="block w-full text-sm"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              disabled={saving}
              onChange={(event) => {
                const files = event.target.files ? [...event.target.files] : [];
                event.target.value = "";
                if (files.length > PRODUCT_MEDIA_MAIN_MAX) {
                  setFormError(`待确认：主图最多 ${PRODUCT_MEDIA_MAIN_MAX} 张，只接受 JPEG、PNG、WebP。`);
                  return;
                }
                setFormError(null);
                replaceMainFiles(files);
              }}
            />
            {previews.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {previews.map((url, index) => (
                  // 本地预览还没上传，不能走需要登录的图片地址。
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={url} src={url} alt={`待上传主图 ${index + 1}`} className="h-16 w-16 rounded-md object-cover" />
                ))}
              </div>
            ) : (
              <p className="text-sm text-[#5c6f64]">待确认：可选 1 到 {PRODUCT_MEDIA_MAIN_MAX} 张，单张不超过 512 KB。</p>
            )}
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <Field id="product-name" label="商品" value={productName} onChange={setProductName} placeholder="例如：云南苹果" />
            <Field id="spec-name" label="规格" value={specName} onChange={setSpecName} placeholder="例如：一级果" />
            <Field id="unit-label" label="单位" value={unitLabel} onChange={setUnitLabel} placeholder="斤 / 箱 / 件" />
            <Field id="barcode" label="条码（待确认）" value={barcode} onChange={setBarcode} placeholder="可以不填" required={false} />
            <Field id="floor-price" label="底价（元，待确认）" value={floorPriceYuan} onChange={setFloorPriceYuan} placeholder="不填则不产生报价" required={false} />
            <Field id="valid-from" label="报价开始（待确认）" value={validFrom} onChange={setValidFrom} placeholder="" required={false} type="datetime-local" />
            <Field id="valid-until" label="报价结束（待确认）" value={validUntil} onChange={setValidUntil} placeholder="" required={false} type="datetime-local" />
          </div>
          {formError ? <p className="text-sm text-[#b42318]">{formError}</p> : null}
          {savedHref ? (
            <Link href={savedHref} className="inline-block text-sm text-[#146c43] underline underline-offset-2">
              打开该商品继续上传
            </Link>
          ) : null}
          <Button type="submit" variant="trade" className="h-11 w-full md:w-auto" disabled={saving}>
            {saving ? "保存中…" : "保存规格"}
          </Button>
        </form>
        <section className="space-y-3 rounded-xl bg-white p-4 ring-1 ring-[#d5e3d8]">
          <h2 className="font-medium">批量导入与对外报价表（待确认）</h2>
          <ul className="list-disc space-y-1 pl-5 text-sm leading-6 text-[#5c6f64]">
            {CATALOG_EXCHANGE_NOTES.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <a className="inline-flex h-11 items-center justify-center rounded-lg bg-[#146c43] px-3 text-sm text-white" href="/api/catalog/import-template?format=xlsx">
              下载 Excel 模板
            </a>
            <a className="inline-flex h-11 items-center justify-center rounded-lg border border-[#d5e3d8] px-3 text-sm" href="/api/catalog/import-template?format=csv">
              下载 CSV 模板
            </a>
            <a className="inline-flex h-11 items-center justify-center rounded-lg bg-[#e86a17] px-3 text-sm text-white" href="/api/catalog/quote-export?format=xlsx">
              导出 Excel 报价表
            </a>
            <a className="inline-flex h-11 items-center justify-center rounded-lg border border-[#d5e3d8] px-3 text-sm" href="/api/catalog/quote-export?format=csv">
              导出 CSV 报价表
            </a>
          </div>
          <label className="block text-sm" htmlFor="catalog-import-file">
            上传本商家导入文件
            <input
              id="catalog-import-file"
              className="mt-1 block w-full text-sm"
              type="file"
              accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              disabled={importing}
              onChange={(event) => {
                const file = event.target.files?.[0] ?? null;
                event.target.value = "";
                void importCatalog(file);
              }}
            />
          </label>
          {importSummary ? <p className="text-sm">{importSummary}</p> : null}
          {importErrors.length > 0 ? (
            <ul className="space-y-1 text-sm text-[#9a3412]">
              {importErrors.map((item) => (
                <li key={`${item.row}-${item.field}-${item.message}`}>
                  第 {item.row} 行 · {item.field} · {item.message}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
        </>
      ) : (
        <p className="rounded-xl bg-white px-4 py-3 text-sm ring-1 ring-[#d5e3d8]">当前身份不能新建或修改商品。</p>
      )}
      {error ? <ErrorBlock message={error} onRetry={skuQuery.reload} /> : null}
      {!skus && !error ? <LoadingBlock /> : null}
      {skus && skus.length === 0 ? <EmptyBlock title="还没有规格" detail="供货商家可以在上面新建，库存要从入库单增加。" /> : null}
      <div className="grid gap-3 md:grid-cols-2">
        {skus?.map((sku) => {
          const owns = session.user.role === "merchant" && session.user.merchantId === sku.merchantId;
          return (
            <Link key={sku.id} href={`/products/${sku.id}`} className="flex items-center gap-3 rounded-xl bg-white p-3 ring-1 ring-[#d5e3d8]">
              {owns ? <ProductThumb imageId={sku.mainImageId} alt="" /> : null}
              <div className="min-w-0 flex-1">
                <p className="text-xs text-[#146c43]">{sku.merchantName}</p>
                <h2 className="truncate text-lg font-medium">{sku.productName}</h2>
                <p className="text-sm text-[#5c6f64]">
                  {sku.specName} · {sku.unitLabel}
                </p>
                {sku.barcode ? <p className="truncate text-sm">条码（待确认） {sku.barcode}</p> : null}
                <p className="mt-1 text-sm">
                  现货 {sku.onHand} {sku.unitLabel}
                </p>
                {sku.effective ? (
                  <p className="text-sm font-medium text-[#e86a17]">平台价 {sku.effective.platformPriceYuan} 元 / {sku.unitLabel}</p>
                ) : (
                  <p className="text-sm text-[#9a3412]">暂无有效报价</p>
                )}
                {session.permissions.canSeeFloorPrice && sku.effective ? (
                  <p className="text-xs text-[#5c6f64]">底价 {sku.effective.floorPriceYuan} 元</p>
                ) : null}
              </div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

function Field({
  id,
  label,
  value,
  onChange,
  placeholder,
  required = true,
  type = "text",
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  required?: boolean;
  type?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type={type} value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} required={required} />
    </div>
  );
}
