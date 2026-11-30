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
  return { ok: true, databaseUrl: current };
}
