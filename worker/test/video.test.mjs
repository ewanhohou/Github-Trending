// demo 影片加說明圖一起發：切換按鈕、Threads 輪播（影片在前）、IG Reels、IG 重試、改回圖片。用法：node test/video.test.mjs <打包出來的 index.js>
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
  KV, TELEGRAM_BOT_TOKEN: "bot", TELEGRAM_CHAT_ID: "42", THREADS_APP_ID: "tid", THREADS_APP_SECRET: "tsecret", INSTAGRAM_TOKEN: "ig",
  PICKS_URL: "https://raw.example/picks/", PAGES_URL: "https://pages.example/", OWNER_TZ: "Australia/Sydney", OWNER_HOURS: "0-24",
};
let pick = {
  date: "x", kind: "stars", image: "picks/x.jpg", video: "picks/x.mp4",
  repo: { full_name: "google/GNM", url: "https://github.com/google/GNM" }, tags: ["#A"],
};
let calls = [];
let seq = 0;
let slow = false; // 影片要問 10 次才處理好，其他一次就好
let igFail = false;
let threadsFail = false;
const left = new Map();
const videos = new Set();
const status = (id) => {
  left.set(id, (left.get(id) ?? (slow && videos.has(id) ? 9 : 0)) - 1);
  return left.get(id) < 0 ? "FINISHED" : "IN_PROGRESS";
};
globalThis.setTimeout = (fn) => { fn(); return 0; };
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  const method = init.method || "GET";
  const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init.body ? JSON.parse(init.body) : null;
  const fields = url.searchParams.get("fields");
  const id = url.pathname.split("/").pop();
  calls.push({ host: url.host, path: url.pathname, method, body });
  const json = (data, code = 200) => new Response(JSON.stringify(data), { status: code });
  if (url.host === "api.telegram.org") return json({ ok: true, result: { message_id: 900 + seq++ } });
  if (url.host === "raw.example") return json(pick);
  if (url.host === "graph.threads.com") {
    if (method === "POST") {
      const made = `t${seq++}`;
      if (body.media_type === "VIDEO") videos.add(made);
      return json({ id: made });
    }
    if (fields === "status,error_message") return threadsFail ? json({ status: "ERROR", error_message: "UNKNOWN" }) : json({ status: status(id) });
    if (fields === "permalink") return json({ permalink: `https://threads.com/p/${id}` });
    return json({ id });
  }
  if (url.host === "graph.facebook.com") {
    if (id === "assigned_instagram_accounts") return json({ data: [{ id: "17841", username: "otto.scope" }] });
    if (method === "POST") {
      const made = `i${seq++}`;
      if (body.media_type === "REELS") videos.add(made);
      return json({ id: made });
    }
    if (fields === "status_code") return json({ status_code: igFail ? "ERROR" : status(id) });
    return json({ permalink: `https://instagram.com/reel/${id}` });
  }
  throw new Error(`unexpected fetch ${method} ${url}`);
};
const sent = (method) => calls.filter((c) => c.host === "api.telegram.org" && c.path.endsWith(`/${method}`)).map((c) => c.body);
const posts = () => calls.filter((c) => c.path === "/v1.0/me/threads" && c.method === "POST").map((c) => c.body);
const ig = () => calls.filter((c) => c.path === "/v27.0/17841/media").map((c) => c.body);
const external = () => calls.length;
store.set("webhook_secret", "s");
store.set("auth", JSON.stringify({ token: "tt", refreshedAt: Date.now(), expiresAt: Date.now() + 1e10 }));
const press = async (data, message_id = 7) => {
  const res = await worker.fetch(new Request("https://w.example/telegram", {
    method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "s" },
    body: JSON.stringify({ callback_query: { id: "q", data, message: { chat: { id: 42 }, message_id, caption: "GNM 破 1萬顆星了" } } }),
  }), env);
  assert.equal(res.status, 200);
};
const tick = () => worker.scheduled({ scheduledTime: Math.floor(Date.now() / 900000) * 900000 + 960000 }, env);

// 1. 沒選影片：照常發圖
await press("post:a");
await tick();
assert.equal(posts()[0].media_type, "IMAGE");
assert.equal(ig()[0].image_url, "https://pages.example/picks/x.jpg");
console.log("image by default ok");

// 2. 選了影片：Threads 發影片加說明圖、IG 發 Reels；轉檔久一點也等得到，請求數在免費方案的 50 個以內
calls = [];
await press("video:b:1", 8);
let kb = sent("editMessageReplyMarkup").at(-1);
assert.equal(kb.message_id, 8);
assert.equal(kb.reply_markup.inline_keyboard[0][0].callback_data, "video:b:0");
await press("post:b");
assert.match(sent("answerCallbackQuery").at(-1).text, /影片版/);
slow = true;
calls = [];
await tick();
slow = false;
const [clip, card, carousel, reply] = posts();
assert.equal(clip.media_type, "VIDEO");
assert.equal(clip.video_url, "https://pages.example/picks/x.mp4");
assert.equal(clip.is_carousel_item, "true");
assert.equal(card.image_url, "https://pages.example/picks/x.jpg");
assert.equal(carousel.media_type, "CAROUSEL");
assert.equal(carousel.children.split(",").length, 2);
assert.equal(carousel.text, "GNM 破 1萬顆星了");
assert.equal(reply.media_type, "TEXT");
// 影片轉檔好之後才建圖片和輪播
const order = calls.filter((c) => c.host === "graph.threads.com").map((c) => c.method);
assert.ok(order.indexOf("POST", 1) >= 10);
assert.equal(ig()[0].media_type, "REELS");
assert.equal(ig()[0].video_url, "https://pages.example/picks/x.mp4");
assert.ok(external() <= 46, `用了 ${external()} 個請求`);
assert.equal(JSON.parse(store.get("history")).posts.at(-1).video, true);
console.log(`video to threads and reels ok (${external()} requests)`);

// 3. 發過了就不能再換
calls = [];
await press("video:b:0", 8);
assert.match(sent("answerCallbackQuery").at(-1).text, /已經發過/);
assert.equal(store.get("video:b"), "1");

// 4. IG 失敗：重試走排程，只補 IG，還是用影片
await press("video:c:1", 8);
await press("post:c");
igFail = true;
await tick();
assert.match(JSON.parse(store.get("post:c")).ig.error, /影片失敗/);
igFail = false;
calls = [];
await press("ig:c");
assert.equal(ig().length, 0);
await tick();
assert.equal(posts().length, 0);
assert.equal(ig()[0].media_type, "REELS");
assert.ok(JSON.parse(store.get("post:c")).ig.id);
console.log("ig video retry ok");

// 5. Threads 影片失敗：提醒可以改回圖片，改回之後發圖
await press("video:d:1", 8);
await press("post:d");
threadsFail = true;
calls = [];
await tick();
assert.match(sent("sendMessage").at(-1).text, /改回只發圖/);
threadsFail = false;
await press("video:d:0", 8);
await press("post:d");
calls = [];
await tick();
assert.equal(posts()[0].media_type, "IMAGE");
console.log("fallback to image ok");

// 6. 選過影片但資料裡沒有影片（例如重做時沒做出來）：發圖
pick = { ...pick, video: undefined };
store.set("video:e", "1");
await press("post:e");
calls = [];
await tick();
assert.equal(posts()[0].media_type, "IMAGE");
assert.equal(ig()[0].image_url, "https://pages.example/picks/x.jpg");
console.log("missing video falls back ok");
