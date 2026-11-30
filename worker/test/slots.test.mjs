// /stats 與時段探索。用法：node test/slots.test.mjs <wrangler 打包出來的 index.js>
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const worker = (await import(pathToFileURL(resolve(process.argv[2])).href)).default;
const store = new Map();
const KV = { async get(k) { return store.get(k) ?? null; }, async put(k, v) { store.set(k, String(v)); }, async delete(k) { store.delete(k); } };
const env = { KV, TELEGRAM_BOT_TOKEN: "b", TELEGRAM_CHAT_ID: "42", OWNER_TZ: "Australia/Sydney", OWNER_LABEL: "雪梨", OWNER_HOURS: "8-24" };
const sent = [];
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  if (url.host === "api.telegram.org") { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ ok: true, result: {} })); }
  throw new Error("unexpected " + url);
};
store.set("webhook_secret", "s");
const now = Date.parse("2026-12-01T10:00:00+08:00");
Date.now = () => now;
const at = (d, h) => Date.parse(`2026-11-${d}T${String(h).padStart(2, "0")}:00:00+08:00`);
const posts = [];
for (let d = 10; d < 21; d++) posts.push({ id: "p" + d, at: at(d, 19), permalink: "https://t/" + d, hook: "hook " + d, topic: "AI Threads", kind: "daily", metrics: { views: 100 + d, likes: 3, replies: 1 } });
posts.push({ id: "x1", at: at(21, 12), permalink: "https://t/x1", hook: "noon", metrics: { views: 500, likes: 9, replies: 2 } });
posts.push({ id: "x2", at: at(22, 12), permalink: "https://t/x2", hook: "noon2", metrics: { views: 400, likes: 9, replies: 2 } });
store.set("history", JSON.stringify({ posts, followers: [{ date: "2026-11-10", count: 100 }, { date: "2026-12-01", count: 112 }] }));
async function command(text) {
  await worker.fetch(new Request("https://w/telegram", { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "s" }, body: JSON.stringify({ message: { chat: { id: 42 }, message_id: 1, text } }) }), env);
}
await command("/stats");
const stats = sent.at(-1).text;
assert.match(stats, /13 篇/);
assert.match(stats, /12 點（雪梨 15 點）：👀 450/);
assert.match(stats, /排在 今天 12:00.*12 點發的觀看中位數最高/);
// 13 posts -> 13 % 4 = 1, no explore. Make 15 -> explore
posts.push({ ...posts[0], id: "y1" }, { ...posts[0], id: "y2" });
store.set("history", JSON.stringify({ posts }));
await command("/stats@ottobot");
const ex = sent.at(-1).text;
console.log(ex.split("\n").at(-1));
assert.match(ex, /試試資料比較少的時段：(20|18|13|17|21|22|8) 點目前只有 0 篇資料/);
// 20 點 Taipei = 23 Sydney allowed with 8-24
assert.match(ex, /今天 20:00/);
console.log("ALL OK");
