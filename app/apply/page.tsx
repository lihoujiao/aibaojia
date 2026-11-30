"use client";

import { useState } from "react";
import Link from "next/link";
import { ApiError, api } from "@/components/api";
import { MerchantOnboardingNotes } from "@/components/merchant-onboarding-notes";
import { ErrorBlock } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Submitted = {
  id: string;
  status: string;
  statusLabel: string;
};

export default function ApplyPage() {
  const [merchantName, setMerchantName] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<Submitted | null>(null);
  const [pending, setPending] = useState(false);

  async function submit() {
    setPending(true);
    setError(null);
    try {
      const result = await api<{ application: Submitted }>("/api/merchant-applications", {
        method: "POST",
        body: JSON.stringify({ merchantName, contactName, contactPhone }),
      });
      setSubmitted(result.application);
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "没有提交申请");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-[calc(100vh-2.5rem)] w-full max-w-lg flex-col gap-4 px-4 py-6">
      <header className="rounded-2xl bg-[#146c43] px-5 py-6 text-white">
        <p className="text-xs text-white/75">路径 /apply（待确认）</p>
        <h1 className="mt-1 text-2xl font-semibold">商家入驻申请</h1>
        <p className="mt-2 text-sm leading-6 text-white/85">不用登录即可提交。提交后是待审核，通过之前不能用这个手机号登录。</p>
      </header>
      <MerchantOnboardingNotes />
      {submitted ? (
        <section className="rounded-xl bg-white p-4 text-sm leading-6 ring-1 ring-[#d5e3d8]">
          <h2 className="font-medium">已提交</h2>
          <p className="mt-2">
            当前状态：{submitted.statusLabel}（待确认）
          </p>
          <p className="mt-1 text-[#5c6f64]">待确认：平台通过后，用联系电话在登录页获取验证码。驳回不会创建登录账号。</p>
          <Link href="/login" className="mt-3 inline-block text-[#146c43] underline underline-offset-2">
            返回登录
          </Link>
        </section>
      ) : (
        <form
          className="space-y-3 rounded-xl bg-white p-4 ring-1 ring-[#d5e3d8]"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="merchant-name">
              商家名称<span className="ml-1 font-normal text-[#5c6f64]">（待确认）</span>
            </Label>
            <Input
              id="merchant-name"
              name="merchantName"
              autoComplete="organization"
              value={merchantName}
              onChange={(event) => setMerchantName(event.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="contact-name">
              联系人<span className="ml-1 font-normal text-[#5c6f64]">（待确认）</span>
            </Label>
            <Input
              id="contact-name"
              name="contactName"
              autoComplete="name"
              value={contactName}
              onChange={(event) => setContactName(event.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="contact-phone">
              联系电话<span className="ml-1 font-normal text-[#5c6f64]">（待确认）</span>
            </Label>
            <Input
              id="contact-phone"
              name="contactPhone"
              inputMode="numeric"
              autoComplete="tel"
              value={contactPhone}
              onChange={(event) => setContactPhone(event.target.value)}
              required
            />
          </div>
          {error ? <ErrorBlock message={error} /> : null}
          <Button type="submit" variant="trade" className="h-11 w-full" disabled={pending}>
            {pending ? "提交中…" : "提交申请"}
          </Button>
        </form>
      )}
      <p className="text-sm">
        <Link href="/login" className="text-[#146c43] underline underline-offset-2">
          已有账号，去登录
        </Link>
      </p>
    </div>
  );
}
