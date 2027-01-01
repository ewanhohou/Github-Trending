// 每日精選發到 Threads：Telegram 說明圖下面的按鈕可以排到最佳時段或馬上發，發完再把留言區連結貼成第一則回覆。
// 也會記錄每篇貼文的成效，用你自己的數據算出最佳發文時段，每週一早上在 Telegram 送週報。
// 有新留言時送到 Telegram，附上 AI 草擬的回覆，你按「用這個回」或直接回覆那則訊息才會送出。
// 發文前可以在 Telegram 改稿：換一版、換開頭、打字說要怎麼改，或用 /text 換成自己寫的全文。
// 設定了 INSTAGRAM_TOKEN 的話，發 Threads 時同一張圖也會發到 IG。
// 除了每日精選，也發每週 Top 5 輪播、AI 模型、星數里程碑（trending/extras.py 產生）：
// 資料一樣在 PICKS_URL/<id>.json，images 有好幾張就發輪播，quote 是介紹過它的那天精選（連結放在留言），reply 是留言區那句。
//
// /auth            用 Threads 帳號授權（只有 app 的 Threads 測試人員能授權），完成後順便設定 Telegram webhook
// /auth/callback   授權完成的轉址
// /telegram        Telegram webhook，處理按鈕、你回覆留言通知的文字，以及指令：
//                  /stats（成效統計）、/ig_backfill（把之前的貼文補發到 IG）
// 排程每分鐘跑一次：發排好的文和「現在發」的文、發文 1 小時後回報成績；每 15 分鐘檢查新留言，每小時更新成效、每天更新 token、每週一送週報。
// 設定了 GH_DISPATCH_TOKEN 的話，也由這裡準時觸發 GitHub Actions 的日報（08:30）和週報（週日 09:00）：
// GitHub 自己的排程常常晚好幾個小時

import * as OpenCC from "opencc-js/cn2t";
import topicsConfig from "../topics.json";

const TOPICS = topicsConfig.topics;

const GRAPH = "https://graph.threads.com";
// 回覆要 threads_manage_replies，讀留言要 threads_read_replies，讀成效要 threads_manage_insights
const SCOPES = "threads_basic,threads_content_publish,threads_manage_replies,threads_read_replies,threads_manage_insights";
// IG 用 Unified login 的 token（Meta 後台產生，預設不會過期），走 Facebook Graph API
const IG_GRAPH = "https://graph.facebook.com/v27.0";
// IG 一篇最多 5 個 hashtag
const IG_TAG_LIMIT = 5;
// 補發舊貼文到 IG 的間隔：一次全部發出去容易被 IG 當成洗版
const BACKFILL_GAP = 3600 * 1000;
const POLL_INTERVAL_MS = 3000;
const POLL_ATTEMPTS = 15;
// 影片要轉檔，比圖片久很多。隔久一點問，免得 Threads 加 IG 用掉太多請求（一次執行最多 50 個）
const VIDEO_POLL_INTERVAL_MS = 12000;
const VIDEO_POLL_ATTEMPTS = 10;
const VIDEO_WAIT = { attempts: VIDEO_POLL_ATTEMPTS, interval: VIDEO_POLL_INTERVAL_MS, delay: VIDEO_POLL_INTERVAL_MS };

// 剛建好的圖或貼文，Threads 有時候要過幾秒才找得到。這兩種錯誤都代表還沒發出去，再試不會重複發：
// 4279004 輪播裡的圖找不到、4279009 要發的貼文找不到
const NOT_FOUND_YET = [4279004, 4279009];
const RETRY_WAITS_MS = [3000, 6000, 12000];
// 輪播的圖全部加起來，最多多問幾次處理好了沒（一次執行最多 50 個請求）
const ITEM_EXTRA_POLLS = 8;
// 輪播裡的動畫（motion）只有幾秒，轉檔快，問得比長影片勤。全部的動畫加起來最多問這麼多次
const CLIP_POLLS = 8;
const CLIP_POLL_INTERVAL_MS = 10000;
// 當場再試還是不行，就重新排進排程從頭建圖，最多幾次
const MAX_REQUEUES = 2;

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const TAIPEI_OFFSET = 8 * HOUR;
const METRICS = ["views", "likes", "replies", "reposts", "quotes", "shares"];
// 自己的貼文累積到這麼多篇有成效資料，才改用自己的數據挑時段
const MIN_POSTS_FOR_BEST_TIME = 10;
const KIND_LABELS = { daily: "每日精選", weekly: "每週 Top 5", model: "AI 模型", stars: "星數里程碑", special: "特輯" };
const HISTORY_LIMIT = 100;
// 免費方案每次執行最多 50 個對外請求，成效分批更新
const INSIGHTS_PER_RUN = 20;
// 發文後多久內的留言要通知，每次最多送幾則（其餘下次再送）
const COMMENT_WATCH = 48 * HOUR;
const COMMENTS_PER_RUN = 5;
const HIDDEN_STATUSES = ["HIDDEN", "COVERED", "BLOCKED", "RESTRICTED"];
// 有人在留言 tag @meta.ai 問問題時，Meta AI 會用 meta.ai 這個帳號回在那則留言底下。
// 它的回答不另外通知；問的那則等它回答（最多 META_AI_WAIT）再通知，草稿參考它的回答
const META_AI = /^meta\.ai$/i;
const META_AI_MENTION = /@meta\.ai\b/i;
const META_AI_WAIT = 30 * 60 * 1000;
const toTraditional = OpenCC.Converter({ from: "cn", to: "twp" });
// 還沒有自己的數據時，台北時間的時段偏好順序（台灣 Threads 平日晚上互動最高，中午次之）
const DEFAULT_HOURS = [21, 20, 22, 19, 18, 12, 17, 16, 13, 15, 14, 11, 10, 23, 9];
// 每 EXPLORE_EVERY 篇排程就挑一個資料最少的時段試試，不然只會一直發在同一個時段，永遠比不出別的時段好不好
const EXPLORE_EVERY = 8;
// 8、12、13 點試過幾次都很差，只在下午到晚上試
const EXPLORE_HOURS = [14, 15, 16, 17, 18, 19, 20, 21];
// 剛發的文觀看數還在長，比較時段只算發文超過這麼久的
const SETTLED_AFTER = 2 * 24 * 3600 * 1000;
const MIN_GAP = 3 * 3600 * 1000;
// 舊的里程碑貼文是引用當天精選、最後一行是這句（IG 補發時要拿掉）。引用的純文字貼文觸及只有附圖的百分之一，現在都改發圖
const QUOTE_LINE = /\n+👇 當時的介紹$/;
// 一天最多發幾篇（排程用；「現在發」不受限）。同一天第三篇的觀看只有前兩篇的零頭
const MAX_POSTS_PER_DAY = 2;
// 「🕒 改時間」列今天起幾天、每天幾個時段；離別篇不到 MENU_GAP 的不列
const MENU_DAYS = 3;
const MENU_PER_DAY = 6;
const MENU_GAP = 3600 * 1000;
// 開始發文超過這麼久還沒做完，就是 Worker 中途被中斷了
const STUCK_AFTER = 10 * 60 * 1000;
// 中斷的貼文最多自動接著做幾次
const MAX_RESUMES = 2;
const THREADS_LIMIT = 500;
// 改稿的紀錄保留多久、最多可以退回幾版
const DRAFT_TTL = 14 * 24 * 3600;
const DRAFT_VERSIONS = 5;
// Workers AI 免費額度：每天 10,000 Neurons，UTC 0 點（台北 8 點）重置。Gemma 4 每百萬 token 的 Neurons
const FREE_NEURONS = 10000;
const NEURONS_IN = 9091 / 1e6;
const NEURONS_OUT = 27273 / 1e6;
// 要跟 trending/pick.py 的 FACT_RULES 一致
const FACT_RULES = [
  "事實（比口吻說明優先）",
  "- 功能、數字、支援的平台、價格、授權、比較結果，只能寫素材裡有的；素材沒寫的不要補，也不要猜",
  "- 你沒有實際用過這個專案，不要寫「我試了」「我用了」「實測」「裝起來」這類經驗；可以說「想試」「看起來」和你的看法",
  "- 素材很少就寫短一點，不要為了湊字數加內容",
].join("\n");

// 要跟 trending/pick.py 的 HOOK_RULES 一致
const HOOK_RULES = [
  "開頭（第一行，比口吻說明優先）",
  "- 素材有寫是大公司或知名團隊出品的，第一行就寫出公司名和它出了什麼",
  "- 不是大公司的，用素材裡最具體的一件事開頭：它做得到什麼，或今天多了幾顆星加上它是什麼",
  "- 不要用痛點或抱怨開頭，例如「如果你…」「寫…最怕…」「每次…都…」「…很累」",
  "- 只看第一行就要知道這是什麼東西，不要只寫感想或只寫星數",
].join("\n");

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/auth") return startAuth(url, env);
    if (url.pathname === "/auth/callback") return finishAuth(url, env).catch((e) => page(`授權失敗：${e.message}`, 500));
    if (url.pathname === "/telegram" && request.method === "POST") return onTelegram(request, env);
    return new Response("not found", { status: 404 });
  },

  async scheduled(event, env) {
    const t = taipei(event.scheduledTime);
    // 每分鐘跑一次：排好的文和「🚀 現在發」都在這裡發。不在 Telegram 的 webhook 裡發，
    // 因為發輪播加 IG 可能要一兩分鐘，Telegram 等太久會斷線，Worker 跟著被中斷，發到一半就停了
    let published = await run("scheduled posts", () => runSchedule(env, event.scheduledTime));
    // 其他事每 15 分鐘做一次
    if (t.minute % 15 !== 0) return;
    // 補發 IG 也很吃請求，跟發文一樣，那次就不做別的
    if (!published) published = await run("ig backfill", () => runBackfill(env, event.scheduledTime));
    if (!published) await run("comments", () => checkComments(env, event.scheduledTime));
    // 發文那次已經用掉不少請求，成效留到下次
    if (!published && t.minute >= 30 && t.minute < 45) await run("insights", () => updateInsights(env, event.scheduledTime));
    if (t.hour === 11 && t.minute < 15) await run("token", () => refreshToken(env));
    if (env.GH_DISPATCH_TOKEN) {
      if (t.hour === 8 && t.minute >= 30 && t.minute < 45) await run("dispatch daily", () => dispatchReport(env, "daily", t.date));
      if (t.weekday === 0 && t.hour === 9 && t.minute < 15) await run("dispatch weekly", () => dispatchReport(env, "weekly", t.date));
    }
    if (t.weekday === 1 && t.hour === 8 && t.minute < 15) await run("weekly", () => weeklyReport(env, event.scheduledTime));
  },
};

async function run(name, job) {
  try {
    return await job();
  } catch (e) {
    console.error(`${name} failed: ${e.message}`);
  }
}

// ---------- 授權 ----------

async function startAuth(url, env) {
  const state = crypto.randomUUID();
  await env.KV.put(`state:${state}`, "1", { expirationTtl: 600 });
  const params = new URLSearchParams({
    client_id: env.THREADS_APP_ID,
    redirect_uri: `${url.origin}/auth/callback`,
    scope: SCOPES,
    response_type: "code",
    state,
  });
  return Response.redirect(`https://threads.com/oauth/authorize?${params}`, 302);
}

async function finishAuth(url, env) {
  const state = url.searchParams.get("state");
  if (!state || !(await env.KV.get(`state:${state}`))) return page("授權逾時或連結無效，請重新打開 /auth", 400);
  await env.KV.delete(`state:${state}`);
  const code = (url.searchParams.get("code") || "").replace(/#_$/, "");
  if (!code) return page(`沒有拿到授權：${url.searchParams.get("error_description") || "未知原因"}`, 400);

  const short = await call("POST", "/oauth/access_token", {
    client_id: env.THREADS_APP_ID,
    client_secret: env.THREADS_APP_SECRET,
    grant_type: "authorization_code",
    redirect_uri: `${url.origin}/auth/callback`,
    code,
  });
  const long = await call("GET", "/access_token", {
    grant_type: "th_exchange_token",
    client_secret: env.THREADS_APP_SECRET,
    access_token: short.access_token,
  });
  await saveAuth(env, { token: long.access_token, expiresIn: long.expires_in });
  await env.KV.put("origin", url.origin);

  // webhook 的密語只有這裡和 Telegram 知道，用來確認請求真的來自 Telegram
  const secret = crypto.randomUUID().replaceAll("-", "");
  await env.KV.put("webhook_secret", secret);
  await telegram(env, "setWebhook", {
    url: `${url.origin}/telegram`,
    secret_token: secret,
    allowed_updates: ["callback_query", "message"],
  });
  return page("完成了：Threads 已授權，Telegram 的「發到 Threads」按鈕可以用了。");
}

async function saveAuth(env, { token, expiresIn }) {
  await env.KV.put("auth", JSON.stringify({
    token,
    refreshedAt: Date.now(),
    expiresAt: Date.now() + (expiresIn || 0) * 1000,
  }));
}

async function loadAuth(env) {
  const auth = await getJSON(env, "auth", null);
  if (!auth) throw new Error("還沒授權 Threads，請先打開 Worker 的 /auth");
  return auth;
}

async function refreshToken(env) {
  const auth = await getJSON(env, "auth", null);
  // token 至少要 24 小時才能更新
  if (!auth || Date.now() - auth.refreshedAt < 23 * HOUR) return;
  try {
    const data = await call("GET", "/refresh_access_token", {
      grant_type: "th_refresh_token",
      access_token: auth.token,
    });
    await saveAuth(env, { token: data.access_token, expiresIn: data.expires_in });
  } catch (e) {
    const origin = await env.KV.get("origin");
    await notify(env, `⚠️ Threads token 更新失敗：${e.message}\n請重新授權：${origin ? `${origin}/auth` : "打開 Worker 的 /auth"}`);
  }
}

// ---------- Telegram 按鈕 ----------
//
// later:<日期>    排到最佳時段          post:<日期>     馬上發
// times:<日期>    列出可以排的時段      at:<日期>:<分鐘數>  排在這個時間
// topics:<日期>   列出頻道              topic:<日期>:<第幾個或 n=不加>  選頻道
// cancel:<日期>   取消排程              back:<日期>     回到主按鈕
// ig:<日期>       IG 沒發成功時重試
// regen:<日期>    換一版                hooks:<日期>    給 3 個開頭選
// edit:<日期>     打字說要怎麼改        hook:<日期>:<第幾個或 x=都不要>
// undo:<日期>     回上一版              video:<日期>:<1 或 0>  影片加原圖一起發／改回只發圖（在影片預覽那則）
// 舊訊息的 post:<日期>:<第幾個或 n> 是「選了頻道就馬上發」

async function onTelegram(request, env) {
  const secret = await env.KV.get("webhook_secret");
  if (!secret || request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret) {
    return new Response("forbidden", { status: 403 });
  }
  const update = await request.json();
  const query = update.callback_query;
  const chatId = query ? query.message?.chat?.id : update.message?.chat?.id;
  if (String(chatId) !== String(env.TELEGRAM_CHAT_ID)) return new Response("ok");
  // AI 寫太久時 Telegram 會重送同一個 update，處理過的就跳過
  if (update.update_id !== undefined) {
    const key = `upd:${update.update_id}`;
    if (await env.KV.get(key)) return new Response("ok");
    await env.KV.put(key, "1", { expirationTtl: 24 * 3600 });
  }
  try {
    const [command, arg] = commandOf(update.message?.text);
    if (command === "ig_backfill") {
      await queueBackfill(env, arg === "stop");
    } else if (command === "stats") {
      await sendStats(env, Date.now());
    } else if (update.message?.reply_to_message && update.message.text) {
      await onReply(env, update.message);
    } else if (query?.data?.startsWith("c:")) {
      await handleCommentButton(env, query, query.data.slice(2));
    } else if (query?.data) {
      const [action, day, arg] = query.data.split(":");
      if (day) await handleButton(env, query, action, day, arg);
    }
  } catch (e) {
    // 回 200，免得 Telegram 一直重送同一個按鈕
    await notify(env, `❌ 按鈕處理失敗：${e.message}`).catch((e2) => console.error(`notify failed: ${e2.message}`));
  }
  return new Response("ok");
}

// 「/stats」或「/stats@機器人名稱 參數」→ ["stats", "參數"]
function commandOf(text) {
  const m = /^\/(\w+)(?:@\w+)?(?:\s+(\S+))?/.exec(text || "");
  return m ? [m[1].toLowerCase(), m[2]] : [];
}

async function handleButton(env, query, action, day, arg) {
  const msg = { chatId: query.message.chat.id, messageId: query.message.message_id };
  if (action === "topics") {
    await answer(env, query);
    return setKeyboard(env, msg, topicKeyboard(day));
  }
  if (action === "back") {
    await answer(env, query);
    return setKeyboard(env, msg, await mainKeyboard(env, day));
  }
  if (action === "topic") {
    const topic = topicFrom(arg);
    if (topic === undefined) return answer(env, query, "這個頻道已經不在清單裡了，請重新選");
    await env.KV.put(`topic:${day}`, topic, { expirationTtl: 14 * 24 * 3600 });
    await answer(env, query, topic ? `頻道改成 ${topic}` : "這篇不加頻道");
    return setKeyboard(env, msg, await mainKeyboard(env, day));
  }
  if (action === "cancel") {
    if (await env.KV.get(`lock:${day}`)) return answer(env, query, "已經在發了，來不及取消");
    await updateSchedule(env, (s) => delete s[day]);
    await answer(env, query, "已取消排程");
    return setKeyboard(env, msg, await mainKeyboard(env, day));
  }
  if (action === "video") return chooseVideo(env, query, msg, day, arg === "1");
  if (action === "later") return schedulePost(env, query, msg, day);
  if (action === "times") return showSlots(env, query, msg, day);
  if (action === "at") return schedulePost(env, query, msg, day, Number(arg) * 60000);
  if (action === "noop") return answer(env, query);
  if (action === "ig") return retryInstagram(env, query, msg, day);
  if (["regen", "hooks", "hook", "edit", "undo"].includes(action)) return handleEditButton(env, query, action, day, arg);
  if (action === "post") {
    const topic = arg === undefined ? await chosenTopic(env, day) : topicFrom(arg);
    if (topic === undefined) return answer(env, query, "這個頻道已經不在清單裡了，請重新選");
    return postNow(env, query, msg, day, topic);
  }
}

function topicFrom(arg) {
  return arg === "n" ? "" : TOPICS[Number(arg)];
}

async function chosenTopic(env, day) {
  const topic = await env.KV.get(`topic:${day}`);
  return topic ?? (TOPICS[0] || "");
}

// 影片預覽那則（trending/notify.py 的 send_video）的按鈕：選好之後，貼文那則不管是排程還是現在發都用影片
async function chooseVideo(env, query, msg, day, on) {
  const posted = await alreadyPosted(env, day);
  if (posted) return answer(env, query, "這篇已經發過了");
  if (await env.KV.get(`lock:${day}`)) return answer(env, query, "已經在發了，來不及換");
  if (on) await env.KV.put(`video:${day}`, "1", { expirationTtl: 14 * 24 * 3600 });
  else await env.KV.delete(`video:${day}`);
  await answer(env, query, on ? "這篇會發影片加原圖，IG 發 Reels" : "改回只發圖");
  return setKeyboard(env, msg, videoKeyboard(day, on));
}

function videoKeyboard(day, on) {
  return { inline_keyboard: [[on
    ? { text: "✅ 會發影片加原圖・改回只發圖", callback_data: `video:${day}:0` }
    : { text: "🎬 影片加原圖一起發", callback_data: `video:${day}:1` }]] };
}

const usesVideo = async (env, day) => (await env.KV.get(`video:${day}`)) === "1";

// 特輯（id 是 <日期>-special）可以在資料裡用 post_at 指定發文時間，例如跨年後；時間過了或沒指定就是 null
async function presetTime(env, day) {
  if (!day.endsWith("-special")) return null;
  const at = Date.parse((await loadPick(env, day).catch(() => ({}))).post_at);
  return at > Date.now() ? at : null;
}

function presetLabel(at) {
  const t = taipei(at);
  return `⏰ 排 ${shortDate(at)} ${pad(t.hour)}:${pad(t.minute)}（台北）`;
}

// 說明圖下面的按鈕。沒排程、沒改過、預設頻道時要跟 trending/notify.py 的 _publish_button 一致
async function mainKeyboard(env, day) {
  const topic = await chosenTopic(env, day);
  const scheduled = (await getJSON(env, "schedule", {}))[day];
  const preset = scheduled ? null : await presetTime(env, day);
  const rows = [[scheduled
    ? { text: `⏰ ${slotLabel(env, scheduled.at)}・取消`, callback_data: `cancel:${day}` }
    : preset ? { text: presetLabel(preset), callback_data: `at:${day}:${preset / 60000}` }
      : { text: "⏰ 排到最佳時段", callback_data: `later:${day}` },
  ], [
    { text: scheduled ? "🕒 改時間" : "🕒 選時間", callback_data: `times:${day}` },
    { text: "🚀 現在發", callback_data: `post:${day}` },
  ], [
    { text: "🔄 換一版", callback_data: `regen:${day}` },
    { text: "🎣 換開頭", callback_data: `hooks:${day}` },
    { text: "✏️ 改稿", callback_data: `edit:${day}` },
  ]];
  if ((await getJSON(env, `draft:${day}`, {})).history?.length) rows.push([{ text: "↩️ 回上一版", callback_data: `undo:${day}` }]);
  if (TOPICS.length) rows.push([{ text: `🏷 頻道：${topic || "不加"}`, callback_data: `topics:${day}` }]);
  return { inline_keyboard: rows };
}

function topicKeyboard(day) {
  return {
    inline_keyboard: [
      ...TOPICS.map((t, i) => [{ text: t, callback_data: `topic:${day}:${i}` }]),
      [{ text: "不加頻道", callback_data: `topic:${day}:n` }],
      [{ text: "↩️ 返回", callback_data: `back:${day}` }],
    ],
  };
}

function postedKeyboard(done, day) {
  const where = done.topic ? `（${done.topic}）` : "";
  const rows = [[{ text: `✅ 已發到 Threads${where}`, url: done.permalink }]];
  if (done.ig?.permalink) rows.push([{ text: "📸 已發到 IG", url: done.ig.permalink }]);
  else if (done.ig?.error) rows.push([{ text: "📸 IG 沒發成功，按這裡重試", callback_data: `ig:${day}` }]);
  return { inline_keyboard: rows };
}

async function setKeyboard(env, msg, markup) {
  try {
    await telegram(env, "editMessageReplyMarkup", {
      chat_id: msg.chatId,
      message_id: msg.messageId,
      reply_markup: markup,
    });
  } catch (e) {
    // 連按兩次時按鈕沒有變，Telegram 會回錯誤，不用理它
    if (!e.message.includes("message is not modified")) throw e;
  }
}

// 排程前的檢查。不能排就回覆原因並回傳 null，可以就回傳貼文文字
async function schedulable(env, query, msg, day) {
  const text = query.message.caption ?? query.message.text ?? "";
  const refuse = async (reason) => { await answer(env, query, reason); return null; };
  if (!text.trim()) return refuse("這則訊息沒有貼文內容");
  const posted = await alreadyPosted(env, day);
  if (posted) {
    await refuse("這篇已經發過了");
    await setKeyboard(env, msg, postedKeyboard(posted, day));
    return null;
  }
  if (await env.KV.get(`lock:${day}`)) return refuse("已經在發了，來不及改時間");
  if ((await getJSON(env, "schedule", {}))[day]?.now) return refuse("馬上就要發了，要改的話先按取消");
  return text;
}

// chosen：在「🕒 改時間」自己選的時間；沒有就排到最佳時段
async function schedulePost(env, query, msg, day, chosen) {
  const text = await schedulable(env, query, msg, day);
  if (text === null) return;
  const now = Date.now();
  if (chosen !== undefined) {
    // 選單可能放了一陣子才按：時間過了，或附近剛排了別篇
    const { others } = await slotContext(env, day);
    const problem = !(chosen > now) ? "這個時間已經過了，再選一次"
      : others.some((t) => Math.abs(chosen - t) < MENU_GAP) ? "那個時間附近剛排了別篇，再選一次" : null;
    if (problem) return showSlots(env, query, msg, day, problem);
  }
  const { at, basis } = chosen === undefined ? await nextSlot(env, now, day) : { at: chosen, basis: "" };
  await updateSchedule(env, (s) => { s[day] = { at, text, ...msg }; });
  await answer(env, query, `已排在 ${slotLabel(env, at)} 發${(await usesVideo(env, day)) ? "（影片版）" : ""}${basis ? `。${basis}` : ""}`);
  await setKeyboard(env, msg, await mainKeyboard(env, day));
}

// 「🕒 改時間」：把按鈕換成接下來幾天能排的時段
async function showSlots(env, query, msg, day, problem) {
  if (!problem && await schedulable(env, query, msg, day) === null) return;
  const now = Date.now();
  const options = await slotOptions(env, now, day);
  if (!options.length) {
    await answer(env, query, "接下來 3 天沒有適合的時段，可以直接按「現在發」");
    return setKeyboard(env, msg, await mainKeyboard(env, day));
  }
  const local = (at) => { const t = ownerTime(env, at); return `${pad(t.hour)}:${pad(t.minute)}`; };
  const clock = (at) => { const t = taipei(at); return `${pad(t.hour)}:${pad(t.minute)}`; };
  const abroad = options.some((o) => local(o.at) !== clock(o.at));
  await answer(env, query, problem || [
    abroad ? `前面是台北時間，括號是${ownerLabel(env)}` : "台北時間",
    options.some((o) => o.best) ? "⭐ 建議的時段" : "",
    options.some((o) => o.near) ? `⚠️ 離別篇不到 ${MIN_GAP / HOUR} 小時` : "",
  ].filter(Boolean).join("；"));
  const rows = [];
  for (const date of new Set(options.map((o) => taipei(o.at).date))) {
    const slots = options.filter((o) => taipei(o.at).date === date);
    const name = slotLabel(env, slots[0].at, now).split(" ")[0];
    const count = slots[0].count ? `・已有 ${slots[0].count} 篇` : "";
    rows.push([{ text: `📅 ${name}（${"日一二三四五六"[taipei(slots[0].at).weekday]}）${count}`, callback_data: `noop:${day}` }]);
    const buttons = slots.map((o) => ({
      text: `${o.current ? "✅" : o.best ? "⭐" : ""}${clock(o.at)}${abroad ? ` (${local(o.at)})` : ""}${o.near ? "⚠️" : ""}`,
      callback_data: `at:${day}:${o.at / 60000}`,
    }));
    for (let i = 0; i < buttons.length; i += 3) rows.push(buttons.slice(i, i + 3));
  }
  rows.push([{ text: "↩️ 返回", callback_data: `back:${day}` }]);
  return setKeyboard(env, msg, { inline_keyboard: rows });
}

// 「🚀 現在發」：排進排程、時間設成現在，下一分鐘的排程就會發（見 scheduled）
async function postNow(env, query, msg, day, topic) {
  const text = query.message.caption ?? query.message.text ?? "";
  if (!stripTags(text)) return answer(env, query, "這則訊息沒有貼文內容");
  // 防止連按或 Telegram 重送時發兩次
  if (await env.KV.get(`lock:${day}`)) return answer(env, query, "正在發文或已經發過了");
  if ((await getJSON(env, "schedule", {}))[day]?.now) return answer(env, query, "已經在排隊了，1 分鐘內會發");
  await updateSchedule(env, (s) => { s[day] = { at: Date.now(), text, ...msg, topic, now: true }; });
  await answer(env, query, (await usesVideo(env, day)) ? "影片版 1 分鐘內開始發，轉檔要幾分鐘，發好會通知你" : "1 分鐘內發出，發好會通知你");
  await setKeyboard(env, msg, { inline_keyboard: [[{ text: "⏳ 1 分鐘內發出・取消", callback_data: `cancel:${day}` }]] });
}

// ---------- 改稿 ----------
//
// 貼文的文字以 Telegram 那則為準（發文時從那則讀），改稿就是改那則訊息；已經排程的，排程裡的文字一起換。
// draft:<日期> 存目前的文字、那則訊息的位置、之前的版本；edit:<訊息 id> 記那則訊息是哪一篇。

async function handleEditButton(env, query, action, day, arg) {
  const blocked = await notEditable(env, day);
  if (blocked) return answer(env, query, blocked);
  if (action === "hook") return pickHook(env, query, day, arg);
  const draft = await openDraft(env, day, query.message);
  if (!draft.text) return answer(env, query, "這則訊息沒有貼文內容");

  if (action === "undo") {
    const previous = draft.history.pop();
    if (!previous) return answer(env, query, "沒有上一版了");
    await answer(env, query, "換回上一版");
    return applyDraft(env, day, draft, previous, { keep: false });
  }
  if (action === "edit") {
    await saveDraft(env, day, draft);
    await answer(env, query);
    const prompt = await telegram(env, "sendMessage", {
      chat_id: env.TELEGRAM_CHAT_ID,
      text: `✏️ 要怎麼改「${firstLine(draft.text)}」？\n\n回覆這則，打字說就好，例如「短一點」「開頭不要用問句」。\n要直接用自己寫的，打 /text 再接全文。`,
      reply_to_message_id: draft.messageId,
      reply_markup: { force_reply: true, input_field_placeholder: "例如：短一點" },
    });
    return env.KV.put(`edit:${prompt.message_id}`, day, { expirationTtl: DRAFT_TTL });
  }
  if (action === "regen") {
    await answer(env, query, "重寫中，大約十幾秒…");
    return applyDraft(env, day, draft, await rewrite(env, day, draft, ""));
  }
  await answer(env, query, "想開頭中，大約十幾秒…");
  draft.hooks = await writeHooks(env, day, draft);
  await saveDraft(env, day, draft);
  return telegram(env, "sendMessage", {
    chat_id: env.TELEGRAM_CHAT_ID,
    text: ["🎣 要換成哪個開頭？", "", ...draft.hooks.map((h, i) => `${i + 1}. ${h}`)].join("\n"),
    reply_to_message_id: draft.messageId,
    reply_markup: {
      inline_keyboard: [[
        ...draft.hooks.map((_, i) => ({ text: String(i + 1), callback_data: `hook:${day}:${i}` })),
        { text: "都不要", callback_data: `hook:${day}:x` },
      ]],
    },
  });
}

async function pickHook(env, query, day, arg) {
  const draft = await getJSON(env, `draft:${day}`, null);
  const hook = draft?.hooks?.[Number(arg)];
  const close = (text) => telegram(env, "editMessageText", {
    chat_id: query.message.chat.id, message_id: query.message.message_id, text,
  });
  if (arg === "x") {
    await answer(env, query);
    return close("🎣 開頭不換");
  }
  if (!hook) return answer(env, query, "這組開頭過期了，再按一次「🎣 換開頭」");
  await answer(env, query, "換好了");
  const lines = draft.text.split("\n");
  lines[lines.findIndex((line) => line.trim())] = hook;
  await applyDraft(env, day, draft, lines.join("\n"));
  return close(`✅ 開頭換成：${hook}`);
}

// 回覆 Telegram 訊息：留言通知＝用你的文字回留言；貼文那則（或「要怎麼改」那則）＝改稿
async function onReply(env, message) {
  if (await replyWithOwnText(env, message)) return;
  const target = message.reply_to_message;
  const ack = (text, to = message.message_id) => telegram(env, "sendMessage", { chat_id: env.TELEGRAM_CHAT_ID, text, reply_to_message_id: to });
  const stored = await env.KV.get(`edit:${target.message_id}`);
  const day = stored || dayOnButtons(target);
  if (!day) return ack("這則不能用回覆來改。要改貼文，請回覆有「🚀 現在發」按鈕的那則，或按它的「✏️ 改稿」。");
  const blocked = await notEditable(env, day);
  if (blocked) return ack(blocked);
  // 回覆的是貼文本身就讀那則；回覆的是「要怎麼改」那則，就用按下按鈕時存的
  const draft = dayOnButtons(target) ? await openDraft(env, day, target) : await getJSON(env, `draft:${day}`, null);
  if (!draft?.text) return ack("找不到這篇貼文，請到有「🚀 現在發」按鈕的那則按「✏️ 改稿」。");

  const own = /^\/text(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(message.text.trim());
  let text;
  if (own) {
    text = stripTags(own[1] || "").trim();
    if (!text) return ack("/text 後面要接全文");
    if (charCount(text) > THREADS_LIMIT) return ack(`太長了，${charCount(text)} 字，Threads 一則最多 ${THREADS_LIMIT} 字`);
  } else {
    await telegram(env, "sendChatAction", { chat_id: env.TELEGRAM_CHAT_ID, action: "typing" }).catch(() => {});
    text = await rewrite(env, day, draft, message.text.trim());
  }
  const scheduled = await applyDraft(env, day, draft, text);
  await ack(`✅ 改好了，點上面引用的那則回去看${scheduled ? "。排程不變，會發新的這版" : ""}`, draft.messageId);
}

// 那則訊息的按鈕上寫的是哪一篇
function dayOnButtons(message) {
  for (const button of (message?.reply_markup?.inline_keyboard || []).flat()) {
    const m = /^(?:later|post|cancel|topics|regen|edit|back):([^:]+)/.exec(button.callback_data || "");
    if (m) return m[1];
  }
  return null;
}

// 不能改的原因；可以改就回傳 null
async function notEditable(env, day) {
  if (await env.KV.get(`lock:${day}`)) return "正在發文或剛發過，不能改了";
  if ((await getJSON(env, `post:${day}`, {})).postId) return "這篇已經發到 Threads 了，不能改";
  if ((await getJSON(env, "schedule", {}))[day]?.now) return "馬上就要發了，要改的話先按取消";
  return null;
}

async function openDraft(env, day, message) {
  const stored = await getJSON(env, `draft:${day}`, {});
  // 重送過的話是另一則訊息、另一篇文字，之前的版本就不算了
  const same = stored.messageId === message.message_id;
  return {
    text: stripTags(message.caption ?? message.text ?? "").trim(),
    photo: message.caption !== undefined || Boolean(message.photo),
    chatId: message.chat.id,
    messageId: message.message_id,
    history: same ? stored.history || [] : [],
    hooks: same ? stored.hooks : undefined,
  };
}

async function saveDraft(env, day, draft) {
  await putJSON(env, `draft:${day}`, draft, { expirationTtl: DRAFT_TTL });
  await env.KV.put(`edit:${draft.messageId}`, day, { expirationTtl: DRAFT_TTL });
}

// 換成新的文字。回傳這篇是不是已經排程了
async function applyDraft(env, day, draft, text, { keep = true } = {}) {
  // AI 寫的時候可能剛好發出去了
  const blocked = await notEditable(env, day);
  if (blocked) throw new Error(blocked);
  if (charCount(text) > THREADS_LIMIT) throw new Error(`改完有 ${charCount(text)} 字，超過 Threads 的 ${THREADS_LIMIT} 字，沒有換`);
  if (keep && text !== draft.text) draft.history = [...(draft.history || []), draft.text].slice(-DRAFT_VERSIONS);
  draft.text = text;
  await saveDraft(env, day, draft);
  let scheduled = false;
  await updateSchedule(env, (s) => {
    if (!s[day]) return;
    s[day].text = text;
    scheduled = true;
  });
  const content = `<pre>${escape(text)}</pre>`;
  await telegram(env, draft.photo ? "editMessageCaption" : "editMessageText", {
    chat_id: draft.chatId,
    message_id: draft.messageId,
    [draft.photo ? "caption" : "text"]: content,
    parse_mode: "HTML",
    reply_markup: await mainKeyboard(env, day),
  }).catch((e) => {
    if (!e.message.includes("message is not modified")) throw e;
  });
  return scheduled;
}

const REWRITE_FALLBACK_VOICE = "你每天在 Threads 分享 GitHub 上值得一試的開源專案，用台灣繁體中文、像跟同事聊天的口吻寫。";

// instruction 是你打的修改要求，空的就是換一版
async function rewrite(env, day, draft, instruction) {
  const pick = await loadPick(env, day);
  const system = [
    env.VOICE_PROMPT || REWRITE_FALLBACK_VOICE,
    "",
    // 你自己打的要求優先，換一版時才套開頭規則
    instruction || pick.kind === "special" ? FACT_RULES : `${HOOK_RULES}\n\n${FACT_RULES}`,
    "",
    "這次是改寫已經寫好的貼文：",
    instruction ? "- 照使用者的修改要求改，沒提到的地方盡量保留；要求裡寫的內容也算素材" : "- 換一個角度重寫，開頭和排法都不要跟之前的版本太像",
    pick.kind === "weekly" ? "- 這篇一次介紹好幾個專案，每個都要保留，順序和編號不變" : "",
    "- 不放網址和主題標籤（#），全文不超過 400 字，只輸出貼文本身",
  ].filter((line, i) => line || i === 1 || i === 3).join("\n");
  const older = instruction ? [] : (draft.history || []).slice(-2);
  const user = [
    `素材：\n${facts(pick)}`,
    ...older.map((text) => `更早的版本：\n${text}`),
    `目前的版本：\n${draft.text}`,
    instruction ? `修改要求：${instruction}` : "",
  ].filter(Boolean).join("\n\n");
  const text = cleanPost(await generate(env, [{ role: "system", content: system }, { role: "user", content: user }], 900, 0.8));
  if (!text) throw new Error("AI 沒寫出來，再試一次");
  return text;
}

async function writeHooks(env, day, draft) {
  const system = [
    env.VOICE_PROMPT || REWRITE_FALLBACK_VOICE,
    "",
    `${HOOK_RULES}\n\n${FACT_RULES}`,
    "",
    "這次只要寫貼文的第一行：給 3 個不同角度的開頭（例如一個講誰出的、一個講數字、一個講它做得到什麼），每個 15～25 字，不要跟目前的開頭太像。",
    "一行一個，不要編號、引號或其他說明。",
  ].join("\n");
  const user = `素材：\n${facts(await loadPick(env, day))}\n\n目前的貼文：\n${draft.text}`;
  const raw = await generate(env, [{ role: "system", content: system }, { role: "user", content: user }], 300, 0.9);
  const hooks = cleanPost(raw).split("\n")
    // 「1. 」「2、」「- 」這種編號拿掉，「1.5 萬顆星」不能動
    .map((line) => line.replace(/^\s*(?:\d+(?:[.)]\s+|、)|[-•]\s+)/, "").replace(/^["「『]|["」』]$/g, "").trim())
    .filter((line) => line && line !== firstLine(draft.text));
  if (!hooks.length) throw new Error("AI 沒想出開頭，再試一次");
  return [...new Set(hooks)].slice(0, 3);
}

// 給 AI 的素材。brief 是寫貼文時用的那份；舊資料沒有，就用存下來的欄位組
function facts(pick) {
  if (pick.brief) return pick.brief;
  const line = (r) => [
    r.full_name, r.description_zh || r.description, r.language && `語言 ${r.language}`,
    r.stars && `星數 ${r.stars}`, r.license && `授權 ${r.license}`,
  ].filter(Boolean).join("｜");
  return [
    ...(pick.repos || [pick.repo]).filter(Boolean).map(line),
    pick.milestone ? `之前介紹過，現在星數突破 ${pick.milestone}` : "",
    ...(pick.card?.points || []).map((p) => `${p.title}：${p.text}`),
  ].filter(Boolean).join("\n");
}

// AI 的輸出整理成可以發的貼文
function cleanPost(raw) {
  const text = raw.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/https?:\/\/\S+/g, "").trim();
  return stripTags(casual(toTraditional(text))).replace(/\n{3,}/g, "\n\n").trim();
}

// ---------- 排程 ----------

async function updateSchedule(env, change) {
  const schedule = await getJSON(env, "schedule", {});
  const before = JSON.stringify(schedule);
  change(schedule);
  if (JSON.stringify(schedule) !== before) await env.KV.put("schedule", JSON.stringify(schedule));
}

async function runSchedule(env, now) {
  let published = await resumeInterrupted(env, now);
  if (!published) {
    const schedule = await getJSON(env, "schedule", {});
    // 一次只發一篇：一次執行最多 50 個對外請求，輪播發到 Threads 和 IG 就要用掉一半以上，其他的下一分鐘再發
    const [due] = Object.entries(schedule).filter(([, job]) => job.at <= now).sort(([, a], [, b]) => a.at - b.at);
    if (due) {
      const [day, job] = due;
      const busy = await env.KV.get(`lock:${day}`);
      // 先記下「發文中」，中途被中斷才知道要接著做
      if (!busy) await updateInflight(env, (jobs) => { jobs[day] = { ...job, startedAt: now }; });
      // 從排程拿掉，失敗也不會一直重試
      await updateSchedule(env, (s) => delete s[day]);
      // 失敗也算用掉了這次的請求，留言、成效等其他事下次再做，免得超過 50 個
      if (!busy) {
        await publishJob(env, day, job);
        published = true;
      }
    }
  }
  if (!published) await runFollowups(env, now).catch((e) => console.log(`followups failed: ${e.message}`));
  return published;
}

async function publishJob(env, day, job) {
  const msg = { chatId: job.chatId, messageId: job.messageId };
  await env.KV.put(`lock:${day}`, "1", { expirationTtl: 600 });
  try {
    await afterPublish(env, msg, await publish(env, day, job.text, job.topic ?? await chosenTopic(env, day)));
    return true;
  } catch (e) {
    console.error(`publish ${day} failed: ${e.message}`);
    await env.KV.delete(`lock:${day}`);
    const tries = job.tries || 0;
    if (NOT_FOUND_YET.includes(e.subcode) && tries < MAX_REQUEUES) {
      // Threads 那邊還沒準備好，1 分鐘後從頭再來。publish 會接著沒做完的做，已經發出去的不會重發
      await updateSchedule(env, (s) => { s[day] ??= { ...job, at: Date.now() + 60 * 1000, tries: tries + 1 }; });
      await setKeyboard(env, msg, await mainKeyboard(env, day)).catch(() => {});
      return false;
    }
    await setKeyboard(env, msg, await mainKeyboard(env, day)).catch(() => {});
    const tip = (tries ? `\n已經自動重試 ${tries} 次了。` : "")
      + ((await usesVideo(env, day)) ? "\n這篇選了影片，影片一直不行的話，到影片預覽那則改回只發圖再發。" : "");
    await notify(env, (job.now
      ? `❌ 發到 Threads 失敗：${e.message}\n修好之後可以再按一次按鈕。`
      : `❌ 排程發文失敗：${e.message}\n修好之後按那則的「🚀 現在發」或重新排程。`) + tip);
    return false;
  } finally {
    await updateInflight(env, (jobs) => delete jobs[day]);
  }
}

// inflight：正在發的貼文。做完（成功或失敗）就拿掉，還留著的就是中途被中斷的
async function updateInflight(env, change) {
  const jobs = await getJSON(env, "inflight", {});
  change(jobs);
  await putJSON(env, "inflight", jobs);
}

// 發到一半被中斷的：貼文已經在 Threads 上就接著做沒做完的（留言、IG、通知）；沒有的話不自動重發，通知你再按一次。
// 回傳 true 代表這次有處理，其他要發的下一分鐘再發
async function resumeInterrupted(env, now) {
  const jobs = await getJSON(env, "inflight", {});
  const [stuck] = Object.entries(jobs).filter(([, job]) => now - job.startedAt >= STUCK_AFTER);
  if (!stuck) return false;
  const [day, job] = stuck;
  const done = await getJSON(env, `post:${day}`, {});
  if (done.postId && done.announced) { // 都做完了，只差沒清掉紀錄
    await updateInflight(env, (j) => delete j[day]);
    return false;
  }
  console.error(`publish ${day} was interrupted (post ${done.postId || "unknown"})`);
  const giveUp = async (text) => {
    await updateInflight(env, (j) => delete j[day]);
    await env.KV.delete(`lock:${day}`);
    const msg = { chatId: job.chatId, messageId: job.messageId };
    await setKeyboard(env, msg, await mainKeyboard(env, day)).catch(() => {});
    await notify(env, `⚠️ 「${firstLine(job.text)}」發到一半被中斷了，${text}`);
    return true;
  };
  if (!done.postId) {
    let live;
    try {
      live = await findLivePost(await loadAuth(env), job);
    } catch (e) {
      return giveUp(`也查不到 Threads 上有沒有這篇（${e.message}）。先去 Threads 看一下，沒有的話再按「🚀 現在發」。`);
    }
    if (!live) return giveUp("我查過 Threads 上沒有這篇，應該沒發出去。要發的話再按一次「🚀 現在發」。");
    await putJSON(env, `post:${day}`, {
      ...done, postId: live.id, permalink: live.permalink, at: parseTime(live.timestamp), topic: job.topic ?? await chosenTopic(env, day),
    });
  }
  if ((job.resumes || 0) >= MAX_RESUMES) return giveUp("貼文已經發出去了，但留言或 IG 試了幾次都沒做完。按「🚀 現在發」會接著補，不會重複發。");
  await updateInflight(env, (j) => { j[day] = { ...job, startedAt: now, resumes: (job.resumes || 0) + 1 }; });
  await publishJob(env, day, job);
  return true;
}

// 開始發文之後才出現、開頭一樣的貼文
async function findLivePost(auth, job) {
  const { data = [] } = await call("GET", "/v1.0/me/threads", { fields: "id,text,timestamp,permalink", limit: "10", access_token: auth.token });
  const head = squash(limitLinks(stripTags(job.text))).slice(0, 60);
  return data.find((t) => parseTime(t.timestamp) >= job.startedAt - 60 * 1000 && squash(t.text || "").startsWith(head));
}

// 發完之後：按鈕換成貼文連結、提醒去回留言、排 1 小時後的成績回報、記進成效紀錄
async function afterPublish(env, msg, done) {
  await setKeyboard(env, msg, postedKeyboard(done, done.day));
  if (done.igFailed) {
    await notify(env, `⚠️ Threads 發好了，但 IG 沒發成功：${done.ig.error}\n修好之後按那則的「📸 重試」。`);
  }
  if (done.announced) return;
  await notify(env, [
    `✅ 已發到 Threads${done.topic ? `（${done.topic}）` : ""}`,
    done.permalink,
    ...(done.ig?.permalink ? [`📸 IG：${done.ig.permalink}`] : []),
    "",
    "💬 接下來 30 分鐘記得回每一則留言，發文初期有沒有人討論最影響觸及。1 小時後我會回報成績。",
  ].join("\n"));
  const followups = await getJSON(env, "followups", []);
  followups.push({ postId: done.postId, permalink: done.permalink, at: done.at + HOUR });
  await env.KV.put("followups", JSON.stringify(followups));
  const history = await getJSON(env, "history", { posts: [] });
  if (!history.posts.some((p) => p.id === done.postId)) {
    history.posts.push({ id: done.postId, at: done.at, permalink: done.permalink, hook: done.hook, topic: done.topic, kind: done.kind, ...(done.video && { video: true }) });
    await env.KV.put("history", JSON.stringify(history));
  }
  await putJSON(env, `post:${done.day}`, { ...done.record, announced: true });
}

async function runFollowups(env, now) {
  const followups = await getJSON(env, "followups", []);
  const due = followups.filter((f) => f.at <= now);
  if (!due.length) return;
  await env.KV.put("followups", JSON.stringify(followups.filter((f) => f.at > now)));
  const auth = await loadAuth(env);
  for (const f of due) {
    const m = await fetchMetrics(auth, f.postId).catch(() => null);
    if (!m) continue;
    await notify(env, `⏱ 發文 1 小時：👀 ${m.views} 觀看・📤 ${m.shares} 分享・💬 ${m.replies} 留言・❤️ ${m.likes} 讚・🔁 ${m.reposts + m.quotes} 轉發\n${f.permalink}`);
  }
}

// 挑時段要避開的：others 是其他排好的，taken 再加上最近發的那篇，used(at) 是台北那天已經有幾篇（發了的加排好的）
async function slotContext(env, day) {
  const schedule = await getJSON(env, "schedule", {});
  const posts = (await getJSON(env, "history", { posts: [] })).posts;
  const others = Object.entries(schedule).filter(([d]) => d !== day).map(([, job]) => job.at);
  return {
    others,
    current: schedule[day]?.at,
    taken: [posts.at(-1)?.at || 0, ...others],
    used: (at) => [...posts.map((p) => p.at), ...others].filter((t) => taipei(t).date === taipei(at).date).length,
  };
}

// 給你自己挑的時段，照時間順序，每天列成效最好的 MENU_PER_DAY 個。
// best：「⏰ 排到最佳時段」會排的那個；current：現在排的；near：離別篇不到 MIN_GAP；count：那天已經有幾篇（自己挑的不限一天幾篇）
async function slotOptions(env, now, day) {
  const best = (await nextSlot(env, now, day)).at;
  const { hours } = await rankedHours(env, now, false);
  const { taken, used, current } = await slotContext(env, day);
  const gap = (at) => Math.min(...taken.map((t) => Math.abs(at - t)));
  const out = [];
  for (let days = 0; days < MENU_DAYS; days++) {
    const { date } = taipei(now + days * DAY);
    const open = hours.filter((hour) => DEFAULT_HOURS.includes(hour))
      .map((hour) => Date.parse(`${date}T${pad(hour)}:00:00+08:00`))
      .filter((at) => at >= now + 10 * 60 * 1000 && awake(env, at) && gap(at) >= MENU_GAP);
    // 建議的和現在排的一定要列；其他的離別篇夠遠的先列，同樣的照時段排名
    const rank = (at) => (at === best || at === current ? 0 : gap(at) >= MIN_GAP ? 1 : 2);
    out.push(...open.sort((a, b) => rank(a) - rank(b)).slice(0, MENU_PER_DAY));
  }
  return out.sort((a, b) => a - b)
    .map((at) => ({ at, best: at === best, current: at === current, near: gap(at) < MIN_GAP, count: used(at) }));
}

// 下一個最佳時段（台北時間整點）：照排名一個個試，跳過已經過了的、發文後 1 小時你那邊不方便回留言的
// 同一天有兩篇時（例如每日精選加 AI 模型），兩篇至少隔 MIN_GAP，免得互搶觀看
async function nextSlot(env, now, day) {
  const { hours, basis, explore } = await rankedHours(env, now);
  const { taken, used } = await slotContext(env, day);
  // 台北同一天已經有 MAX_POSTS_PER_DAY 篇（發了的加排好的）就排到隔天
  const free = (at) => taken.every((t) => Math.abs(at - t) >= MIN_GAP) && used(at) < MAX_POSTS_PER_DAY;
  for (let days = 0; days <= 2; days++) {
    for (const hour of hours) {
      const at = Date.parse(`${taipei(now + days * DAY).date}T${pad(hour)}:00:00+08:00`);
      if (at >= now + 10 * 60 * 1000 && awake(env, at) && free(at)) {
        const shifted = !explore && hour !== hours[0] ? `；${hours[0]} 點你那邊太晚或已經過了，改排 ${hour} 點` : "";
        return { at, basis: explore ? `${basis}：${hour} 點目前只有 ${explore[hour] || 0} 篇資料` : basis + shifted };
      }
    }
  }
  return { at: now + 10 * 60 * 1000, basis: "找不到你方便的時段，10 分鐘後發" };
}

// 時段排名：自己的貼文夠多就照觀看中位數，不夠就用 DEFAULT_HOURS。
// 每 EXPLORE_EVERY 篇有一篇改排到資料最少的時段，累積各時段的數據
async function rankedHours(env, now, explore = true) {
  const all = (await getJSON(env, "history", { posts: [] })).posts;
  const fallback = [...DEFAULT_HOURS, ...Array.from({ length: 24 }, (_, h) => h).filter((h) => !DEFAULT_HOURS.includes(h))];
  if (explore && all.length % EXPLORE_EVERY === EXPLORE_EVERY - 1) {
    const counts = Object.fromEntries(hourStats(all.filter((p) => p.metrics)).map((b) => [b.hour, b.count]));
    const hours = [...EXPLORE_HOURS].sort((a, b) => (counts[a] || 0) - (counts[b] || 0));
    return { hours: [...hours, ...fallback.filter((h) => !hours.includes(h))], basis: "這篇試試資料比較少的時段", explore: counts };
  }
  const posts = all.filter((p) => p.metrics && p.at <= now - SETTLED_AFTER);
  if (posts.length < MIN_POSTS_FOR_BEST_TIME) {
    return { hours: fallback, basis: `台灣 Threads 平日晚上互動最高；累積 ${MIN_POSTS_FOR_BEST_TIME} 篇成效後改用你自己的數據（目前 ${posts.length} 篇）` };
  }
  const ranked = hourStats(posts).filter((b) => b.count >= 2).sort((a, b) => b.median - a.median);
  if (!ranked.length) return { hours: fallback, basis: "各時段的篇數還太少，先用預設時段" };
  const hours = [...ranked.map((b) => b.hour), ...fallback.filter((h) => !ranked.some((b) => b.hour === h))];
  return { hours, basis: `依你最近 ${posts.length} 篇，${ranked[0].hour} 點發的觀看中位數最高（${ranked[0].median}）` };
}

// 你那邊（OWNER_TZ）在 OWNER_HOURS 之內，而且發文後 1 小時都還在，才方便回留言
function awake(env, at) {
  const [from, to] = (env.OWNER_HOURS || "0-24").split("-").map(Number);
  const hour = ownerTime(env, at).hour;
  return hour >= from && hour + 1 <= to;
}

function ownerTime(env, ms) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: env.OWNER_TZ || "Asia/Taipei", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return { hour: get("hour"), minute: get("minute") };
}

// 0 觀看卻有讚或分享的是 Threads 回錯的資料，不算進時段排名
const validViews = (p) => p.metrics && (p.metrics.views > 0 || !(p.metrics.likes || p.metrics.shares));

function hourStats(posts) {
  const buckets = {};
  for (const p of posts.filter(validViews)) (buckets[taipei(p.at).hour] ||= []).push(p.metrics.views);
  return Object.entries(buckets).map(([hour, views]) => ({
    hour: Number(hour),
    count: views.length,
    median: median(views),
  }));
}

// ---------- 發文 ----------

async function publish(env, day, text, topic) {
  // 舊訊息的圖說最後還有一排標籤；Threads 只算一個主題標籤（由頻道決定），其他 # 只是文字
  text = limitLinks(stripTags(text));
  if (!text) throw new Error("這則訊息沒有貼文內容");
  const pick = await loadPick(env, day);
  const auth = await loadAuth(env);
  // 發文和回覆分開記錄：回覆失敗時再按一次只補回覆，不會重複發文；貼文被刪掉了就重新發
  let done = await getJSON(env, `post:${day}`, {});
  // IG 那篇還在，不跟著重發
  if (done.postId && !(await postExists(auth, done.postId))) done = { ig: done.ig?.id ? done.ig : undefined };
  // 以前的紀錄沒有 at，留言也發完的就是通知過了
  if (done.replied && !done.at) done.announced = true;
  let fresh = false;

  if (!done.postId) {
    const images = imagesOf(env, pick);
    const video = pick.video && (await usesVideo(env, day));
    let post;
    let wait;
    if (video && images.length) {
      // 影片放第一張，說明圖放第二張。影片要先轉檔好才能放進輪播
      const clip = await carouselItem(auth, { media_type: "VIDEO", video_url: `${env.PAGES_URL}${pick.video}` });
      await waitForThreads(auth, clip, VIDEO_WAIT);
      const card = await carouselItem(auth, { media_type: "IMAGE", image_url: images[0] });
      await waitForItems(auth, [card]);
      const children = [clip, card];
      post = { media_type: "CAROUSEL", children: children.join(","), text };
      wait = { attempts: 6, interval: 5000 };
    } else if (video) {
      post = { media_type: "VIDEO", video_url: `${env.PAGES_URL}${pick.video}`, text };
      wait = VIDEO_WAIT;
    } else if (images.length > 1) {
      const children = await albumItems(env, auth, pick);
      post = { media_type: "CAROUSEL", children: children.join(","), text };
      if (pick.motion) wait = { attempts: 6, interval: 5000 };
    } else {
      post = { media_type: images.length ? "IMAGE" : "TEXT", text };
      if (images.length) post.image_url = images[0];
    }
    if (topic) post.topic_tag = topic;
    done.postId = await createAndPublish(auth, post, wait);
    done.topic = topic;
    done.video = Boolean(video);
    done.at = Date.now();
    // 一發出去就記下來，後面不管在哪裡中斷都不會重複發
    await putJSON(env, `post:${day}`, done);
    fresh = true;
  }
  done.at ??= Date.now();
  // 之後會跟著下面的紀錄一起存
  done.permalink ||= (await call("GET", `/v1.0/${done.postId}`, { fields: "permalink", access_token: auth.token })).permalink;
  if (!done.replied) {
    const replies = pick.replies?.length ? [...pick.replies] : [pick.reply || `🔗 留言區連結 ${pick.repo.url}`];
    // 里程碑：當天那篇精選有透過按鈕發過，就在留言附上連結
    const original = pick.quote ? (await getJSON(env, `post:${pick.quote}`, {})).permalink : null;
    if (original) replies[replies.length - 1] += `\n👇 當時的介紹 ${original}`;
    const parts = replies.flatMap((reply) => splitLinks(reply));
    // 接著補的時候，先看哪幾則其實已經發出去了，只是沒記到
    const mine = fresh ? new Set() : await ownReplies(auth, done.postId);
    for (let i = done.replies || 0; i < parts.length; i++) {
      if (!mine.has(squash(parts[i]))) await createAndPublish(auth, { media_type: "TEXT", text: parts[i], reply_to_id: done.postId });
      done.replies = i + 1;
      done.replied = done.replies === parts.length;
      await putJSON(env, `post:${day}`, done);
    }
  }
  // IG 只自動試一次，失敗不影響 Threads，記下原因，按鈕會變成「重試」
  let igFailed = false;
  if (!done.ig && env.INSTAGRAM_TOKEN) {
    if (done.igStarted) {
      // 上次發 IG 發到一半中斷，不知道有沒有發出去，不自動重發
      done.ig = { error: "發到一半被中斷了，先到 IG 看有沒有發出去" };
    } else {
      done.igStarted = true;
      await putJSON(env, `post:${day}`, done);
      done.ig = await publishInstagram(env, pick, text, done.video).catch((e) => ({ error: e.message }));
    }
    delete done.igStarted;
    igFailed = Boolean(done.ig.error);
    await putJSON(env, `post:${day}`, done);
  }
  return { ...done, record: done, day, igFailed, kind: pick.kind || "daily", hook: firstLine(text) };
}

// 這篇要發的圖（完整網址）：輪播是 images，一般貼文是 image
function imagesOf(env, pick) {
  const paths = pick.images?.length ? pick.images : pick.image ? [pick.image] : [];
  return paths.map((path) => `${env.PAGES_URL}${path}`);
}

async function loadPick(env, day) {
  const res = await fetch(`${env.PICKS_URL}${day}.json`);
  if (!res.ok) throw new Error(`找不到 ${day} 的精選資料（HTTP ${res.status}）`);
  return res.json();
}

// 口語的標點，讀起來比較不像 AI 寫的：句尾的句號、驚嘆號拿掉，句中的逗號、分號、冒號、句號和破折號換成空白。
// 問號、頓號、括號、引號照留，半形標點不動。要跟 trending/pick.py 的 casual 一致
function casual(text) {
  return text.split("\n").map((line) => line
    .replace(/[，；：。！]+(?=\s*$)/u, "")
    .replace(/\s*(?:[，；：。！]+|——|—)\s*/gu, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim()).join("\n").trim();
}

// 拿掉最後面只有標籤的那幾行（跟 trending/pick.py 的 strip_tags 一樣）
// Threads 一篇最多 5 個不同的連結（github.com/... 這種沒有 https 的也算），超過整篇發不出去。
// 貼文超過的那幾行拿掉（limitLinks），留言就拆成好幾則發（splitLinks）
const MAX_LINKS = 5;
const LINK = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s]*)?/gi;

// 這行裡的連結，同一個連結不同寫法算同一個
function linksIn(line) {
  return (line.match(LINK) || []).map((l) => l.replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase());
}

function limitLinks(text, max = MAX_LINKS) {
  const seen = new Set();
  const kept = text.split("\n").filter((line) => {
    const all = new Set([...seen, ...linksIn(line)]);
    if (all.size > max) return false;
    all.forEach((l) => seen.add(l));
    return true;
  });
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function splitLinks(text, max = MAX_LINKS) {
  const parts = [];
  let lines = [];
  let seen = new Set();
  for (const line of text.split("\n")) {
    const all = new Set([...seen, ...linksIn(line)]);
    if (all.size > max && seen.size) {
      parts.push(lines.join("\n").trim());
      lines = [];
      seen = new Set(linksIn(line));
    } else {
      seen = all;
    }
    lines.push(line);
  }
  return [...parts, lines.join("\n").trim()].filter(Boolean);
}

// 自己在這篇底下回過的留言；查不到就當作沒有
async function ownReplies(auth, postId) {
  const { data } = await call("GET", `/v1.0/${postId}/conversation`, { fields: "text,is_reply_owned_by_me", access_token: auth.token }).catch(() => ({}));
  return new Set((data || []).filter((c) => c.is_reply_owned_by_me).map((c) => squash(c.text || "")));
}

function stripTags(text) {
  const lines = text.trimEnd().split("\n");
  while (lines.length && (!lines.at(-1).trim() || /^\s*(#\S+\s*)+$/.test(lines.at(-1)))) lines.pop();
  return lines.join("\n").trimEnd();
}

// ---------- Instagram ----------

// IG 的圖說：同一篇貼文，連結在 IG 點不了，所以寫成文字（ig_link 那行），最後接上標籤
function instagramCaption(pick, text) {
  const tags = (pick.tags || []).slice(0, IG_TAG_LIMIT).join(" ");
  const link = pick.ig_link ?? `🔗 GitHub github.com/${pick.repo.full_name}`;
  return [text, link, tags].filter(Boolean).join("\n\n");
}

// 這個 token 可以管理的 IG 帳號，第一次用到時查一次存起來
async function instagramAccount(env) {
  const cached = await getJSON(env, "ig_account", null);
  if (cached) return cached;
  const { data = [] } = await call("GET", `${IG_GRAPH}/me/assigned_instagram_accounts`, {
    fields: "id,username",
    access_token: env.INSTAGRAM_TOKEN,
  });
  if (!data.length) throw new Error("這組 token 沒有可以發文的 IG 帳號，產生 token 時要選你的 IG 帳號");
  await env.KV.put("ig_account", JSON.stringify(data[0]));
  return data[0];
}

async function publishInstagram(env, pick, text, useVideo = false) {
  if (!env.INSTAGRAM_TOKEN) throw new Error("還沒設定 INSTAGRAM_TOKEN");
  const images = imagesOf(env, pick);
  const video = useVideo && pick.video;
  if (!images.length && !video) throw new Error("這篇沒有說明圖，IG 一定要有圖");
  const token = env.INSTAGRAM_TOKEN;
  try {
    const account = await instagramAccount(env);
    const caption = instagramCaption(pick, text);
    let id;
    if (video) {
      // IG 只發影片（Reels）：Reels 會推給沒追蹤的人，放進輪播就不會；重點文字影片裡也有
      ({ id } = await call("POST", `${IG_GRAPH}/${account.id}/media`, {
        media_type: "REELS", video_url: `${env.PAGES_URL}${pick.video}`, caption, share_to_feed: "true", access_token: token,
      }));
    } else if (images.length > 1) {
      // 輪播：先建每張圖，再用這些圖建輪播（IG 最多 10 張）
      const children = [];
      for (const url of images.slice(0, 10)) {
        children.push((await call("POST", `${IG_GRAPH}/${account.id}/media`, {
          image_url: url, is_carousel_item: "true", access_token: token,
        })).id);
      }
      ({ id } = await call("POST", `${IG_GRAPH}/${account.id}/media`, {
        media_type: "CAROUSEL", children: children.join(","), caption, access_token: token,
      }));
    } else {
      ({ id } = await call("POST", `${IG_GRAPH}/${account.id}/media`, { image_url: images[0], caption, access_token: token }));
    }
    for (let i = 0; i < (video ? VIDEO_POLL_ATTEMPTS : POLL_ATTEMPTS); i++) {
      if (video) await sleep(VIDEO_POLL_INTERVAL_MS);
      const { status_code } = await call("GET", `${IG_GRAPH}/${id}`, { fields: "status_code", access_token: token });
      if (status_code === "FINISHED") {
        const published = await call("POST", `${IG_GRAPH}/${account.id}/media_publish`, { creation_id: id, access_token: token });
        // 拿不到連結也算發成功，按鈕改連到帳號首頁
        const { permalink } = await call("GET", `${IG_GRAPH}/${published.id}`, { fields: "permalink", access_token: token })
          .catch(() => ({}));
        return { id: published.id, permalink: permalink || `https://www.instagram.com/${account.username}/` };
      }
      if (status_code === "ERROR" || status_code === "EXPIRED") throw new Error(`IG 處理${video ? "影片" : "圖片"}失敗（${status_code}）`);
      if (!video) await sleep(POLL_INTERVAL_MS);
    }
    throw new Error("IG 處理太久，沒有發出去");
  } catch (e) {
    // token 失效：到 Meta 後台重新產生一組，存進 INSTAGRAM_TOKEN
    if (/代碼 190/.test(e.message)) {
      await env.KV.delete("ig_account");
      throw new Error(`${e.message}。IG token 失效了，請到 Meta 後台重新產生，存進 INSTAGRAM_TOKEN 再部署一次`);
    }
    throw e;
  }
}

async function retryInstagram(env, query, msg, day) {
  const done = await getJSON(env, `post:${day}`, {});
  if (!done.postId) return answer(env, query, "Threads 還沒發，先按「🚀 現在發」");
  if (done.ig?.id) {
    await answer(env, query, "IG 已經發過了");
    return setKeyboard(env, msg, postedKeyboard(done, day));
  }
  const lock = `iglock:${day}`;
  if (await env.KV.get(lock)) return answer(env, query, "正在發 IG…");
  if (done.video) {
    // 影片要轉檔好幾分鐘，在 webhook 裡做會被中斷：清掉失敗的紀錄排進排程，publish 會只補 IG
    if (done.igStarted) return answer(env, query, "正在發 IG…");
    delete done.ig;
    await env.KV.put(`post:${day}`, JSON.stringify(done));
    await env.KV.delete(`lock:${day}`);
    const text = query.message.caption ?? query.message.text ?? "";
    await updateSchedule(env, (s) => { s[day] = { at: Date.now(), text, ...msg, topic: done.topic, now: true }; });
    return answer(env, query, "1 分鐘內重新發到 IG，影片轉檔要幾分鐘");
  }
  await env.KV.put(lock, "1", { expirationTtl: 300 });
  await answer(env, query, "重新發到 IG…");
  try {
    const text = stripTags(query.message.caption ?? query.message.text ?? "");
    done.ig = await publishInstagram(env, await loadPick(env, day), text, done.video).catch((e) => ({ error: e.message }));
    await env.KV.put(`post:${day}`, JSON.stringify(done));
  } finally {
    await env.KV.delete(lock);
  }
  await setKeyboard(env, msg, postedKeyboard(done, day));
  if (done.ig.error) await notify(env, `❌ IG 還是沒發成功：${done.ig.error}`);
}

// /ig_backfill：之前發到 Threads、還沒上 IG 的精選排成佇列，舊的先發（IG 格狀版面才會照日期排），
// 每小時發一篇。圖說用 Threads 上那篇的文字。/ig_backfill stop 停掉。
async function queueBackfill(env, stop) {
  if (stop) {
    const job = await getJSON(env, "ig_backfill", null);
    await env.KV.delete("ig_backfill");
    return notify(env, job ? `⏹ 停掉 IG 補發了，還有 ${job.days.length} 篇沒發。` : "現在沒有在補發 IG。");
  }
  if (!env.INSTAGRAM_TOKEN) return notify(env, "還沒設定 INSTAGRAM_TOKEN，沒辦法發到 IG。");
  const keys = [];
  let cursor;
  do {
    const page = await env.KV.list({ prefix: "post:", cursor });
    keys.push(...page.keys.map((k) => k.name));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  const posted = [];
  const days = [];
  for (const key of keys.sort()) {
    const done = await getJSON(env, key, {});
    if (!done.postId) continue;
    const day = key.slice("post:".length);
    posted.push(day);
    if (!done.ig?.id) days.push(day);
  }
  if (!days.length) return notify(env, "沒有要補發的：發到 Threads 的貼文都已經在 IG 上了。");
  const now = Date.now();
  await env.KV.put("ig_backfill", JSON.stringify({ days, next: now, posted: 0, failed: [] }));
  const missing = daysBetween(posted[0], posted.at(-1)).filter((d) => !posted.includes(d));
  await notify(env, [
    `📸 排了 ${days.length} 篇舊貼文要補發到 IG（${shortDay(days[0])}～${shortDay(days.at(-1))}），從最舊的開始，每小時一篇。`,
    `預計 ${slotLabel(env, now + (days.length - 1) * BACKFILL_GAP + 15 * 60 * 1000, now)} 左右發完。`,
    ...(missing.length ? [`這幾天沒有透過按鈕發到 Threads，不會補：${missing.map(shortDay).join("、")}`] : []),
    "要停的話傳 /ig_backfill stop。",
  ].join("\n"));
}

async function runBackfill(env, now) {
  const job = await getJSON(env, "ig_backfill", null);
  if (!job || job.next > now) return false;
  const day = job.days.shift();
  // 先記下進度再發，失敗也不會每 15 分鐘重試同一篇
  job.next = now + BACKFILL_GAP;
  await env.KV.put("ig_backfill", JSON.stringify(job));
  let tried = false;
  if (day) {
    try {
      tried = await backfillDay(env, day);
      if (tried) job.posted++;
    } catch (e) {
      tried = true;
      if (/INSTAGRAM_TOKEN/.test(e.message)) {
        await env.KV.delete("ig_backfill");
        await notify(env, `❌ IG 補發停下來了：${e.message}\n修好之後再傳一次 /ig_backfill，會從沒發的接著補。`);
        return true;
      }
      job.failed.push(`${shortDay(day)}：${e.message}`);
    }
    // 這篇不用發（已經發過或 Threads 那篇不在了）就馬上換下一篇
    if (!tried) job.next = now;
  }
  if (job.days.length) {
    await env.KV.put("ig_backfill", JSON.stringify(job));
  } else {
    await env.KV.delete("ig_backfill");
    await notify(env, [
      `📸 IG 補發完成：發了 ${job.posted} 篇。`,
      ...(job.failed.length ? ["", `沒發成功的 ${job.failed.length} 篇：`, ...job.failed] : []),
    ].join("\n"));
  }
  return tried;
}

// 回傳 true 代表有實際去發
async function backfillDay(env, day) {
  const lock = `iglock:${day}`;
  if (await env.KV.get(lock)) return false;
  const done = await getJSON(env, `post:${day}`, {});
  if (!done.postId || done.ig?.id) return false;
  await env.KV.put(lock, "1", { expirationTtl: 300 });
  try {
    const auth = await loadAuth(env);
    const { text } = await call("GET", `/v1.0/${done.postId}`, { fields: "text", access_token: auth.token })
      .catch(() => ({}));
    if (!text) throw new Error("Threads 上找不到那篇（可能刪掉了）");
    // 里程碑那種引用貼文，IG 上沒有引用，拿掉「當時的介紹」那行
    const caption = stripTags(text).replace(QUOTE_LINE, "").trimEnd();
    done.ig = await publishInstagram(env, await loadPick(env, day), caption);
    await env.KV.put(`post:${day}`, JSON.stringify(done));
    return true;
  } finally {
    await env.KV.delete(lock);
  }
}

function daysBetween(from, to) {
  const days = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  return days;
}

function shortDay(day) {
  const [, m, d] = day.split("-");
  return `${Number(m)}/${Number(d)}`;
}

async function alreadyPosted(env, day) {
  const done = await getJSON(env, `post:${day}`, {});
  if (!done.postId) return null;
  return (await postExists(await loadAuth(env), done.postId)) ? done : null;
}

// 貼文還在嗎？只有明確說找不到才算被刪掉；token 失效、額度用完、帳號被限制也會回 4xx，
// 那些都丟錯誤，免得誤判成刪掉而重複發文
async function postExists(auth, id) {
  const res = await fetch(`${GRAPH}/v1.0/${id}?${new URLSearchParams({ fields: "id", access_token: auth.token })}`);
  const data = await res.json().catch(() => ({}));
  if (res.ok && !data.error) return true;
  if (data.error?.code === 24 || (data.error?.code === 100 && data.error.error_subcode === 33)) return false;
  throw new Error(data.error?.message || `HTTP ${res.status}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function createAndPublish(auth, params, wait) {
  const { id } = await untilFound(() => call("POST", "/v1.0/me/threads", { ...params, access_token: auth.token }));
  await waitForThreads(auth, id, wait);
  // 同一個 creation_id 只能發一次，再試不會重複發
  return (await untilFound(() => call("POST", "/v1.0/me/threads_publish", { creation_id: id, access_token: auth.token }))).id;
}

// 只有「還找不到」才隔幾秒再試，其他錯誤直接丟出去
async function untilFound(run) {
  for (const ms of RETRY_WAITS_MS) {
    try {
      return await run();
    } catch (e) {
      if (!NOT_FOUND_YET.includes(e.subcode)) throw e;
      await sleep(ms);
    }
  }
  return run();
}

async function carouselItem(auth, params) {
  return (await call("POST", "/v1.0/me/threads", { ...params, is_carousel_item: "true", access_token: auth.token })).id;
}

// 多張圖的輪播。pick.motion 是 { 圖的路徑: 動畫的路徑 }，有的話那張改放動畫，只用在 Threads，IG 還是放圖。
// 動畫處理失敗或太久就放回原本的圖，不要讓整篇發不出去
async function albumItems(env, auth, pick) {
  const still = (path) => carouselItem(auth, { media_type: "IMAGE", image_url: `${env.PAGES_URL}${path}` });
  const items = [];
  for (const path of pick.images) {
    const clip = pick.motion?.[path];
    const id = clip
      ? await carouselItem(auth, { media_type: "VIDEO", video_url: `${env.PAGES_URL}${clip}` }).catch(() => null)
      : await still(path);
    items.push({ path, id, clip: Boolean(clip) });
  }
  let polls = CLIP_POLLS;
  let delay = CLIP_POLL_INTERVAL_MS;
  for (const item of items.filter((i) => i.clip)) {
    try {
      if (!item.id) throw new Error("建立失敗");
      polls -= await waitForThreads(auth, item.id, { attempts: polls, interval: CLIP_POLL_INTERVAL_MS, delay });
    } catch (e) {
      console.warn(`motion ${item.path} replaced with the still image: ${e.message}`);
      polls = 1; // 其他動畫已經一起等很久了，再看一次就好
      item.clip = false;
      item.id = await still(item.path);
    }
    delay = 0;
  }
  await waitForItems(auth, items.filter((i) => !i.clip).map((i) => i.id));
  return items.map((i) => i.id);
}

// 輪播的每張圖都處理好才能組起來，不然會說圖不存在。一張一張等，等第一張的時候後面的也在處理
async function waitForItems(auth, ids) {
  let extra = ITEM_EXTRA_POLLS;
  for (const id of ids) extra -= await waitForThreads(auth, id, { attempts: extra + 1 });
}

// Threads 要先處理完圖片或影片才能發佈，處理狀態變成 FINISHED 再繼續
async function waitForThreads(auth, id, { attempts = POLL_ATTEMPTS, interval = POLL_INTERVAL_MS, delay = 0 } = {}) {
  if (delay) await sleep(delay);
  for (let i = 0; i < attempts; i++) {
    if (i) await sleep(interval);
    const { status, error_message } = await call("GET", `/v1.0/${id}`, {
      fields: "status,error_message",
      access_token: auth.token,
    });
    if (status === "FINISHED") return i; // 多問了幾次
    if (status === "ERROR" || status === "EXPIRED") throw new Error(`Threads 處理失敗：${error_message || status}`);
  }
  throw new Error("Threads 處理太久，沒有發出去");
}

// ---------- 留言 ----------
//
// 留言通知的按鈕：c:ok 用 AI 的草稿回、c:redo 換一個、c:skip 不回、c:undo 取消「不回」。
// 直接回覆那則通知，就用你打的文字回。每則通知對應的留言存在 KV 的 cm:<訊息 id>（7 天）。

async function checkComments(env, now) {
  const auth = await getJSON(env, "auth", null);
  if (!auth) return;
  const watched = (await getJSON(env, "history", { posts: [] })).posts.filter((p) => now - p.at < COMMENT_WATCH);
  const seen = await getJSON(env, "comments_seen", {});
  const before = JSON.stringify(seen);
  for (const id of Object.keys(seen)) if (!watched.some((p) => p.id === id)) delete seen[id];
  let sent = 0;

  for (const post of watched) {
    if (sent >= COMMENTS_PER_RUN) break;
    let data;
    try {
      ({ data = [] } = await call("GET", `/v1.0/${post.id}/conversation`, {
        fields: "id,text,username,permalink,timestamp,is_reply_owned_by_me,replied_to,hide_status",
        reverse: "false",
        access_token: auth.token,
      }));
    } catch (e) {
      if (/permission/i.test(e.message)) break; // 還沒開 threads_read_replies，等重新授權
      continue;
    }
    const known = new Set(seen[post.id] || []);
    let postText;
    for (const c of data) {
      if (known.has(c.id)) continue;
      if (c.is_reply_owned_by_me || HIDDEN_STATUSES.includes(c.hide_status) || !c.text || META_AI.test(c.username)) {
        known.add(c.id);
        continue;
      }
      const asksMetaAi = META_AI_MENTION.test(c.text);
      const metaAi = asksMetaAi ? data.find((d) => META_AI.test(d.username) && d.replied_to?.id === c.id) : null;
      // Meta AI 通常一兩分鐘內就回；還沒回就等下一輪，不標成看過
      if (asksMetaAi && !metaAi && now - parseTime(c.timestamp) < META_AI_WAIT) continue;
      if (sent >= COMMENTS_PER_RUN) break;
      postText ??= (await call("GET", `/v1.0/${post.id}`, { fields: "text", access_token: auth.token })).text || post.hook || "";
      const parentId = c.replied_to?.id;
      const parent = parentId && parentId !== post.id ? data.find((d) => d.id === parentId) : null;
      await sendComment(env, {
        commentId: c.id,
        permalink: c.permalink,
        username: c.username,
        text: c.text,
        parent: parent ? { username: parent.username, text: parent.text } : null,
        asksMetaAi,
        metaAi: metaAi?.text || null,
        postText,
        hook: post.hook || firstLine(postText),
      });
      known.add(c.id);
      sent++;
    }
    seen[post.id] = [...known];
  }
  if (JSON.stringify(seen) !== before) await env.KV.put("comments_seen", JSON.stringify(seen));
}

async function sendComment(env, comment) {
  comment.draft = await draftReply(env, comment);
  const msg = await telegram(env, "sendMessage", {
    chat_id: env.TELEGRAM_CHAT_ID,
    text: commentMessage(comment),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: commentKeyboard(comment),
  });
  await saveComment(env, msg.message_id, comment);
}

function saveComment(env, messageId, comment) {
  return env.KV.put(`cm:${messageId}`, JSON.stringify(comment), { expirationTtl: 7 * 24 * 3600 });
}

function commentMessage(c) {
  const lines = [`💬 <b>@${escape(c.username)}</b> 在「${escape(c.hook)}」留言：`];
  if (c.parent) lines.push(`<i>（回覆 @${escape(c.parent.username)}：${escape(c.parent.text.slice(0, 80))}）</i>`);
  lines.push(`<blockquote>${escape(c.text)}</blockquote>`);
  if (c.metaAi) lines.push("🤖 Meta AI 的回答：", `<blockquote expandable>${escape(c.metaAi)}</blockquote>`);
  else if (c.asksMetaAi) lines.push("<i>（有 tag @meta.ai，但等了 30 分鐘 Meta AI 都沒回答）</i>");
  lines.push("");
  if (c.draft === "SKIP" && c.metaAi) lines.push("🤖 AI 覺得 Meta AI 已經答得很完整，不用再回。");
  else if (c.draft === "SKIP") lines.push("🤖 AI 覺得這則不用回（像廣告或沒有內容）。");
  else if (c.draft) lines.push("✍️ 建議回覆：", `<pre>${escape(c.draft)}</pre>`);
  else lines.push("🤖 AI 這次沒寫出來，可以按「🔄 換一個」再試。");
  lines.push("", "想自己寫：直接回覆這則訊息，我會用你的文字回。");
  return lines.join("\n");
}

function commentKeyboard(c) {
  const row = [];
  if (c.draft && c.draft !== "SKIP") row.push({ text: "✅ 用這個回", callback_data: "c:ok" });
  row.push({ text: c.draft === "SKIP" ? "✍️ 還是寫一個" : "🔄 換一個", callback_data: "c:redo" });
  row.push({ text: "🙈 不回", callback_data: "c:skip" });
  return { inline_keyboard: [row] };
}

async function handleCommentButton(env, query, action) {
  const msg = { chatId: query.message.chat.id, messageId: query.message.message_id };
  const c = await getJSON(env, `cm:${msg.messageId}`, null);
  if (!c) return answer(env, query, "找不到這則留言的資料（超過 7 天了）");
  if (c.replied) return answer(env, query, "這則已經回過了");

  if (action === "ok") {
    if (!c.draft || c.draft === "SKIP") return answer(env, query, "沒有可以用的草稿");
    await answer(env, query, "回覆中…");
    return sendReply(env, msg, c, c.draft);
  }
  if (action === "redo") {
    await answer(env, query, "重寫中…");
    c.avoid = [...(c.avoid || []), c.draft].filter((d) => d && d !== "SKIP").slice(-3);
    c.draft = await draftReply(env, { ...c, forceReply: true });
    c.skipped = false;
    await saveComment(env, msg.messageId, c);
    return telegram(env, "editMessageText", {
      chat_id: msg.chatId,
      message_id: msg.messageId,
      text: commentMessage(c),
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: commentKeyboard(c),
    });
  }
  if (action === "skip") {
    c.skipped = true;
    await saveComment(env, msg.messageId, c);
    await answer(env, query, "這則不回了");
    return setKeyboard(env, msg, { inline_keyboard: [[{ text: "🙈 不回（按這裡改回）", callback_data: "c:undo" }]] });
  }
  if (action === "undo") {
    c.skipped = false;
    await saveComment(env, msg.messageId, c);
    await answer(env, query);
    return setKeyboard(env, msg, commentKeyboard(c));
  }
}

// 回傳 false 代表回覆的不是留言通知
async function replyWithOwnText(env, message) {
  const original = message.reply_to_message.message_id;
  const c = await getJSON(env, `cm:${original}`, null);
  if (!c) return false; // 回覆的不是留言通知
  const ack = (text) => telegram(env, "sendMessage", { chat_id: env.TELEGRAM_CHAT_ID, text, reply_to_message_id: message.message_id });
  if (c.replied) {
    await ack("這則留言已經回過了");
    return true;
  }
  const text = message.text.trim();
  if (charCount(text) > THREADS_LIMIT) {
    await ack(`太長了，Threads 一則最多 ${THREADS_LIMIT} 字`);
    return true;
  }
  await sendReply(env, { chatId: message.chat.id, messageId: original }, c, text);
  await ack(`✅ 已用你的文字回覆 @${c.username}`);
  return true;
}

async function sendReply(env, msg, c, text) {
  const lock = `cmlock:${c.commentId}`;
  if (await env.KV.get(lock)) return;
  await env.KV.put(lock, "1", { expirationTtl: 300 });
  try {
    await createAndPublish(await loadAuth(env), { media_type: "TEXT", text, reply_to_id: c.commentId });
  } catch (e) {
    await env.KV.delete(lock);
    return notify(env, `❌ 回覆 @${c.username} 失敗：${e.message}`);
  }
  c.replied = true;
  await saveComment(env, msg.messageId, c);
  await setKeyboard(env, msg, { inline_keyboard: [[{ text: "✅ 已回覆", url: c.permalink }]] });
}

async function draftReply(env, c) {
  if (!env.AI) return null;
  const system = [
    "你經營一個 Threads 帳號，每天分享 GitHub 上值得一試的開源專案。現在要回覆你貼文底下的一則留言。",
    env.VOICE_PROMPT ? `以下是你寫貼文時的口吻說明，回覆時沿用同樣的語氣和用語就好，結構和字數規則不用管：\n${env.VOICE_PROMPT}` : "",
    "回覆規則：",
    "- 用留言的語言回；中文一律用台灣繁體中文和台灣用語",
    "- 1～3 句，像朋友聊天，直接回應對方說的內容；可以補一個具體的資訊",
    "- 不要用問句結尾，也不要反問對方，最後一句用肯定句收尾",
    "- 少用標點符號：句子中間的停頓用一個半形空白，不用逗號；句尾不加句號、不用驚嘆號；不用破折號和冒號",
    "- 寫得像真人隨手回的，不要像 AI：不用「確實」「其實這個問題很好」「希望對你有幫助」這類套話",
    "- 不要用「感謝留言」「謝謝分享」這類客套開頭",
    "- 不確定的事不要編，不知道就老實說；你沒有實際用過這個專案，不要說自己試過、裝過",
    "- 不放網址（連結已經在第一則留言），不加主題標籤",
    c.forceReply ? "" : "- 留言是廣告、詐騙、沒有內容或惡意攻擊時，只輸出 SKIP",
    c.asksMetaAi ? [
      "- 這則留言 tag 了 @meta.ai，對方是在問 Meta AI。你是貼文作者，回覆要接在 Meta AI 的回答之後：",
      "  - 以 Meta AI 的回答為準，不要說出跟它矛盾的內容，除非你很確定它錯了；錯了就直接、客氣地更正",
      "  - 它答對的部分不要重複，補一個它沒提到、但對對方有用的具體資訊或實際經驗",
      c.forceReply ? "" : "  - 它已經答得很完整、你沒有要補充或更正時，只輸出 SKIP",
      "  - Meta AI 沒有回答的話，就直接回答對方的問題",
    ].filter(Boolean).join("\n") : "",
    "- 只輸出回覆本身，不要加引號或說明",
  ].filter(Boolean).join("\n");
  const user = [
    `你的貼文：\n${c.postText}`,
    c.parent ? `對方是在回 @${c.parent.username} 的這則留言：\n${c.parent.text}` : "",
    `@${c.username} 的留言：\n${c.text}`,
    c.metaAi ? `Meta AI（@meta.ai）已經回答：\n${c.metaAi}` : "",
    c.avoid?.length ? `換個說法，不要跟這些太像：\n${c.avoid.join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
  const messages = [{ role: "system", content: system }, { role: "user", content: user }];
  try {
    const raw = await generate(env, messages, 300, 0.8);
    const text = raw.replace(/<think>[\s\S]*?<\/think>/g, "").trim().replace(/^["「『]|["」』]$/g, "").trim();
    if (!text) return null;
    if (/^SKIP\b/i.test(text)) return "SKIP";
    // 模型偶爾會混進簡體字，統一轉成繁體與台灣用語；標點換成口語的（見 casual）
    return casual(toTraditional(text)).slice(0, 500);
  } catch (e) {
    console.log(`draft failed: ${e.message}`);
    return null;
  }
}

// ---------- 成效 ----------

async function fetchMetrics(auth, id) {
  const { data } = await call("GET", `/v1.0/${id}/insights`, {
    metric: METRICS.join(","),
    access_token: auth.token,
  });
  const metrics = Object.fromEntries(METRICS.map((m) => [m, 0]));
  for (const item of data || []) metrics[item.name] = item.values?.[0]?.value ?? item.total_value?.value ?? 0;
  return metrics;
}

// 每小時跑一次：每 6 小時同步一次帳號的貼文清單（手動發的也算），再分批更新各篇成效，每天記一次追蹤者數
async function updateInsights(env, now) {
  const auth = await getJSON(env, "auth", null);
  if (!auth) return;
  const history = await getJSON(env, "history", { posts: [] });
  const byId = new Map(history.posts.map((p) => [p.id, p]));

  if (!history.syncedAt || now - history.syncedAt > 6 * HOUR) {
    const { data = [] } = await call("GET", "/v1.0/me/threads", {
      fields: "id,timestamp,permalink,text,media_type",
      limit: "50",
      access_token: auth.token,
    });
    const listed = data.filter((t) => t.media_type !== "REPOST_FACADE");
    for (const t of listed) {
      if (!byId.has(t.id)) byId.set(t.id, { id: t.id, at: Date.parse(t.timestamp), permalink: t.permalink, hook: firstLine(t.text || "") });
    }
    // 清單涵蓋的時間範圍內卻不在清單上，就是被刪掉了
    const oldest = Math.min(...listed.map((t) => Date.parse(t.timestamp)));
    const ids = new Set(listed.map((t) => t.id));
    for (const [id, p] of byId) if (listed.length && p.at >= oldest && !ids.has(id)) byId.delete(id);
    history.syncedAt = now;
  }

  const stale = (p) => {
    if (!p.checkedAt) return true;
    return now - p.at < 7 * DAY ? now - p.checkedAt > 6 * HOUR : now - p.checkedAt > 7 * DAY;
  };
  const queue = [...byId.values()].filter(stale).sort((a, b) => (a.checkedAt || 0) - (b.checkedAt || 0));
  for (const p of queue.slice(0, INSIGHTS_PER_RUN)) {
    try {
      const metrics = await fetchMetrics(auth, p.id);
      // Threads 偶爾對舊貼文回 0 觀看（讚數、分享都還在），觀看數不會變少，保留上次的
      if (!metrics.views && p.metrics?.views) metrics.views = p.metrics.views;
      p.metrics = metrics;
      p.checkedAt = now;
    } catch (e) {
      if (/permission/i.test(e.message)) break; // 還沒開 threads_manage_insights，等重新授權
      if (/not exist|does not exist|Unsupported get/i.test(e.message)) byId.delete(p.id);
    }
  }

  const today = taipei(now).date;
  history.followers ||= [];
  if (history.followers.at(-1)?.date !== today) {
    const count = await fetchFollowers(auth).catch(() => null);
    if (count !== null) history.followers = [...history.followers, { date: today, count }].slice(-90);
  }

  history.posts = [...byId.values()].sort((a, b) => a.at - b.at).slice(-HISTORY_LIMIT);
  await env.KV.put("history", JSON.stringify(history));
}

async function fetchFollowers(auth) {
  const { data } = await call("GET", "/v1.0/me/threads_insights", {
    metric: "followers_count",
    access_token: auth.token,
  });
  const item = (data || []).find((d) => d.name === "followers_count");
  return item?.total_value?.value ?? item?.values?.at(-1)?.value ?? null;
}

// /stats：全部貼文的成效，用來決定時段和內容方向
async function sendStats(env, now) {
  const history = await getJSON(env, "history", { posts: [] });
  const posts = history.posts.filter((p) => p.metrics);
  if (!posts.length) return notify(env, "還沒有成效資料。");
  const settled = posts.filter((p) => p.at <= now - SETTLED_AFTER);
  const views = (list) => list.map((p) => p.metrics.views);
  const lines = [`📊 <b>成效統計</b>：${posts.length} 篇（${shortDate(posts[0].at)}～${shortDate(posts.at(-1).at)}）`];
  lines.push(`👀 觀看中位數 ${median(views(posts))}・總觀看 ${views(posts).reduce((a, b) => a + b, 0)}`);
  const followers = history.followers || [];
  if (followers.length) {
    const first = followers[0];
    lines.push(`👥 追蹤者 ${followers.at(-1).count}（${shortDate(Date.parse(first.date))} 起 ${signed(followers.at(-1).count - first.count)}）`);
  }
  const groups = (title, list, keyOf, labelOf) => {
    const buckets = {};
    for (const p of list) (buckets[keyOf(p)] ||= []).push(p);
    const rows = Object.entries(buckets).sort(([a], [b]) => (a < b ? -1 : 1));
    if (!rows.length) return;
    lines.push("", title);
    for (const [key, list] of rows) {
      const m = (k) => median(list.map((p) => p.metrics[k] || 0));
      lines.push(`　${labelOf(key)}：👀 ${m("views")}・📤 ${m("shares")}・❤️ ${m("likes")}・💬 ${m("replies")}（${list.length} 篇）`);
    }
  };
  groups(`⏰ 各時段（台北，只算發文超過 2 天的 ${settled.length} 篇，中位數）：`, settled, (p) => pad(taipei(p.at).hour), (h) => {
    const local = ownerTime(env, Date.parse(`${taipei(now).date}T${h}:00:00+08:00`)).hour;
    return `${h} 點（${escape(ownerLabel(env))} ${pad(local)} 點）`;
  });
  const weekdays = "日一二三四五六";
  groups("📅 星期幾（台北）：", settled, (p) => taipei(p.at).weekday, (d) => `星期${weekdays[d]}`);
  groups("🏷 頻道：", posts.filter((p) => p.topic !== undefined), (p) => p.topic || "不加頻道", escape);
  groups("🧩 內容類型：", posts.filter((p) => p.kind), (p) => p.kind, (k) => KIND_LABELS[k] || escape(k));
  if (posts.some((p) => p.video)) groups("🎬 圖片和影片：", posts.filter((p) => p.kind === "stars" || p.kind === "daily"), (p) => (p.video ? "影片" : "圖片"), escape);
  lines.push("", "🏆 觀看最高：");
  for (const p of [...posts].sort((a, b) => b.metrics.views - a.metrics.views).slice(0, 5)) {
    lines.push(`　👀 ${p.metrics.views}・📤 ${p.metrics.shares || 0} <a href="${escape(p.permalink)}">${escape(p.hook || "（沒有文字）")}</a>（${shortDate(p.at)} ${pad(taipei(p.at).hour)} 點）`);
  }
  const { at, basis } = await nextSlot(env, now);
  lines.push("", `👉 下一篇排程會排在 ${escape(slotLabel(env, at, now))}：${escape(basis)}`);
  lines.push("", ...(await usageLines(env, now)));
  const auth = await getJSON(env, "auth", null);
  if (auth?.expiresAt) {
    const days = Math.floor((auth.expiresAt - now) / DAY);
    lines.push(`🔑 Threads token ${shortDate(auth.expiresAt)} 到期（還有 ${days} 天，每天自動更新）`);
  }
  await telegram(env, "sendMessage", {
    chat_id: env.TELEGRAM_CHAT_ID,
    text: lines.join("\n").slice(0, 4096),
    parse_mode: "HTML",
    disable_web_page_preview: true,
  });
}

async function weeklyReport(env, now) {
  const history = await getJSON(env, "history", { posts: [] });
  const withMetrics = history.posts.filter((p) => p.metrics);
  const origin = await env.KV.get("origin");
  if (!withMetrics.length) {
    return notify(env, `📊 Threads 週報：還沒有成效資料。\n要先在 Meta app 的權限加上 threads_manage_insights，再重新授權：${origin ? `${origin}/auth` : "Worker 的 /auth"}`);
  }
  const week = withMetrics.filter((p) => p.at >= now - 7 * DAY);
  const sum = (list, key) => list.reduce((n, p) => n + (p.metrics[key] || 0), 0);
  const lines = [`📊 <b>Threads 週報</b>（${shortDate(now - 7 * DAY)}～${shortDate(now - DAY)}）`];

  const followers = history.followers || [];
  if (followers.length) {
    const latest = followers.at(-1).count;
    const weekAgo = followers.find((f) => f.date >= taipei(now - 7 * DAY).date)?.count;
    lines.push(`👥 追蹤者 ${latest}${weekAgo !== undefined ? `（這週 ${signed(latest - weekAgo)}）` : ""}`);
  }
  if (week.length) {
    lines.push(`📝 這週 ${week.length} 篇・👀 ${sum(week, "views")} 觀看・📤 ${sum(week, "shares")} 分享・💬 ${sum(week, "replies")} 留言・❤️ ${sum(week, "likes")} 讚`);
    const top = [...week].sort((a, b) => b.metrics.views - a.metrics.views)[0];
    lines.push("", `🏆 這週最好：<a href="${escape(top.permalink)}">${escape(top.hook || "（沒有文字）")}</a>`);
    lines.push(`　👀 ${top.metrics.views}・📤 ${top.metrics.shares || 0}・💬 ${top.metrics.replies}・❤️ ${top.metrics.likes}`);
  } else {
    lines.push("📝 這週沒有發文");
  }

  // 各時段、各頻道表現（最近 30 天），用來決定下週怎麼發
  const month = withMetrics.filter((p) => p.at >= now - 30 * DAY);
  const hours = hourStats(month).sort((a, b) => a.hour - b.hour);
  if (hours.length) {
    lines.push("", "⏰ 最近 30 天各時段（台北）的觀看中位數：");
    for (const h of hours) {
      const local = ownerTime(env, Date.parse(`${taipei(now).date}T${pad(h.hour)}:00:00+08:00`)).hour;
      lines.push(`　${pad(h.hour)} 點（${escape(ownerLabel(env))} ${pad(local)} 點）：${h.median}（${h.count} 篇）`);
    }
  }
  const topics = {};
  for (const p of month) if (p.topic !== undefined) (topics[p.topic || "不加頻道"] ||= []).push(p.metrics.views);
  if (Object.keys(topics).length > 1) {
    lines.push("", "🏷 各頻道的觀看中位數：");
    for (const [t, v] of Object.entries(topics)) lines.push(`　${escape(t)}：${median(v)}（${v.length} 篇）`);
  }
  const { at, basis } = await nextSlot(env, now);
  lines.push("", `👉 現在按「⏰ 排到最佳時段」會排在 ${escape(slotLabel(env, at, now))}：${escape(basis)}`);
  await telegram(env, "sendMessage", {
    chat_id: env.TELEGRAM_CHAT_ID,
    text: lines.join("\n"),
    parse_mode: "HTML",
    disable_web_page_preview: true,
  });
}

// 先用 Workers AI；免費額度用完（或出錯）時，有 GEMINI_API_KEY 就改用 Gemini。都沒有輸出時回傳空字串
async function generate(env, messages, maxTokens, temperature) {
  if (env.AI) {
    try {
      const result = await env.AI.run(env.AI_MODEL, {
        messages,
        max_tokens: maxTokens,
        temperature,
        // 關閉思考模式，免得思考吃掉 max_tokens
        chat_template_kwargs: { enable_thinking: false },
      });
      await recordUsage(env, "workers", result?.usage);
      const text = typeof result?.response === "string" ? result.response : result?.choices?.[0]?.message?.content || "";
      if (text.trim()) return text;
    } catch (e) {
      console.log(`workers ai failed: ${e.message}`);
      await recordUsage(env, "workers", null, true);
    }
  }
  const text = await gemini(env, messages, maxTokens, temperature);
  if (text) await recordUsage(env, "gemini");
  return text;
}

// 每天（UTC，跟免費額度一起重置）的用量：ai:<日期>。只是統計，失敗不影響寫稿
async function recordUsage(env, provider, usage, failed = false) {
  try {
    const key = `ai:${new Date().toISOString().slice(0, 10)}`;
    const day = await getJSON(env, key, {});
    const p = (day[provider] ||= { calls: 0, failures: 0, neurons: 0 });
    if (failed) p.failures++;
    else p.calls++;
    if (provider === "workers") p.neurons += (usage?.prompt_tokens || 0) * NEURONS_IN + (usage?.completion_tokens || 0) * NEURONS_OUT;
    await putJSON(env, key, day, { expirationTtl: 30 * 24 * 3600 });
  } catch (e) {
    console.log(`usage not recorded: ${e.message}`);
  }
}

// 某一天的用量：Worker 自己的，加上 GitHub Actions 產生報告用掉的（data/ai_usage.json，trending/usage.py 寫的）
async function usageLines(env, now) {
  const date = new Date(now).toISOString().slice(0, 10);
  const own = await getJSON(env, `ai:${date}`, {});
  let report = {};
  try {
    const res = await fetch(new URL("../ai_usage.json", env.PICKS_URL).href);
    if (res.ok) report = (await res.json())[date] || {};
  } catch (e) {
    console.log(`report usage unavailable: ${e.message}`);
  }
  const total = (key, field) => (own[key]?.[field] || 0) + (report[key]?.[field] || 0);
  const used = Math.round(total("workers", "neurons"));
  const lines = [`🤖 今天的 AI 用量（估算）：約 ${used} / ${FREE_NEURONS} Neurons（${Math.round((used / FREE_NEURONS) * 100)}%），台北早上 8 點重置`];
  lines.push(`　產生報告 ${report.workers?.calls || 0} 次・留言草稿和改稿 ${own.workers?.calls || 0} 次`);
  if (report.exhausted) lines.push("　⚠️ 今天免費額度用完了，文字改用 Gemini");
  if (total("workers", "failures")) lines.push(`　Workers AI 失敗 ${total("workers", "failures")} 次`);
  if (total("gemini", "calls")) lines.push(`　改用 Gemini ${total("gemini", "calls")} 次`);
  return lines;
}

// Gemini 的 OpenAI 相容 API（免費額度），跟 trending/translate.py 的 gemini() 一樣。新模型不能完全關掉思考，設成最少
async function gemini(env, messages, maxTokens, temperature) {
  if (!env.GEMINI_API_KEY) return "";
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.GEMINI_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: env.GEMINI_MODEL || "gemini-3.5-flash-lite", messages, temperature,
      max_tokens: maxTokens + 2048, reasoning_effort: "minimal",
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gemini：${data.error?.message || data[0]?.error?.message || `HTTP ${res.status}`}`);
  return data.choices?.[0]?.message?.content || "";
}

// ---------- 觸發 GitHub Actions ----------

// 叫 GitHub 跑一次報告。only_if_missing：今天的報告已經有了（例如 GitHub 自己的排程剛好準時）就不重跑
async function dispatchReport(env, kind, date) {
  const key = `dispatch:${kind}:${date}`;
  if (await env.KV.get(key)) return;
  await env.KV.put(key, "1", { expirationTtl: 2 * 24 * 3600 });
  const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/report.yml/dispatches`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "github-trending-threads",
    },
    body: JSON.stringify({ ref: "main", inputs: { kind, notify: "true", only_if_missing: "true" } }),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 200);
    await notify(env, `❌ 沒辦法觸發 GitHub 的${kind === "weekly" ? "週報" : "日報"}（HTTP ${res.status}）：${detail}\n` +
      (res.status === 401 || res.status === 403 ? "GH_DISPATCH_TOKEN 可能過期或權限不夠，重新產生一組存進去再部署。" : "GitHub 自己的排程晚點還是會跑。"));
  }
}

// ---------- 共用 ----------

// path 是 Threads 的路徑，或 IG 用的完整網址
async function call(method, path, params) {
  const body = new URLSearchParams(params);
  const url = path.startsWith("https://") ? path : `${GRAPH}${path}`;
  const res = method === "GET" ? await fetch(`${url}?${body}`) : await fetch(url, { method, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const err = data.error || data;
    const message = err.error_user_msg || err.message || err.error_message || `HTTP ${res.status}`;
    // 附上錯誤代碼，才查得出是權限、token 還是 app 被限制
    const code = [err.code, err.error_subcode].filter((v) => v !== undefined && v !== null).join("/");
    throw Object.assign(new Error(code ? `${message}（代碼 ${code}）` : message), { subcode: err.error_subcode });
  }
  return data;
}

async function telegram(env, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(`Telegram ${method}: ${data.description}`);
  return data.result;
}

function answer(env, query, text = "") {
  return telegram(env, "answerCallbackQuery", { callback_query_id: query.id, text: text.slice(0, 200) });
}

function notify(env, text) {
  // 失敗與警告都會經過這裡，記進 Workers Logs，之後查得到
  if (/^[❌⚠️]/u.test(text)) console.warn(text);
  return telegram(env, "sendMessage", { chat_id: env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true });
}

// 同一個 key 一秒只能寫一次，太快會失敗，等一下再試
async function putJSON(env, key, value, options) {
  const text = JSON.stringify(value);
  try {
    await env.KV.put(key, text, options);
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await env.KV.put(key, text, options);
  }
}

async function getJSON(env, key, fallback) {
  const value = await env.KV.get(key);
  return value ? JSON.parse(value) : fallback;
}

// Threads 的時間像 2026-12-14T03:00:00+0000，時區沒有冒號，補上再解析；解析不了當成很久以前
function parseTime(value) {
  const ms = Date.parse(String(value || "").replace(/([+-]\d\d)(\d\d)$/, "$1:$2"));
  return Number.isNaN(ms) ? 0 : ms;
}

function taipei(ms) {
  const d = new Date(Number(ms) + TAIPEI_OFFSET);
  return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours(), minute: d.getUTCMinutes(), weekday: d.getUTCDay() };
}

// 「今天 19:00（雪梨 22:00）」：日期用台北時間算，括號裡是你那邊的時間
function slotLabel(env, at, now = Date.now()) {
  const a = taipei(at);
  const time = `${pad(a.hour)}:${pad(a.minute)}`;
  const day = a.date === taipei(now).date ? "今天" : a.date === taipei(now + DAY).date ? "明天" : shortDate(at);
  const local = ownerTime(env, at);
  const localTime = `${pad(local.hour)}:${pad(local.minute)}`;
  return localTime === time ? `${day} ${time}` : `${day} ${time}（${ownerLabel(env)} ${localTime}）`;
}

function ownerLabel(env) {
  return env.OWNER_LABEL || env.OWNER_TZ || "當地";
}

function shortDate(ms) {
  const [, m, d] = taipei(ms).date.split("-");
  return `${Number(m)}/${Number(d)}`;
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function signed(n) {
  return n > 0 ? `+${n}` : String(n);
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function charCount(text) {
  return [...text].length;
}

// 比對兩段文字是不是同一段：空白和換行不算
function squash(text) {
  return text.replace(/\s+/g, "");
}

function firstLine(text) {
  return (text.split("\n").find((line) => line.trim()) || "").trim().slice(0, 60);
}

function escape(text) {
  return String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

function page(message, status = 200) {
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<body style="font:18px/1.6 system-ui;padding:24px">${escape(message)}</body>`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}
