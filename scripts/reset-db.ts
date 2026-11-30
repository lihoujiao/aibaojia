import { Client } from "pg";

if (process.env.NODE_ENV === "production") {
  console.error("生产环境拒绝清空数据库。不会连接或修改生产库。");
  process.exit(1);
}

const url = process.env.DATABASE_URL;
if (!url || !url.startsWith("postgres")) {
  throw new Error("请设置 PostgreSQL DATABASE_URL。不会使用 SQLite。");
}
const client = new Client({ connectionString: url });
await client.connect();
await client.query("DROP SCHEMA public CASCADE");
await client.query("CREATE SCHEMA public");
await client.end();
console.log("已清空当前库结构。非生产环境下次启动会写入示例数据；生产环境不会自动写入。");
