// 「🕒 改時間」：列出時段、選時間、改時間、過期和撞到別篇時重選。用法：node test/times.test.mjs <wrangler 打包出來的 index.js>
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const worker = (await import(pathToFileURL(resolve(process.argv[2])).href)).default;
const store = new Map();
const KV = { async get(k) { return store.get(k) ?? null; }, async put(k, v) { store.set(k, String(v)); }, async delete(k) { store.delete(k); } };
const env = { KV, TELEGRAM_BOT_TOKEN: "b", TELEGRAM_CHAT_ID: "42", OWNER_TZ: "Australia/Sydney", OWNER_LABEL: "雪梨", OWNER_HOURS: "8-24", PICKS_URL: "https://raw.example/" };
let sent = [];
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  if (url.host === "raw.example") return new Response(JSON.stringify({ kind: "special", post_at: "2027-01-01T00:05:00+08:00" }));
  if (url.host !== "api.telegram.org") throw new Error("unexpected " + url);
  sent.push({ method: url.pathname.split("/").pop(), ...JSON.parse(init.body) });
  return new Response(JSON.stringify({ ok: true, result: {} }));
};
store.set("webhook_secret", "s");
const at = (day, hour) => Date.parse(`2026-12-${day}T${String(hour).padStart(2, "0")}:00:00+08:00`);
let now = at(29, 15) + 30 * 60000;
Date.now = () => now;
const setSchedule = (s) => store.set("schedule", JSON.stringify(s));
const schedule = () => JSON.parse(store.get("schedule") || "{}");

async function press(data) {
  sent = [];
  await worker.fetch(new Request("https://w/telegram", {
    method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "s" },
    body: JSON.stringify({ callback_query: { id: "q", data, message: { chat: { id: 42 }, message_id: 7, caption: "貼文" } } }),
  }), env);
  const rows = sent.findLast((m) => m.method === "editMessageReplyMarkup")?.reply_markup.inline_keyboard || [];
  return { toast: sent.find((m) => m.method === "answerCallbackQuery")?.text, rows, buttons: rows.flat() };
}
const slots = (r) => r.buttons.filter((b) => b.callback_data.startsWith("at:"));
const slot = (r, time) => slots(r).find((b) => b.callback_data === `at:a:${time / 60000}`);

// 1. 還沒排：列 3 天，雪梨太晚的（台北 21 點以後）不列，最佳時段有 ⭐
let r = await press("times:a");
assert.match(r.toast, /台北時間，括號是雪梨；⭐ 建議的時段/);
assert.ok([...r.toast].length <= 200);
assert.deepEqual(r.buttons.filter((b) => b.callback_data === "noop:a").map((b) => b.text), ["📅 今天（二）", "📅 明天（三）", "📅 12/31（四）"]);
assert.equal(slot(r, at(29, 20)).text, "⭐20:00 (23:00)");
assert.equal(slot(r, at(29, 21)), undefined);
assert.equal(slot(r, at(29, 15)), undefined);
assert.ok(slots(r).every((b) => Number(b.callback_data.split(":")[2]) * 60000 > now));
assert.equal(slots(r).length, 5 + 6 + 6);
assert.ok(r.rows.every((row) => row.length <= 3));
assert.equal(r.buttons.at(-1).callback_data, "back:a");
assert.ok(r.buttons.every((b) => Buffer.byteLength(b.callback_data) <= 64));

// 2. 選一個：排在那個時間，主按鈕變成「改時間」
r = await press(`at:a:${at(29, 18) / 60000}`);
assert.equal(schedule().a.at, at(29, 18));
assert.equal(schedule().a.text, "貼文");
assert.match(r.toast, /已排在 今天 18:00（雪梨 21:00） 發/);
assert.equal(r.rows[0][0].callback_data, "cancel:a");
assert.deepEqual(r.rows[1].map((b) => b.text), ["🕒 改時間", "🚀 現在發"]);

// 3. 改時間：現在排的打 ✅，不用先取消就能換
r = await press("times:a");
assert.equal(slot(r, at(29, 18)).text, "✅18:00 (21:00)");
assert.match(slot(r, at(29, 20)).text, /^⭐/);
await press(`at:a:${at(30, 12) / 60000}`);
assert.equal(schedule().a.at, at(30, 12));

// 4. 別篇排在附近：同一小時不列，3 小時內打 ⚠️，那天標出已有幾篇
setSchedule({ b: { at: at(29, 18), text: "別篇" } });
r = await press("times:a");
assert.equal(slot(r, at(29, 18)), undefined);
assert.match(slot(r, at(29, 17)).text, /⚠️$/);
assert.equal(r.buttons[0].text, "📅 今天（二）・已有 1 篇");
assert.match(r.toast, /⚠️ 離別篇不到 3 小時/);

// 5. 選單放太久：時間過了或附近剛排了別篇，不排，重新列給你選
r = await press(`at:a:${at(29, 18) / 60000}`);
assert.match(r.toast, /剛排了別篇/);
assert.equal(schedule().a, undefined);
assert.ok(slots(r).length);
now = at(29, 17) + 60000;
r = await press(`at:a:${at(29, 17) / 60000}`);
assert.match(r.toast, /已經過了/);
assert.equal(schedule().a, undefined);
r = await press("at:a:x");
assert.match(r.toast, /已經過了/);
assert.equal(schedule().a, undefined);

// 6. 正在發、馬上要發、發過的都不能改
setSchedule({ a: { at: now, text: "貼文", now: true } });
assert.match((await press("times:a")).toast, /先按取消/);
assert.match((await press(`at:a:${at(30, 12) / 60000}`)).toast, /先按取消/);
assert.equal(schedule().a.now, true);
setSchedule({});
store.set("lock:a", "1");
assert.match((await press(`at:a:${at(30, 12) / 60000}`)).toast, /來不及/);
assert.deepEqual(schedule(), {});
store.delete("lock:a");

// 7. 返回是主按鈕，要跟 trending/notify.py 送出的一致
r = await press("back:a");
assert.deepEqual(r.rows.slice(0, 2).map((row) => row.map((b) => b.callback_data)), [["later:a"], ["times:a", "post:a"]]);

// 8. 特輯指定了發文時間：第一顆按鈕就是那個時間（半夜也可以），取消後還在，時間過了改回最佳時段
const NYE = Date.parse("2027-01-01T00:05:00+08:00");
r = await press("back:n-special");
assert.deepEqual(r.rows[0], [{ text: "⏰ 排 1/1 00:05（台北）", callback_data: `at:n-special:${NYE / 60000}` }]);
r = await press(r.rows[0][0].callback_data);
assert.equal(schedule()["n-special"].at, NYE);
assert.match(r.toast, /1\/1 00:05（雪梨 03:05） 發/);
r = await press("cancel:n-special");
assert.match(r.rows[0][0].callback_data, /^at:n-special:/);
now = NYE + 60000;
r = await press("back:n-special");
assert.equal(r.rows[0][0].callback_data, "later:n-special");
console.log("ALL OK");
