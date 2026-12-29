"""每日精選：從今天的日報挑一個最值得推薦的 repo（PICK_DEDUPE_DAYS 天內不重複），
再產生說明圖文案、AI 背景圖、說明圖（docs/picks/<日期>.jpg），以及可以直接貼到 Threads 的貼文。

貼文只存在 data/picks/<日期>.post.txt（.gitignore 排除），只送到 Telegram，不會出現在公開的 repo 與網站。

沒設定 Cloudflare 時只用規則挑選，說明圖用摘要內容與預設背景，也不產生貼文。"""
from __future__ import annotations

import base64
import json
import logging
import math
import re
from datetime import date, timedelta

import requests

from . import config, translate
from .report import latest_report, save_json

log = logging.getLogger(__name__)

PICKS_DOCS = config.DOCS_DIR / "picks"
AI_CATEGORIES = {"AI Agent", "大型語言模型 / LLM", "機器學習 / 深度學習"}
LOW_NOVELTY_KINDS = {"資源清單", "教學 / 課程"}
SHORTLIST = 5
# 大公司或知名團隊的專案、一天暴增上千顆星的專案，觀看數明顯比較高（Anthropic、Google、Amazon、NVIDIA 那幾篇都破萬）。
# key 是 GitHub 帳號（小寫），value 是貼文裡用的名字；NVIDIA-NeMo 這類子組織用開頭比對
BIG_ORGS = {
    "anthropics": "Anthropic", "openai": "OpenAI", "google": "Google", "google-deepmind": "Google DeepMind",
    "google-research": "Google", "googleapis": "Google", "googlecloudplatform": "Google", "microsoft": "Microsoft",
    "azure": "Microsoft", "meta": "Meta", "meta-llama": "Meta", "facebookresearch": "Meta", "facebook": "Meta",
    "nvidia": "NVIDIA", "apple": "Apple", "amazon": "Amazon", "aws": "AWS", "awslabs": "AWS", "amazon-science": "Amazon",
    "vercel": "Vercel", "vercel-labs": "Vercel", "huggingface": "Hugging Face", "deepseek-ai": "DeepSeek",
    "qwenlm": "Qwen（阿里巴巴）", "alibaba": "阿里巴巴", "bytedance": "字節跳動", "tencent": "騰訊", "baidu": "百度",
    "mistralai": "Mistral AI", "xai-org": "xAI", "ibm": "IBM", "salesforce": "Salesforce", "cloudflare": "Cloudflare",
    "github": "GitHub", "stripe": "Stripe", "netflix": "Netflix", "shopify": "Shopify", "moonshotai": "Moonshot AI",
    "zai-org": "智譜", "openbmb": "OpenBMB", "stanford-oval": "Stanford", "mit-han-lab": "MIT",
}
BIG_ORG_PREFIXES = ("nvidia", "google", "microsoft", "aws", "amazon", "meta-", "facebook", "apple", "anthropic", "openai",
                    "alibaba", "bytedance", "tencent", "baidu")
SURGE_STARS = 1000  # 一天上千顆算暴增
# 不是大公司、總星數又已經很高的，多半大家早就看過：2026-11 到 12 月這種的觀看中位數約 2,000，3 萬以下的約 5,000
WELL_KNOWN_STARS = 30000
CARD_SIZE = (1080, 1350)  # Threads / IG 直式 4:5

CHOOSE_PROMPT = (
    "你是科技社群的編輯，每天從 GitHub Trending 挑一個最值得推薦的開源專案。"
    "挑選時依序考慮：1) 跟 AI 有關；2) 話題性：大公司或知名團隊推出的（標了「出品」的），或今天星數暴增的，"
    "這兩種最容易引起討論，條件差不多時優先選；3) 新奇：少見的點子、做法或用途，看了會想試試。"
    "避免資源清單、教學合集，以及大家早就知道的專案（標了「很多人看過」的），除非其他候選都明顯比較差。"
    "使用者會給你以 [編號] 開頭的候選清單。只輸出 JSON，格式為 "
    '{"pick": 編號, "reason": "一句話推薦理由，30 字以內，台灣繁體中文"}，不要輸出其他文字。'
)

CARD_PROMPT = (
    "你是科技社群小編，要把一個開源專案濃縮成一張 Threads 說明圖的文案，讓人一眼看懂。"
    "用台灣繁體中文與台灣用語，專案名稱與技術名詞保留英文，文字要短、具體、口語，不要行銷用語。"
    "功能和數字只能寫使用者給的資料裡有的，沒寫的不要補。"
    "只輸出 JSON，不要輸出其他文字，格式為："
    '{"hook": "抓住注意力的一句話，16 字以內", '
    '"tagline": "白話說明它是什麼，40 字以內", '
    '"points": [{"icon": "一個 emoji", "title": "重點標題，10 字以內", "text": "說明，22 字以內"}]（剛好 3 個）, '
    '"audience": "適合誰用，20 字以內", '
    '"image_subject": "In English: ONE concrete physical object or visual metaphor for the idea of the project, '
    'for example \'a glowing crystal brain wired to floating orbs\'. Never screens, monitors, documents, paper, books, '
    'signs, labels, charts, user interfaces, devices, robots or people, because they make the image model draw fake text."}'
    "。英文字母與數字算半個字。"
)

# 背景圖的固定畫風；AI 只決定主體。FLUX 沒有 negative prompt，畫到螢幕、文件、機器人或人物時常出現亂碼文字，
# 所以主體只用不帶文字的實體物件
IMAGE_STYLE = (
    "{subject}. Isometric 3D render of a single centered subject floating in empty space, dark navy background, "
    "glowing neon green and cyan rim light, cinematic lighting, soft depth of field, minimalist. "
    "Pure illustration: no text, no letters, no numbers, no words, no logos, no signs, no screens, no user interface."
)

# 說明圖每個欄位在版面上放得下的寬度（全形字數，英數算半個）。提示詞要求得更短，留點餘裕
# 這些東西會讓 FLUX 畫出亂碼文字，背景主體裡出現就請 AI 重寫，最後仍有就改用分類的預設主體
TEXTY_SUBJECT = re.compile(
    r"\b(text|texts|typograph\w*|letter\w*|words?|font\w*|paper\w*|documents?|pages?|books?|notebooks?|screens?|"
    r"monitors?|displays?|laptops?|phones?|signs?|signage|labels?|posters?|cards?|charts?|graphs?|dashboards?|"
    r"interfaces?|ui|websites?|web ?pages?|code|logos?|newspapers?|menus?|calligraph\w*|writing|alphabet|"
    # 機器人身上常被畫上標籤，人物常拿著平板或手機
    r"robots?|robotic|androids?|humanoids?|cyborgs?|mascots?|tablets?|devices?|computers?|keyboards?|"
    r"people|persons?|humans?|man|men|woman|women|child|children|kids?|students?|teachers?|characters?)\b", re.I)
SAFE_SUBJECTS = {
    "AI Agent": "a swarm of small glowing orbs assembling a crystal structure",
    "大型語言模型 / LLM": "a glowing crystal brain made of thin light filaments",
    "機器學習 / 深度學習": "a cluster of glowing spheres linked by beams of light",
    "開發者工具": "a floating set of sleek chrome tools orbiting a glowing core",
    "DevOps / 雲端": "a floating island of stacked glowing cubes above soft clouds",
    "資訊安全": "a glowing crystal shield with a keyhole of light",
    "多媒體": "a glowing prism splitting light into colorful waves",
}
DEFAULT_SUBJECT = "a glowing geometric crystal with floating fragments"

# FLUX 還是會偶爾畫出字，生成後再請模型看一次，有字就重畫
BACKGROUND_ATTEMPTS = 3
TEXT_CHECK_PROMPT = (
    "You check AI-generated illustrations for unwanted text. Look carefully at the whole image, including small "
    "labels on objects. Answer YES if you see any letters, words, numbers or text-like glyphs, even blurry or "
    "nonsense ones. Otherwise answer NO. Answer with one word."
)

# 這些標籤只用在 IG（IG 一篇最多 5 個）；Threads 一篇只算一個主題標籤，由發文按鈕選的頻道決定，貼文裡不放
TAG_COUNT = 5
TAGS_PROMPT = (
    "你是 Threads 小編，要替一篇介紹開源專案的貼文想主題標籤。"
    f"給 {TAG_COUNT} 個跟這個專案直接相關的標籤：它的用途、解決的問題、用到的技術或工具、適合的族群。"
    "不要 #開源、#GitHub、#程式設計 這種太籠統的。用台灣繁體中文，專案與技術名稱保留英文，"
    "每個標籤不含空白與標點，10 字以內。只輸出 JSON，格式為 {\"tags\": [\"#標籤\", ...]}，不要輸出其他文字。"
)

CARD_LIMITS = {"hook": 20, "tagline": 56, "title": 14, "text": 27, "audience": 26}
CARD_ATTEMPTS = 3

DEFAULT_ICONS = ("✨", "⚡", "🧩")


def _clip(text: str, limit: int) -> str:
    text = re.sub(r"\s+", " ", text or "").strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip("，,、。.；; ") + "…"


def _width(text: str) -> float:
    return sum(0.55 if ord(c) < 128 else 1 for c in text)


def _fit(text: str, limit: float) -> str:
    """放不下時優先在逗號、頓號等斷句處截斷，不留半句；找不到合適的斷點才加「…」。"""
    text = re.sub(r"\s+", " ", text or "").strip()
    if _width(text) <= limit:
        return text
    width, cut, best = 0.0, 0, ""
    for i, c in enumerate(text):
        width += _width(c)
        if width > limit - 1:
            break
        cut = i + 1
        if c in "，,、；;。：:！!？?" and _width(text[:i]) >= limit / 2:
            best = text[:i]
    return best.rstrip() or text[:cut].rstrip("，,、。.；; ") + "…"


def _parse_json(text: str | None) -> dict | None:
    if not text:
        return None
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        data = json.loads(text[start : end + 1])
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


# ---------- 挑選 ----------

def recent_picks(day: date) -> dict[str, str]:
    """day 之前 PICK_DEDUPE_DAYS 天內選過的 repo → 日期。"""
    since = (day - timedelta(days=config.PICK_DEDUPE_DAYS)).isoformat()
    picks = {}
    for path in daily_files():
        if since <= path.stem < day.isoformat():
            picks[json.loads(path.read_text())["full_name"]] = path.stem
    return picks


def big_org(repo: dict) -> str:
    """大公司或知名團隊的名字，不是的話回傳空字串。"""
    owner = repo["full_name"].split("/")[0].lower()
    if owner in BIG_ORGS:
        return BIG_ORGS[owner]
    prefix = next((p for p in BIG_ORG_PREFIXES if owner.startswith(p)), None)
    return BIG_ORGS.get(prefix.rstrip("-"), repo["full_name"].split("/")[0]) if prefix else ""


def score(repo: dict, day: date) -> float:
    """規則分數：熱度為主，AI、大公司、星數暴增與新奇度加分，清單類與老牌大專案扣分。"""
    s = math.log1p(repo.get("stars_period") or 0) * 10
    if big_org(repo):
        s += 15
    if (repo.get("stars_period") or 0) >= SURGE_STARS:
        s += 10
    if AI_CATEGORIES & set(repo.get("categories", [])):
        s += 15
    if repo.get("first_time"):
        s += 12
    if repo.get("is_new_repo"):
        s += 12
    if repo.get("features"):
        s += 4
    if repo.get("image") and not repo.get("image_is_og"):
        s += 2
    if repo.get("kind") in LOW_NOVELTY_KINDS or "學習資源 / 清單" in repo.get("categories", []):
        s -= 25
    created = (repo.get("created_at") or "")[:10]
    old = bool(created) and (day - date.fromisoformat(created)).days > 3 * 365
    if (repo.get("stars") or 0) >= WELL_KNOWN_STARS and (old or not big_org(repo)):
        s -= 12
    if (repo.get("streak") or 0) > 3:  # 已經紅了好幾天，新鮮感較低
        s -= 4
    return s


def _candidate_line(n: int, r: dict) -> str:
    desc = r.get("description_zh") or r.get("description") or ""
    intro = r.get("intro_zh") or r.get("intro") or ""
    tags = [f"今日 +{r.get('stars_period') or 0} 星", f"總星數 {r.get('stars', 0)}"]
    if big_org(r):
        tags.append(f"{big_org(r)} 出品")
    if (r.get("stars_period") or 0) >= SURGE_STARS:
        tags.append("星數暴增")
    if (r.get("stars") or 0) >= WELL_KNOWN_STARS and not big_org(r):
        tags.append("很多人看過")
    if r.get("first_time"):
        tags.append("首次上榜")
    if r.get("is_new_repo"):
        tags.append("30 天內建立的新專案")
    cats = "、".join(r.get("categories", [])) or "未分類"
    return f"[{n}] {r['full_name']}｜{'，'.join(tags)}｜分類：{cats}｜{_clip(desc, 120)}｜{_clip(intro, 200)}"


def choose(report: dict, exclude: dict[str, str]) -> tuple[dict, str]:
    """回傳 (repo, 推薦理由)。先用規則分數取前幾名，再讓 AI 從中挑一個。"""
    day = date.fromisoformat(report["date"])
    pool = [r for r in report["repos"] if r["full_name"] not in exclude] or report["repos"]
    shortlist = sorted(pool, key=lambda r: score(r, day), reverse=True)[:SHORTLIST]
    if translate.enabled():
        lines = "\n".join(_candidate_line(n, r) for n, r in enumerate(shortlist, start=1))
        data = _parse_json(translate.chat(CHOOSE_PROMPT, lines, temperature=0.3, max_tokens=300))
        try:
            n = int((data or {}).get("pick"))
        except (TypeError, ValueError):
            n = 0
        if 1 <= n <= len(shortlist):
            return shortlist[n - 1], _clip(str(data.get("reason") or ""), 40)
        log.warning("AI pick not usable (%r), falling back to the top score", data)
    return shortlist[0], ""


# ---------- 文案、貼文、背景圖 ----------

def _repo_brief(r: dict, reason: str) -> str:
    features = r.get("features_zh") or r.get("features") or []
    lines = [
        f"專案：{r['full_name']}",
        f"描述：{r.get('description_zh') or r.get('description') or ''}",
        f"介紹：{_clip(r.get('intro_zh') or r.get('intro') or '', 600)}",
        f"功能：{'；'.join(_clip(f, 120) for f in features[:8])}",
        f"分類：{'、'.join(r.get('categories', []))}　語言：{r.get('language') or '未知'}",
        f"星數：{r.get('stars', 0)}，今天新增 {r.get('stars_period') or 0}",
    ]
    if big_org(r):
        lines.append(f"出品：{big_org(r)}（大公司或知名團隊，開頭可以點出來）")
    if (r.get("stars_period") or 0) >= SURGE_STARS:
        lines.append(f"今天一天暴增 {r['stars_period']} 顆星，開頭可以點出來")
    if r.get("first_time"):
        lines.append("今天第一次上 GitHub Trending")
    if r.get("is_new_repo"):
        lines.append("建立不到 30 天的新專案")
    if reason:
        lines.append(f"推薦理由：{reason}")
    return "\n".join(lines)


def _fallback_card(r: dict) -> dict:
    features = r.get("features_zh") or r.get("features") or []
    points = []
    for icon, f in zip(DEFAULT_ICONS, features[:3]):
        m = re.match(r"\s*(.+?)[。.:：—]\s*(.*)", f)
        title, text = (m.group(1), m.group(2)) if m else (f, "")
        points.append({"icon": icon, "title": _fit(title, CARD_LIMITS["title"]), "text": _fit(text, CARD_LIMITS["text"])})
    return {
        "hook": "",
        "tagline": _fit(re.sub(r"https?://\S+", "", r.get("description_zh") or r.get("description") or "").strip(" ."),
                        CARD_LIMITS["tagline"]),
        "points": points,
        "audience": "",
        "image_prompt": "",
    }


def _normalize_card(data: dict) -> dict | None:
    points = [p for p in data.get("points") or [] if isinstance(p, dict) and p.get("title")][:3]
    if not (data.get("tagline") and points):
        return None
    text = lambda v: re.sub(r"\s+", " ", str(v or "")).strip()
    return {
        "hook": text(data.get("hook")),
        "tagline": text(data.get("tagline")),
        "points": [{"icon": _clip(text(p.get("icon")) or DEFAULT_ICONS[i], 4), "title": text(p["title"]),
                    "text": text(p.get("text"))} for i, p in enumerate(points)],
        "audience": text(data.get("audience")),
        "image_subject": _clip(text(data.get("image_subject")), 300),
    }


def _card_issues(card: dict) -> list[str]:
    """列出要重寫的欄位，例如「tagline（61 字，最多 56 字）」，以及背景主體裡會畫出文字的東西。"""
    fields = [(k, card[k], CARD_LIMITS[k]) for k in ("hook", "tagline", "audience")]
    for i, p in enumerate(card["points"], start=1):
        fields += [(f"points 第 {i} 個的 title", p["title"], CARD_LIMITS["title"]),
                   (f"points 第 {i} 個的 text", p["text"], CARD_LIMITS["text"])]
    issues = [f"{name}（{math.ceil(_width(v))} 字，最多 {limit} 字）" for name, v, limit in fields if _width(v) > limit]
    texty = sorted({m.lower() for m in TEXTY_SUBJECT.findall(card["image_subject"])})
    if texty:
        issues.append(f"image_subject 不能包含 {', '.join(texty)}，請換成不含文字的實體物件")
    return issues


def card_content(r: dict, reason: str, brief: str | None = None) -> dict:
    """請 AI 寫說明圖文案；有欄位太長就附上哪裡太長請它重寫，最後仍太長的在斷句處截短。
    brief 是給 AI 的介紹，預設用 repo 的資料（AI 模型那種貼文另外寫）。"""
    best, best_issues = None, None
    if translate.enabled():
        brief = brief or _repo_brief(r, reason)
        user = brief
        for _ in range(CARD_ATTEMPTS):
            data = _parse_json(translate.chat(CARD_PROMPT, user, temperature=0.5, max_tokens=800))
            card = _normalize_card(data) if data else None
            if not card:
                log.warning("card content not usable: %r", data)
                continue
            issues = _card_issues(card)
            if best is None or len(issues) < len(best_issues):
                best, best_issues = card, issues
            if not issues:
                break
            log.info("card content needs a rewrite: %s", "、".join(issues))
            user = (f"{brief}\n\n上一版文案：{json.dumps(card, ensure_ascii=False)}\n"
                    f"這些地方要修改：{'、'.join(issues)}。太長的請改寫得更精簡，不要只是截斷；"
                    "其他欄位維持原樣，重新輸出完整 JSON。")
    if not best:
        return _fallback_card(r)
    best["hook"] = _fit(best["hook"], CARD_LIMITS["hook"])
    best["tagline"] = _fit(best["tagline"], CARD_LIMITS["tagline"])
    best["audience"] = _fit(best["audience"], CARD_LIMITS["audience"])
    for p in best["points"]:
        p["title"], p["text"] = _fit(p["title"], CARD_LIMITS["title"]), _fit(p["text"], CARD_LIMITS["text"])
    subject = best.pop("image_subject").rstrip(".")
    if not subject or TEXTY_SUBJECT.search(subject):
        subject = next((SAFE_SUBJECTS[c] for c in r.get("categories", []) if c in SAFE_SUBJECTS), DEFAULT_SUBJECT)
    best["image_prompt"] = IMAGE_STYLE.format(subject=subject)
    return best


_PAUSE = "，；：。！"


def casual(text: str) -> str:
    """口語的標點，讀起來比較不像 AI 寫的：句尾的句號、驚嘆號拿掉，句中的逗號、分號、冒號、句號換成空白，
    破折號也換成空白。問號、頓號、括號、引號照留，半形標點（網址、數字）不動。要跟 worker/src/index.js 的 casual 一致。"""
    lines = []
    for line in text.splitlines():
        line = re.sub(f"[{_PAUSE}]+(?=\\s*$)", "", line)
        line = re.sub(f"\\s*(?:[{_PAUSE}]+|——|—)\\s*", " ", line)
        lines.append(re.sub(r"[ \t]{2,}", " ", line).strip())
    return "\n".join(lines).strip()


def voice_prompt() -> str:
    if config.VOICE_PROMPT:
        return config.VOICE_PROMPT
    path = config.VOICE_LOCAL_FILE if config.VOICE_LOCAL_FILE.exists() else config.TEMPLATES_DIR / "voice.md"
    return path.read_text()


# 接在口吻說明後面，不管用哪一份口吻都適用。要跟 worker/src/index.js 的 FACT_RULES 一致
FACT_RULES = """事實（比口吻說明優先）
- 功能、數字、支援的平台、價格、授權、比較結果，只能寫素材裡有的；素材沒寫的不要補，也不要猜
- 你沒有實際用過這個專案，不要寫「我試了」「我用了」「實測」「裝起來」這類經驗；可以說「想試」「看起來」和你的看法
- 素材很少就寫短一點，不要為了湊字數加內容"""

# 依實際成效訂的：第一行有大公司名或具體數字的觀看數明顯較高，用痛點開頭的較低。要跟 worker/src/index.js 的 HOOK_RULES 一致
HOOK_RULES = """開頭（第一行，比口吻說明優先）
- 素材有寫是大公司或知名團隊出品的，第一行就寫出公司名和它出了什麼
- 不是大公司的，用素材裡最具體的一件事開頭：它做得到什麼，或今天多了幾顆星加上它是什麼
- 不要用痛點或抱怨開頭，例如「如果你…」「寫…最怕…」「每次…都…」「…很累」
- 只看第一行就要知道這是什麼東西，不要只寫感想或只寫星數"""


def write_post(r: dict, reason: str, card: dict, brief: str | None = None) -> str:
    if not translate.enabled():
        return ""
    brief = brief or _repo_brief(r, reason)
    if card.get("points"):
        brief += "\n說明圖上的重點：" + "；".join(f"{p['title']} {p['text']}" for p in card["points"])
    post = translate.chat(f"{voice_prompt()}\n\n{HOOK_RULES}\n\n{FACT_RULES}", brief, temperature=0.8, max_tokens=900) or ""
    post = re.sub(r"https?://\S+", "", post)
    post = casual(re.sub(r"[ \t]{2,}", " ", post).strip().strip("「」\""))
    return post[:480]


def write_tags(r: dict, reason: str, post: str, brief: str | None = None) -> list[str]:
    """跟這個專案有關的標籤，同步發到 IG 時接在圖說最後。貼文裡已經有的不重複列。"""
    if not translate.enabled():
        return []
    data = _parse_json(translate.chat(TAGS_PROMPT, brief or _repo_brief(r, reason), temperature=0.5, max_tokens=300))
    used = set(re.findall(r"#\S+", post))
    tags = []
    for tag in (data or {}).get("tags") or []:
        tag = "#" + re.sub(r"[\s#，。、,.;；:：!！?？「」]+", "", str(tag))
        if len(tag) > 1 and tag not in used and tag not in tags:
            tags.append(tag)
    return tags[:TAG_COUNT]


def has_text(image: bytes) -> bool | None:
    """請看得懂圖的模型檢查背景有沒有畫出文字；沒辦法檢查時回傳 None。"""
    answer = translate.chat(TEXT_CHECK_PROMPT, "Does this image contain any text?", image=image,
                            temperature=0, max_tokens=5)
    return answer.strip().upper().startswith("Y") if answer else None


def generate_background(prompt: str) -> bytes | None:
    """產生背景圖；畫出文字就重畫，一直都有文字就不用 AI 背景，改用漸層。"""
    if not (translate.cloudflare_enabled() and prompt):  # 背景圖只能用 Workers AI 的 FLUX
        return None
    for attempt in range(1, BACKGROUND_ATTEMPTS + 1):
        result = translate.run_model(config.CLOUDFLARE_IMAGE_MODEL, {"prompt": prompt, "steps": 8})
        image = (result or {}).get("image")
        if not image:
            log.warning("background image not generated: %r", str(result)[:200])
            return None
        data = base64.b64decode(image)
        if has_text(data) is not True:
            return data
        log.info("background has text (attempt %d of %d), regenerating", attempt, BACKGROUND_ATTEMPTS)
    log.warning("background kept drawing text, using the gradient instead")
    return None


# ---------- 說明圖 ----------

def _data_uri(data: bytes, mime: str) -> str:
    return f"data:{mime};base64,{base64.b64encode(data).decode()}"


def _fetch_image(url: str, max_bytes: int = 5_000_000) -> str | None:
    try:
        resp = requests.get(url, timeout=20, headers={"User-Agent": config.USER_AGENT})
    except requests.RequestException:
        return None
    mime = resp.headers.get("content-type", "").split(";")[0]
    if not resp.ok or mime not in ("image/png", "image/jpeg", "image/webp", "image/gif") or len(resp.content) > max_bytes:
        return None
    return _data_uri(resp.content, mime)


def render_card(pick: dict, out_path, **extra) -> bool:
    """把精選資料排成 1080×1350 的說明圖。沒裝 Playwright 或找不到瀏覽器時回傳 False。
    extra 會傳給 card.html：label_icon、label（左上角）、brand（右上角）、stats（數據標籤）、footer、avatar_url。"""
    from .render import _env

    bg_path = PICKS_DOCS / f"{pick['date']}-bg.jpg"
    r = pick["repo"]
    avatar_url = extra.pop("avatar_url", None) or (r["owner_avatar"] + "&s=160" if r.get("owner_avatar") else None)
    html = _env().get_template("card.html").render(
        pick=pick, r=r, card=pick["card"], width=CARD_SIZE[0], height=CARD_SIZE[1],
        background=_data_uri(bg_path.read_bytes(), "image/jpeg") if bg_path.exists() else None,
        avatar=_fetch_image(avatar_url) if avatar_url else None, **extra,
    )
    return screenshot([html], [out_path])


def screenshot(pages: list[str], out_paths: list, height: int = CARD_SIZE[1]) -> bool:
    """把 1080 寬（預設 1350 高）的 HTML 截成 JPEG。沒裝 Playwright 或找不到瀏覽器時回傳 False。"""
    try:
        from playwright.sync_api import Error, sync_playwright
    except ImportError:
        log.warning("playwright not installed, skipping the card image")
        return False
    with sync_playwright() as p:
        browser = None
        for kwargs in ({"channel": "chrome"}, {}):  # 優先用系統的 Chrome，省得另外下載瀏覽器
            try:
                browser = p.chromium.launch(**kwargs)
                break
            except Error as e:
                log.info("cannot launch chromium %s: %s", kwargs, str(e).splitlines()[0])
        if not browser:
            log.warning("no browser available, skipping the card image")
            return False
        page = browser.new_page(viewport={"width": CARD_SIZE[0], "height": height})
        for html, out_path in zip(pages, out_paths):
            page.set_content(html, wait_until="load")
            page.evaluate("document.fonts.ready")
            out_path.parent.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(out_path), type="jpeg", quality=90)
        browser.close()
    return True


# ---------- 對外 ----------

def pick_file(day_id: str):
    return config.PICKS_DIR / f"{day_id}.json"


def post_file(day_id: str):
    return config.PICKS_DIR / f"{day_id}.post.txt"


def load_post(day_id: str) -> str:
    path = post_file(day_id)
    return path.read_text().strip() if path.exists() else ""


def strip_tags(post: str) -> str:
    """拿掉最後面只有標籤的那幾行。Threads 一篇只算一個主題標籤，由發文按鈕選的頻道決定，其他 # 只是佔版面的文字。"""
    lines = post.rstrip().splitlines()
    while lines and (not lines[-1].strip() or re.fullmatch(r"\s*(#\S+\s*)+", lines[-1])):
        lines.pop()
    return "\n".join(lines).rstrip()


def full_post(pick: dict) -> str:
    """要發到 Threads 的完整貼文，不含標籤。"""
    return strip_tags(load_post(pick["date"]))


DAILY_ID = re.compile(r"\d{4}-\d{2}-\d{2}")


def daily_files() -> list:
    """每日精選的資料檔。data/picks/ 裡也有其他貼文（每週 Top 5、AI 模型、里程碑，見 extras.py），檔名不是單純的日期。"""
    return sorted(f for f in config.PICKS_DIR.glob("*.json") if DAILY_ID.fullmatch(f.stem))


def latest_pick() -> dict | None:
    files = daily_files()
    return json.loads(files[-1].read_text()) if files else None


def list_picks() -> dict[str, dict]:
    return {f.stem: json.loads(f.read_text()) for f in daily_files()}


REPO_KEYS = ("full_name", "url", "description", "description_zh", "language", "stars", "stars_period", "forks",
             "license", "categories", "first_time", "is_new_repo", "owner_avatar", "homepage", "image", "rank")


def _save_post(pick: dict, repo: dict) -> None:
    post = write_post(repo, pick["reason"], pick["card"])
    post_file(pick["date"]).unlink(missing_ok=True)
    if post:
        post_file(pick["date"]).write_text(post + "\n")
    pick["tags"] = write_tags(repo, pick["reason"], post)
    # 在 Telegram 改稿時，Worker 用同一份素材重寫
    pick["brief"] = _repo_brief(repo, pick["reason"])


def build(*, redo: bool = False, render_only: bool = False, repost: bool = False) -> dict | None:
    """替最新一份日報產生每日精選。同一天已經選過就沿用，redo=True 重新挑選與產生，
    repost=True 沿用同一個 repo，重寫貼文與標籤並重畫說明圖（例如想重送到 Telegram 時；貼文不進 repo，Actions 上沒有舊的）。"""
    report = latest_report("daily")
    if not report:
        log.error("no daily report found")
        return None
    day = date.fromisoformat(report["date"])
    path = pick_file(report["id"])
    pick = json.loads(path.read_text()) if path.exists() and not redo else None

    if pick is None:
        if render_only:
            log.error("no pick for %s yet", report["id"])
            return None
        repo, reason = choose(report, recent_picks(day))
        log.info("picked %s (%s)", repo["full_name"], reason or "by score")
        card = card_content(repo, reason)
        pick = {
            "date": report["id"],
            "full_name": repo["full_name"],
            "reason": reason,
            "repo": {k: repo.get(k) for k in REPO_KEYS},
            "card": card,
        }
        _save_post(pick, repo)
        background = generate_background(card.get("image_prompt"))
        bg_path = PICKS_DOCS / f"{report['id']}-bg.jpg"
        if background:
            bg_path.parent.mkdir(parents=True, exist_ok=True)
            bg_path.write_bytes(background)
        elif bg_path.exists():
            bg_path.unlink()
        (PICKS_DOCS / f"{report['id']}.jpg").unlink(missing_ok=True)
        (PICKS_DOCS / f"{report['id']}.mp4").unlink(missing_ok=True)
    elif repost:
        repo = next((r for r in report["repos"] if r["full_name"] == pick["full_name"]), pick["repo"])
        _save_post(pick, repo)

    image_path = PICKS_DOCS / f"{report['id']}.jpg"
    pick["image"] = f"picks/{image_path.name}" if render_card(pick, image_path) or image_path.exists() else ""
    # 大公司的專案另外做一支 demo 影片；重畫或重寫文案時沿用已經有的
    if not (pick.get("video") and (config.DOCS_DIR / pick["video"]).exists()) and not render_only:
        from . import video
        video.attach(pick)
    save_json(path, pick)
    return pick
