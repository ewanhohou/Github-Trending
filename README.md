# GitHub Trending Report

**English** | [繁體中文](README.zh-TW.md)

[![Live report](https://img.shields.io/badge/Live_report-ewanhohou.github.io-2ea44f?logo=github)](https://ewanhohou.github.io/Github-Trending/en/)
[![Trending report](https://github.com/ewanhohou/Github-Trending/actions/workflows/report.yml/badge.svg)](https://github.com/ewanhohou/Github-Trending/actions/workflows/report.yml)

**👉 See today's trending repos: <https://ewanhohou.github.io/Github-Trending/en/>**

| | English | 繁體中文 |
|---|---|---|
| Home | [All reports](https://ewanhohou.github.io/Github-Trending/en/) | [所有報告](https://ewanhohou.github.io/Github-Trending/) |
| Latest daily | [en/daily/latest](https://ewanhohou.github.io/Github-Trending/en/daily/latest.html) | [daily/latest](https://ewanhohou.github.io/Github-Trending/daily/latest.html) |
| Latest weekly | [en/weekly/latest](https://ewanhohou.github.io/Github-Trending/en/weekly/latest.html) | [weekly/latest](https://ewanhohou.github.io/Github-Trending/weekly/latest.html) |

Every day this scans [GitHub Trending](https://github.com/trending) and sums up each hot repo: what it is, what it's for, and its highlights, with an image when there is one. The report is published to GitHub Pages and announced on Telegram. On a phone you can add it to your home screen and use it like an app.

## Features

- Daily report: 08:30 Taipei time (00:30 UTC), top 25 across all languages
- Weekly picks: Sundays at 09:00 Taipei time, top 10 of the week plus the repos that showed up most often on the daily list
- Daily pick: one standout repo a day, never repeated within 90 days, sent to Telegram as a ready-to-post Threads card
  - Rules shortlist the top 5 (today's stars, AI-related, from a big company or well-known team, 1,000+ stars in a day, first time on the list, brand-new repos; lists, tutorials and repos past 30k stars from lesser-known teams rank lower), then Workers AI picks one and says why. Big-company and surging repos get clearly more views, so the post's opening mentions it too (the list is `BIG_ORGS` in `trending/pick.py`)
  - A 1080×1350 dark card (the Threads / Instagram 4:5 portrait size) with the hook, what it is, 3 highlights and who it's for, over a background illustrated by Workers AI (FLUX). Gemma looks at each background and it is redrawn if it contains text (up to 3 tries, then a plain gradient). The card has no date, so if you miss a day you can still post it later
  - A Threads post in a conversational voice: a hook, 3 points and a question to invite replies. The post only goes to Telegram; it isn't saved in the repo or shown on the site, so nobody can see it before you post it
  - Telegram: the daily report ends with the pick and why it was picked; the pick comes as the card plus a comment. The card's caption is the full post with no # tags (Threads counts only one topic tag per post, and the topic button sets it); the next message is the "🔗 留言區連結" line for the first comment. Copy either one and paste it straight into Threads
  - Once [posting to Threads](#posting-to-threads-optional) is set up, the card gets posting buttons: read the post, then tap "⏰ 排到最佳時段" (schedule for the best time) or "🚀 現在發" (post now), and the link is added as the first reply. The time slot adapts to your own engagement data, and a weekly report arrives every Monday
  - The voice comes from the `VOICE_PROMPT` secret, then a local `voice.local.md`, then the generic `templates/voice.md` (see [Your own voice](#your-own-voice))
  - Posts and comment-reply drafts get casual punctuation: commas, colons and semicolons mid-sentence become spaces, and full stops and exclamation marks at the end of a line are dropped, so they read less like AI (`casual` in `pick.py` and `worker/src/index.js`)
  - Shown at the top of that day's report and on the home page, with the card ready to download
- Other kinds of posts (`trending/extras.py`), sent to Telegram and posted with the same buttons, at most one extra a day:
  - Sundays: a carousel of the week's Top 5 (a cover plus one card per repo), posted as multiple images on Threads and Instagram, with the 5 GitHub links in the first reply and the full weekly report in the second (Threads allows at most 5 links per post)
  - Wednesdays and Saturdays: the week's most popular open AI model on Hugging Face (skipping re-uploads of other people's models, no repeats within 60 days), using the same card and post style as the daily pick
  - Other weekdays: when a repo featured earlier crosses 1,000, 5,000, 10,000… stars and has grown at least 30% since, a milestone post (with the redrawn card, linking that day's pick in the reply); recorded in `data/milestones.json` so a milestone is only posted once
  - Demo videos (`trending/video.py`): for milestones and big-company daily picks, the animations, videos or screenshots in the project's README are combined into a vertical clip of up to 15 seconds (`docs/picks/<id>.mp4`). Telegram gets an extra preview message, and the video is posted alongside the card only if you tap "🎬 影片加原圖一起發". It only uses material the project has published and never runs the project's code; only permissively licensed projects (MIT, Apache, BSD…) qualify, the source and license are shown in the video, and audio is removed. Gemma looks at several frames of each item first and keeps only those showing the software in use or its output, dropping any with ID documents, bank cards or other sensitive content. No suitable material means no video. It stays inside the free allowances: no AI calls for videos once half of the day's Workers AI allowance is used, at most 6 MB per video, and videos older than 30 days are removed from the site. To make one for any post: run `video` from Actions with that post's id in `post_id`; the preview is sent to Telegram
  - Two posts on the same day scheduled with "⏰ best time" are kept at least 3 hours apart; `/stats` compares how each kind performs
- Summaries are extracted from each README by rules (no paid AI):
  - **What**: the first introductory paragraph of the README (skipping badges, contribution notes and announcements)
  - **Used for**: categories (AI agents, web frontend, DevOps…) and project type, from topics, the description and README keywords
  - **Highlights**: the list under the README's Features / Highlights section
  - **Image**: the first non-badge image in the README, or GitHub's generated preview image
- The site comes in English and Traditional Chinese; switch in the top-right corner:
  - The English site (under `/en/`) shows the original README text
  - The Chinese site is translated with Cloudflare Workers AI, with the original text one click away. All AI-written text is checked again, and any stray Simplified Chinese is converted to Traditional with Taiwan wording
  - The home page remembers your choice; on first visit, non-Chinese browsers get the English site
- Listing history lives in `data/history.json`: 🆕 marks a repo's first appearance and 🔥 a streak. READMEs are refetched at most once every 7 days, and translations are cached
- Mobile friendly and installable as a PWA:
  - iPhone: Safari → Share → Add to Home Screen. Android / desktop Chrome: an "Install" button appears
  - The home page, the latest daily and weekly reports and any report you've opened work offline; the 80 most recent images are cached too

## Setup

Want your own copy? Fork this repo and follow the steps below. Your report will be published at `https://<your-user>.github.io/<repo-name>/`.

1. **GitHub Pages**: Settings → Pages → Source → **GitHub Actions**
2. **Cloudflare Workers AI translation** (Settings → Secrets and variables → Actions → New repository secret)
   - In the Cloudflare dashboard go to AI → Workers AI → **Use REST API**
   - `CLOUDFLARE_API_TOKEN`: click **Create a Workers AI API Token**
   - `CLOUDFLARE_ACCOUNT_ID`: the **Account ID** on the same page
   - The free plan includes 10,000 Neurons a day; translating one repo takes about 20
   - Optional fallback `GEMINI_API_KEY`: create a free key in [Google AI Studio](https://aistudio.google.com/apikey). When Workers AI runs out for the day, translations, posts, card text and comment-reply drafts use Gemini instead (`gemini-3.5-flash-lite` by default, override with `GEMINI_MODEL`); backgrounds need Workers AI, so that day's card uses the gradient. Google may use free-tier content to improve its products; what's sent is public repo data and post drafts. Run **Deploy Threads worker** afterwards so the Worker gets it too
   - Then run the workflow once with `translate` to translate existing reports
3. **Telegram notifications** (also repo secrets)
   - `TELEGRAM_BOT_TOKEN`: message @BotFather on Telegram and create a bot with `/newbot`
   - `TELEGRAM_CHAT_ID`: send any message to your bot, then open
     `https://api.telegram.org/bot<TOKEN>/getUpdates`; it's the `message.chat.id` in the response
   - Without these the workflow still runs; it just doesn't send notifications
   - The daily pick is a second message: the card, plus the post in a block with a copy button
4. **Run reports on time** (optional, needs the Worker from [Posting to Threads](#posting-to-threads-optional)): GitHub's own schedule often runs hours late, so the Cloudflare Worker can trigger it at 08:30 Taipei time (09:00 on Sundays for the weekly)
   - GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token
   - Repository access: only this repo; Permissions → Repository permissions → **Actions**: Read and write, nothing else; pick the longest expiration
   - Save it as the repo secret `GH_DISPATCH_TOKEN`, then run **Deploy Threads worker** in Actions
   - GitHub's own schedule still runs as a fallback and skips when the day's report already exists; Telegram tells you when the token expires
   - After [posting to Threads](#posting-to-threads-optional) is set up the bot uses a webhook, so `getUpdates` no longer shows messages; look up the chat id first
4. Go to Actions → Trending report → Run workflow to try it

GitHub Actions is free for public repos. A run takes 1–2 minutes.

## Posting to Threads (optional)

`worker/` is a Cloudflare Worker (the free plan is enough). It posts the card and the post through the Threads API, then adds the "🔗 留言區連結" line as the first reply, and the button turns into a link to the post. The buttons under the card:

- **⏰ 排到最佳時段** (schedule): posts at the next best time slot (Taipei time, with your local time alongside). Until 10 of your posts have engagement data it follows Taiwanese Threads' peaks (21:00 on weekday evenings first, then 20:00, 22:00, 19:00); after that it uses the hour with your highest median views. Either way it skips slots too late for you to reply to comments in the hour after posting. Tap it again to cancel
- **🕒 選時間** (pick a time): choose a slot in the next 3 days yourself. Once a post is scheduled it becomes "🕒 改時間" (change time), with no need to cancel first. Times are in Taipei time with your local time in brackets; ⭐ is the suggested slot, ✅ the current one, and ⚠️ means less than 3 hours from another post
- **🚀 現在發** (post now): posts within a minute (the per-minute schedule does the posting, so Telegram never waits on it)
- **🔄 換一版** (rewrite): the AI writes another version from the same source material
- **🎣 換開頭** (new hook): the AI suggests 3 opening lines; pick one to replace the first line
- **✏️ 改稿** (edit): say what to change, such as "shorter", or send `/text` followed by your own full text. Replying to the post itself works too
- **↩️ 回上一版** (undo): shown once a post has been edited; goes back up to 5 versions
- **🎬 影片加原圖一起發** (video plus card): on the video preview message, when there is one. After tapping it, both scheduling and posting now include the video: a carousel on Threads with the video first and the card second, and just the video on Instagram (Reels reach people who don't follow you; carousels don't). Tap again to go back to the image only. Videos need processing, so they take a few minutes longer to go out
- **🏷 頻道** (topic): the topic tag to post under, `AI Threads` by default

Edits change the post in Telegram itself, so what you see is what gets posted. A scheduled post keeps its time and goes out with the new text.

After posting, the Worker reminds you to reply to comments in the first 30 minutes, and an hour later reports views, shares, replies, likes and reposts.

For 48 hours after a post goes up (including posts you made by hand), the Worker checks every 15 minutes for new comments and sends each one to Telegram with a reply drafted by Workers AI in your voice: "✅ 用這個回" sends it, "🔄 換一個" writes another, "🙈 不回" skips it, and replying to that Telegram message sends your own text instead. Nothing is posted until you tap. The AI suggests skipping comments that look like spam, and comments you hid aren't sent.

When someone tags @meta.ai in a comment to ask something, the Worker waits for Meta AI's answer (up to 30 minutes) before notifying you. The notification includes Meta AI's answer, and the draft builds on it, only adding or correcting; if Meta AI already covered it, the AI suggests not replying. Meta AI's own replies aren't sent to you.

Workers Logs is on (free plan: 200,000 events a day, kept 3 days), so when a post or notification fails you can look up the cause in the Cloudflare dashboard under Workers → github-trending-threads → Logs.

 Every hour it updates the numbers for all of the account's posts (including ones you posted by hand), and every Monday at 08:00 it sends a weekly report to Telegram: follower change, the week's best post, and median views by hour and by topic.

`/stats` shows the numbers at any time, plus today's AI usage (reports, reply drafts and edits, as an estimated share of the free allowance) and when the Threads token expires. Usage from report runs is kept in `data/ai_usage.json`, which only holds call counts and estimated Neurons.

If posting fails, Telegram tells you why; fix it and tap again, and nothing is posted twice. If you deleted the post, tapping again posts it anew. A post that was cut off midway is handled after 10 minutes: if it is already on Threads, the missing replies and notifications are added; if not, you are asked to tap again, and it is never reposted automatically. To send today's pick to Telegram again, run `repost` from Actions (same repo, rewritten post, redrawn card).

The site deploy sometimes fails on GitHub's side. The workflow retries once and, if it still fails, warns you on Telegram. Until then the images aren't live and posting can't fetch them, so run `deploy` from Actions to redeploy before posting. If notifications were missed because of the failure, run `resend` to send today's report, pick and other posts again. Posts aren't kept in the repo, so the resend rewrites the pick for the same repo, rebuilds milestone and weekly Top 5 posts from the saved data, and rewrites the AI model post.

1. Create an app at [Meta for Developers](https://developers.facebook.com/apps/) with the **Access the Threads API** use case
2. In the use case settings:
   - Add the `threads_basic`, `threads_content_publish`, `threads_manage_replies` (replying), `threads_read_replies` (reading comments) and `threads_manage_insights` (for the numbers) permissions
   - Set all three callback URLs (redirect, uninstall, delete) to `https://github-trending-threads.<your-subdomain>.workers.dev/auth/callback`
   - Note the **Threads app ID** and **Threads app secret**
3. App roles → Roles → Add People → **Threads Tester** and add the Threads account you post from; then, signed in as that account, accept the invite on the Threads website under Settings → Account → Website permissions. An app in development can only be authorized by its testers, so no app review is needed
4. Save the app ID and secret as repo secrets (typed into the terminal, not left on screen):

   ```bash
   gh secret set THREADS_APP_ID
   gh secret set THREADS_APP_SECRET
   ```

5. Deploying needs a Cloudflare token with Workers permissions. If the translation token doesn't have them, create one from the **Edit Cloudflare Workers** template and save it as `CLOUDFLARE_WORKERS_TOKEN`
6. Actions → **Deploy Threads worker** → Run workflow. Later changes under `worker/` deploy automatically
7. Open `https://github-trending-threads.<your-subdomain>.workers.dev/auth`, sign in with the Threads account and allow it. This also sets up the Telegram webhook
8. Turn the button on:

   ```bash
   gh variable set THREADS_PUBLISH --body 1
   ```

### Cross-posting to Instagram (optional)

Once set up, every post sent to Threads also goes to Instagram with the same card. The Instagram caption is the same post, followed by "🔗 GitHub github.com/…" (links in Instagram captions aren't clickable) and up to 5 tags about the repo. If Instagram fails, Threads is unaffected; Telegram tells you why and the button turns into "📸 retry". No Facebook Page is needed; if you want your Facebook Page to get the posts too, turn on sharing to Facebook in Instagram's Accounts Center, with no code involved.

To copy posts that went to Threads before Instagram was set up, send `/ig_backfill` to the bot on Telegram. It posts them oldest first, one per hour, using the text of the Threads post; only posts published through the buttons are included. Send `/ig_backfill stop` to stop; sending `/ig_backfill` again picks up the ones not posted yet.

New Meta apps can only use the Instagram API's **Unified login**, which needs the app to belong to a business portfolio.

1. Switch the Instagram account to a **professional account** (Settings → Account type and tools; business or creator, free)
2. In the same Meta app → Use cases → Add use cases → **Instagram API** → Customize → **API setup with Unified login**:
   - Add the permissions `instagram_basic` and `instagram_content_publish`
   - Add your Instagram account as an **Instagram Tester** and accept the invite on the Instagram website → Settings → Apps and websites → Tester invites
   - Click **Generate token**, pick your Instagram account and copy the token (it's shown once and doesn't expire by default)
3. Save it as a repo secret, then push or run **Deploy Threads worker** so the Worker gets it:

   ```bash
   gh secret set INSTAGRAM_TOKEN
   ```

If the token stops working (for example after you remove the app in your business settings), Telegram tells you; generate a new one, save it as `INSTAGRAM_TOKEN` and deploy again.

Threads tokens expire after 60 days; the Worker refreshes it once a day and tells you on Telegram if that fails, in which case open `/auth` again. The topics are listed in `worker/topics.json`, the first being the default; push a change and the Worker redeploys. A topic is at most 50 characters and can't contain `.` or `&`. Your time zone and the hours you can reply to comments are `OWNER_TZ` and `OWNER_HOURS` in `worker/wrangler.jsonc` (Sydney, 8–24 by default); scheduling only picks a slot where you're available for the hour after posting. Every 8th scheduled post goes to the slot with the least data between 14:00 and 21:00 Taipei time, so the hours can be compared, and scheduling puts at most 2 posts on a day, pushing a third to the next day ("🚀 現在發" isn't limited); send `/stats` to the bot on Telegram to see all posts broken down by hour, weekday, topic and content type. When you add a permission later, add it in Meta and open `/auth` again.

## Environment variables

In GitHub Actions, the ones marked "Secret" go in the repo's secrets; the workflow already sets the rest. When running locally, set them as ordinary environment variables.

| Variable | What it's for | Default | If not set |
|---|---|---|---|
| `GITHUB_TOKEN` | Calls the GitHub API for repo details and READMEs. `GH_TOKEN` also works. Actions provides it automatically; locally use `$(gh auth token)` | — | Unauthenticated API calls are limited to 60 an hour, which one report can use up |
| `CLOUDFLARE_ACCOUNT_ID` | Secret. Your Cloudflare account ID, used to call Workers AI for translation | — | No translation; the Chinese site shows English |
| `CLOUDFLARE_API_TOKEN` | Secret. A Cloudflare API token with Workers AI permission | — | Same as above |
| `CLOUDFLARE_AI_MODEL` | The Workers AI model used for translation | `@cf/google/gemma-4-26b-a4b-it` | Uses the default model |
| `GEMINI_API_KEY` | Text fallback when Workers AI runs out (secret) | — | Workers AI only |
| `GEMINI_MODEL` | The Gemini model used as the fallback | `gemini-3.5-flash-lite` | Uses the default model |
| `TELEGRAM_BOT_TOKEN` | Secret. Token of the Telegram bot that sends notifications, from @BotFather | — | No notification; the message is only printed to the log |
| `TELEGRAM_CHAT_ID` | Secret. The chat to notify (a person, group or channel) | — | Same as above |
| `PAGES_URL` | The site's public URL, used for report links in notifications and the language links in the pages. Actions sets it from the repo automatically | `https://ewanhohou.github.io/Github-Trending/` | Uses the default URL |
| `DAILY_LIMIT` | How many repos the daily report includes | `25` | Uses the default |
| `WEEKLY_LIMIT` | How many repos the weekly picks include | `10` | Uses the default |
| `NOTIFY_TOP` | How many top repos the Telegram message lists | `5` | Uses the default |
| `PICK_DEDUPE_DAYS` | A repo can't be the daily pick again within this many days | `90` | Uses the default |
| `CLOUDFLARE_IMAGE_MODEL` | The Workers AI model that draws the card background | `@cf/black-forest-labs/flux-1-schnell` | Uses the default model |
| `THREADS_PUBLISH` | Repo variable, optional. Set to `1` to add the "post to Threads" button under the pick's card; see [Posting to Threads](#posting-to-threads-optional) | — | No button |
| `VOICE_PROMPT` | Secret, optional. Your own instructions for the voice of the Threads post, kept out of the public repo | — | Uses `voice.local.md` if it exists, otherwise `templates/voice.md` |

## Your own voice

`templates/voice.md` is a generic template. To give the post your own voice without publishing it:

1. Copy the template to `voice.local.md` in the repo root (it's in `.gitignore`) and edit it. Local runs use it automatically
2. Upload it as the `VOICE_PROMPT` secret so Actions uses it too:

   ```bash
   gh secret set VOICE_PROMPT < voice.local.md
   ```

3. After each edit, run the command again; the next run picks it up. To try it right away: Actions → Run workflow → `pick`

## Run locally

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
GITHUB_TOKEN=$(gh auth token) .venv/bin/python -m trending daily --no-notify
.venv/bin/python -m trending pick --no-notify   # the card is drawn with your installed Google Chrome
.venv/bin/python -m http.server 8790 --directory docs
```

| Command | What it does |
|---|---|
| `python -m trending daily [--no-notify]` | Builds today's report, rebuilds the site and sends the notification |
| `python -m trending weekly [--no-notify]` | Builds this week's picks |
| `python -m trending pick [--no-notify] [--redo] [--render-only] [--repost]` | Picks today's standout repo and makes its card and post. `--redo` picks again, `--render-only` only redraws the card, `--repost` keeps the repo, rewrites the post and tags and redraws the card (running `repost` from Actions sends it to Telegram again) |
| `python -m trending extra auto\|weekly\|model\|stars [--no-notify]` | Builds one of the other kinds of posts; `auto` picks by weekday (in Actions, run `top5`, `model` or `stars` manually) |
| `python -m trending render` | Rebuilds the site from `data/` only (after changing templates) |
| `python -m trending translate` | Translates existing reports and rebuilds the site |
| `python -m trending notify daily\|weekly\|pick` | Sends the notification for the latest report or pick |
| `python -m trending notify extra <id>` | Sends the post built by `extra` |

## Project layout

```
trending/
  github.py     # parses the Trending page (falls back to the Search API) and calls the GitHub API
  summarize.py  # rule-based summaries, categories and image picking
  translate.py  # Cloudflare Workers AI translation
  zh.py         # converts stray Simplified Chinese to Traditional
  report.py     # builds report JSON and keeps the listing history
  pick.py       # daily pick: choosing, card text, Threads post, AI background, card image
  extras.py     # other posts: weekly Top 5 carousel, trending Hugging Face model, star milestones
  i18n.py       # UI strings and category names for each language
  render.py     # writes the site to docs/ (Chinese at the root, English in docs/en/)
  notify.py     # Telegram notifications
worker/         # Cloudflare Worker: posts to Threads when the Telegram button is tapped
templates/      # Jinja2 templates, CSS, the service worker (sw.js), app icons (static/),
                #   the card layouts (card.html, carousel.html) and the post voice (voice.md)
data/           # report JSON, daily picks (picks/) and history (committed by Actions)
docs/           # the generated site
```

To add another language, add an entry to `LANGS`, `STRINGS` and `LABELS` in `trending/i18n.py`; its pages are written to `docs/<lang>/`.
