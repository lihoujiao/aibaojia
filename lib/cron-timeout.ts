import { createHash, timingSafeEqual } from "node:crypto";
import { ready } from "./runtime";
import { judgeDueTimeouts } from "./timeout-judge";

export function authorizeCron(
  request: Request,
  env: NodeJS.ProcessEnv = process.env,
): { ok: true } | { ok: false; status: number; code: string; message: string } {
  const configured = env.CRON_SECRET?.trim() ?? "";
  if (!configured) {
    return {
      ok: false,
      status: 503,
      code: "CRON_NOT_CONFIGURED",
      message: "超时判定入口未配置 CRON_SECRET，已拒绝且未执行。",
    };
  }
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  const presented = match?.[1] ?? "";
  if (!presented || !sameSecret(presented, configured)) {
    return {
      ok: false,
      status: 401,
      code: "CRON_UNAUTHORIZED",
      message: "超时判定入口鉴权失败，已拒绝且未执行。",
    };
  }
  return { ok: true };
}

function sameSecret(presented: string, configured: string): boolean {
  const left = createHash("sha256").update(presented).digest();
  const right = createHash("sha256").update(configured).digest();
  return timingSafeEqual(left, right);
}

export async function handleJudgeDueTimeouts(request: Request): Promise<Response> {
  const auth = authorizeCron(request);
  if (!auth.ok) {
    return Response.json({ ok: false, code: auth.code, message: auth.message }, { status: auth.status });
  }
  await ready();
  const result = await judgeDueTimeouts();
  return Response.json({
    ok: true,
    skippedLock: result.skippedLock,
    judged: result.judged,
  });
}
