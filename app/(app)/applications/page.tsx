"use client";

import { useState } from "react";
import { ApiError, api } from "@/components/api";
import { formatWhen } from "@/components/format";
import { MerchantOnboardingNotes } from "@/components/merchant-onboarding-notes";
import { useRemote } from "@/components/use-remote";
import { useSession } from "@/components/session";
import { EmptyBlock, ErrorBlock, LoadingBlock } from "@/components/states";
import { Button } from "@/components/ui/button";

type Application = {
  id: string;
  merchantName: string;
  contactName: string;
  contactPhone: string;
  status: "pending" | "approved" | "rejected";
  statusLabel: string;
  createdAt: string;
  reviewedAt: string | null;
  reviewedByName: string | null;
};

export default function ApplicationsPage() {
  const session = useSession();
  const isPlatform = session.user.role === "platform";
  const query = useRemote<{ applications: Application[] }>(isPlatform ? "/api/merchant-applications" : null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function decide(id: string, decision: "approve" | "reject") {
    setBusyId(id);
    setNotice(null);
    try {
      await api(`/api/merchant-applications/${id}/decision`, {
        method: "POST",
        body: JSON.stringify({ decision }),
      });
      setNotice(decision === "approve" ? "已通过。该联系电话现在可以短信登录。（待确认）" : "已驳回。没有创建登录账号。（待确认）");
      query.reload();
    } catch (reason) {
      setNotice(reason instanceof ApiError ? reason.message : "没有完成审核");
    } finally {
      setBusyId(null);
    }
  }

  if (!isPlatform) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold">入驻审核</h1>
        <p className="rounded-xl bg-white px-4 py-3 text-sm ring-1 ring-[#d5e3d8]">待确认：只有平台角色可以审核入驻申请。</p>
      </div>
    );
  }

  const applications = query.data?.applications ?? null;

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm text-[#146c43]">路径 /applications（待确认）</p>
        <h1 className="mt-1 text-xl font-semibold">入驻审核</h1>
        <p className="mt-1 text-sm leading-6 text-[#5c6f64]">对待审核的申请选择通过或驳回。通过后才创建供货方登录账号。</p>
      </div>
      <MerchantOnboardingNotes />
      {notice ? <p className="rounded-xl bg-white px-4 py-3 text-sm ring-1 ring-[#d5e3d8]">{notice}</p> : null}
      {query.error ? <ErrorBlock message={query.error} onRetry={query.reload} /> : null}
      {query.loading ? <LoadingBlock label="正在读取入驻申请…" /> : null}
      {applications && applications.length === 0 ? <EmptyBlock title="还没有入驻申请" detail="公开页提交后，待审核的记录会出现在这里。" /> : null}
      {applications?.map((item) => (
        <article key={item.id} className="space-y-3 rounded-xl bg-white p-4 ring-1 ring-[#d5e3d8]">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-medium">{item.merchantName}</h2>
              <p className="mt-1 text-sm text-[#5c6f64]">提交于 {formatWhen(item.createdAt)}</p>
            </div>
            <p className="text-sm font-medium text-[#146c43]">
              {item.statusLabel}
              <span className="font-normal text-[#5c6f64]">（待确认）</span>
            </p>
          </div>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-[#5c6f64]">联系人（待确认）</dt>
              <dd>{item.contactName}</dd>
            </div>
            <div>
              <dt className="text-[#5c6f64]">联系电话（待确认）</dt>
              <dd>{item.contactPhone}</dd>
            </div>
          </dl>
          {item.reviewedAt ? (
            <p className="text-sm text-[#5c6f64]">
              {item.reviewedByName ?? "平台"} 于 {formatWhen(item.reviewedAt)} 完成审核
            </p>
          ) : null}
          {item.status === "pending" ? (
            <div className="flex gap-2">
              <Button type="button" variant="trade" className="h-10" disabled={busyId !== null} onClick={() => void decide(item.id, "approve")}>
                {busyId === item.id ? "提交中…" : "通过"}
              </Button>
              <Button type="button" variant="outline" className="h-10" disabled={busyId !== null} onClick={() => void decide(item.id, "reject")}>
                驳回
              </Button>
            </div>
          ) : null}
        </article>
      ))}
    </div>
  );
}
