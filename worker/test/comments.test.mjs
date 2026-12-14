// 留言 tag @meta.ai：等 Meta AI 回答再通知，草稿參考它的回答；Meta AI 自己的回覆不通知。
// 「現在發」排進排程，一次執行只發一篇。用法：node test/comments.test.mjs <wrangler 打包出來的 index.js>
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const worker = (await import(pathToFileURL(resolve(process.argv[2])).href)).default;
const store = new Map();
const KV = {
  async get(k) { return store.get(k) ?? null; },
  async put(k, v) { store.set(k, String(v)); },
  async delete(k) { store.delete(k); },
  async list({ prefix }) { return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; },
};
const prompts = [];
const env = {
  KV, TELEGRAM_BOT_TOKEN: "b", TELEGRAM_CHAT_ID: "42", AI_MODEL: "m",
  PICKS_URL: "https://raw.example/picks/", PAGES_URL: "https://pages.example/",
  OWNER_TZ: "Australia/Sydney", OWNER_LABEL: "雪梨", OWNER_HOURS: "8-24",
  AI: { async run(model, { messages }) { prompts.push(messages); return { response: "草稿" }; } },
};
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "+0000");
let conversation = [];
let calls = [];
let seq = 0;
globalThis.setTimeout = (fn) => { fn(); return 0; };
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  const method = init.method || "GET";
  const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init.body ? JSON.parse(init.body) : null;
  const params = Object.fromEntries(url.searchParams);
  calls.push({ host: url.host, path: url.pathname, method, body, params });
  const json = (data) => new Response(JSON.stringify(data));
  if (url.host === "api.telegram.org") return json({ ok: true, result: { message_id: 100 + seq++ } });
  if (url.host === "raw.example") return json({ date: url.pathname.split("/").pop().replace(".json", ""), repo: { url: "https://github.com/o/r" } });
  if (url.host === "graph.threads.com") {
    if (url.pathname.endsWith("/conversation")) return json({ data: conversation });
    if (url.pathname === "/v1.0/me/threads" && method === "POST") return json({ id: `c${seq++}` });
    if (url.pathname === "/v1.0/me/threads_publish") return json({ id: `tp${seq++}` });
    if (params.fields === "status,error_message") return json({ status: "FINISHED" });
    if (params.fields === "permalink") return json({ permalink: "https://threads.com/p/x" });
    if (params.fields === "text") return json({ text: "貼文內容" });
    return json({ id: "x" });
  }
  throw new Error(`unexpected ${method} ${url}`);
};
const sent = () => calls.filter((c) => c.host === "api.telegram.org" && c.path.endsWith("/sendMessage")).map((c) => c.body.text);
store.set("auth", JSON.stringify({ token: "tt", refreshedAt: Date.now(), expiresAt: Date.now() + 1e10 }));

// 1. 剛問 @meta.ai、它還沒回：先不通知
const now = Math.ceil(Date.now() / 900000) * 900000; // 留言在 15 分鐘整點檢查
store.set("history", JSON.stringify({ posts: [{ id: "p1", at: now - 3600000, hook: "開頭" }] }));
conversation = [
  { id: "q1", text: "@meta.ai 這模型可以在 aws bedrock 用嗎", username: "sam", timestamp: iso(now - 5 * 60000), replied_to: { id: "p1" } },
];
await worker.scheduled({ scheduledTime: now }, env);
assert.equal(sent().length, 0);
console.log("waits for meta ai ok");

// 2. Meta AI 回了：通知問的那則，附上 Meta AI 的回答，草稿參考它；Meta AI 那則不另外通知
conversation.push({ id: "m1", text: "可以，12/1 就上架 Bedrock 了。", username: "meta.ai", timestamp: iso(now), replied_to: { id: "q1" } });
calls = [];
await worker.scheduled({ scheduledTime: now + 15 * 60000 }, env);
assert.equal(sent().length, 1);
assert.match(sent()[0], /@sam/);
assert.match(sent()[0], /Meta AI 的回答：[\s\S]*12\/1 就上架 Bedrock/);
const [system, user] = prompts.at(-1).map((m) => m.content);
assert.match(system, /tag 了 @meta\.ai/);
assert.match(user, /Meta AI（@meta\.ai）已經回答：\n可以，12\/1 就上架 Bedrock 了。/);
console.log("meta ai answer in draft ok");

// 3. 等太久 Meta AI 都沒回：照樣通知，說明沒等到
conversation.push({ id: "q2", text: "@meta.ai 推薦裝嗎", username: "noth", timestamp: iso(now - 40 * 60000), replied_to: { id: "p1" } });
calls = [];
await worker.scheduled({ scheduledTime: now + 30 * 60000 }, env);
assert.equal(sent().length, 1);
assert.match(sent()[0], /Meta AI 都沒回答/);
console.log("meta ai timeout ok");

// 4. 「現在發」只排進排程；兩篇同時到期時一次只發一篇
store.set("webhook_secret", "s");
const press = (data, messageId) => worker.fetch(new Request("https://w/telegram", {
  method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "s" },
  body: JSON.stringify({ callback_query: { id: "q", data, message: { chat: { id: 42 }, message_id: messageId, caption: "貼文" } } }),
}), env);
calls = [];
await press("post:2026-12-20", 7);
await press("post:2026-12-21", 8);
const threadsPosts = () => calls.filter((c) => c.path === "/v1.0/me/threads" && c.method === "POST");
assert.equal(threadsPosts().length, 0);
assert.ok(JSON.parse(store.get("schedule"))["2026-12-20"].now);
const tick = now + 60000 * 46; // 不是 15 分鐘整點
calls = [];
await worker.scheduled({ scheduledTime: tick }, env);
assert.equal(threadsPosts().length, 2); // 第一篇：貼文 + 留言區連結
assert.deepEqual(Object.keys(JSON.parse(store.get("schedule"))), ["2026-12-21"]);
calls = [];
await worker.scheduled({ scheduledTime: tick + 60000 }, env);
assert.equal(threadsPosts().length, 2);
assert.deepEqual(JSON.parse(store.get("schedule")), {});
console.log("post now queues, one per run ok");
console.log("ALL OK");
