"""用 Cloudflare Workers AI 把摘要翻成繁體中文（台灣用語），貼文、說明圖文案也從這裡呼叫文字模型。
Workers AI 的免費額度（每天 10,000 Neurons）用完時，有設定 GEMINI_API_KEY 的話文字改用 Gemini 的免費額度。
兩個都沒設定時略過，頁面會顯示英文原文。"""
from __future__ import annotations

import base64
import json
import logging
import re
import time

import requests

from . import config, usage
from .zh import to_traditional

log = logging.getLogger(__name__)

RULES = (
    "你是專業的軟體技術翻譯，把內容翻譯成台灣慣用的繁體中文；簡體中文請轉成繁體並改用台灣用語。"
    "保留產品名稱、專有名詞、程式碼、指令、repo 名稱與網址的原文。忠實翻譯，不要加入解釋，也不要增減內容。"
)
BATCH_PROMPT = RULES + (
    "使用者會給你多段以 [編號] 開頭的文字。請逐段翻譯，每段輸出一行，保留原本的 [編號] 開頭，"
    "例如「[1] 翻譯後的文字」。不要輸出其他任何文字。"
)
SINGLE_PROMPT = RULES + "只輸出翻譯結果，不要輸出其他任何文字。"

# 翻譯方式改了就調高版本號，舊的翻譯會在下次執行時重翻
VERSION = 2

# 連續幾個 repo 翻譯失敗就停止本次執行的翻譯，避免空轉浪費額度
MAX_CONSECUTIVE_FAILURES = 3

GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"

_session = requests.Session()
_failures = 0
# Workers AI 當天的免費額度用完了，這次執行剩下的文字都直接改用 Gemini
_cloudflare_out = False
# 這個 Gemini 模型不接受 reasoning_effort，之後就不送
_gemini_reasoning = True


def cloudflare_enabled() -> bool:
    return bool(config.CLOUDFLARE_ACCOUNT_ID and config.CLOUDFLARE_API_TOKEN) and not _cloudflare_out


def enabled() -> bool:
    """有可以用的文字模型。產生背景圖只能用 Workers AI，另外看 cloudflare_enabled()。"""
    return (cloudflare_enabled() or bool(config.GEMINI_API_KEY)) and _failures < MAX_CONSECUTIVE_FAILURES


def needs_translation(summary: dict, description: str) -> bool:
    return (not summary.get("translated") or summary.get("translation_version") != VERSION
            or summary.get("description_src") != description)


def _content(result) -> str:
    """Workers AI 不同模型的回應格式不同，統一取出文字內容。"""
    if isinstance(result, dict):
        if result.get("response") is not None:
            resp = result["response"]
            return resp if isinstance(resp, str) else json.dumps(resp, ensure_ascii=False)
        choices = result.get("choices") or []
        if choices:
            return (choices[0].get("message") or {}).get("content") or ""
    return ""


def _parse_batch(text: str, expected: int) -> list[str] | None:
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.S)
    found = {}
    for m in re.finditer(r"^\s*\[(\d+)\]\s*(.+?)\s*$", text, flags=re.M):
        found.setdefault(int(m.group(1)), m.group(2))
    if all(i in found for i in range(1, expected + 1)):
        return [found[i] for i in range(1, expected + 1)]
    # 模型偶爾仍會回 JSON 陣列
    start, end = text.find("["), text.rfind("]")
    if start != -1 and end > start:
        try:
            items = json.loads(text[start : end + 1])
        except ValueError:
            return None
        if isinstance(items, list) and len(items) == expected and all(isinstance(i, str) for i in items):
            return [i.strip() for i in items]
    return None


def run_model(model: str, payload: dict) -> dict | None:
    """呼叫一次 Workers AI 模型，回傳 result；設定錯誤、額度用完或連線失敗時回傳 None。"""
    global _cloudflare_out
    if not cloudflare_enabled():
        return None
    url = f"https://api.cloudflare.com/client/v4/accounts/{config.CLOUDFLARE_ACCOUNT_ID}/ai/run/{model}"
    for attempt in range(2):
        try:
            resp = _session.post(url, json=payload, timeout=90,
                                 headers={"Authorization": f"Bearer {config.CLOUDFLARE_API_TOKEN}"})
        except requests.RequestException as e:
            log.warning("workers ai request failed: %s", e)
        else:
            if resp.ok:
                result = resp.json().get("result")
                usage.workers(result, payload)
                return result
            usage.failed("workers")
            log.warning("workers ai HTTP %s: %s", resp.status_code, resp.text[:200])
            if resp.status_code == 429 and "daily free allocation" in resp.text:
                _cloudflare_out = True
                usage.exhausted()
                log.warning("workers ai daily allocation used up%s",
                            ", using gemini for text" if config.GEMINI_API_KEY else "")
                return None
            if resp.status_code in (400, 401, 403):  # 重試也沒用
                return None
        time.sleep(3 * (attempt + 1))
    return None


def chat(system: str, user: str, *, temperature: float = 0.2, max_tokens: int = 2048,
         image: bytes | None = None) -> str | None:
    """用文字模型回答一次，回傳文字內容；失敗時回傳 None。image 是一張 JPEG，模型會一起看。"""
    content = user
    if image:
        content = [{"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(image).decode()}},
                   {"type": "text", "text": user}]
    payload = {
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": content}],
        "max_tokens": max_tokens,
        "temperature": temperature,
        # 關閉思考模式：開著時思考會吃掉 max_tokens，導致回應空白或被截斷，而且很慢
        "chat_template_kwargs": {"enable_thinking": False},
    }
    result = run_model(config.CLOUDFLARE_AI_MODEL, payload)
    text = _content(result) if result is not None else gemini(payload["messages"], temperature, max_tokens)
    if text is None:
        return None
    # 模型偶爾會混進簡體字，所有輸出統一轉成繁體
    return to_traditional(re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip())


def gemini(messages: list[dict], temperature: float, max_tokens: int) -> str | None:
    """Gemini 的 OpenAI 相容 API（免費額度）。沒設定 GEMINI_API_KEY 或失敗時回傳 None。
    新的 Gemini 模型不能完全關掉思考，設成最少，並多留一點 max_tokens 給思考用。"""
    global _gemini_reasoning
    if not config.GEMINI_API_KEY:
        return None
    payload = {"model": config.GEMINI_MODEL, "messages": messages, "temperature": temperature,
               "max_tokens": max_tokens + 2048}
    if _gemini_reasoning:
        payload["reasoning_effort"] = "minimal"
    for attempt in range(3):
        try:
            resp = _session.post(GEMINI_URL, json=payload, timeout=90,
                                 headers={"Authorization": f"Bearer {config.GEMINI_API_KEY}"})
        except requests.RequestException as e:
            log.warning("gemini request failed: %s", e)
        else:
            if resp.ok:
                usage.gemini()
                choices = resp.json().get("choices") or [{}]
                return (choices[0].get("message") or {}).get("content") or ""
            log.warning("gemini HTTP %s: %s", resp.status_code, resp.text[:200])
            # 這個模型不支援 reasoning_effort 的這個值，拿掉再試
            if resp.status_code == 400 and "reasoning" in resp.text.lower() and "reasoning_effort" in payload:
                payload.pop("reasoning_effort")
                _gemini_reasoning = False
                continue
            if resp.status_code in (400, 401, 403, 404):
                return None
        time.sleep(5 * (attempt + 1))  # 429 多半是每分鐘的次數限制，等一下再試
    return None


def translate_many(texts: list[str]) -> list[str] | None:
    """翻譯多段文字，空字串原樣保留。先整批翻，格式對不上再逐段翻；仍失敗回傳 None。"""
    texts = [re.sub(r"\s+", " ", t).strip() for t in texts]
    pending = [i for i, t in enumerate(texts) if t]
    out = list(texts)
    if not pending:
        return out

    numbered = "\n".join(f"[{n}] {texts[i]}" for n, i in enumerate(pending, start=1))
    raw = chat(BATCH_PROMPT, numbered)
    result = _parse_batch(raw, len(pending)) if raw is not None else None
    if result is None:
        if raw is not None:
            log.warning("batch output not parseable, translating one by one: %r", raw[:300])
        result = []
        for i in pending:
            single = chat(SINGLE_PROMPT, texts[i])
            single = (single or "").strip()
            if not single:
                return None
            result.append(single)

    for i, translated in zip(pending, result):
        out[i] = translated
    return out


def translate_summary(summary: dict, description: str) -> None:
    """就地把 description / intro / features 的繁中版本寫進 summary。"""
    global _failures
    if not enabled():
        return
    features = summary.get("features", [])
    result = translate_many([description, summary.get("intro", ""), *features])
    if result is None:
        summary["translated"] = False
        _failures += 1
        if _failures >= MAX_CONSECUTIVE_FAILURES:
            log.error("translation failed %d times in a row, skipping the rest of this run", _failures)
        return
    _failures = 0
    summary["description_zh"] = result[0]
    summary["intro_zh"] = result[1]
    summary["features_zh"] = result[2:]
    summary["translated"] = True
    summary["translation_version"] = VERSION
    summary["description_src"] = description
