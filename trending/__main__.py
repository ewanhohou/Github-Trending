"""
用法：
  python -m trending daily  [--no-notify]   產生今日報告、重建網頁、發通知
  python -m trending weekly [--no-notify]   產生本週精選
  python -m trending pick   [--no-notify]   替最新日報挑每日精選，產生說明圖與 Threads 貼文
                            [--redo]        重新挑選與產生（預設同一天沿用已選的）
                            [--render-only] 只依既有資料重畫說明圖
                            [--repost]      同一個 repo，重寫貼文與標籤並重畫說明圖
  python -m trending render                 只依 data/ 重建網頁
  python -m trending translate              替既有報告補上中文翻譯並重建網頁
  python -m trending extra  auto|weekly|model|stars [--no-notify]
                                            其他貼文（extras.py）：每週 Top 5 輪播、AI 模型、星數里程碑；auto 照星期幾決定
  python -m trending video <id> [--notify]  替已經有的精選或里程碑做 demo 影片（video.py），不限大公司；--notify 只送影片預覽
  python -m trending notify daily|weekly|pick  傳送最新一份報告或精選的通知（日報會附上當天的精選說明）
                            [--summary]     pick 時另外先送精選說明（沒有同時發日報時用）
  python -m trending notify extra <id>      傳送 extra 產生的那篇（貼文不在的話先用存下來的資料重組）
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import sys

from . import extras, notify, pick, render, report, translate, usage, video


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    parser = argparse.ArgumentParser(prog="trending")
    sub = parser.add_subparsers(dest="cmd", required=True)
    for kind in ("daily", "weekly"):
        p = sub.add_parser(kind)
        p.add_argument("--no-notify", action="store_true")
    p = sub.add_parser("pick")
    p.add_argument("--no-notify", action="store_true")
    p.add_argument("--redo", action="store_true")
    p.add_argument("--render-only", action="store_true")
    p.add_argument("--repost", action="store_true")
    p = sub.add_parser("extra")
    p.add_argument("kind", choices=["auto", "weekly", "model", "stars"])
    p.add_argument("--no-notify", action="store_true")
    sub.add_parser("render")
    sub.add_parser("translate")
    p = sub.add_parser("video")
    p.add_argument("id")
    p.add_argument("--notify", action="store_true")
    p = sub.add_parser("notify")
    p.add_argument("kind", choices=["daily", "weekly", "pick", "extra"])
    p.add_argument("id", nargs="?")
    p.add_argument("--summary", action="store_true")
    args = parser.parse_args()

    if args.cmd in ("daily", "weekly"):
        result = report.build_daily() if args.cmd == "daily" else report.build_weekly()
        render.render_all()
        logging.info("built %s report %s with %d repos", args.cmd, result["id"], len(result["repos"]))
        if not args.no_notify:
            notify.send(result)
    elif args.cmd == "pick":
        result = pick.build(redo=args.redo, render_only=args.render_only, repost=args.repost)
        if not result:
            return 1
        render.render_all()
        logging.info("daily pick %s: %s", result["date"], result["full_name"])
        if not args.no_notify:
            notify.send_pick(result, summary=True)
    elif args.cmd == "extra":
        result = extras.build(args.kind)
        if result:
            logging.info("%s post %s", result["kind"], result["date"])
            # 給 Actions 後面的通知步驟用
            if os.environ.get("GITHUB_OUTPUT"):
                with open(os.environ["GITHUB_OUTPUT"], "a") as f:
                    f.write(f"id={result['date']}\n")
            if not args.no_notify:
                notify.send_extra(result)
    elif args.cmd == "video":
        path = pick.pick_file(args.id)
        if not path.exists():
            logging.error("no post %s", args.id)
            return 1
        post = json.loads(path.read_text())
        if args.notify:  # 影片已經做好、部署好了
            notify.send_video(post)
            return 0
        video.attach(post, force=True)
        report.save_json(path, post)
        if not post.get("video"):
            return 1
    elif args.cmd == "notify" and args.kind == "extra":
        path = pick.pick_file(args.id or "")
        if not (args.id and path.exists()):
            logging.error("no post %s", args.id)
            return 1
        post = json.loads(path.read_text())
        if not pick.load_post(args.id) and not extras.restore_text(post):
            logging.warning("post text for %s is gone, sending without the publish button", args.id)
        notify.send_extra(post)
    elif args.cmd == "render":
        render.render_all()
    elif args.cmd == "translate":
        if not translate.enabled():
            logging.error("CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN not set")
            return 1
        logging.info("translated %d repos", report.backfill_translations())
        render.render_all()
    elif args.cmd == "notify" and args.kind == "pick":
        latest = pick.latest_pick()
        if not latest:
            logging.error("no daily pick found")
            return 1
        notify.send_pick(latest, summary=args.summary)
    elif args.cmd == "notify":
        latest = report.latest_report(args.kind)
        if not latest:
            logging.error("no %s report found", args.kind)
            return 1
        notify.send(latest)
    return 0


if __name__ == "__main__":
    try:
        code = main()
    finally:
        usage.save()
    sys.exit(code)
