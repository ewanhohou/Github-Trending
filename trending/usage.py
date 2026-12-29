"""AI 用量：記在 data/ai_usage.json，Worker 的 /stats 會讀，用來看免費額度還剩多少。只有次數和估算的 Neurons，沒有內容。

日期用 UTC，因為 Workers AI 的免費額度（每天 10,000 Neurons）在 UTC 0 點（台北 8 點）重置。
費率見 https://developers.cloudflare.com/workers-ai/platform/pricing/，換模型時要一起改。"""
from __future__ import annotations

import json
import logging
from datetime import datetime, timezone

from . import config

log = logging.getLogger(__name__)

FILE = config.DATA_DIR / "ai_usage.json"
KEEP_DAYS = 30

# Gemma 4 每個 token 的 Neurons
NEURONS_IN = 9091 / 1e6
NEURONS_OUT = 27273 / 1e6
# FLUX.1 schnell：每 512×512 一格 4.8、每步 9.6；產生的圖是 1024×1024（4 格）
IMAGE_TILES = 4
NEURONS_TILE = 4.8
NEURONS_STEP = 9.6

_run: dict = {}


def _provider(name: str) -> dict:
    return _run.setdefault(name, {"calls": 0, "failures": 0, "neurons": 0})


def workers(result, payload: dict) -> None:
    """Workers AI 成功一次。result 是模型的回應，畫圖的看 payload 的步數。"""
    p = _provider("workers")
    p["calls"] += 1
    if "steps" in payload:
        p["neurons"] += IMAGE_TILES * NEURONS_TILE + payload["steps"] * NEURONS_STEP
    elif isinstance(result, dict):
        tokens = result.get("usage") or {}
        p["neurons"] += (tokens.get("prompt_tokens") or 0) * NEURONS_IN + (tokens.get("completion_tokens") or 0) * NEURONS_OUT


def failed(name: str) -> None:
    _provider(name)["failures"] += 1


def gemini() -> None:
    _provider("gemini")["calls"] += 1


def exhausted() -> None:
    _run["exhausted"] = True


def today() -> float:
    """今天（UTC）到現在的 Workers AI Neurons，含這次執行還沒存的；額度用完了就回傳無限大。"""
    try:
        day = json.loads(FILE.read_text()).get(datetime.now(timezone.utc).date().isoformat(), {}) if FILE.exists() else {}
    except ValueError:
        day = {}
    if _run.get("exhausted") or day.get("exhausted"):
        return float("inf")
    return day.get("workers", {}).get("neurons", 0) + _run.get("workers", {}).get("neurons", 0)


def save() -> None:
    """把這次執行的用量加進檔案；沒用到 AI 就不寫。"""
    if not _run:
        return
    try:
        days = json.loads(FILE.read_text()) if FILE.exists() else {}
    except ValueError:
        log.warning("%s is not valid JSON, starting over", FILE)
        days = {}
    day = days.setdefault(datetime.now(timezone.utc).date().isoformat(), {})
    for name, value in _run.items():
        if isinstance(value, dict):
            old = day.get(name, {})
            day[name] = {k: round(old.get(k, 0) + v) for k, v in value.items()}
        else:
            day[name] = value
    _run.clear()
    days = {k: days[k] for k in sorted(days)[-KEEP_DAYS:]}
    FILE.write_text(json.dumps(days, ensure_ascii=False, indent=2) + "\n")
