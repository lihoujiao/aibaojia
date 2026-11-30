"use client";

import { useEffect, useState } from "react";
import { ApiError, api } from "@/components/api";
import { useRemote } from "@/components/use-remote";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { PRODUCT_MEDIA_NOTES } from "@/lib/rules";

type ImageMeta = {
  id: string;
  kind: "main" | "detail";
  position: number;
  contentType: string;
  byteSize: number;
};

type DetailBlock = { type: "paragraph"; text: string } | { type: "image"; imageId: string };

function PrivateImage({ id, alt, compact = false }: { id: string; alt: string; compact?: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let objectUrl: string | null = null;
    let active = true;
    fetch(`/api/product-images/${id}`, { credentials: "same-origin" })
      .then(async (response) => {
        if (!response.ok) throw new Error("图片没有读到");
        return response.blob();
      })
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id]);

  if (failed) return <span className={compact ? "text-[10px] text-[#9a3412]" : "text-sm text-[#9a3412]"}>未显示</span>;
  if (!url) return <span className={compact ? "text-[10px] text-[#5c6f64]" : "text-sm text-[#5c6f64]"}>{compact ? "…" : "正在读取图片…"}</span>;
  return (
    // 登录态图片不能走公开图片优化，浏览器只展示本次读取到的内容。
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt={alt} className={compact ? "h-full w-full object-cover" : "max-h-80 w-full object-contain"} />
  );
}

export function ProductThumb({ imageId, alt }: { imageId: string | null; alt: string }) {
  return (
    <span className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-md bg-[#e7f2eb] text-[10px] text-[#5c6f64]">
      {imageId ? <PrivateImage id={imageId} alt={alt} compact /> : "无图"}
    </span>
  );
}

export function ProductMediaPanel({ productId, canManage }: { productId: string; canManage: boolean }) {
  const imageQuery = useRemote<{ images: ImageMeta[] }>(canManage ? `/api/products/${productId}/images` : null);
  const detailQuery = useRemote<{ blocks: DetailBlock[] }>(canManage ? `/api/products/${productId}/detail` : null);
  const [draft, setDraft] = useState("");
  const [index, setIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const images = imageQuery.data?.images ?? [];
  const blocks = detailQuery.data?.blocks ?? [];
  const mains = images.filter((image) => image.kind === "main");
  const safeIndex = mains.length === 0 ? 0 : Math.min(index, mains.length - 1);
  const current = mains[safeIndex] ?? null;

  function refresh() {
    imageQuery.reload();
    detailQuery.reload();
  }

  async function upload(kind: "main" | "detail", list: FileList | null) {
    if (!list || list.length === 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created: ImageMeta[] = [];
      for (const file of list) {
        const form = new FormData();
        form.set("kind", kind);
        form.set("file", file);
        const result = await api<{ image: ImageMeta }>(`/api/products/${productId}/images`, { method: "POST", body: form });
        created.push(result.image);
      }
      if (kind === "detail") {
        await api(`/api/products/${productId}/detail`, {
          method: "PUT",
          body: JSON.stringify({ blocks: [...blocks, ...created.map((image) => ({ type: "image" as const, imageId: image.id }))] }),
        });
      }
      refresh();
      setNotice(kind === "main" ? "主图已上传。（待确认）" : "详情图片已插入。（待确认）");
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "没有上传");
      refresh();
    } finally {
      setBusy(false);
    }
  }

  async function removeImage(id: string) {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/product-images/${id}`, { method: "DELETE" });
      refresh();
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "没有删除");
    } finally {
      setBusy(false);
    }
  }

  async function saveDetail() {
    const text = draft.trim();
    if (!text) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/products/${productId}/detail`, {
        method: "PUT",
        body: JSON.stringify({ blocks: [...blocks, { type: "paragraph", text }] }),
      });
      setDraft("");
      setNotice("详情图文已保存。（待确认）");
      refresh();
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "没有保存详情");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-4 rounded-xl bg-white p-4 ring-1 ring-[#d5e3d8]">
      <div>
        <h2 className="font-medium">商品图片和详情（待确认）</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-6 text-[#5c6f64]">
          {PRODUCT_MEDIA_NOTES.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </div>
      {!canManage ? <p className="text-sm">当前身份不能查看或管理这个商品的图片。</p> : null}
      {canManage ? (
        <>
          <div className="space-y-3">
            <h3 className="text-sm font-medium">主图轮播（待确认）</h3>
            {imageQuery.loading || detailQuery.loading ? <p className="text-sm text-[#5c6f64]">正在读取图片…</p> : null}
            {current ? (
              <div className="space-y-2 rounded-lg bg-[#f3f6f0] p-3">
                <PrivateImage id={current.id} alt={`主图 ${safeIndex + 1}`} />
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" disabled={busy || mains.length < 2} onClick={() => setIndex((value) => (value - 1 + mains.length) % mains.length)}>
                    上一张
                  </Button>
                  <Button type="button" variant="outline" disabled={busy || mains.length < 2} onClick={() => setIndex((value) => (value + 1) % mains.length)}>
                    下一张
                  </Button>
                  <p className="text-sm text-[#5c6f64]">
                    {safeIndex + 1} / {mains.length}
                  </p>
                  <Button type="button" variant="outline" disabled={busy} onClick={() => void removeImage(current.id)}>
                    删除这张
                  </Button>
                </div>
                <div className="flex gap-2 overflow-x-auto">
                  {mains.map((image, imageIndex) => (
                    <button
                      key={image.id}
                      type="button"
                      aria-label={`查看主图 ${imageIndex + 1}`}
                      className={`h-16 w-16 shrink-0 overflow-hidden rounded-md ring-2 ${imageIndex === safeIndex ? "ring-[#146c43]" : "ring-transparent"}`}
                      onClick={() => setIndex(imageIndex)}
                    >
                      <PrivateImage id={image.id} alt="" />
                    </button>
                  ))}
                </div>
              </div>
            ) : imageQuery.data ? (
              <p className="text-sm text-[#5c6f64]">还没有主图。待确认：可以上传 1 到 6 张。</p>
            ) : null}
            <label className="block text-sm" htmlFor="main-images">
              上传主图（待确认）
              <input
                id="main-images"
                className="mt-1 block w-full text-sm"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                disabled={busy}
                onChange={(event) => {
                  void upload("main", event.target.files);
                  event.target.value = "";
                }}
              />
            </label>
          </div>
          <div className="space-y-3">
            <h3 className="text-sm font-medium">详情图文（待确认）</h3>
            <div className="space-y-3 rounded-lg bg-[#f3f6f0] p-3" data-testid="detail-body">
              {detailQuery.data && blocks.length === 0 ? <p className="text-sm text-[#5c6f64]">还没有详情。可以写文字，再插入图片。</p> : null}
              {blocks.map((block, blockIndex) =>
                block.type === "paragraph" ? (
                  <p key={`text-${blockIndex}`} className="whitespace-pre-wrap text-sm leading-6">
                    {block.text}
                  </p>
                ) : (
                  <PrivateImage key={`${block.imageId}-${blockIndex}`} id={block.imageId} alt={`详情图片 ${blockIndex + 1}`} />
                ),
              )}
            </div>
            <Textarea id="detail-draft" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="写一段商品说明" />
            <Button type="button" variant="trade" disabled={busy || !draft.trim()} onClick={() => void saveDetail()}>
              {busy ? "保存中…" : "添加文字到详情"}
            </Button>
            <label className="block text-sm" htmlFor="detail-images">
              插入详情图片（待确认）
              <input
                id="detail-images"
                className="mt-1 block w-full text-sm"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                disabled={busy}
                onChange={(event) => {
                  void upload("detail", event.target.files);
                  event.target.value = "";
                }}
              />
            </label>
          </div>
        </>
      ) : null}
      {imageQuery.error || detailQuery.error ? <p className="text-sm text-[#b42318]">{imageQuery.error || detailQuery.error}</p> : null}
      {notice ? <p className="text-sm text-[#146c43]">{notice}</p> : null}
      {error ? <p className="text-sm text-[#b42318]">{error}</p> : null}
    </section>
  );
}
