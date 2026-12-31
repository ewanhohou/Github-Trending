// Threads + IG 發文、拿掉標籤、IG 重試、補發舊貼文。用法：node test/ig.test.mjs <wrangler 打包出來的 index.js>
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const worker = (await import(pathToFileURL(resolve(process.argv[2])).href)).default;

const store = new Map();
const KV = {
  async get(k) { return store.has(k) ? store.get(k) : null; },
  async put(k, v) { store.set(k, String(v)); },
  async delete(k) { store.delete(k); },
  async list({ prefix }) { return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; },
};
const env = {
  KV,
  TELEGRAM_BOT_TOKEN: "bot", TELEGRAM_CHAT_ID: "42",
  THREADS_APP_ID: "tid", THREADS_APP_SECRET: "tsecret",
  PICKS_URL: "https://raw.example/picks/", PAGES_URL: "https://pages.example/",
  OWNER_TZ: "Australia/Sydney", OWNER_LABEL: "雪梨", OWNER_HOURS: "8-24",
};

const pick = {
  date: "2026-11-27", image: "picks/2026-11-27.jpg",
  repo: { full_name: "owner/proj", url: "https://github.com/owner/proj" },
  tags: ["#A", "#B", "#C", "#D", "#E", "#F"],
};

let calls = [];
let igFail = false;
let accountLookups = 0;
let noPermalink = false;
const threadsDeleted = new Set();
let seq = 0;
globalThis.setTimeout = (fn) => { fn(); return 0; };

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  const method = init.method || "GET";
  const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init.body ? JSON.parse(init.body) : null;
  const params = Object.fromEntries(url.searchParams);
  calls.push({ host: url.host, path: url.pathname, method, body, params });
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status });

  if (url.host === "api.telegram.org") return json({ ok: true, result: { message_id: 900 + seq++ } });
  if (url.host === "raw.example") return json(pick);

  if (url.host === "graph.threads.com") {
    if (url.pathname === "/v1.0/me/threads" && method === "POST") return json({ id: `c${seq++}` });
    if (url.pathname === "/v1.0/me/threads_publish") return json({ id: `tp${seq++}` });
    const id = url.pathname.split("/").pop();
    if (params.fields === "status,error_message") return json({ status: "FINISHED" });
    if (params.fields === "permalink") return json({ permalink: `https://threads.com/p/${id}` });
    if (params.fields === "text") return threadsDeleted.has(id) ? json({ error: { message: "gone", code: 100 } }, 400) : json({ text: `舊貼文 ${id}\n#開源` });
    if (params.fields === "id") return threadsDeleted.has(id) ? json({ error: { message: "gone", code: 100, error_subcode: 33 } }, 400) : json({ id });
    return json({});
  }

  if (url.host === "graph.facebook.com") {
    assert.equal(params.access_token ?? body?.access_token, env.INSTAGRAM_TOKEN);
    if (url.pathname === "/v27.0/me/assigned_instagram_accounts") { accountLookups++; return json({ data: [{ id: "17841", username: "otto.scope" }] }); }
    if (url.pathname === "/v27.0/17841/media") {
      if (igFail === "token") return json({ error: { message: "Error validating access token", code: 190 } }, 400);
      if (igFail) return json({ error: { message: "Only photo or video can be accepted as media type.", code: 9004, error_subcode: 2207052 } }, 400);
      return json({ id: `igc${seq++}` });
    }
    if (url.pathname === "/v27.0/17841/media_publish") return json({ id: `igm${seq++}` });
    const id = url.pathname.split("/").pop();
    if (params.fields === "status_code") return json({ status_code: "FINISHED" });
    if (params.fields === "permalink") return noPermalink ? json({ error: { message: "nope", code: 100 } }, 400) : json({ permalink: `https://instagram.com/p/${id}` });
  }
  throw new Error(`unexpected fetch ${method} ${url}`);
};

const sent = (method) => calls.filter((c) => c.host === "api.telegram.org" && c.path.endsWith(`/${method}`)).map((c) => c.body);
const igCalls = () => calls.filter((c) => c.host === "graph.facebook.com" && c.method === "POST" && c.path.endsWith("/media"));
const threadsPosts = () => calls.filter((c) => c.host === "graph.threads.com" && c.path === "/v1.0/me/threads" && c.method === "POST");

store.set("webhook_secret", "s");
async function telegramUpdate(update) {
  const res = await worker.fetch(new Request("https://w.example/telegram", {
    method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "s" }, body: JSON.stringify(update),
  }), env);
  assert.equal(res.status, 200);
}
const press = (data, caption) => telegramUpdate({ callback_query: { id: "q", data, message: { chat: { id: 42 }, message_id: 7, caption } } });
const command = (text) => telegramUpdate({ message: { chat: { id: 42 }, message_id: 1, text } });

// 「現在發」只是排進排程，下一分鐘的排程才真的發：按完按鈕再跑一次（不是 15 分鐘整點，只會發文）
const tick = () => worker.scheduled({ scheduledTime: Math.floor(Date.now() / 900000) * 900000 + 960000 }, env);
const caption = "寫爬蟲最痛苦的就是洗雜訊。\n\n🚀 重點\n\n你們怎麼處理？\n#開源 #WebScraping #AIAgent\n";
store.set("auth", JSON.stringify({ token: "tt", refreshedAt: Date.now(), expiresAt: Date.now() + 1e10 }));

// 1. 沒設定 IG：只發 Threads，標籤拿掉
await press("post:2026-11-26", caption);
await tick();
const main = threadsPosts()[0].body;
assert.equal(main.text, "寫爬蟲最痛苦的就是洗雜訊。\n\n🚀 重點\n\n你們怎麼處理？");
assert.equal(main.topic_tag, "AI Threads");
assert.equal(igCalls().length, 0);
let kb = sent("editMessageReplyMarkup").at(-1).reply_markup.inline_keyboard;
assert.equal(kb.length, 1);
console.log("threads only, tags stripped ok");

// 2. 打開 IG 只要設定 token
const res = await worker.fetch(new Request("https://w.example/ig/auth"), env);
assert.equal(res.status, 404);
env.INSTAGRAM_TOKEN = "bisu";

// 3. Threads + IG
calls = [];
await press("post:2026-11-27", caption);
await tick();
assert.equal(threadsPosts().length, 2); // 貼文 + 連結回覆
const media = igCalls();
assert.equal(media.length, 1);
assert.equal(media[0].body.image_url, "https://pages.example/picks/2026-11-27.jpg");
assert.equal(media[0].body.caption, "寫爬蟲最痛苦的就是洗雜訊。\n\n🚀 重點\n\n你們怎麼處理？\n\n🔗 GitHub github.com/owner/proj\n\n#A #B #C #D #E");
kb = sent("editMessageReplyMarkup").at(-1).reply_markup.inline_keyboard;
assert.equal(kb[1][0].text, "📸 已發到 IG");
assert.match(kb[1][0].url, /instagram\.com\/p\/igm/);
assert.match(sent("sendMessage").find((m) => m.text.startsWith("✅ 已發到 Threads")).text, /📸 IG：https:\/\/instagram\.com/);
console.log("threads + ig ok");

// 4. Threads 那篇被刪掉重發，IG 不重複
const done = JSON.parse(store.get("post:2026-11-27"));
threadsDeleted.add(done.postId);
store.delete("lock:2026-11-27");
calls = [];
await press("post:2026-11-27", caption);
await tick();
assert.equal(threadsPosts().length, 2);
assert.equal(igCalls().length, 0);
assert.equal(JSON.parse(store.get("post:2026-11-27")).ig.id, done.ig.id);
console.log("threads repost keeps ig ok");

// 5. IG 失敗再重試
igFail = true;
calls = [];
await press("post:2026-11-28", caption);
await tick();
assert.equal(threadsPosts().length, 2);
kb = sent("editMessageReplyMarkup").at(-1).reply_markup.inline_keyboard;
assert.equal(kb[1][0].callback_data, "ig:2026-11-28");
assert.match(sent("sendMessage").find((m) => m.text.startsWith("⚠️ Threads 發好了")).text, /代碼 9004\/2207052/);
igFail = false;
calls = [];
await press("ig:2026-11-28", caption);
assert.equal(igCalls().length, 1);
assert.equal(threadsPosts().length, 0);
kb = sent("editMessageReplyMarkup").at(-1).reply_markup.inline_keyboard;
assert.equal(kb[1][0].text, "📸 已發到 IG");
calls = [];
await press("ig:2026-11-28", caption);
assert.equal(igCalls().length, 0);
console.log("ig retry ok");

// 6. 排程發文也會發 IG
const at = Date.parse("2026-11-29T19:00:00+08:00");
store.set("schedule", JSON.stringify({ "2026-11-29": { at, text: caption, chatId: 42, messageId: 8 } }));
calls = [];
await worker.scheduled({ scheduledTime: at + 60000 }, env);
assert.equal(threadsPosts()[0].body.text.includes("#"), false);
assert.equal(igCalls().length, 1);
console.log("scheduled + ig ok");

// 7. IG 帳號只查一次；8. 拿不到連結也算發成功；9. token 失效說清楚，清掉快取
assert.equal(accountLookups, 1);
noPermalink = true;
calls = [];
await press("post:2026-12-01", caption);
await tick();
kb = sent("editMessageReplyMarkup").at(-1).reply_markup.inline_keyboard;
assert.equal(kb[1][0].url, "https://www.instagram.com/otto.scope/");
noPermalink = false;
igFail = "token";
calls = [];
await press("post:2026-12-02", caption);
await tick();
assert.match(sent("sendMessage").find((m) => m.text.startsWith("⚠️ Threads 發好了")).text, /INSTAGRAM_TOKEN/);
assert.equal(store.has("ig_account"), false);
console.log("permalink fallback and bad token ok");

// 10. /ig_backfill 補發舊貼文
igFail = false;
for (const k of [...store.keys()]) if (k.startsWith("post:") || k.startsWith("lock:")) store.delete(k);
store.set("post:2026-11-01", JSON.stringify({ postId: "old1", replied: true }));
store.set("post:2026-11-03", JSON.stringify({ postId: "old3", replied: true }));
store.set("post:2026-11-04", JSON.stringify({ postId: "old4", replied: true, ig: { id: "already", permalink: "x" } }));
store.set("post:2026-11-05", JSON.stringify({ postId: "gone5", replied: true }));
store.set("post:2026-11-06", JSON.stringify({ postId: "old6", replied: true, ig: { error: "earlier" } }));
threadsDeleted.add("gone5");
calls = [];
await command("/ig_backfill");
assert.deepEqual(JSON.parse(store.get("ig_backfill")).days, ["2026-11-01", "2026-11-03", "2026-11-05", "2026-11-06"]);
const queued = sent("sendMessage").at(-1).text;
assert.match(queued, /排了 4 篇/);
assert.match(queued, /不會補：11\/2/);
const t = Math.ceil(Date.now() / 900000) * 900000; // 補發 IG 只在 15 分鐘整點做
calls = [];
await worker.scheduled({ scheduledTime: t }, env);
assert.equal(igCalls().length, 1);
assert.equal(igCalls()[0].body.caption, "舊貼文 old1\n\n🔗 GitHub github.com/owner/proj\n\n#A #B #C #D #E");
assert.ok(JSON.parse(store.get("post:2026-11-01")).ig.id);
calls = [];
await worker.scheduled({ scheduledTime: t + 15 * 60000 }, env); // 還沒到一小時
assert.equal(igCalls().length, 0);
calls = [];
await worker.scheduled({ scheduledTime: t + 75 * 60000 }, env);
assert.equal(igCalls().length, 1);
calls = [];
await worker.scheduled({ scheduledTime: t + 150 * 60000 }, env); // 11/5 在 Threads 上刪掉了
assert.equal(igCalls().length, 0);
calls = [];
await worker.scheduled({ scheduledTime: t + 225 * 60000 }, env);
assert.equal(igCalls().length, 1);
assert.equal(store.has("ig_backfill"), false);
const summary = sent("sendMessage").at(-1).text;
assert.match(summary, /發了 3 篇/);
assert.match(summary, /11\/5：Threads 上找不到/);
console.log("backfill ok");

// 11. token 失效時停下來；/ig_backfill stop
store.delete("post:2026-11-05");
store.set("post:2026-11-07", JSON.stringify({ postId: "old7", replied: true }));
store.set("post:2026-11-08", JSON.stringify({ postId: "old8", replied: true }));
await command("/ig_backfill");
igFail = "token";
calls = [];
await worker.scheduled({ scheduledTime: t + 300 * 60000 }, env);
assert.equal(store.has("ig_backfill"), false);
assert.match(sent("sendMessage").at(-1).text, /補發停下來了/);
igFail = false;
await command("/ig_backfill");
assert.deepEqual(JSON.parse(store.get("ig_backfill")).days, ["2026-11-07", "2026-11-08"]);
calls = [];
await command("/ig_backfill stop");
assert.equal(store.has("ig_backfill"), false);
assert.match(sent("sendMessage").at(-1).text, /還有 2 篇/);
console.log("backfill stop ok");
