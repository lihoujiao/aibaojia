import assert from "node:assert/strict";
import { after, test } from "node:test";
import { exec, getPool, one } from "../lib/db";
import {
  handleCreateQuote,
  handleCreateSku,
  handleDecideMerchantApplication,
  handleListMerchantApplications,
  handleSubmitMerchantApplication,
  handleVerifyOtp,
} from "../lib/http/handlers";
import { authed, login, PHONES, readJson, tempDb } from "./helpers";

const ctxPromise = tempDb();
after(async () => (await ctxPromise).cleanup());

function submit(body: Record<string, unknown>): Request {
  return new Request("http://local/api/merchant-applications", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function decide(id: string, cookie: string | null, decision: string): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (cookie) headers.set("cookie", cookie);
  return new Request(`http://local/api/merchant-applications/${id}/decision`, {
    method: "POST",
    headers,
    body: JSON.stringify({ decision }),
  });
}

async function userByPhone(phone: string) {
  return one<{ id: string; role: string; merchant_id: string | null; display_name: string; phone: string }>(
    getPool(),
    "SELECT id, role, merchant_id, display_name, phone FROM users WHERE phone = $1",
    [phone],
  );
}

test("公开提交创建待审核记录，无效输入和重复号码不创建登录", async () => {
  await ctxPromise;
  const response = await handleSubmitMerchantApplication(
    submit({ merchantName: " 待确认果园 ", contactName: "张三", contactPhone: "13900001001" }),
  );
  assert.equal(response.headers.get("set-cookie"), null);
  const created = await readJson(response);
  assert.equal(created.status, 200);
  const application = (created.body.data as { application: { id: string; status: string; statusLabel: string; contactPhone: string } }).application;
  assert.equal(application.status, "pending");
  assert.equal(application.statusLabel, "待审核");
  assert.equal(application.contactPhone, "13900001001");
  assert.equal(JSON.stringify(created.body).includes("验证码"), false);
  const row = await one<{ status: string; merchant_name: string; contact_name: string; merchant_id: string | null; user_id: string | null }>(
    getPool(),
    "SELECT status, merchant_name, contact_name, merchant_id, user_id FROM merchant_applications WHERE id = $1",
    [application.id],
  );
  assert.equal(row?.status, "pending");
  assert.equal(row?.merchant_name, "待确认果园");
  assert.equal(row?.contact_name, "张三");
  assert.equal(row?.merchant_id, null);
  assert.equal(row?.user_id, null);
  assert.equal(await userByPhone("13900001001"), null);

  const blank = await readJson(await handleSubmitMerchantApplication(submit({ merchantName: "  ", contactName: "李四", contactPhone: "13900001009" })));
  assert.equal(blank.status, 400);
  const badPhone = await readJson(await handleSubmitMerchantApplication(submit({ merchantName: "果园", contactName: "李四", contactPhone: "12345" })));
  assert.equal(badPhone.status, 400);
  const duplicate = await readJson(
    await handleSubmitMerchantApplication(submit({ merchantName: "另一家", contactName: "王五", contactPhone: "13900001001" })),
  );
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, "APPLICATION_EXISTS");
  const registered = await readJson(
    await handleSubmitMerchantApplication(submit({ merchantName: "撞号商家", contactName: "已有用户", contactPhone: PHONES.merchantA })),
  );
  assert.equal(registered.status, 409);
  const pendingCount = await one<{ c: string }>(
    getPool(),
    "SELECT COUNT(*)::text AS c FROM merchant_applications WHERE contact_phone = '13900001001'",
  );
  assert.equal(pendingCount?.c, "1");
  assert.equal(await userByPhone("13900001009"), null);
});

test("未登录和非平台角色不能查看或审核", async () => {
  await ctxPromise;
  const created = await readJson(
    await handleSubmitMerchantApplication(submit({ merchantName: "隔离商家", contactName: "赵六", contactPhone: "13900001002" })),
  );
  const id = (created.body.data as { application: { id: string } }).application.id;
  const anonymous = await readJson(await handleDecideMerchantApplication(decide(id, null, "approve"), id));
  assert.equal(anonymous.status, 401);
  const anonymousList = await readJson(await handleListMerchantApplications(new Request("http://local/api/merchant-applications")));
  assert.equal(anonymousList.status, 401);

  for (const phone of [PHONES.merchantA, PHONES.group, PHONES.service]) {
    const cookie = await login(phone);
    const denied = await readJson(await handleDecideMerchantApplication(decide(id, cookie, "approve"), id));
    assert.equal(denied.status, 403);
    const hidden = await readJson(await handleListMerchantApplications(authed("/api/merchant-applications", cookie)));
    assert.equal(hidden.status, 403);
  }

  const still = await one<{ status: string }>(getPool(), "SELECT status FROM merchant_applications WHERE id = $1", [id]);
  assert.equal(still?.status, "pending");
  assert.equal(await userByPhone("13900001002"), null);
});

test("平台可以通过或驳回；通过才创建登录，驳回不能登录", async () => {
  await ctxPromise;
  const platform = await login(PHONES.platform);
  const approvedPhone = "13900001003";
  const rejectedPhone = "13900001004";
  const takenPhone = "13900001005";

  const approvedSubmit = await readJson(
    await handleSubmitMerchantApplication(submit({ merchantName: "通过果园", contactName: "陈七", contactPhone: approvedPhone })),
  );
  const approvedId = (approvedSubmit.body.data as { application: { id: string } }).application.id;
  const approvedResponse = await handleDecideMerchantApplication(decide(approvedId, platform, "approve"), approvedId);
  assert.equal(approvedResponse.headers.get("set-cookie"), null);
  const approved = await readJson(approvedResponse);
  assert.equal(approved.status, 200);
  const approvedView = (approved.body.data as { application: { status: string; merchantId: string; userId: string; contactPhone: string } }).application;
  assert.equal(approvedView.status, "approved");
  assert.equal(approvedView.contactPhone, approvedPhone);

  const merchant = await one<{ id: string; name: string; group_id: string | null }>(
    getPool(),
    "SELECT id, name, group_id FROM merchants WHERE id = $1",
    [approvedView.merchantId],
  );
  assert.equal(merchant?.name, "通过果园");
  assert.equal(merchant?.group_id, null);
  const user = await userByPhone(approvedPhone);
  assert.ok(user);
  assert.equal(user?.id, approvedView.userId);
  assert.equal(user?.role, "merchant");
  assert.equal(user?.merchant_id, approvedView.merchantId);
  assert.equal(user?.display_name, "陈七");
  assert.equal(user?.phone, approvedPhone);

  const again = await readJson(await handleDecideMerchantApplication(decide(approvedId, platform, "approve"), approvedId));
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "APPLICATION_NOT_PENDING");

  const merchantCookie = await login(approvedPhone);
  const skuResponse = await readJson(
    await handleCreateSku(
      authed("/api/skus", merchantCookie, {
        method: "POST",
        body: {
          productName: "入驻后苹果",
          specName: "一级",
          baseUnitLabel: "斤",
          extraUnitLabel: "箱",
          extraNumerator: 10,
          extraDenominator: 1,
        },
      }),
    ),
  );
  assert.equal(skuResponse.status, 200);
  const sku = skuResponse.body.data as { id: string; units: Array<{ unitLabel: string; isBase: boolean }> };
  assert.equal(sku.units.length, 2);
  assert.equal(sku.units.some((unit) => unit.isBase && unit.unitLabel === "斤"), true);
  assert.equal(sku.units.some((unit) => unit.unitLabel === "箱"), true);
  const now = Date.now();
  const quote = await readJson(
    await handleCreateQuote(
      authed("/api/quotes", merchantCookie, {
        method: "POST",
        body: {
          skuId: sku.id,
          floorPriceYuan: "6.80",
          validFrom: new Date(now - 60_000).toISOString(),
          validUntil: new Date(now + 86_400_000).toISOString(),
        },
      }),
    ),
  );
  assert.equal(quote.status, 200);

  const rejectedSubmit = await readJson(
    await handleSubmitMerchantApplication(submit({ merchantName: "驳回果园", contactName: "周八", contactPhone: rejectedPhone })),
  );
  const rejectedId = (rejectedSubmit.body.data as { application: { id: string } }).application.id;
  const rejected = await readJson(await handleDecideMerchantApplication(decide(rejectedId, platform, "reject"), rejectedId));
  assert.equal(rejected.status, 200);
  assert.equal((rejected.body.data as { application: { status: string; merchantId: string | null } }).application.status, "rejected");
  assert.equal((rejected.body.data as { application: { merchantId: string | null } }).application.merchantId, null);
  assert.equal(await userByPhone(rejectedPhone), null);
  const named = await one<{ c: string }>(getPool(), "SELECT COUNT(*)::text AS c FROM merchants WHERE name = '驳回果园'");
  assert.equal(named?.c, "0");
  const verify = await readJson(
    await handleVerifyOtp(
      new Request("http://local/api/auth/otp/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone: rejectedPhone, code: "123456" }),
      }),
    ),
  );
  assert.equal(verify.status, 401);
  assert.equal(await userByPhone(rejectedPhone), null);
  const closed = await readJson(await handleDecideMerchantApplication(decide(rejectedId, platform, "approve"), rejectedId));
  assert.equal(closed.status, 409);

  const reapplied = await readJson(
    await handleSubmitMerchantApplication(submit({ merchantName: "驳回后再申请", contactName: "周八", contactPhone: rejectedPhone })),
  );
  assert.equal(reapplied.status, 200);
  assert.equal((reapplied.body.data as { application: { status: string } }).application.status, "pending");
  assert.equal(await userByPhone(rejectedPhone), null);

  const takenSubmit = await readJson(
    await handleSubmitMerchantApplication(submit({ merchantName: "占用前申请", contactName: "吴九", contactPhone: takenPhone })),
  );
  const takenId = (takenSubmit.body.data as { application: { id: string } }).application.id;
  await exec(getPool(), "INSERT INTO merchants (id, name, group_id, created_at) VALUES ('mch_taken', '占用商家', NULL, NOW())");
  await exec(
    getPool(),
    "INSERT INTO users (id, display_name, role, merchant_id, group_id, phone, created_at) VALUES ('usr_taken', '占用联系人', 'merchant', 'mch_taken', NULL, $1, NOW())",
    [takenPhone],
  );
  const blocked = await readJson(await handleDecideMerchantApplication(decide(takenId, platform, "approve"), takenId));
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, "PHONE_ALREADY_REGISTERED");
  const stayed = await one<{ status: string; merchant_id: string | null }>(
    getPool(),
    "SELECT status, merchant_id FROM merchant_applications WHERE id = $1",
    [takenId],
  );
  assert.equal(stayed?.status, "pending");
  assert.equal(stayed?.merchant_id, null);
  const takenUser = await userByPhone(takenPhone);
  assert.equal(takenUser?.id, "usr_taken");
  const leaked = await one<{ c: string }>(getPool(), "SELECT COUNT(*)::text AS c FROM merchants WHERE name = '占用前申请'");
  assert.equal(leaked?.c, "0");

  const list = await readJson(await handleListMerchantApplications(authed("/api/merchant-applications", platform)));
  assert.equal(list.status, 200);
  const applications = (list.body.data as { applications: Array<{ id: string; status: string }> }).applications;
  assert.equal(applications.some((item) => item.id === approvedId && item.status === "approved"), true);
  assert.equal(applications.some((item) => item.id === rejectedId && item.status === "rejected"), true);
  assert.equal(applications.findIndex((item) => item.status === "pending") < applications.findIndex((item) => item.status === "approved"), true);
});
