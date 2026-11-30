export const LOCAL_DEV_DATABASE_URL = "postgres://quoteapp@127.0.0.1:5432/quote_dev";

export type LaunchMode = "dev" | "start" | "reset";

export type LaunchDecision = { ok: true; databaseUrl: string } | { ok: false; message: string };

const POSTGRES_URL = /^postgres(ql)?:\/\//i;

type LaunchEnv = {
  NODE_ENV?: string;
  DATABASE_URL?: string;
};

export function allowsDemoSeed(env: LaunchEnv = process.env): boolean {
  return env.NODE_ENV !== "production";
}

export function isLoopbackPostgres(url: string): boolean {
  if (!POSTGRES_URL.test(url)) return false;
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

export function assertLocalResetAllowed(databaseUrl: string, env: LaunchEnv = process.env): { ok: true } | { ok: false; message: string } {
  if (env.NODE_ENV === "production") {
    return { ok: false, message: "生产环境拒绝清空数据库。不会连接或修改生产库。" };
  }
  if (!isLoopbackPostgres(databaseUrl)) {
    return { ok: false, message: "拒绝清空非本机数据库。即使未设置 NODE_ENV=production，也不会连接已注入的远端库。" };
  }
  return { ok: true };
}

export function resolveDatabaseLaunch(mode: LaunchMode, env: LaunchEnv = process.env): LaunchDecision {
  const production = env.NODE_ENV === "production";
  const current = env.DATABASE_URL?.trim() ?? "";

  if (mode === "start") {
    if (!POSTGRES_URL.test(current)) {
      return {
        ok: false,
        message: "生产启动需要已注入的 PostgreSQL DATABASE_URL。未设置或不是 PostgreSQL 时不会连接本地或示例库。",
      };
    }
    return { ok: true, databaseUrl: current };
  }

  if (production) {
    return {
      ok: false,
      message:
        mode === "reset"
          ? "生产环境拒绝清空数据库。不会连接或修改生产库。"
          : "生产环境不能使用本地示例库启动开发服务。",
    };
  }

  if (!current) return { ok: true, databaseUrl: LOCAL_DEV_DATABASE_URL };
  if (!POSTGRES_URL.test(current)) {
    return { ok: false, message: "DATABASE_URL 必须是 PostgreSQL 连接串。不会改用 SQLite 或本地示例库。" };
  }
  if (mode === "reset") {
    const allowed = assertLocalResetAllowed(current, env);
    if (!allowed.ok) return allowed;
  }
  return { ok: true, databaseUrl: current };
}
