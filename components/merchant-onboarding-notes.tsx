import { MERCHANT_ONBOARDING_NOTES } from "@/lib/rules";

export function MerchantOnboardingNotes() {
  return (
    <section className="rounded-xl bg-[#e7f2eb] p-4 text-sm leading-6 text-[#173024] ring-1 ring-[#d5e3d8]">
      <h2 className="font-medium">待确认</h2>
      <p className="mt-1 text-[#5c6f64]">下面是这次最小流程使用的工作假设，不是已经确认的业务规则。</p>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        {MERCHANT_ONBOARDING_NOTES.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </section>
  );
}
