// 在 Telegram 改稿、發文中斷後接著做、/stats 的 AI 用量。用法：node test/edit.test.mjs <wrangler 打包出來的 index.js>
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const worker = (await import(pathToFileURL(resolve(process.argv[2])).href)).default;
const store = new Map();
let failPut = null; // 這個 key 寫入時失敗一次（KV 同一個 key 一秒只能寫一次）
const KV = {
  async get(k) { return store.get(k) ?? null; },
  async put(k, v) {
    if (failPut === k) { failPut = null; throw new Error("429 Too Many Requests"); }
    store.set(k, String(v));
  },
  async delete(k) { store.delete(k); },
};
let aiText = "";
let aiFails = false;
const prompts = [];
const env = {
  KV, TELEGRAM_BOT_TOKEN: "b", TELEGRAM_CHAT_ID: "42", AI_MODEL: "m", VOICE_PROMPT: "我的口吻",
  PICKS_URL: "https://raw.example/main/data/picks/", PAGES_URL: "https://pages.example/",
  OWNER_TZ: "Australia/Sydney", OWNER_LABEL: "雪梨", OWNER_HOURS: "8-24",
  AI: {
    async run(model, { messages }) {
      prompts.push(messages.map((m) => m.content));
      if (aiFails) throw new Error("daily free allocation");
      return { response: aiText, usage: { prompt_tokens: 10000, completion_tokens: 1000 } };
    },
  },
};
const picks = {
  "2026-12-20": { brief: "專案：o/r\n功能：畫圖", image: "picks/a.jpg", repo: { full_name: "o/r", url: "https://github.com/o/r" } },
  "2026-W51": { kind: "weekly", replies: ["🔗 五個\ngithub.com/a/1", "📊 完整週報 https://pages.example/w"], repos: [{ full_name: "a/1", stars: 5 }] },
};
let calls = [];
let live = [];
let conversation = [];
let onPublish = null;
let seq = 0;
globalThis.setTimeout = (fn) => { fn(); return 0; };
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? input);
  const method = init.method || "GET";
  const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init.body ? JSON.parse(init.body) : null;
  const params = Object.fromEntries(url.searchParams);
  calls.push({ host: url.host, path: url.pathname, method, body, params });
  const json = (data) => new Response(JSON.stringify(data));
  if (url.host === "api.telegram.org") return json({ ok: true, result: { message_id: 500 + seq++ } });
  if (url.pathname.endsWith("/data/ai_usage.json")) return json({ [new Date().toISOString().slice(0, 10)]: { workers: { calls: 30, failures: 1, neurons: 4000 }, gemini: { calls: 2 }, exhausted: true } });
  if (url.host === "raw.example") return json(picks[url.pathname.split("/").pop().replace(".json", "")]);
  if (url.host === "graph.threads.com") {
    if (url.pathname.endsWith("/conversation")) return json({ data: conversation });
    if (url.pathname === "/v1.0/me/threads" && method === "GET") return json({ data: live });
    if (url.pathname === "/v1.0/me/threads") return json({ id: `c${seq++}` });
    if (url.pathname === "/v1.0/me/threads_publish") { onPublish?.(); return json({ id: `tp${seq++}` }); }
    if (params.fields === "status,error_message") return json({ status: "FINISHED" });
    if (params.fields === "permalink") return json({ permalink: "https://threads.com/p/x" });
    return json({ id: "x" });
  }
  throw new Error(`unexpected ${method} ${url}`);
};
store.set("webhook_secret", "s");
store.set("auth", JSON.stringify({ token: "tt", refreshedAt: Date.now(), expiresAt: Date.now() + 40.5 * 86400000 }));
const update = (body) => worker.fetch(new Request("https://w/telegram", {
  method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "s" }, body: JSON.stringify(body),
}), env);
const tg = (name) => calls.filter((c) => c.host === "api.telegram.org" && c.path.endsWith(`/${name}`)).map((c) => c.body);
const threadsPosts = () => calls.filter((c) => c.path === "/v1.0/me/threads" && c.method === "POST").map((c) => c.body);
const read = (key) => JSON.parse(store.get(key) ?? "null");
const DAY = "2026-12-20";
// 那則貼文在 Telegram 上現在的樣子，改稿會改到它
const card = { chat: { id: 42 }, message_id: 7, caption: "舊開頭\n\n第二段", photo: [{}], reply_markup: { inline_keyboard: [[{ text: "x", callback_data: `later:${DAY}` }]] } };
const sync = () => {
  const edited = tg("editMessageCaption").at(-1);
  if (edited) card.caption = edited.caption.replace(/<\/?pre>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
};
const press = async (data, message = card) => { calls = []; await update({ callback_query: { id: "q", data, message } }); sync(); };
const reply = async (text, to, id) => { calls = []; await update({ update_id: id, message: { chat: { id: 42 }, message_id: 90, text, reply_to_message: to } }); sync(); };

// 1. 換一版：AI 拿到素材、口吻和事實規則，改那則圖說；標點換成口語的，網址和標籤拿掉
aiText = "新開頭，好用。\n\n<b>內文 & 更多\nhttps://x.y\n#開源";
await press(`regen:${DAY}`);
assert.equal(card.caption, "新開頭 好用\n\n<b>內文 & 更多");
let edited = tg("editMessageCaption").at(-1);
assert.equal(edited.message_id, 7);
assert.match(edited.caption, /&lt;b&gt;內文 &amp; 更多/);
assert.ok(edited.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === `undo:${DAY}`));
assert.match(prompts.at(-1)[0], /我的口吻[\s\S]*沒有實際用過/);
assert.match(prompts.at(-1)[1], /功能：畫圖[\s\S]*舊開頭/);
console.log("regen ok");

// 2. 直接回覆那則：照要求改；已經排程的，排程的文字跟著換
await press(`later:${DAY}`);
const at = read("schedule")[DAY].at;
aiText = "短的";
await reply("短一點", card, 1);
assert.equal(card.caption, "短的");
assert.match(prompts.at(-1)[1], /修改要求：短一點/);
assert.deepEqual([read("schedule")[DAY].text, read("schedule")[DAY].at], ["短的", at]);
assert.match(tg("sendMessage").at(-1).text, /改好了[\s\S]*排程不變/);
// Telegram 重送同一個 update 只處理一次
const count = prompts.length;
await reply("短一點", card, 1);
assert.equal(prompts.length, count);
console.log("revise by reply ok");

// 3. 按「改稿」再回覆提示那則；/text 用自己的全文，不經過 AI、標點不動；太長不收
await press(`edit:${DAY}`);
const prompt = tg("sendMessage").at(-1);
assert.equal(prompt.reply_markup.force_reply, true);
const promptMessage = { chat: { id: 42 }, message_id: 500 + seq - 1, text: prompt.text };
await reply("/text 我自己寫的，\n第二行。", promptMessage, 2);
assert.equal(card.caption, "我自己寫的，\n第二行。");
assert.equal(prompts.length, count);
await reply(`/text ${"字".repeat(501)}`, card, 3);
assert.match(tg("sendMessage").at(-1).text, /501 字/);
assert.equal(card.caption, "我自己寫的，\n第二行。");
console.log("own text ok");

// 4. 換開頭：編號拿掉，「1.5 萬」不能被當成編號；只換第一行
aiText = "1. 第一個開頭\n2、第二個開頭\n1.5 萬顆星的開頭";
await press(`hooks:${DAY}`);
const menu = tg("sendMessage").at(-1);
assert.match(menu.text, /1\. 第一個開頭\n2\. 第二個開頭\n3\. 1\.5 萬顆星的開頭/);
await press(`hook:${DAY}:2`, { chat: { id: 42 }, message_id: 600 });
assert.equal(card.caption, "1.5 萬顆星的開頭\n第二行。");
assert.match(tg("editMessageText").at(-1).text, /開頭換成/);
console.log("hooks ok");

// 5. 回上一版
await press(`undo:${DAY}`);
assert.equal(card.caption, "我自己寫的，\n第二行。");
assert.equal(read("schedule")[DAY].text, card.caption);
console.log("undo ok");

// 6. 回覆不相干的訊息會說明；AI 都失敗時貼文不變
await reply("嗨", { chat: { id: 42 }, message_id: 1, text: "日報" }, 4);
assert.match(tg("sendMessage").at(-1).text, /不能用回覆來改/);
aiFails = true;
await press(`regen:${DAY}`);
assert.equal(tg("editMessageCaption").length, 0);
assert.match(tg("sendMessage").at(-1).text, /AI 沒寫出來/);
aiFails = false;
console.log("unrelated reply and ai failure ok");

// 7. 發出去的是改過的文字；發完就不能改
const run = (now) => worker.scheduled({ scheduledTime: now }, env);
calls = [];
failPut = `post:${DAY}`; // 寫太快失敗會再試一次，不會變成重複發文
await run(at + 60000);
assert.equal(threadsPosts()[0].text, "我自己寫的，\n第二行。");
assert.deepEqual(read("inflight"), {});
assert.equal(read(`post:${DAY}`).announced, true);
store.delete(`lock:${DAY}`);
await press(`regen:${DAY}`);
assert.match(tg("answerCallbackQuery").at(-1).text, /已經發到 Threads/);
console.log("publish edited text ok");

// 8. 每週 Top 5 的留言分兩則；發完第一則就中斷，10 分鐘後只補第二則和通知
const W = "2026-W51";
const t0 = Date.parse("2026-12-21T10:01:00+08:00");
const job = { at: t0, text: "週報貼文\n第二行", chatId: 42, messageId: 9 };
store.set("inflight", JSON.stringify({ [W]: { ...job, startedAt: t0 } }));
store.set(`post:${W}`, JSON.stringify({ postId: "live1", topic: "開源", at: t0, replies: 1, replied: false }));
calls = [];
await run(t0 + 5 * 60000);
assert.equal(threadsPosts().length, 0); // 可能還在發，先不動
await run(t0 + 11 * 60000);
assert.deepEqual(threadsPosts().map((b) => b.text), ["📊 完整週報 https://pages.example/w"]);
assert.equal(threadsPosts()[0].reply_to_id, "live1");
assert.equal(tg("sendMessage").filter((m) => m.text.startsWith("✅ 已發到 Threads")).length, 1);
assert.deepEqual(read("inflight"), {});
assert.ok(read("history").posts.some((p) => p.id === "live1" && p.kind === "weekly"));
console.log("resume replies ok");

// 9. 貼文和第一則留言其實發出去了，但都沒記到：從 Threads 找回來，不重複發
store.clear.call(store);
store.set("auth", JSON.stringify({ token: "tt", refreshedAt: Date.now(), expiresAt: Date.now() + 1e10 }));
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "+0000");
store.set("inflight", JSON.stringify({ [W]: { ...job, startedAt: t0 } }));
live = [{ id: "old", text: job.text, timestamp: iso(t0 - 86400000) }, { id: "found", text: job.text, timestamp: iso(t0 + 20000), permalink: "https://threads.com/p/f" }];
conversation = [{ text: "🔗 五個\ngithub.com/a/1", is_reply_owned_by_me: true }];
calls = [];
await run(t0 + 11 * 60000);
assert.deepEqual(threadsPosts().map((b) => [b.text, b.reply_to_id]), [["📊 完整週報 https://pages.example/w", "found"]]);
assert.equal(read(`post:${W}`).postId, "found");
console.log("recover unrecorded post ok");

// 10. Threads 上找不到：不自動重發，請你再按一次
store.set("inflight", JSON.stringify({ [W]: { ...job, startedAt: t0 } }));
store.delete(`post:${W}`);
live = live.slice(0, 1);
calls = [];
await run(t0 + 11 * 60000);
assert.equal(threadsPosts().length, 0);
assert.match(tg("sendMessage").at(-1).text, /「週報貼文」發到一半被中斷了，我查過 Threads 上沒有這篇/);
assert.deepEqual(read("inflight"), {});
console.log("interrupted before posting ok");

// 11. 一直補不完就停下來；IG 發到一半中斷不自動重發
store.set("inflight", JSON.stringify({ [W]: { ...job, startedAt: t0, resumes: 2 } }));
store.set(`post:${W}`, JSON.stringify({ postId: "live1", at: t0, replies: 1 }));
calls = [];
await run(t0 + 11 * 60000);
assert.equal(threadsPosts().length, 0);
assert.match(tg("sendMessage").at(-1).text, /按「🚀 現在發」會接著補/);
env.INSTAGRAM_TOKEN = "ig";
store.set("inflight", JSON.stringify({ [W]: { ...job, startedAt: t0 } }));
store.set(`post:${W}`, JSON.stringify({ postId: "live1", at: t0, replies: 2, replied: true, igStarted: true }));
calls = [];
await run(t0 + 11 * 60000);
assert.equal(calls.filter((c) => c.host === "graph.facebook.com").length, 0);
assert.match(read(`post:${W}`).ig.error, /先到 IG 看/);
console.log("give up and ig interruption ok");

// 12. /stats：分享、AI 用量（報告＋Worker）、token 到期日
store.set("webhook_secret", "s");
store.set("history", JSON.stringify({ posts: [{ id: "a", at: Date.now() - 3 * 86400000, permalink: "https://t/a", hook: "h", metrics: { views: 10, likes: 1, replies: 1, shares: 6 } }] }));
store.set("auth", JSON.stringify({ token: "tt", refreshedAt: Date.now(), expiresAt: Date.now() + 40.5 * 86400000 }));
store.set(`ai:${new Date().toISOString().slice(0, 10)}`, JSON.stringify({ workers: { calls: 3, failures: 0, neurons: 1000.4 } }));
calls = [];
await update({ message: { chat: { id: 42 }, message_id: 1, text: "/stats" } });
const stats = tg("sendMessage").at(-1).text;
assert.match(stats, /📤 6/);
assert.match(stats, /約 5000 \/ 10000 Neurons（50%）/);
assert.match(stats, /產生報告 30 次・留言草稿和改稿 3 次/);
assert.match(stats, /免費額度用完了/);
assert.match(stats, /到期（還有 40 天/);
console.log("stats ok");
console.log("ALL OK");
