/**
 * 商家入驻 MVP。
 * 字段、状态名、谁能审核、登录账号如何创建、驳回后能否再申请，都是待确认的工作假设。
 * 同一组说明见 MERCHANT_ONBOARDING_NOTES，并展示在申请页和审核页。
 * 通过时才插入 merchants 与 users（role = merchant，phone = 联系电话），
 * 这样现有 getActorByPhone / 短信验证码登录能找到账号。未通过不插用户。
 * 不记录、不返回验证码，也不改变未登记号码的 OTP 行为。
 */
import { randomBytes } from "node:crypto";
import { exec, getPool, one, query, transaction } from "./db";
import { normalizePhone } from "./otp";
import { MERCHANT_ONBOARDING_LIST_LIMIT, MERCHANT_ONBOARDING_TEXT_MAX } from "./rules";
import type { Actor, Err, Result } from "./types";

export type MerchantApplicationStatus = "pending" | "approved" | "rejected";

export type MerchantApplicationView = {
  id: string;
  merchantName: string;
  contactName: string;
  contactPhone: string;
  status: MerchantApplicationStatus;
  statusLabel: string;
  createdAt: string;
  reviewedAt: string | null;
  reviewedByName: string | null;
  merchantId: string | null;
  userId: string | null;
};

const STATUS_LABEL: Record<MerchantApplicationStatus, string> = {
  pending: "待审核",
  approved: "通过",
  rejected: "驳回",
};

type ApplicationRow = {
  id: string;
  merchant_name: string;
  contact_name: string;
  contact_phone: string;
  status: MerchantApplicationStatus;
  created_at: Date | string;
  reviewed_at: Date | string | null;
  reviewed_by_name: string | null;
  merchant_id: string | null;
  user_id: string | null;
};

const APPLICATION_COLUMNS =
  "id, merchant_name, contact_name, contact_phone, status, created_at, reviewed_at, reviewed_by_name, merchant_id, user_id";

class MerchantApplicationStop extends Error {
  constructor(readonly reason: "duplicate" | "missing" | "not_pending" | "phone_taken") {
    super(reason);
  }
}

function nid(prefix: string): string {
  return `${prefix}_${randomBytes(6).toString("hex")}`;
}

function fail(code: string, message: string, httpStatus: number): Err {
  return { ok: false, code, message, httpStatus };
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function cleanText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || hasControlChar(trimmed)) return null;
  if ([...trimmed].length > MERCHANT_ONBOARDING_TEXT_MAX) return null;
  return trimmed;
}

function toView(row: ApplicationRow): MerchantApplicationView {
  return {
    id: row.id,
    merchantName: row.merchant_name,
    contactName: row.contact_name,
    contactPhone: row.contact_phone,
    status: row.status,
    statusLabel: STATUS_LABEL[row.status],
    createdAt: iso(row.created_at),
    reviewedAt: row.reviewed_at ? iso(row.reviewed_at) : null,
    reviewedByName: row.reviewed_by_name,
    merchantId: row.merchant_id,
    userId: row.user_id,
  };
}

function pgConstraint(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const row = error as { code?: string; constraint?: string };
  if (row.code !== "23505") return null;
  return row.constraint ?? "";
}

async function readApplication(id: string): Promise<ApplicationRow | null> {
  return one<ApplicationRow>(getPool(), `SELECT ${APPLICATION_COLUMNS} FROM merchant_applications WHERE id = $1`, [id]);
}

export async function submitMerchantApplication(input: {
  merchantName: unknown;
  contactName: unknown;
  contactPhone: unknown;
}): Promise<Result<{ application: MerchantApplicationView }>> {
  const merchantName = cleanText(input.merchantName);
  const contactName = cleanText(input.contactName);
  if (!merchantName || !contactName) {
    return fail(
      "INVALID_INPUT",
      `请填写商家名称和联系人，各不超过 ${MERCHANT_ONBOARDING_TEXT_MAX} 个字。（待确认）`,
      400,
    );
  }
  const contactPhone = normalizePhone(input.contactPhone);
  if (!contactPhone) {
    return fail("INVALID_INPUT", "请输入大陆 11 位联系电话。（待确认：通过后作为登录手机号）", 400);
  }
  const id = nid("app");
  try {
    await transaction(async (client) => {
      const existingUser = await one<{ id: string }>(client, "SELECT id FROM users WHERE phone = $1", [contactPhone]);
      if (existingUser) throw new MerchantApplicationStop("duplicate");
      const pending = await one<{ id: string }>(
        client,
        "SELECT id FROM merchant_applications WHERE contact_phone = $1 AND status = 'pending'",
        [contactPhone],
      );
      if (pending) throw new MerchantApplicationStop("duplicate");
      await exec(
        client,
        `INSERT INTO merchant_applications (id, merchant_name, contact_name, contact_phone, status, created_at)
         VALUES ($1, $2, $3, $4, 'pending', NOW())`,
        [id, merchantName, contactName, contactPhone],
      );
    });
  } catch (error) {
    const constraint = pgConstraint(error);
    if (
      error instanceof MerchantApplicationStop ||
      constraint === "merchant_applications_one_pending_phone" ||
      constraint === "users_phone_key"
    ) {
      return fail("APPLICATION_EXISTS", "该手机号已有待审核申请，或已经可以登录，暂不能再次提交。（待确认）", 409);
    }
    throw error;
  }
  const row = await readApplication(id);
  if (!row) return fail("NOT_FOUND", "申请提交后没有读到。", 500);
  return { ok: true, data: { application: toView(row) } };
}

export async function listMerchantApplications(actor: Actor): Promise<Result<{ applications: MerchantApplicationView[] }>> {
  if (actor.role !== "platform") {
    return fail("FORBIDDEN", "待确认：只有平台角色可以查看入驻申请。", 403);
  }
  const rows = await query<ApplicationRow>(
    getPool(),
    `SELECT ${APPLICATION_COLUMNS}
     FROM merchant_applications
     ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC
     LIMIT $1`,
    [MERCHANT_ONBOARDING_LIST_LIMIT],
  );
  return { ok: true, data: { applications: rows.map(toView) } };
}

export async function decideMerchantApplication(
  actor: Actor,
  applicationId: string,
  decision: "approve" | "reject",
): Promise<Result<{ application: MerchantApplicationView }>> {
  if (actor.role !== "platform") {
    return fail("FORBIDDEN", "待确认：只有平台角色可以审核入驻申请。", 403);
  }
  const id = applicationId.trim();
  if (!id) return fail("NOT_FOUND", "没有这张入驻申请。", 404);

  if (decision === "reject") {
    const updated = await exec(
      getPool(),
      `UPDATE merchant_applications
       SET status = 'rejected', reviewed_at = NOW(), reviewed_by = $2, reviewed_by_name = $3
       WHERE id = $1 AND status = 'pending'`,
      [id, actor.userId, actor.displayName],
    );
    if (updated !== 1) return missingOrClosed(id);
    const row = await readApplication(id);
    if (!row) return fail("NOT_FOUND", "没有这张入驻申请。", 404);
    return { ok: true, data: { application: toView(row) } };
  }

  const merchantId = nid("mch");
  const userId = nid("usr");
  try {
    await transaction(async (client) => {
      const current = await one<ApplicationRow>(
        client,
        `SELECT ${APPLICATION_COLUMNS} FROM merchant_applications WHERE id = $1 FOR UPDATE`,
        [id],
      );
      if (!current) throw new MerchantApplicationStop("missing");
      if (current.status !== "pending") throw new MerchantApplicationStop("not_pending");
      const taken = await one<{ id: string }>(client, "SELECT id FROM users WHERE phone = $1", [current.contact_phone]);
      if (taken) throw new MerchantApplicationStop("phone_taken");
      await exec(client, "INSERT INTO merchants (id, name, group_id, created_at) VALUES ($1, $2, NULL, NOW())", [
        merchantId,
        current.merchant_name,
      ]);
      await exec(
        client,
        `INSERT INTO users (id, display_name, role, merchant_id, group_id, phone, created_at)
         VALUES ($1, $2, 'merchant', $3, NULL, $4, NOW())`,
        [userId, current.contact_name, merchantId, current.contact_phone],
      );
      const changed = await exec(
        client,
        `UPDATE merchant_applications
         SET status = 'approved', reviewed_at = NOW(), reviewed_by = $2, reviewed_by_name = $3, merchant_id = $4, user_id = $5
         WHERE id = $1 AND status = 'pending'`,
        [id, actor.userId, actor.displayName, merchantId, userId],
      );
      if (changed !== 1) throw new MerchantApplicationStop("not_pending");
    });
  } catch (error) {
    if (error instanceof MerchantApplicationStop) {
      if (error.reason === "missing") return fail("NOT_FOUND", "没有这张入驻申请。", 404);
      if (error.reason === "phone_taken") {
        return fail("PHONE_ALREADY_REGISTERED", "待确认：该联系电话已有登录账号，申请仍保持待审核，没有新建商家。", 409);
      }
      return fail("APPLICATION_NOT_PENDING", "待确认：只有待审核的申请可以通过或驳回。", 409);
    }
    if (pgConstraint(error) === "users_phone_key") {
      return fail("PHONE_ALREADY_REGISTERED", "待确认：该联系电话已有登录账号，申请仍保持待审核，没有新建商家。", 409);
    }
    throw error;
  }

  const row = await readApplication(id);
  if (!row) return fail("NOT_FOUND", "没有这张入驻申请。", 404);
  return { ok: true, data: { application: toView(row) } };
}

async function missingOrClosed(id: string): Promise<Err> {
  const exists = await one<{ id: string }>(getPool(), "SELECT id FROM merchant_applications WHERE id = $1", [id]);
  if (!exists) return fail("NOT_FOUND", "没有这张入驻申请。", 404);
  return fail("APPLICATION_NOT_PENDING", "待确认：只有待审核的申请可以通过或驳回。", 409);
}
