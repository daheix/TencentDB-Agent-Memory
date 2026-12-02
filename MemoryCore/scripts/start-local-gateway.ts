/**
 * 本地生产启动：TdaiGateway（8420）+ initAdmin。
 * 配置读 CWD ./tdai-gateway.yaml（已从 tdai-gateway.standalone.yaml 复制）。
 * LLM 未配真实 key 时用占位启动，蒸馏功能不可用但不阻塞服务。
 * admin user_key 自动写入 ~/.memory-tencentdb/.agent-mem-key（dsh 插件 apiKeyPath）。
 * 用法：node --import tsx scripts/start-local-gateway.ts
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import { TdaiGateway } from "../src/gateway/server.js";

const KEY_FILE = path.join(os.homedir(), ".memory-tencentdb", ".agent-mem-key");

function post(pathname: string, body: unknown): Promise<{ status: number; body: any }> {
  const json = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      new URL(pathname, `http://127.0.0.1:8420`),
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(json)) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf-8");
          try { resolve({ status: res.statusCode ?? 0, body: JSON.parse(raw) }); }
          catch { resolve({ status: res.statusCode ?? 0, body: raw }); }
        });
      },
    );
    req.on("error", reject);
    req.write(json);
    req.end();
  });
}

const gateway = new TdaiGateway({});

async function shutdown() {
  try { await gateway.stop(); } catch { /* ignore */ }
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await gateway.start();

// initAdmin：生成 admin user_key，持久化到 dsh 插件 apiKeyPath
let adminKey = "";
try {
  const admin = await post("/v3/internal/meta/user/init-admin", { username: "admin" });
  adminKey = admin.body?.data?.user_key ?? admin.body?.data?.default_user_key ?? "";
} catch (e) {
  console.log("[local-gateway] init-admin failed (可能已初始化):", String(e));
}
if (adminKey) {
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
  fs.writeFileSync(KEY_FILE, adminKey, { mode: 0o600 });
  console.log(`ADMIN_KEY_FILE=${KEY_FILE}`);
}

console.log("GATEWAY_READY");
console.log("PORT=8420");
setInterval(() => { /* keep-alive */ }, 1 << 30);