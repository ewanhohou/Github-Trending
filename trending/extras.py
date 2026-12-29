"""每日精選以外的貼文，一樣送到 Telegram，用按鈕發到 Threads 和 IG：

- weekly：每週日，這週 GitHub Trending 前 5 名的輪播（封面加每個 repo 一張）
- model：每週三、六，Hugging Face 上這週最熱門的開源 AI 模型
- stars：其他平日，之前介紹過的 repo 星數破里程碑時發一篇，說明圖重畫成最新的星數，當天那篇精選的連結放在留言

資料存在 data/picks/<id>.json（worker 從這裡讀），圖在 docs/picks/，貼文在 data/picks/<id>.post.txt（不進 repo）。
id：weekly 是週次（2026-W48），model 是 <日期>-model，stars 是 <日期>-stars。
"date" 欄位放的是 id，跟每日精選一樣當按鈕和 worker 的 key 用；實際日期在 "day"。
"""
from __future__ import annotations

import json
import logging
import re
from datetime import date, timedelta

import requests

from . import config, github, translate, video
from .pick import (PICKS_DOCS, _clip, _fetch_image, _fit, _parse_json, card_content, casual, daily_files,
                   generate_background, big_org, pick_file, post_file, render_card, screenshot, write_post, write_tags)
from .report import latest_report, save_json, today_local

log = logging.getLogger(__name__)

# 台北時間星期幾發哪一種（Python 的 weekday：一 = 0）。星期日是每週 Top 5，跟週報一起產生
SCHEDULE = {2: "model", 5: "model", 0: "stars", 1: "stars", 3: "stars", 4: "stars"}

KIND_TITLES = {"weekly": "🗓 每週 Top 5 輪播", "model": "🤗 本週 AI 模型", "stars": "🎉 星數里程碑"}


def build(kind: str, day: date | None = None) -> dict | None:
    """產生一篇 kind 類型的貼文；kind 是 auto 時照 SCHEDULE。沒有東西可發時回傳 None。"""
    day = day or today_local()
    if kind == "auto":
        kind = SCHEDULE.get(day.weekday())
        if not kind:
            return None
    builder = {"weekly": build_weekly, "model": build_model, "stars": build_stars}[kind]
    post = builder(day)
    if post:
        save_json(pick_file(post["date"]), post)
    return post


def _save_text(post_id: str, text: str) -> None:
    post_file(post_id).write_text(text.strip() + "\n")


def restore_text(post: dict) -> bool:
    """貼文不進 repo，只在產生它的那次執行裡。那次沒送出通知的話（例如部署失敗），重送時用存下來的資料重組：
    里程碑與每週 Top 5 照原樣組回來，AI 模型用同一份資料重寫一次。舊資料缺欄位時回傳 False。"""
    kind, post_id = post.get("kind"), post["date"]
    if kind == "stars" and post.get("milestone") and post.get("quote") and pick_file(post["quote"]).exists():
        pick = json.loads(pick_file(post["quote"]).read_text())
        text = _stars_text(pick, post["milestone"], post["repo"]["stars"], date.fromisoformat(post["day"]))
    elif kind == "weekly" and post.get("repos"):
        text = _weekly_text(post["repos"], post.get("hook") or "", post.get("lines") or [None] * len(post["repos"]))
    elif kind == "model" and post.get("brief"):
        text = write_post(post["repo"], "", post.get("card") or {}, brief=post["brief"])
    else:
        return False
    if not text:
        return False
    _save_text(post_id, text)
    return True


# ---------- 每週 Top 5 ----------

TOP = 5
NUMBERS = ("1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣")
WEEKLY_LINE = 18
WEEKLY_PROMPT = (
    "你是科技社群小編，要把這週 GitHub 最熱門的開源專案整理成一篇 Threads 貼文。"
    "用台灣繁體中文與台灣用語，專案名稱與技術名詞保留英文，口語、具體，不要行銷用語。"
    "功能和數字只能寫清單裡有的，沒寫的不要補。"
    "使用者會給你以 [編號] 開頭的專案清單。只輸出 JSON，不要輸出其他文字，格式為 "
    '{"hook": "開頭一句話，20 字以內，點出這幾個專案共同的趨勢或最亮眼的地方", '
    f'"items": [{{"n": 編號, "line": "白話說它能幫你做什麼，{WEEKLY_LINE - 4} 字以內"}}]}}（每個專案一個）。'
    "英文字母與數字算半個字。"
)
WEEKLY_TAGS = ["#GitHub", "#開源", "#AI工具", "#開發者", "#科技新知"]


def _weekly_lines(repos: list[dict]) -> tuple[str, list[str | None]]:
    """AI 寫開頭和每個專案一句話；沒寫到的是 None，貼文改用中文描述截短，圖上就不放（圖上已經有描述）。"""
    if not translate.enabled():
        return "", [None] * len(repos)
    brief = "\n".join(
        f"[{n}] {r['full_name']}｜本週 +{r.get('stars_period') or 0} 星｜"
        f"{_clip(r.get('description_zh') or r.get('description') or '', 120)}｜{_clip(r.get('intro_zh') or '', 200)}"
        for n, r in enumerate(repos, start=1))
    data = _parse_json(translate.chat(WEEKLY_PROMPT, brief, temperature=0.5, max_tokens=600)) or {}
    lines: list[str | None] = [None] * len(repos)
    for item in data.get("items") or []:
        try:
            n = int(item.get("n"))
        except (AttributeError, TypeError, ValueError):
            continue
        if 1 <= n <= len(repos) and item.get("line"):
            lines[n - 1] = _fit(str(item["line"]), WEEKLY_LINE)
    return _fit(str(data.get("hook") or ""), 24), lines


def _weekly_text(repos: list[dict], hook: str, lines: list[str | None]) -> str:
    name = lambda r: r["full_name"].split("/")[1]
    short_desc = lambda r: _fit(r.get("description_zh") or r.get("description") or "", WEEKLY_LINE)
    return casual("\n".join([
        hook or "這週 GitHub 上最多人按星的 5 個開源專案 👇", "",
        *(f"{NUMBERS[i]} {name(r)}：{line or short_desc(r)}" for i, (r, line) in enumerate(zip(repos, lines))), "",
        "往左滑看每一個，連結放在留言 👇",
    ]))


def build_weekly(day: date) -> dict | None:
    report = latest_report("weekly")
    if not report or not report["repos"]:
        log.error("no weekly report found")
        return None
    post_id = report["id"]
    repos = report["repos"][:TOP]
    hook, lines = _weekly_lines(repos)
    _save_text(post_id, _weekly_text(repos, hook, lines))

    start, end = report["range"].split(" ~ ")
    short = lambda d: f"{int(d[5:7])}/{int(d[8:10])}"
    items = [{"repo": r, "line": line, "desc": _clip(r.get("description_zh") or r.get("description") or "", 90),
              "avatar": _fetch_image(r["owner_avatar"] + "&s=160") if r.get("owner_avatar") else None}
             for r, line in zip(repos, lines)]
    from .render import _env
    template = _env().get_template("carousel.html")
    size = {"width": 1080, "height": 1350}
    pages = [template.render(mode="cover", items=items, hook=hook, range=f"{short(start)}～{short(end)}", **size)]
    pages += [template.render(mode="item", item=it, index=i, total=len(items), **size) for i, it in enumerate(items, start=1)]
    paths = [PICKS_DOCS / f"{post_id}-{i}.jpg" for i in range(len(pages))]
    if not screenshot(pages, paths):
        return None

    links = "\n".join(f"{i}. github.com/{r['full_name']}" for i, r in enumerate(repos, start=1))
    return {
        "date": post_id, "day": day.isoformat(), "kind": "weekly",
        "title": f"{KIND_TITLES['weekly']}（{short(start)}～{short(end)}）",
        "summary": [f"{i}. {r['full_name']}" for i, r in enumerate(repos, start=1)],
        "image": f"picks/{paths[0].name}", "images": [f"picks/{p.name}" for p in paths],
        # Threads 一篇最多 5 個不同的連結，5 個專案就用完了，完整週報放第二則留言
        "replies": [f"🔗 這週的 {len(repos)} 個專案\n{links}", f"📊 完整週報 {config.PAGES_URL}weekly/{post_id}.html"],
        "ig_link": f"🔗 GitHub\n{links}",
        "tags": WEEKLY_TAGS,
        # 圖上本來就有這些字；存下來，貼文不見時（見 restore_text）才能照原樣重組
        "hook": hook, "lines": lines, "repos": repos,
    }


# ---------- Hugging Face 熱門模型 ----------

HF = "https://huggingface.co"
MODEL_DEDUPE_DAYS = 60
# 這些帳號主要是把別人的模型轉檔重新上傳，介紹原版比較有意義
REUPLOADERS = {"unsloth", "bartowski", "lmstudio-community", "mlx-community", "thebloke", "quantfactory",
               "mradermacher", "devquasar", "second-state", "gaianet"}
TASKS = {
    "text-generation": "文字生成／聊天", "image-text-to-text": "看圖聊天", "text-to-image": "文字生圖",
    "image-to-image": "修圖／改圖", "text-to-video": "文字生影片", "image-to-video": "圖片生影片",
    "text-to-speech": "文字轉語音", "automatic-speech-recognition": "語音轉文字", "any-to-any": "多模態",
    "feature-extraction": "文字向量（搜尋、RAG 用）", "sentence-similarity": "文字向量（搜尋、RAG 用）",
    "image-to-3d": "圖片轉 3D", "text-to-3d": "文字轉 3D", "audio-to-audio": "聲音處理",
    "translation": "翻譯", "object-detection": "物件偵測", "image-segmentation": "圖片分割",
    "text-ranking": "搜尋結果排序", "robotics": "機器人控制", "video-text-to-text": "看影片聊天",
}


def _hf_get(path: str) -> requests.Response:
    return requests.get(f"{HF}{path}", timeout=30, headers={"User-Agent": config.USER_AGENT})


def _recent_models(day: date) -> set[str]:
    since = (day - timedelta(days=MODEL_DEDUPE_DAYS)).isoformat()
    ids = set()
    for path in config.PICKS_DIR.glob("*-model.json"):
        if path.stem[:10] >= since:
            ids.add(json.loads(path.read_text()).get("model_id"))
    return ids


def choose_model(day: date) -> dict | None:
    resp = _hf_get("/api/trending?type=model&limit=20")
    resp.raise_for_status()
    seen = _recent_models(day)
    candidates = [t["repoData"] for t in resp.json().get("recentlyTrending", []) if t.get("repoData")]
    for m in sorted(candidates, key=lambda m: bool(m.get("gated"))):  # 不用申請就能下載的優先
        author = (m.get("author") or "").lower()
        if m["id"] in seen or author in REUPLOADERS or re.search(r"gguf|awq|gptq|mlx|-\d+bit", m["id"], re.I):
            continue
        return m
    return None


def _params(n) -> str:
    if not n:
        return ""
    return f"{n / 1e9:.0f}B" if n >= 1e9 else f"{n / 1e6:.0f}M"


def _readme(model_id: str) -> str:
    resp = _hf_get(f"/{model_id}/raw/main/README.md")
    if not resp.ok:
        return ""
    text = re.sub(r"\A---.*?\n---\n", "", resp.text, flags=re.S)  # 開頭的 YAML 設定
    text = re.sub(r"<[^>]+>|!\[[^\]]*\]\([^)]*\)", " ", text)  # HTML 與圖片
    text = re.sub(r"```.*?```", " ", text, flags=re.S)
    return _clip(text, 3500)


def _short_num(n: int) -> str:
    if n >= 10000:
        return f"{n / 10000:.1f}".rstrip("0").rstrip(".") + "萬"
    return f"{n:,}"


def build_model(day: date) -> dict | None:
    if not translate.enabled():
        log.warning("model post needs Cloudflare Workers AI")
        return None
    m = choose_model(day)
    if not m:
        log.info("no new trending model")
        return None
    model_id, post_id = m["id"], f"{day.isoformat()}-model"
    info = _hf_get(f"/api/models/{model_id}").json()
    license_ = next((t.split(":", 1)[1] for t in info.get("tags", []) if t.startswith("license:")), "")
    task = TASKS.get(m.get("pipeline_tag") or "", m.get("pipeline_tag") or "")
    author = (m.get("authorData") or {}).get("fullname") or m.get("author")
    brief = "\n".join(filter(None, [
        "這次介紹的是 Hugging Face 上這週最熱門的開源 AI 模型（不是 GitHub 專案），可以下載到自己的電腦或伺服器上跑。",
        f"模型：{model_id}",
        f"作者：{author}",
        f"用途：{task}" if task else "",
        f"參數量：{_params(m.get('numParameters'))}" if m.get("numParameters") else "",
        f"授權：{license_}" if license_ else "",
        f"讚數：{m.get('likes', 0)}，最近 30 天下載 {m.get('downloads', 0)} 次",
        f"建立日期：{(info.get('createdAt') or '')[:10]}",
        f"模型說明（英文，節錄）：{_readme(model_id)}",
    ]))
    repo = {"full_name": model_id, "url": f"{HF}/{model_id}", "categories": ["大型語言模型 / LLM"]}
    card = card_content(repo, "", brief=brief)
    text = write_post(repo, "", card, brief=brief)
    if not text:
        return None
    _save_text(post_id, text)
    tags = write_tags(repo, "", text, brief=brief)

    background = generate_background(card.get("image_prompt"))
    bg_path = PICKS_DOCS / f"{post_id}-bg.jpg"
    if background:
        bg_path.parent.mkdir(parents=True, exist_ok=True)
        bg_path.write_bytes(background)
    post = {"date": post_id, "day": day.isoformat(), "kind": "model", "model_id": model_id, "repo": repo, "card": card}
    stats = [{"icon": "❤️", "text": _short_num(m.get("likes", 0))},
             {"icon": "⬇️", "text": f"每月下載 {_short_num(m.get('downloads', 0))}"}]
    if m.get("numParameters"):
        stats.append({"text": f"{_params(m['numParameters'])} 參數"})
    if task:
        stats.append({"text": task})
    image = PICKS_DOCS / f"{post_id}.jpg"
    if not render_card(post, image, label_icon="🤗", label="本週 AI 模型", brand="Hugging Face 熱門",
                       stats=stats, footer=f"huggingface.co/{model_id}",
                       avatar_url=(m.get("authorData") or {}).get("avatarUrl")):
        return None
    return {
        **post,
        "title": KIND_TITLES["model"],
        "summary": [f'<a href="{HF}/{model_id}">{model_id}</a>' + (f"｜{task}" if task else "")],
        "image": f"picks/{image.name}",
        "reply": f"🔗 模型頁面 {HF}/{model_id}",
        "ig_link": f"🔗 Hugging Face huggingface.co/{model_id}",
        "tags": tags,
        "brief": brief,
    }


# ---------- 星數里程碑 ----------

THRESHOLDS = (1000, 2000, 5000, 10000, 20000, 30000, 50000, 100000)
MILESTONES_FILE = config.DATA_DIR / "milestones.json"
LOOKBACK_DAYS = 180


def _stars_label(n: int) -> str:
    if n >= 10000:
        return f"{n // 10000}萬" if n % 10000 == 0 else f"{n / 10000:.1f}萬"
    return f"{n:,}"


def _ago(days: int) -> str:
    if days < 7:
        return f"{days} 天前"
    if days < 60:
        return f"{days // 7} 週前"
    return f"{days // 30} 個月前"


def find_milestone(day: date) -> tuple[dict, int, int] | None:
    """之前介紹過、星數跨過門檻還沒發過的 repo，回傳 (精選, 門檻, 現在星數)；有好幾個時大公司的優先，再挑門檻最大的。
    介紹後至少要多 30%（最少 500 顆），不然只是剛好在門檻附近，沒什麼好說的。"""
    announced = json.loads(MILESTONES_FILE.read_text()) if MILESTONES_FILE.exists() else {}
    since = (day - timedelta(days=LOOKBACK_DAYS)).isoformat()
    best = None
    for path in daily_files():
        if not since <= path.stem < day.isoformat():
            continue
        pick = json.loads(path.read_text())
        old = pick["repo"].get("stars") or 0
        if not (old and pick.get("image") and (config.DOCS_DIR / pick["image"]).exists()):
            continue
        repo = github.get_repo(pick["full_name"])
        now = (repo or {}).get("stargazers_count") or 0
        crossed = [t for t in THRESHOLDS if old < t <= now and t not in announced.get(pick["full_name"], [])]
        if not crossed or now - old < max(500, old * 0.3):
            continue
        key = (bool(big_org(pick["repo"])), max(crossed), now / old)
        if best is None or key > best[0]:
            best = (key, pick, now)
    if not best:
        return None
    return best[1], best[0][1], best[2]


def _growth(old: int, now: int) -> str:
    ratio = now / old
    return f"翻了 {ratio:.1f} 倍" if ratio >= 2 else f"多了 {round((ratio - 1) * 100)}%"


def _stars_text(pick: dict, threshold: int, now: int, day: date) -> str:
    old, full_name = pick["repo"]["stars"], pick["full_name"]
    tagline = (pick.get("card") or {}).get("tagline") or pick["repo"].get("description_zh") or ""
    picked = date.fromisoformat(pick["date"])
    org, name = big_org(pick["repo"]), full_name.split("/")[1]
    if org and org.lower() not in name.lower():
        name = f"{org} {name}"
    lines = [f"🎉 {_ago((day - picked).days)}介紹的 {name} 已經破 {_stars_label(threshold)}{'' if threshold >= 10000 else ' '}顆星了", "",
             f"介紹那天 ⭐ {_stars_label(old)}，現在 ⭐ {_stars_label(now)}，{_growth(old, now)}。"]
    if tagline:
        lines += ["", tagline]
    return casual("\n".join(lines))


def build_stars(day: date) -> dict | None:
    found = find_milestone(day)
    if not found:
        log.info("no star milestone today")
        return None
    pick, threshold, now = found
    old, full_name = pick["repo"]["stars"], pick["full_name"]
    post_id = f"{day.isoformat()}-stars"
    growth = _growth(old, now)
    picked = date.fromisoformat(pick["date"])
    _save_text(post_id, _stars_text(pick, threshold, now, day))

    # 重畫一張說明圖：當天那張的星數是介紹那天的，改成「之前 → 現在」。背景沿用當天的
    image = PICKS_DOCS / f"{post_id}.jpg"
    repo = {**pick["repo"], "stars": now}
    stats = [{"icon": "⭐", "text": f"{_stars_label(old)} → {_stars_label(now)}"}, {"text": growth, "up": True}]
    if repo.get("language"):
        stats.append({"text": repo["language"]})
    if not render_card({**pick, "repo": repo}, image, label_icon="🎉", label=f"破 {_stars_label(threshold)}{'' if threshold >= 10000 else ' '}星",
                       stats=stats):
        image = config.DOCS_DIR / pick["image"]

    # 門檻記下來就不會再發；比它小的門檻也一起記，免得之後又說破 5,000
    announced = json.loads(MILESTONES_FILE.read_text()) if MILESTONES_FILE.exists() else {}
    announced[full_name] = sorted(set(announced.get(full_name, [])) | {t for t in THRESHOLDS if t <= threshold})
    save_json(MILESTONES_FILE, announced)
    post = {
        "date": post_id, "day": day.isoformat(), "kind": "stars", "quote": pick["date"],
        "title": KIND_TITLES["stars"],
        "summary": [f'<a href="{pick["repo"]["url"]}">{full_name}</a> 破 {_stars_label(threshold)} 星（{picked.month}/{picked.day} 介紹）'],
        "image": str(image.relative_to(config.DOCS_DIR)), "repo": repo, "tags": pick.get("tags", []),
        "milestone": threshold,
    }
    video.attach(post)
    return post
