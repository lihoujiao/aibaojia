import assert from "node:assert/strict";
import { after, test } from "node:test";
import { handleMe, handleRequestOtp, handleVerifyOtp } from "../lib/http/handlers";
import { readTestOtp } from "../lib/otp";
import { shouldEnterApp } from "../lib/login-gate";
import { sessionCookieName, sessionSetCookie, signSession } from "../lib/session";
import { authed, login, PHONES, tempDb } from "./helpers";

const ctxPromise = tempDb();
after(async () => (await ctxPromise).cleanup());

test("有效会话可以恢复，过期或缺失会话不能进入", async () => {
  await ctxPromise;
  assert.equal(shouldEnterApp(200), true);
  assert.equal(shouldEnterApp(401), false);
  assert.equal(shouldEnterApp(500), false);

  const cookie = await login(PHONES.merchantA);
  const restored = await handleMe(authed("/api/me", cookie));
  assert.equal(restored.status, 200);
  assert.equal(shouldEnterApp(restored.status), true);
  const missing = await handleMe(new Request("http://local/api/me"));
  assert.equal(missing.status, 401);
  assert.equal(shouldEnterApp(missing.status), false);

  const secret = process.env.SESSION_SECRET ?? "";
  const expired = signSession("user-merchant-a", secret, Date.now() - 8 * 24 * 60 * 60 * 1000);
  const rejected = await handleMe(new Request("http://local/api/me", { headers: { cookie: `${sessionCookieName()}=${expired}` } }));
  assert.equal(rejected.status, 401);

  const header = sessionSetCookie("token");
  assert.match(header, /nq_session=/);
  assert.match(header, /HttpOnly/);
  assert.match(header, /Path=\//);
  assert.match(header, /SameSite=Lax/);
  assert.match(header, /Max-Age=604800/);
  assert.equal(header.includes("Secure"), false);
});

test("验证成功时写入的会话可被 /api/me 读到，且不会在读取时发验证码", async () => {
  await ctxPromise;
  const requested = await handleRequestOtp(
    new Request("http://local/api/auth/otp/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phone: PHONES.merchantB }),
    }),
  );
  assert.equal(requested.status, 200);
  const code = readTestOtp(PHONES.merchantB);
  assert.ok(code);
  const verified = await handleVerifyOtp(
    new Request("http://local/api/auth/otp/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phone: PHONES.merchantB, code }),
    }),
  );
  const setCookie = verified.headers.get("set-cookie") ?? "";
  assert.match(setCookie, /Max-Age=604800/);
  assert.match(setCookie, /HttpOnly/);
  const cookie = setCookie.split(";")[0];
  const me = await handleMe(new Request("http://local/api/me", { headers: { cookie } }));
  assert.equal(me.status, 200);
  const again = await handleMe(new Request("http://local/api/me", { headers: { cookie } }));
  assert.equal(again.status, 200);
  const body = JSON.stringify(await again.json());
  assert.equal(body.includes(code!), false);
});
