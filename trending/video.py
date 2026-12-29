"""Demo 影片：把專案 README 裡的動畫、影片或截圖合成一支直式短片（docs/picks/<id>.mp4），發文時可以選擇跟說明圖一起發（影片在前）。

- 只做星數里程碑，以及大公司或知名團隊的每日精選；授權不是寬鬆的（MIT、Apache、BSD…）不做
- 只用專案自己公開的素材，不會執行專案的程式。影片最下面標明來源和授權，聲音一律拿掉（配樂可能有版權）
- README 常有 logo、橫幅、架構圖，每個素材抽幾格請看得懂圖的模型確認是操作畫面或成果才用，出現證件、卡片等敏感畫面的不用
- 做不出來就沒有影片，不影響原本的圖文
"""
from __future__ import annotations

import json
import logging
import re
import subprocess
import tempfile
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import quote, urljoin, urlparse

import requests
from bs4 import BeautifulSoup

from . import config, github, translate, usage
from .pick import CARD_SIZE, PICKS_DOCS, big_org, pick_file, screenshot
from .report import save_json

log = logging.getLogger(__name__)

LICENSES = {"MIT", "MIT-0", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD", "Unlicense", "CC0-1.0", "CC-BY-4.0", "Zlib"}
WIDTH = CARD_SIZE[0]
HEIGHT = CARD_SIZE[1]  # 跟說明圖同樣大小，放在同一篇輪播裡才不會被裁切
MEDIA_LEFT, MEDIA_WIDTH = 60, 960
MEDIA_TOP, FOOTER_HEIGHT, GAP = 330, 110, 24
MEDIA_MAX = HEIGHT - MEDIA_TOP - FOOTER_HEIGHT
POINTS_HEIGHT = 252  # 素材比較矮時，下面放說明圖上的 3 個重點
FPS = 30
MAX_CLIPS = 3
MAX_CANDIDATES = 5  # 最多下載幾個素材來看，每個最多問一次 AI
MAX_BYTES = 40_000_000
MIN_SOURCE_WIDTH = 320
# 短影音的長度比較有人看完：依段數決定每段最長幾秒，全長不超過 15 秒。原片比較長就加速（最多 MAX_SPEED 倍），再長就只取一段
CLIP_SECONDS = {1: 10, 2: 6, 3: 4.5}
STACKED_SECONDS = 8  # 兩段上下同時播
MIN_SHOWN = 3  # 一段至少出現幾秒，太短的動畫重複播
MAX_SPEED = 3
STILL_SECONDS = 3
MIN_MOTION_SECONDS = 1
# 不超出免費額度：今天的 Workers AI 用量過半就不為影片用 AI，留給貼文；影片太大或太舊的不留在網站上
AI_BUDGET = 5000
MAX_OUTPUT_BYTES = 6_000_000
KEEP_DAYS = 30

NOT_DEMO = re.compile(r"badge|shields\.io|star-history|contrib\.rocks|logo|icon|avatar|sponsor|banner|\.svg(?:$|\?)", re.I)
DEMO_PROMPT = (
    "You check material taken from the README of an open-source project before it is posted on social media. A video is "
    "shown as a grid of frames in order. First: if ANY frame shows an identity document (passport, ID card, driver's "
    "license), a bank card, medical records, nudity or gore, answer NO, even if it is sample data. "
    "Otherwise answer YES only if it shows the software "
    "in use or what it produces: a user interface, a terminal session, a generated result, a rendered 3D model, a before/after. "
    "Answer NO for logos, banners, title cards, mascots, avatars, badges, ads, architecture diagrams, tables, "
    "benchmark or star-history charts, and for blank or unreadable images. Answer with one word."
)


def wanted(post: dict, force: bool = False) -> bool:
    """force：你指定要做的，不限里程碑和大公司，但授權還是要符合。"""
    repo = post["repo"]
    return repo.get("license") in LICENSES and (force or post.get("kind") == "stars" or bool(big_org(repo)))


def _head(post: dict) -> tuple[str, str, list[dict]]:
    """影片上的 (小標, 一句說明, 3 個重點)。里程碑用介紹那天的說明，小標是星數的變化。"""
    card, label = post.get("card") or {}, f"{org} 開源" if (org := big_org(post["repo"])) else "GitHub Trending 熱門專案"
    if post.get("kind") == "stars":
        from .extras import _stars_label
        original = json.loads(pick_file(post["quote"]).read_text())
        card = original.get("card") or {}
        milestone = _stars_label(post["milestone"])
        label = (f"🎉 破 {milestone}{'' if milestone.endswith('萬') else ' '}星　⭐ {_stars_label(original['repo']['stars'])}"
                 f" → {_stars_label(post['repo']['stars'])}")
    return label, card.get("tagline") or post["repo"].get("description_zh") or "", card.get("points") or []


def attach(post: dict, force: bool = False) -> None:
    """替這篇做影片，成功就在 post["video"] 記下路徑。任何錯誤都不影響貼文。"""
    post.pop("video", None)
    out = PICKS_DOCS / f"{post['date']}.mp4"
    out.unlink(missing_ok=True)
    prune(post["date"])
    if not wanted(post, force):
        return
    try:
        if build(post, out) and out.stat().st_size > MAX_OUTPUT_BYTES:
            raise RuntimeError(f"too big ({out.stat().st_size / 1e6:.1f} MB)")
        if out.exists():
            post["video"] = f"picks/{out.name}"
            log.info("video %s (%.1f MB)", out.name, out.stat().st_size / 1e6)
    except Exception as e:  # noqa: BLE001 影片是附加的，做不出來就算了
        log.warning("no video for %s: %s", post["date"], e)
        out.unlink(missing_ok=True)


def prune(post_id: str) -> None:
    """刪掉 KEEP_DAYS 天以前的影片（發出去之後 Threads 和 IG 有自己的一份），貼文資料裡的路徑一起拿掉，才不會發到不存在的影片。"""
    since = (date.fromisoformat(post_id[:10]) - timedelta(days=KEEP_DAYS)).isoformat()
    for path in PICKS_DOCS.glob("????-??-??*.mp4"):
        if path.stem[:10] >= since:
            continue
        path.unlink()
        data = pick_file(path.stem)
        if data.exists():
            old = json.loads(data.read_text())
            if old.pop("video", None):
                save_json(data, old)


def find_media(full_name: str) -> list[str]:
    """README 裡的影片、動畫和圖片網址，會動的排前面，其餘照出現的順序。"""
    soup = BeautifulSoup(github.get_readme_html(full_name), "html.parser")
    base = f"https://raw.githubusercontent.com/{full_name}/HEAD/"
    motion, still = [], []
    for tag in soup.find_all(["video", "img"]):
        source = tag.find("source") if tag.name == "video" and not tag.get("src") else tag
        src = (source.get("src") if source else None) or ""
        original = tag.get("data-canonical-src") or src
        # 橫幅、logo 常寫在 alt；user-attachments 的網址看不出內容
        if not src or NOT_DEMO.search(original.split("?jwt=")[0]) or NOT_DEMO.search(tag.get("alt") or ""):
            continue
        url = urljoin(base, quote(src, safe=":/?&=%#+,;@~!$'()*"))
        host = urlparse(url).hostname or ""
        if urlparse(url).scheme != "https" or "." not in host or re.fullmatch(r"[\d.]+", host):
            continue
        moving = tag.name == "video" or re.search(r"\.(gif|mp4|mov|webm)$", original.split("?")[0], re.I)
        group = motion if moving else still
        if url not in group:
            group.append(url)
    return motion + still


def _demuxer(head: bytes) -> str | None:
    """看檔頭決定格式，不相信副檔名：交給 ffmpeg 的只有這幾種，不讓它自己猜（播放清單之類的格式會去讀別的檔案）。"""
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if head[4:8] == b"ftyp":
        return "mov"
    if head[:4] == b"\x1aE\xdf\xa3":
        return "matroska"
    if head[:8] == b"\x89PNG\r\n\x1a\n":
        return "png_pipe"
    if head[:3] == b"\xff\xd8\xff":
        return "jpeg_pipe"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp_pipe"
    return None


def _download(url: str, path: Path) -> str | None:
    try:
        with requests.get(url, timeout=30, stream=True, headers={"User-Agent": config.USER_AGENT}) as resp:
            if not resp.ok:
                return None
            size = 0
            with path.open("wb") as f:
                for chunk in resp.iter_content(1 << 16):
                    size += len(chunk)
                    if size > MAX_BYTES:
                        return None
                    f.write(chunk)
    except requests.RequestException:
        return None
    with path.open("rb") as f:
        return _demuxer(f.read(16))


def _ffmpeg(*args, check: bool = True) -> str:
    import imageio_ffmpeg
    # 素材是別人的檔案：不把環境變數（裡面有金鑰）交給 ffmpeg，也只准讀本機檔案
    proc = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-hide_banner", "-nostdin", "-y", *map(str, args)],
                          capture_output=True, text=True, errors="replace", timeout=180, env={})
    if check and proc.returncode:
        raise RuntimeError(f"ffmpeg: {proc.stderr.strip().splitlines()[-1] if proc.stderr.strip() else proc.returncode}")
    return proc.stderr


def _source(fmt: str, path: Path) -> list:
    return ["-protocol_whitelist", "file", "-f", fmt, "-i", path]


def _probe(fmt: str, path: Path) -> tuple[int, int, float] | None:
    """(寬, 高, 秒數)；圖片的秒數是 0。"""
    info = _ffmpeg(*_source(fmt, path), check=False)
    size = re.search(r"Video:.*?\b(\d{2,5})x(\d{2,5})\b", info)
    if not size:
        return None
    length = re.search(r"Duration: (\d+):(\d+):([\d.]+)", info)
    seconds = int(length[1]) * 3600 + int(length[2]) * 60 + float(length[3]) if length and not fmt.endswith("_pipe") else 0
    return int(size[1]), int(size[2]), seconds


def _fit_size(w: int, h: int) -> tuple[int, int]:
    scale = min(MEDIA_WIDTH / w, MEDIA_MAX / h)
    return int(w * scale) // 2 * 2, int(h * scale) // 2 * 2


def _is_demo(frame: Path, moving: bool, about: str) -> bool:
    if not frame.exists():
        return False
    answer = translate.chat(DEMO_PROMPT, f"The project: {about}\nDoes this show the software in use or its output?",
                            image=frame.read_bytes(), temperature=0, max_tokens=5) if translate.enabled() and usage.today() < AI_BUDGET else None
    # 模型沒辦法用或額度要省著用時：會動的多半是 demo，靜態圖多半是橫幅或架構圖
    return answer.strip().upper().startswith("Y") if answer else moving


def _sources(post: dict, tmp: Path) -> list[dict]:
    """下載素材，挑出是操作畫面或成果的，最多 MAX_CLIPS 個。"""
    sources = []
    repo = post["repo"]
    about = f"{repo['full_name']}: {repo.get('description') or ''}"
    for i, url in enumerate(find_media(repo["full_name"])[:MAX_CANDIDATES]):
        raw, frame = tmp / f"raw{i}", tmp / f"frame{i}.jpg"
        fmt = _download(url, raw)
        info = _probe(fmt, raw) if fmt else None
        if not info or info[0] < MIN_SOURCE_WIDTH:
            continue
        w, h, seconds = info
        moving = seconds >= MIN_MOTION_SECONDS
        # 已經有會動的，就不混靜態截圖
        if not moving and any(s["moving"] for s in sources):
            continue
        try:
            if moving:
                # 會用到的那段（見 _encode）平均抽 9 格拼成一張，一次問完
                longest = CLIP_SECONDS[1] * MAX_SPEED * 1.2
                start, span = (seconds * 0.15, longest) if seconds > longest else (0, seconds)
                _ffmpeg("-ss", f"{start:.2f}", *_source(fmt, raw), "-t", f"{span:.2f}", "-frames:v", "1",
                        "-vf", f"fps={9 / span:.4f},scale=400:-2,tile=3x3", frame)
            else:
                _ffmpeg(*_source(fmt, raw), "-frames:v", "1", "-vf", "scale='min(768,iw)':-2", frame)
        except (RuntimeError, subprocess.TimeoutExpired) as e:
            log.info("skipping %s: %s", url.split("?")[0], e)
            continue
        ok = _is_demo(frame, moving, about)
        log.info("%s %s (%dx%d, %.1fs)", "using" if ok else "not a demo:", url.split("?")[0], w, h, seconds)
        if ok:
            fw, fh = _fit_size(w, h)
            sources.append({"raw": raw, "fmt": fmt, "w": fw, "h": fh, "source_seconds": seconds, "moving": moving})
            if len(sources) == MAX_CLIPS:
                break
    return sources


def _encode(source: dict, limit: float, path: Path) -> dict:
    """轉成同樣的影格率、去掉聲音，最長 limit 秒。"""
    seconds, fmt = source["source_seconds"], source["fmt"]
    video = f"fps={FPS},scale={source['w']}:{source['h']}:flags=lanczos:out_range=tv,setsar=1,format=yuv420p"
    encode = ["-an", "-sn", "-dn", "-map_metadata", "-1", "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", path]
    if source["moving"]:
        speed = min(MAX_SPEED, max(1, seconds / limit))
        length = min(seconds / speed, limit)
        # 長片的開頭常是片頭字卡，從 15% 的地方開始
        start = seconds * 0.15 if seconds > limit * MAX_SPEED * 1.2 else 0
        _ffmpeg("-ss", f"{start:.2f}", *_source(fmt, source["raw"]), "-vf", f"setpts=PTS/{speed:.3f},{video}",
                "-t", f"{length:.2f}", *encode)
    else:
        length = STILL_SECONDS
        _ffmpeg("-loop", "1", *_source(fmt, source["raw"]), "-vf", video, "-t", length, *encode)
    return {"path": path, "w": source["w"], "h": source["h"], "seconds": length}


def _layout(sources: list[dict], tmp: Path) -> tuple[list[dict], int, float]:
    """決定每段的位置和出現時間，回傳 (段落, 素材區高度, 總秒數)。前兩段都是寬的就上下放、同時播，其他的輪流播。"""
    if len(sources) >= 2 and all(s["moving"] for s in sources[:2]) and sources[0]["h"] + GAP + sources[1]["h"] <= MEDIA_MAX:
        a, b = (_encode(s, STACKED_SECONDS, tmp / f"clip{i}.mp4") for i, s in enumerate(sources[:2]))
        seconds = max(a["seconds"], b["seconds"])
        return [{**a, "y": 0, "start": 0, "end": seconds}, {**b, "y": a["h"] + GAP, "start": 0, "end": seconds}], a["h"] + GAP + b["h"], seconds
    clips = [_encode(s, CLIP_SECONDS[len(sources)], tmp / f"clip{i}.mp4") for i, s in enumerate(sources)]
    height = max(c["h"] for c in clips)
    placed, t = [], 0.0
    for c in clips:
        shown = max(c["seconds"], MIN_SHOWN)
        placed.append({**c, "y": (height - c["h"]) // 2, "start": t, "end": t + shown})
        t += shown
    return placed, height, t


def build(post: dict, out: Path) -> bool:
    from .render import _env

    with tempfile.TemporaryDirectory() as d:
        tmp = Path(d)
        sources = _sources(post, tmp)
        if not sources:
            log.info("no demo material in the README of %s", post["repo"]["full_name"])
            return False
        placed, media_height, seconds = _layout(sources, tmp)
        label, tagline, points = _head(post)
        spare = MEDIA_MAX - media_height
        if points and spare >= POINTS_HEIGHT:
            spare -= POINTS_HEIGHT
            top = MEDIA_TOP + spare // 3
        else:
            points, top = [], MEDIA_TOP + spare // 2
        html = _env().get_template("video.html").render(
            r=post["repo"], label=label, tagline=tagline,
            points=points, points_top=HEIGHT - FOOTER_HEIGHT - POINTS_HEIGHT, width=WIDTH, height=HEIGHT)
        frame = tmp / "background.jpg"
        if not screenshot([html], [frame]):
            return False
        # 太短的重複播，至少 6 秒；同時播的兩段長度不同時，短的也重複
        loops = max(1, round(6 / seconds)) if seconds < 6 else 1
        total = seconds * loops
        inputs = ["-loop", "1", "-framerate", FPS, "-i", frame]
        steps, last = ["[0:v]scale=out_range=tv,format=yuv420p[v0]"], "v0"
        for i, c in enumerate(placed, start=1):
            inputs += ["-stream_loop", "-1", "-i", c["path"]]
            x = MEDIA_LEFT + (MEDIA_WIDTH - c["w"]) // 2
            when = f"between(mod(t,{seconds:.3f}),{c['start']:.3f},{c['end'] - 0.001:.3f})"
            steps.append(f"[{i}:v]setpts=PTS-STARTPTS+{c['start']:.3f}/TB[c{i}];"
                         f"[{last}][c{i}]overlay={x}:{top + c['y']}:enable='{when}'[v{i}]")
            last = f"v{i}"
        _ffmpeg(*inputs, "-filter_complex", ";".join(steps), "-map", f"[{last}]", "-t", f"{total:.2f}", "-r", FPS, "-an",
                "-c:v", "libx264", "-preset", "slow", "-crf", "24", "-maxrate", "2500k", "-bufsize", "5000k",
                "-pix_fmt", "yuv420p", "-movflags", "+faststart", out)
    return True
