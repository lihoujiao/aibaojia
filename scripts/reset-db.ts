import { Client } from "pg";
import { assertLocalResetAllowed } from "../lib/launch-env";

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL?.trim() ?? "";
  const allowed = assertLocalResetAllowed(url, process.env);
  if (!allowed.ok) {
    console.error(allowed.message);
    process.exit(1);
  }
  const client = new Client({ connectionString: url });
  await client.connect();
  await client.query("DROP SCHEMA public CASCADE");
  await client.query("CREATE SCHEMA public");
  await client.end();
  console.log("已清空当前库结构。非生产环境下次启动会写入示例数据；生产环境不会自动写入。");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "清空数据库失败";
  console.error(message);
  process.exit(1);
});
