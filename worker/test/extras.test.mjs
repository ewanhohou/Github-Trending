// 每週 Top 5 輪播、里程碑引用、同一天兩篇的間隔。用法：node test/extras.test.mjs <wrangler 打包出來的 index.js>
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
const env = {
  KV, TELEGRAM_BOT_TOKEN: "b", TELEGRAM_CHAT_ID: "42", INSTAGRAM_TOKEN: "ig",
  PICKS_URL: "https://raw.example/picks/", PAGES_URL: "https://pages.example/",
  OWNER_TZ: "Australia/Sydney", OWNER_LABEL: "雪梨", OWNER_HOURS: "8-24",
};
const picks = {
  "2026-W48": {
    date: "2026-W48", kind: "weekly", images: ["picks/2026-W48-0.jpg", "picks/2026-W48-1.jpg", "picks/2026-W48-2.jpg"],
    image: "picks/2026-W48-0.jpg", // 舊的週報留言：5 個專案加完整週報，6 個連結超過 Threads 一則的上限
    reply: "🔗 這週的 5 個專案\n1. github.com/a/b1\n2. github.com/a/b2\n3. github.com/a/b3\n4. github.com/a/b4\n5. github.com/a/b5\n\n📊 完整週報 https://x.github.io/weekly/2026-W48.html", ig_link: "📈 每週整理", tags: ["#GitHub"],
  },
  "2026-12-01-stars": {
    date: "2026-12-01-stars", kind: "stars", quote: "2026-11-03", image: "picks/2026-11-03.jpg",
    repo: { full_name: "o/r", url: "https://github.com/o/r" }, tags: ["#X"],
  },
  "2026-12-02-stars": {
    date: "2026-12-02-stars", kind: "stars", quote: "2026-11-09", image: "picks/2026-11-09.jpg",
    repo: { full_name: "o/s", url: "https://github.com/o/s" },
  },
};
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
  if (url.host === "api.telegram.org") return json({ ok: true, result: { message_id: 1 } });
  if (url.host === "raw.example") return json(picks[url.pathname.split("/").pop().replace(".json", "")]);
  if (url.host === "graph.threads.com") {
    if (url.pathname === "/v1.0/me/threads" && method === "POST") return json({ id: `c${seq++}` });
    if (url.pathname === "/v1.0/me/threads_publish") return json({ id: `tp${seq++}` });
    if (params.fields === "status,error_message") return json({ status: "FINISHED" });
    if (params.fields === "permalink") return json({ permalink: "https://threads.com/p/x" });
    return json({ id: "x" });
  }
  if (url.host === "graph.facebook.com") {
    if (url.pathname.endsWith("/assigned_instagram_accounts")) return json({ data: [{ id: "17841", username: "otto.scope" }] });
    if (url.pathname === "/v27.0/17841/media") return json({ id: `igc${seq++}` });
    if (url.pathname === "/v27.0/17841/media_publish") return json({ id: `igm${seq++}` });
    if (params.fields === "status_code") return json({ status_code: "FINISHED" });
    if (params.fields === "permalink") return json({ permalink: "https://instagram.com/p/y" });
  }
  throw new Error(`unexpected ${method} ${url}`);
};
store.set("webhook_secret", "s");
store.set("auth", JSON.stringify({ token: "tt", refreshedAt: Date.now(), expiresAt: Date.now() + 1e10 }));
const press = async (data, caption) => {
  const update = { callback_query: { id: "q", data, message: { chat: { id: 42 }, message_id: 7, caption } } };
  await worker.fetch(new Request("https://w/telegram", { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "s" }, body: JSON.stringify(update) }), env);
};
// 「現在發」只是排進排程，下一分鐘的排程才真的發：按完按鈕再跑一次（不是 15 分鐘整點，只會發文）
const tick = () => worker.scheduled({ scheduledTime: Math.floor(Date.now() / 900000) * 900000 + 960000 }, env);
const posts = (host) => calls.filter((c) => c.host === host && c.method === "POST" && /\/(me\/threads|media)$/.test(c.path)).map((c) => c.body);

// 1. 輪播：Threads 和 IG 都建 3 張圖再建輪播，留言用 reply，IG 圖說用 ig_link
await press("post:2026-W48", "本週 Top 5\n\n1️⃣ a/b：好用");
await tick();
const threads = posts("graph.threads.com");
assert.equal(threads.filter((b) => b.is_carousel_item === "true").length, 3);
const carousel = threads.find((b) => b.media_type === "CAROUSEL");
assert.equal(carousel.children.split(",").length, 3);
assert.equal(carousel.text, "本週 Top 5\n\n1️⃣ a/b：好用");
// 第 6 個連結放不下，拆成第二則留言
assert.equal(threads.at(-2).text, "🔗 這週的 5 個專案\n1. github.com/a/b1\n2. github.com/a/b2\n3. github.com/a/b3\n4. github.com/a/b4\n5. github.com/a/b5");
assert.equal(threads.at(-1).text, "📊 完整週報 https://x.github.io/weekly/2026-W48.html");
const ig = posts("graph.facebook.com");
assert.equal(ig.filter((b) => b.is_carousel_item === "true").length, 3);
assert.equal(ig.find((b) => b.media_type === "CAROUSEL").caption, "本週 Top 5\n\n1️⃣ a/b：好用\n\n📈 每週整理\n\n#GitHub");
assert.equal(JSON.parse(store.get("history")).posts.at(-1).kind, "weekly");
const subrequests = calls.length;
assert.ok(subrequests < 45, `用了 ${subrequests} 個請求`);
console.log(`carousel ok (${subrequests} requests)`);

// 2. 里程碑：一律發圖（引用的純文字貼文觸及太低），那天精選發過的話，留言附上它的連結
store.set("post:2026-11-03", JSON.stringify({ postId: "orig3", replied: true, permalink: "https://threads.com/p/orig3" }));
calls = [];
await press("post:2026-12-01-stars", "🎉 破 1 萬星");
await tick();
let t = posts("graph.threads.com");
assert.deepEqual([t[0].media_type, t[0].quote_post_id, t[0].image_url, t[0].text],
  ["IMAGE", undefined, "https://pages.example/picks/2026-11-03.jpg", "🎉 破 1 萬星"]);
assert.equal(t[1].text, "🔗 留言區連結 https://github.com/o/r\n👇 當時的介紹 https://threads.com/p/orig3");
assert.equal(posts("graph.facebook.com")[0].image_url, "https://pages.example/picks/2026-11-03.jpg");
// 那天精選沒透過按鈕發過：留言只有 repo 連結
calls = [];
await press("post:2026-12-02-stars", "🎉 破 5 萬星");
await tick();
t = posts("graph.threads.com");
assert.deepEqual([t[0].media_type, t[0].image_url], ["IMAGE", "https://pages.example/picks/2026-11-09.jpg"]);
assert.equal(t[1].text, "🔗 留言區連結 https://github.com/o/s");
console.log("milestone image + original link ok");

// 3. 排程：同一天第二篇跟第一篇隔至少 3 小時
store.set("history", JSON.stringify({ posts: [] }));
store.delete("schedule");
const now = Date.parse("2026-12-03T08:00:00+08:00");
Date.now = () => now;
await press("later:2026-12-03", "精選");
await press("later:2026-12-03-model", "模型");
const schedule = JSON.parse(store.get("schedule"));
const gap = Math.abs(schedule["2026-12-03"].at - schedule["2026-12-03-model"].at);
assert.ok(gap >= 3 * 3600 * 1000, `只隔了 ${gap / 3600000} 小時`);
console.log("schedule gap ok");

// 3b. 一天最多兩篇：台北同一天已經發了一篇、排了一篇，第三篇排到隔天
store.set("history", JSON.stringify({ posts: [{ id: "h1", at: Date.parse("2026-12-03T07:00:00+08:00"), metrics: { views: 1 } }] }));
store.set("schedule", JSON.stringify({ "2026-12-03": { at: Date.parse("2026-12-03T15:00:00+08:00"), text: "x", chatId: 42, messageId: 7 } }));
await press("later:2026-12-03-stars", "里程碑");
const third = JSON.parse(store.get("schedule"))["2026-12-03-stars"].at;
assert.equal(new Date(third + 8 * 3600000).toISOString().slice(0, 10), "2026-12-04");
console.log("two posts per day ok");

// 4. 準時觸發 GitHub 日報：08:30 那次觸發一次，同一天不重複；週日 09:00 觸發週報
env.GH_DISPATCH_TOKEN = "ghp"; env.GITHUB_REPO = "o/r";
const realFetch = globalThis.fetch;
const dispatches = [];
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  if (url.host === "api.github.com") { dispatches.push({ path: url.pathname, body: JSON.parse(init.body), auth: init.headers.Authorization }); return new Response(null, { status: 204 }); }
  return realFetch(input, init);
};
store.delete("schedule");
await worker.scheduled({ scheduledTime: Date.parse("2026-12-03T08:30:00+08:00") }, env);
await worker.scheduled({ scheduledTime: Date.parse("2026-12-03T08:31:00+08:00") }, env);
await worker.scheduled({ scheduledTime: Date.parse("2026-12-03T08:45:00+08:00") }, env);
assert.equal(dispatches.length, 1);
assert.equal(dispatches[0].path, "/repos/o/r/actions/workflows/report.yml/dispatches");
assert.deepEqual(dispatches[0].body, { ref: "main", inputs: { kind: "daily", notify: "true", only_if_missing: "true" } });
assert.equal(dispatches[0].auth, "Bearer ghp");
await worker.scheduled({ scheduledTime: Date.parse("2026-12-06T09:00:00+08:00") }, env); // 週日
assert.deepEqual(dispatches.slice(1).map((d) => d.body.inputs.kind), ["weekly"]);
console.log("dispatch ok");
