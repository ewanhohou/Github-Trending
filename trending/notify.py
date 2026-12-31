"""Telegram 通知。沒設定 TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID 時只印出訊息內容。"""
from __future__ import annotations

import html
import json
import logging
from datetime import datetime, timedelta, timezone

import requests

from . import config
from .pick import full_post, pick_file

log = logging.getLogger(__name__)


def _short(text: str, limit: int = 90) -> str:
    text = text or ""
    return text if len(text) <= limit else text[:limit].rstrip() + "…"


def build_message(report: dict) -> str:
    url = f"{config.PAGES_URL}{report['kind']}/{report['id']}.html"
    period = "本週" if report["kind"] == "weekly" else "今日"
    icon = "🗓" if report["kind"] == "weekly" else "📈"
    new_count = sum(1 for r in report["repos"] if r.get("first_time"))

    lines = [f"{icon} <b>{html.escape(report['title'])}</b>"]
    if report["kind"] == "daily":
        lines.append(f"共 {len(report['repos'])} 個 repo，🆕 首次上榜 {new_count} 個")
    lines.append("")
    for r in report["repos"][: config.NOTIFY_TOP]:
        tag = " 🆕" if r.get("first_time") else (f" 🔥{r['streak']}天" if r.get("streak", 0) > 1 else "")
        stars = f"+{r['stars_period']:,} {period}" if r.get("stars_period") else f"⭐ {r['stars']:,}"
        cats = "、".join(r.get("categories", [])[:2])
        lines.append(f"{r['rank']}. <a href=\"{html.escape(r['url'])}\">{html.escape(r['full_name'])}</a>{tag}")
        lines.append(f"   {stars}{'｜' + r['language'] if r.get('language') else ''}{'｜' + html.escape(cats) if cats else ''}")
        desc = r.get("description_zh") or r.get("description")
        if desc:
            lines.append(f"   {html.escape(_short(desc, 60), quote=False)}")
    pick = _pick_for(report)
    if pick:
        lines += ["", *build_pick_summary(pick)]
    lines += ["", f"👉 <a href=\"{html.escape(url)}\">完整報告</a>"]
    return "\n".join(lines)


def _pick_for(report: dict) -> dict | None:
    if report["kind"] != "daily" or not pick_file(report["id"]).exists():
        return None
    return json.loads(pick_file(report["id"]).read_text())


CAPTION_LIMIT = 1024


def build_pick_summary(pick: dict) -> list[str]:
    """精選的說明放在日報訊息裡，精選那則只留發文會用到的東西。"""
    r = pick["repo"]
    lines = [f"⭐ <b>今日精選</b>：<a href=\"{html.escape(r['url'])}\">{html.escape(r['full_name'])}</a>"]
    if pick.get("reason"):
        lines.append(html.escape(pick["reason"], quote=False))
    return lines


def build_pick_message(pick: dict) -> str:
    """精選那則的圖說：完整貼文放 <pre>，按「複製」就能直接貼到 Threads。"""
    post = full_post(pick)
    if post:
        return f"<pre>{html.escape(post, quote=False)}</pre>"
    return "（這次沒有貼文：沒設定 Cloudflare Workers AI，或是精選不是在這次執行產生的）"


def build_comment_messages(pick: dict) -> list[str]:
    """留言區要貼的那句，另外一則訊息，一樣按「複製」就好；replies 有好幾則就分開送。要跟 worker 發的留言一致。"""
    replies = pick.get("replies") or [pick.get("reply") or f"🔗 留言區連結 {pick['repo']['url']}"]
    return [f"<pre>{html.escape(reply, quote=False)}</pre>" for reply in replies]


def _telegram(method: str, *, files=None, **data) -> None:
    resp = requests.post(f"https://api.telegram.org/bot{config.TELEGRAM_BOT_TOKEN}/{method}",
                         data=data if files else None, json=None if files else data, files=files, timeout=60)
    if not resp.ok:
        log.error("telegram %s failed: %s %s", method, resp.status_code, resp.text[:300])
        resp.raise_for_status()


def _configured(message: str) -> bool:
    if config.TELEGRAM_BOT_TOKEN and config.TELEGRAM_CHAT_ID:
        return True
    log.warning("TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set, printing message instead")
    print(message)
    return False


def _send_text(text: str, markup: dict | None = None) -> None:
    extra = {"reply_markup": markup} if markup else {}
    _telegram("sendMessage", chat_id=config.TELEGRAM_CHAT_ID, text=text, parse_mode="HTML",
              disable_web_page_preview=True, **extra)


def send_video(pick: dict) -> None:
    """demo 影片（video.py）另外一則預覽，按按鈕才會跟說明圖一起發。要跟 worker/src/index.js 的 videoKeyboard 一致。"""
    path = config.DOCS_DIR / pick["video"] if pick.get("video") else None
    if not (path and path.exists()):
        return
    extra = {"caption": "🎬 影片版預覽，畫面來自專案的 README"}
    if config.THREADS_PUBLISH:
        extra["caption"] += "\n要用的話先按下面的按鈕，再到貼文那則按發文：影片放第一張、原本的圖放第二張，IG 只發影片（Reels）。沒按就照常只發圖"
        extra["reply_markup"] = json.dumps({"inline_keyboard": [[
            {"text": "🎬 影片加原圖一起發", "callback_data": f"video:{pick['date']}:1"}]]})
    try:
        with path.open("rb") as f:
            _telegram("sendVideo", files={"video": (path.name, f, "video/mp4")}, chat_id=config.TELEGRAM_CHAT_ID,
                      supports_streaming="true", **extra)
    except requests.RequestException as e:  # 圖文已經送出了，影片預覽送不出去不算失敗
        log.warning("video preview not sent: %s", type(e).__name__)


def _publish_button(pick: dict) -> dict | None:
    """發到 Threads 的按鈕，由 worker/ 處理：排到最佳時段、自己選時間、馬上發、改稿、換頻道（worker/topics.json，第一個是預設）。
    放在貼文那則，worker 從那則讀貼文內容。要跟 worker/src/index.js 的 mainKeyboard 一致。"""
    if not (config.THREADS_PUBLISH and full_post(pick)):
        return None
    day = pick["date"]
    best = {"text": "⏰ 排到最佳時段", "callback_data": f"later:{day}"}
    if pick.get("post_at"):  # 特輯指定的發文時間（帶時區）
        at = datetime.fromisoformat(pick["post_at"]).astimezone(timezone(timedelta(hours=8)))
        best = {"text": f"⏰ 排 {at.month}/{at.day} {at:%H:%M}（台北）",
                "callback_data": f"at:{day}:{int(at.timestamp()) // 60}"}
    rows = [[best],
            [{"text": "🕒 選時間", "callback_data": f"times:{day}"},
             {"text": "🚀 現在發", "callback_data": f"post:{day}"}],
            [{"text": "🔄 換一版", "callback_data": f"regen:{day}"},
             {"text": "🎣 換開頭", "callback_data": f"hooks:{day}"},
             {"text": "✏️ 改稿", "callback_data": f"edit:{day}"}]]
    if config.THREADS_TOPICS:
        rows.append([{"text": f"🏷 頻道：{config.THREADS_TOPICS[0]}", "callback_data": f"topics:{day}"}])
    return {"inline_keyboard": rows}


def send(report: dict) -> bool:
    message = build_message(report)
    if not _configured(message):
        return False
    _send_text(message)
    return True


def send_extra(post: dict) -> bool:
    """每週 Top 5、AI 模型、里程碑（extras.py）：先送標題與摘要，再送圖與貼文、留言那句。
    輪播先送全部的圖給你看，貼文和按鈕另外一則。"""
    head = "\n".join([f"<b>{html.escape(post['title'])}</b>", *post.get("summary", [])])
    message = build_pick_message(post)
    comments = build_comment_messages(post)
    if not _configured("\n\n".join((head, message, *comments))):
        return False
    _send_text(head)
    images = [config.DOCS_DIR / p for p in post.get("images", [])]
    if len(images) > 1 and all(p.exists() for p in images):
        files = {f"p{i}": (p.name, p.open("rb"), "image/jpeg") for i, p in enumerate(images[:10])}
        media = [{"type": "photo", "media": f"attach://p{i}"} for i in range(len(files))]
        try:
            _telegram("sendMediaGroup", files=files, chat_id=config.TELEGRAM_CHAT_ID, media=json.dumps(media))
        finally:
            for _, f, _ in files.values():
                f.close()
        _send_text(message, _publish_button(post))
    else:
        _send_post(post, message)
    for comment in comments:
        _send_text(comment)
    send_video(post)
    return True


def _send_post(pick: dict, message: str) -> None:
    """說明圖加貼文（圖說放得下的話）與發文按鈕；沒有圖就只送文字。"""
    button = _publish_button(pick)
    image = config.DOCS_DIR / pick["image"] if pick.get("image") else None
    if not (image and image.exists()):
        _send_text(message, button)
        return
    fits = len(message) <= CAPTION_LIMIT
    caption = {"caption": message, "parse_mode": "HTML"} if fits else {}
    if fits and button:
        caption["reply_markup"] = json.dumps(button)
    with image.open("rb") as f:
        _telegram("sendPhoto", files={"photo": (image.name, f, "image/jpeg")},
                  chat_id=config.TELEGRAM_CHAT_ID, **caption)
    if not fits:
        _send_text(message, button)


def send_pick(pick: dict, *, summary: bool = False) -> bool:
    """送出說明圖與貼文，再送一則留言區要貼的連結。summary=True 時先送精選說明，給沒有同時發日報的時候用。
    貼文超過 Telegram 圖說的長度上限時，圖和貼文分開送。"""
    head = "\n".join(build_pick_summary(pick)) if summary else ""
    message = build_pick_message(pick)
    comments = build_comment_messages(pick)
    if not _configured("\n\n".join(filter(None, (head, message, *comments)))):
        return False
    if head:
        _send_text(head)
    _send_post(pick, message)
    for comment in comments:
        _send_text(comment)
    send_video(pick)
    return True
