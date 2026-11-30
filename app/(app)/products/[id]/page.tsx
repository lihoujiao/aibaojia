"use client";

import { useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { ApiError, api } from "@/components/api";
import { ProductMediaPanel } from "@/components/product-media";
import { useRemote } from "@/components/use-remote";
import { formatWhen, fromLocalInput, toLocalInput } from "@/components/format";
import { useSession } from "@/components/session";
import { ErrorBlock, LoadingBlock } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { PriceBreakdown, QuoteView, SkuRecord } from "@/lib/types";

type Detail = {
  sku: SkuRecord;
  quotes: QuoteView[];
  effective: PriceBreakdown | null;
  rules: { unit: string; overlap: string; deduction: string; commission: string };
};

export default function ProductDetailPage() {
  const params = useParams<{ id: string }>();
  const skuId = Array.isArray(params.id) ? params.id[0] : params.id;
  const session = useSession();
  const query = useRemote<Detail>(skuId ? `/api/skus/${skuId}` : null);
  const detail = query.data;
  const error = query.error;

  if (error) return <ErrorBlock message={error} onRetry={query.reload} />;
  if (!detail) return <LoadingBlock />;

  const { sku, effective, quotes, rules } = detail;
  return (
    <div className="space-y-4">
      <Link href="/products" className="text-sm text-[#146c43]">
        返回商品
      </Link>
      <section className="rounded-2xl bg-white p-4 ring-1 ring-[#d5e3d8]">
        <p className="text-xs text-[#146c43]">{sku.merchantName} · 示例商品</p>
        <h1 className="mt-1 text-2xl font-semibold">{sku.productName}</h1>
        <p className="text-sm text-[#5c6f64]">
          {sku.specName} · {sku.unitLabel}
        </p>
        {sku.barcode ? <p className="mt-1 text-sm">条码（待确认） {sku.barcode}</p> : <p className="mt-1 text-sm text-[#5c6f64]">条码（待确认）未填</p>}
        <div className="mt-4 flex items-end justify-between">
          <div>
            <p className="text-xs text-[#5c6f64]">现货</p>
            <p className="text-3xl font-semibold text-[#146c43]">
              {sku.onHand}
              <span className="ml-1 text-base font-normal">{sku.unitLabel}</span>
            </p>
          </div>
          <div className="text-right">
            <p className="text-xs text-[#5c6f64]">有效平台价</p>
            {effective ? (
              <p className="text-3xl font-semibold text-[#e86a17]">{effective.platformPriceYuan}</p>
            ) : (
              <p className="text-sm text-[#9a3412]">暂无有效报价</p>
            )}
          </div>
        </div>
        {effective && session.permissions.canSeeFloorPrice ? (
          <p className="mt-3 text-sm leading-6">
            底价 {effective.floorPriceYuan} 元 + 临时佣金 {effective.commissionYuan} 元（{effective.commissionPercent}%）= 平台价{" "}
            {effective.platformPriceYuan} 元
          </p>
        ) : session.user.role === "merchant" && session.user.merchantId === sku.merchantId ? (
          <p className="mt-3 text-sm text-[#9a3412]">暂无有效报价。待确认：在下面填写底价才会新增一条报价，平台价仍只看有效报价。</p>
        ) : (
          <p className="mt-3 text-sm text-[#9a3412]">暂无有效报价</p>
        )}
        {sku.note ? <p className="mt-2 text-sm text-[#5c6f64]">{sku.note}</p> : null}
      </section>
      {session.user.role === "merchant" && session.user.merchantId === sku.merchantId ? (
        <SkuEditor key={sku.id} sku={sku} onSaved={query.reload} />
      ) : null}
      <ProductMediaPanel productId={sku.productId} canManage={session.user.role === "merchant" && session.user.merchantId === sku.merchantId} />
      <section className="space-y-2 text-sm leading-6 text-[#5c6f64]">
        <p>{rules.unit}</p>
        <p>{rules.commission}</p>
        <p>{rules.overlap}</p>
        <p>{rules.deduction}</p>
      </section>
      <section className="space-y-2">
        <h2 className="font-medium">报价记录</h2>
        {quotes.length === 0 ? <p className="text-sm text-[#5c6f64]">还没有报价。</p> : null}
        {quotes.map((quote) => (
          <article key={quote.id} className="rounded-xl bg-white p-4 ring-1 ring-[#d5e3d8]">
            <div className="flex items-center justify-between gap-3">
              <Badge variant={quote.status === "effective" ? "default" : quote.status === "expired" ? "destructive" : "secondary"}>
                {quote.statusLabel}
              </Badge>
              <p className="text-sm">底价 {quote.floorPriceYuan} 元 / {quote.unitLabel}</p>
            </div>
            <p className="mt-2 text-sm text-[#5c6f64]">
              {formatWhen(quote.validFrom)} 至 {formatWhen(quote.validUntil)}
            </p>
            {quote.status === "expired" ? <p className="mt-1 text-sm text-[#9a3412]">已过期，不能当作当前有效价。</p> : null}
            {quote.note ? <p className="mt-1 text-sm">{quote.note}</p> : null}
          </article>
        ))}
      </section>
    </div>
  );
}

function SkuEditor({ sku, onSaved }: { sku: SkuRecord; onSaved: () => void }) {
  const [productName, setProductName] = useState(sku.productName);
  const [specName, setSpecName] = useState(sku.specName);
  const [unitLabel, setUnitLabel] = useState(sku.unitLabel);
  const [barcode, setBarcode] = useState(sku.barcode ?? "");
  const [floorPriceYuan, setFloorPriceYuan] = useState("");
  const [validFrom, setValidFrom] = useState(() => toLocalInput(new Date()));
  const [validUntil, setValidUntil] = useState(() => toLocalInput(new Date(Date.now() + 7 * 86_400_000)));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    setNotice(null);
    const priced = floorPriceYuan.trim();
    try {
      await api(`/api/skus/${sku.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          productName,
          specName,
          unitLabel,
          barcode,
          floorPriceYuan,
          validFrom: priced ? fromLocalInput(validFrom) : "",
          validUntil: priced ? fromLocalInput(validUntil) : "",
        }),
      });
      setFloorPriceYuan("");
      setNotice(priced ? "已保存，并新增了一条报价。（待确认）" : "已保存。没有填写底价，所以没有新增报价。（待确认）");
      onSaved();
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "没有保存");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="space-y-3 rounded-xl bg-white p-4 ring-1 ring-[#d5e3d8]"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2 className="font-medium">修改商品（待确认）</h2>
      <p className="text-sm leading-6 text-[#5c6f64]">待确认：改名称、规格、单位或条码不会改库存。填写底价会新增一条报价，不改写已有报价。</p>
      <div className="grid gap-3">
        <EditorField id="edit-name" label="商品" value={productName} onChange={setProductName} />
        <EditorField id="edit-spec" label="规格" value={specName} onChange={setSpecName} />
        <EditorField id="edit-unit" label="单位" value={unitLabel} onChange={setUnitLabel} />
        <EditorField id="edit-barcode" label="条码（待确认）" value={barcode} onChange={setBarcode} required={false} />
        <EditorField id="edit-floor" label="新的底价（元，待确认）" value={floorPriceYuan} onChange={setFloorPriceYuan} required={false} placeholder="不填则不产生报价" />
        <EditorField id="edit-from" label="报价开始（待确认）" value={validFrom} onChange={setValidFrom} required={false} type="datetime-local" />
        <EditorField id="edit-until" label="报价结束（待确认）" value={validUntil} onChange={setValidUntil} required={false} type="datetime-local" />
      </div>
      {notice ? <p className="text-sm text-[#146c43]">{notice}</p> : null}
      {error ? <p className="text-sm text-[#b42318]">{error}</p> : null}
      <Button type="submit" variant="trade" className="h-11 w-full" disabled={saving}>
        {saving ? "保存中…" : "保存修改"}
      </Button>
    </form>
  );
}

function EditorField({
  id,
  label,
  value,
  onChange,
  required = true,
  type = "text",
  placeholder,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  type?: string;
  placeholder?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type={type} value={value} placeholder={placeholder} required={required} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}
