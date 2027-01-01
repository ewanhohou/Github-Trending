// 輪播：圖都處理好才組、還找不到就再試、再不行就自動重新排程，不會重複發。用法：node test/carousel.test.mjs <打包出來的 index.js>
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const worker = (await import(pathToFileURL(resolve(process.argv[2])).href)).default;
let clock = Date.parse("2026-12-15T10:01:00+08:00"); // 固定時鐘，不是 15 分鐘整點，只會發文
Date.now = () => clock;
globalThis.setTimeout = (fn, ms) => { clock += ms || 0; fn(); return 0; };

const DAY = "2026-12-15";
const images = (n) => Array.from({ length: n }, (_, i) => `picks/x-${i}.jpg`);

// slowMs：每張圖建好後多久才處理好；ghost：建輪播時回幾次 4279004；lost：發佈時回幾次 4279009；replyLost：發留言時的
async function setup({ pick, slowMs = 0, clipMs = 0, clipFail = false, ghost = 0, lost = 0, replyLost = 0, createError, gone, video = false }) {
  const store = new Map([
    ["webhook_secret", "s"],
    ["auth", JSON.stringify({ token: "tt", refreshedAt: clock, expiresAt: clock + 1e10 })],
  ]);
  if (video) store.set(`video:${DAY}`, "1");
  const KV = {
    async get(k) { return store.get(k) ?? null; },
    async put(k, v) { store.set(k, String(v)); },
    async delete(k) { store.delete(k); },
    async list({ prefix }) { return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; },
  };
  const env = {
    KV, TELEGRAM_BOT_TOKEN: "b", TELEGRAM_CHAT_ID: "42", INSTAGRAM_TOKEN: "ig",
    PICKS_URL: "https://raw.example/picks/", PAGES_URL: "https://pages.example/", OWNER_TZ: "Australia/Sydney", OWNER_HOURS: "8-24",
  };
  const made = new Map();
  const s = { store, env, made, ig: [], early: 0, carousels: 0, posts: [], replies: [], notices: [], perRun: [], ghost, lost, replyLost, gone };
  let seq = 0;
  let count = 0;
  globalThis.fetch = async (input, init = {}) => {
    count++;
    const url = new URL(input);
    const method = init.method || "GET";
    const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init.body ? JSON.parse(init.body) : null;
    const fields = url.searchParams.get("fields");
    const id = url.pathname.split("/").pop();
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
    const fail = (code, error_subcode, message = "nope") => json({ error: { code, error_subcode, message } }, 400);
    if (url.host === "api.telegram.org") {
      if (url.pathname.endsWith("/sendMessage")) s.notices.push(body.text);
      return json({ ok: true, result: { message_id: 900 + seq++ } });
    }
    if (url.host === "raw.example") return json(pick);
    if (url.host === "graph.threads.com") {
      if (url.pathname === "/v1.0/me/threads" && method === "POST") {
        if (body.media_type === "CAROUSEL") {
          s.carousels++;
          if (createError) return fail(...createError);
          if (s.ghost > 0) { s.ghost--; return fail(100, 4279004, "The children are invalid"); }
          if (body.children.split(",").some((c) => made.get(c).ready > clock)) { s.early++; return fail(100, 4279004); }
        }
        const key = `t${seq++}`;
        made.set(key, { body, ready: clock + (body.media_type === "VIDEO" ? clipMs || slowMs : body.is_carousel_item ? slowMs : 0) });
        return json({ id: key });
      }
      if (url.pathname === "/v1.0/me/threads_publish") {
        const reply = made.get(body.creation_id).body.reply_to_id;
        const kind = reply ? "replyLost" : "lost";
        if (s[kind] > 0) { s[kind]--; return fail(24, 4279009, "cannot be found"); }
        (reply ? s.replies : s.posts).push(made.get(body.creation_id).body);
        return json({ id: `p${seq++}` });
      }
      if (fields === "status,error_message" && clipFail && made.get(id).body.media_type === "VIDEO") return json({ status: "ERROR", error_message: "UNKNOWN" });
      if (fields === "status,error_message") return json({ status: made.get(id).ready <= clock ? "FINISHED" : "IN_PROGRESS" });
      if (fields === "id" && s.gone) return fail(...s.gone);
      if (fields === "permalink") return json({ permalink: "https://threads.com/p/x" });
      if (id === "conversation") return json({ data: [] });
      return json({ id });
    }
    if (url.host === "graph.facebook.com") {
      if (id === "assigned_instagram_accounts") return json({ data: [{ id: "17841", username: "otto.scope" }] });
      if (method === "POST") { s.ig.push(body); return json({ id: `i${seq++}` }); }
      if (fields === "status_code") return json({ status_code: "FINISHED" });
      return json({ permalink: "https://instagram.com/p/y" });
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  };
  s.press = () => worker.fetch(new Request("https://w/telegram", {
    method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "s" },
    body: JSON.stringify({ callback_query: { id: "q", data: `post:${DAY}`, message: { chat: { id: 42 }, message_id: 7, caption: "測試貼文" } } }),
  }), env);
  s.tick = async () => {
    clock += 120000;
    if (new Date(clock).getUTCMinutes() % 15 === 0) clock += 60000;
    count = 0;
    await worker.scheduled({ scheduledTime: clock }, env);
    s.perRun.push(count);
  };
  s.failures = () => s.notices.filter((t) => t.startsWith("❌"));
  s.queued = () => JSON.parse(store.get("schedule") || "{}")[DAY];
  await s.press();
  return s;
}
const album = { date: DAY, kind: "special", images: images(7), image: "picks/x-0.jpg", replies: ["🔗 a", "🔗 b"], repo: { full_name: "o/r", url: "https://github.com/o/r" } };

// 1. 圖處理得慢：等好了才組，一次就成功，請求數不超過 50
let s = await setup({ pick: album, slowMs: 20000 });
await s.tick();
assert.equal(s.early, 0, "圖還沒好就組輪播了");
assert.equal(s.carousels, 1);
assert.equal(s.posts.length, 1);
assert.equal(s.posts[0].children.split(",").length, 7);
assert.equal(s.replies.length, 2);
assert.ok(s.perRun[0] <= 50, `用了 ${s.perRun[0]} 個請求`);
console.log(`ok 等圖處理好（7 張圖 ${s.perRun[0]} 個請求）`);

// 2. 這次遇到的：說處理好了，組的時候卻找不到。隔幾秒再試就成功
s = await setup({ pick: album, ghost: 2, lost: 2 });
await s.tick();
assert.equal(s.carousels, 3);
assert.equal(s.posts.length, 1);
assert.deepEqual(s.failures(), []);
console.log("ok 找不到就再試");

// 3. 當場一直不行：自動重新排程，重建圖之後發出去，中間不吵你
s = await setup({ pick: album, ghost: 4 });
await s.tick();
assert.equal(s.posts.length, 0);
assert.equal(s.queued().tries, 1);
assert.deepEqual(s.failures(), []);
await s.tick();
assert.equal(s.posts.length, 1);
assert.equal(s.queued(), undefined);
assert.ok(Math.max(...s.perRun) <= 50);
console.log("ok 自動重新排程");

// 4. 重新排程也不行：最多 2 次就停，通知一次
s = await setup({ pick: album, ghost: 99 });
for (let i = 0; i < 5; i++) await s.tick();
assert.equal(s.posts.length, 0);
assert.equal(s.failures().length, 1);
assert.match(s.failures()[0], /已經自動重試 2 次/);
assert.equal(s.queued(), undefined);
console.log("ok 重試有上限");

// 5. 別的錯誤不自動重試
s = await setup({ pick: album, createError: [200, 5258005, "API access blocked."] });
await s.tick();
await s.tick();
assert.equal(s.carousels, 1);
assert.equal(s.failures().length, 1);
assert.doesNotMatch(s.failures()[0], /自動重試/);
console.log("ok 其他錯誤直接通知");

// 6. 貼文發了、留言卡住：重新排程只補留言，貼文不重發
s = await setup({ pick: album, replyLost: 4 });
await s.tick();
assert.equal(s.posts.length, 1);
assert.equal(s.queued().tries, 1);
await s.tick();
assert.equal(s.posts.length, 1);
assert.equal(s.replies.length, 2);
console.log("ok 只補留言");

// 7. 查貼文時帳號被限制：不能當成貼文被刪掉而重發
s = await setup({ pick: album, replyLost: 4, gone: [200, 5258005, "API access blocked."] });
await s.tick();
await s.tick();
assert.equal(s.posts.length, 1);
assert.equal(s.failures().length, 1);
s.gone = [100, 33, "does not exist"]; // 真的刪掉了，再按才重發
await s.press();
await s.tick();
assert.equal(s.posts.length, 2);
console.log("ok 不會誤判成刪掉");

// 8. 影片加說明圖：那張圖也要等
s = await setup({ pick: { ...album, images: undefined, video: "picks/x.mp4" }, slowMs: 15000, video: true });
await s.tick();
assert.equal(s.early, 0);
assert.equal(s.posts.length, 1);
assert.equal(s.posts[0].media_type, "CAROUSEL");
assert.ok(s.perRun[0] <= 50);
console.log("ok 影片加圖");

// 9. 輪播裡放動畫：照原本的順序，IG 還是放圖；動畫轉檔慢、失敗都發得出去
const moving = { ...album, images: images(5), motion: { "picks/x-0.jpg": "picks/x-0.mp4", "picks/x-4.jpg": "picks/x-4.mp4" } };
const kinds = (s) => s.posts[0].children.split(",").map((id) => s.made.get(id).body.media_type).join(" ");
s = await setup({ pick: moving, clipMs: 45000 });
await s.tick();
assert.equal(s.posts.length, 1);
assert.equal(kinds(s), "VIDEO IMAGE IMAGE IMAGE VIDEO");
assert.equal(s.made.get(s.posts[0].children.split(",")[0]).body.video_url, "https://pages.example/picks/x-0.mp4");
assert.equal(s.ig.filter((b) => b.image_url).length, 5);
assert.ok(s.ig.every((b) => !b.video_url));
assert.equal(s.early, 0);
assert.ok(s.perRun[0] <= 50);
const normal = s.perRun[0];
s = await setup({ pick: moving, clipFail: true });
await s.tick();
assert.equal(kinds(s), "IMAGE IMAGE IMAGE IMAGE IMAGE");
assert.deepEqual(s.failures(), []);
s = await setup({ pick: moving, clipMs: 1e7 });
await s.tick();
assert.equal(s.posts.length, 1);
assert.equal(kinds(s), "IMAGE IMAGE IMAGE IMAGE IMAGE");
assert.equal(s.replies.length, 2);
assert.ok(s.perRun[0] <= 50, `用了 ${s.perRun[0]} 個請求`);
console.log(`ok 輪播放動畫（${normal} 個請求，最慢 ${s.perRun[0]} 個）`);
