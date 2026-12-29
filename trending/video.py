"""Demo 影片：把專案 README 裡的動畫、影片或截圖合成一支直式短片（docs/picks/<id>.mp4），發文時可以選擇用影片代替說明圖。

- 只做星數里程碑，以及大公司或知名團隊的每日精選；授權不是寬鬆的（MIT、Apache、BSD…）不做
- 只用專案自己公開的素材，不會執行專案的程式。影片最下面標明來源和授權，聲音一律拿掉（配樂可能有版權）
- README 常有 logo、橫幅、架構圖，每個素材抽一格請看得懂圖的模型確認是操作畫面或成果才用
- 做不出來就沒有影片，不影響原本的圖文
"""
from __future__ import annotations

import json
import logging
import re
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import quote, urljoin, urlparse

import requests
from bs4 import BeautifulSoup

from . import config, github, translate
from .pick import CARD_SIZE, PICKS_DOCS, big_org, pick_file, screenshot

log = logging.getLogger(__name__)

LICENSES = {"MIT", "MIT-0", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD", "Unlicense", "CC0-1.0", "CC-BY-4.0", "Zlib"}
WIDTH = CARD_SIZE[0]
MIN_HEIGHT, MAX_HEIGHT = 1080, CARD_SIZE[1]
MEDIA_LEFT, MEDIA_WIDTH = 60, 960
MEDIA_TOP, FOOTER_HEIGHT, GAP = 330, 110, 24
MEDIA_MAX = MAX_HEIGHT - MEDIA_TOP - FOOTER_HEIGHT
FPS = 30
MAX_CLIPS = 3
MAX_CANDIDATES = 8  # 最多下載幾個素材來看
MAX_BYTES = 40_000_000
MIN_SOURCE_WIDTH = 320
CLIP_SECONDS = 10  # 一段最長幾秒；原片比較長就加速（最多 MAX_SPEED 倍），再長就只取一段
MAX_SPEED = 3
STILL_SECONDS = 3.5
MIN_MOTION_SECONDS = 1

NOT_DEMO = re.compile(r"badge|shields\.io|star-history|contrib\.rocks|logo|icon|avatar|sponsor|banner|\.svg(?:$|\?)", re.I)
DEMO_PROMPT = (
    "You check images taken from the README of an open-source project. Answer YES only if the image shows the software "
    "in use or what it produces: a user interface, a terminal session, a generated result, a rendered 3D model, a before/after. "
    "Answer NO for logos, banners, title cards, mascots, avatars, badges, ads, architecture diagrams, tables, "
    "benchmark or star-history charts, and for blank or unreadable images. Answer with one word."
)


def wanted(post: dict) -> bool:
    repo = post["repo"]
    return repo.get("license") in LICENSES and (post.get("kind") == "stars" or bool(big_org(repo)))


def _head(post: dict) -> tuple[str, str]:
    """影片上方的 (小標, 一句說明)。里程碑用介紹那天的說明，小標是星數的變化。"""
    card, label = post.get("card") or {}, f"{big_org(post['repo'])} 開源"
    if post.get("kind") == "stars":
        from .extras import _stars_label
        original = json.loads(pick_file(post["quote"]).read_text())
        card = original.get("card") or {}
        milestone = _stars_label(post["milestone"])
        label = (f"🎉 破 {milestone}{'' if milestone.endswith('萬') else ' '}星　⭐ {_stars_label(original['repo']['stars'])}"
                 f" → {_stars_label(post['repo']['stars'])}")
    return label, card.get("tagline") or post["repo"].get("description_zh") or ""


def attach(post: dict) -> None:
    """替這篇做影片，成功就在 post["video"] 記下路徑。任何錯誤都不影響貼文。"""
    post.pop("video", None)
    out = PICKS_DOCS / f"{post['date']}.mp4"
    out.unlink(missing_ok=True)
    if not wanted(post):
        return
    try:
        if build(post, out):
            post["video"] = f"picks/{out.name}"
            log.info("video %s (%.1f MB)", out.name, out.stat().st_size / 1e6)
    except Exception as e:  # noqa: BLE001 影片是附加的，做不出來就算了
        log.warning("no video for %s: %s", post["date"], e)
        out.unlink(missing_ok=True)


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
    answer = translate.chat(DEMO_PROMPT, f"The project: {about}\nDoes this image show the software in use or its output?",
                            image=frame.read_bytes(), temperature=0, max_tokens=5) if translate.enabled() else None
    # 模型沒辦法用時：會動的多半是 demo，靜態圖多半是橫幅或架構圖
    return answer.strip().upper().startswith("Y") if answer else moving


def _clips(post: dict, tmp: Path) -> list[dict]:
    """下載素材，挑出是操作畫面或成果的，轉成同樣的影格率、去掉聲音。"""
    clips = []
    repo = post["repo"]
    about = f"{repo['full_name']}: {repo.get('description') or ''}"
    for i, url in enumerate(find_media(repo["full_name"])[:MAX_CANDIDATES]):
        raw, clip, frame = tmp / f"raw{i}", tmp / f"clip{i}.mp4", tmp / f"frame{i}.jpg"
        fmt = _download(url, raw)
        info = _probe(fmt, raw) if fmt else None
        if not info or info[0] < MIN_SOURCE_WIDTH:
            continue
        w, h, seconds = info
        moving = seconds >= MIN_MOTION_SECONDS
        # 已經有會動的，就不混靜態截圖
        if not moving and any(c["moving"] for c in clips):
            continue
        fw, fh = _fit_size(w, h)
        video = f"fps={FPS},scale={fw}:{fh}:flags=lanczos:out_range=tv,setsar=1,format=yuv420p"
        encode = ["-an", "-sn", "-dn", "-map_metadata", "-1", "-c:v", "libx264", "-preset", "veryfast", "-crf", "16"]
        try:
            if moving:
                speed = min(MAX_SPEED, max(1, seconds / CLIP_SECONDS))
                length = min(seconds / speed, CLIP_SECONDS)
                # 長片的開頭常是片頭字卡，從 15% 的地方開始
                start = seconds * 0.15 if seconds > CLIP_SECONDS * MAX_SPEED else 0
                _ffmpeg("-ss", f"{start:.2f}", *_source(fmt, raw), "-vf", f"setpts=PTS/{speed:.3f},{video}",
                        "-t", f"{length:.2f}", *encode, clip)
            else:
                length = STILL_SECONDS
                _ffmpeg("-loop", "1", *_source(fmt, raw), "-vf", video, "-t", length, *encode, clip)
            _ffmpeg("-ss", f"{length / 2:.2f}", "-i", clip, "-frames:v", "1", "-vf", "scale='min(768,iw)':-2", frame)
        except (RuntimeError, subprocess.TimeoutExpired) as e:
            log.info("skipping %s: %s", url.split("?")[0], e)
            continue
        ok = _is_demo(frame, moving, about)
        log.info("%s %s (%dx%d, %.1fs)", "using" if ok else "not a demo:", url.split("?")[0], w, h, seconds)
        if ok:
            clips.append({"path": clip, "w": fw, "h": fh, "seconds": length, "moving": moving})
            if len(clips) == MAX_CLIPS:
                break
    return clips


def _layout(clips: list[dict]) -> tuple[list[dict], int, float]:
    """決定每段的位置和出現時間，回傳 (段落, 素材區高度, 總秒數)。前兩段都是寬的就上下放、同時播，其他的輪流播。"""
    if len(clips) >= 2 and all(c["moving"] for c in clips[:2]) and clips[0]["h"] + GAP + clips[1]["h"] <= MEDIA_MAX:
        a, b = clips[:2]
        seconds = max(a["seconds"], b["seconds"])
        return [{**a, "y": 0, "start": 0, "end": seconds}, {**b, "y": a["h"] + GAP, "start": 0, "end": seconds}], a["h"] + GAP + b["h"], seconds
    height = max(c["h"] for c in clips)
    placed, t = [], 0.0
    for c in clips:
        placed.append({**c, "y": (height - c["h"]) // 2, "start": t, "end": t + c["seconds"]})
        t += c["seconds"]
    return placed, height, t


def build(post: dict, out: Path) -> bool:
    from .render import _env

    with tempfile.TemporaryDirectory() as d:
        tmp = Path(d)
        clips = _clips(post, tmp)
        if not clips:
            log.info("no demo material in the README of %s", post["repo"]["full_name"])
            return False
        placed, media_height, seconds = _layout(clips)
        height = max(MIN_HEIGHT, MEDIA_TOP + media_height + FOOTER_HEIGHT) // 2 * 2
        top = MEDIA_TOP + (height - FOOTER_HEIGHT - MEDIA_TOP - media_height) // 2
        label, tagline = _head(post)
        html = _env().get_template("video.html").render(
            r=post["repo"], label=label, tagline=tagline,
            width=WIDTH, height=height)
        frame = tmp / "background.jpg"
        if not screenshot([html], [frame], height=height):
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
