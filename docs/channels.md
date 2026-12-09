# Marketing channels: one list, one tag per channel

The list is `channels:` in `registry/sources.yaml`. It covers YouTube ×5, Telegram ×2, X, LinkedIn, Instagram,
the newsletter, and the ChatGPT and Perplexity assistants. Each channel has its `utm_source`, its referrer hosts
and the products it promotes. Read it with the MCP tool `channels`: visits, engaged visits and goals per channel,
where they landed, and the work lists (tags and referrers that no channel claims).

## Where the list lives

- **The truth:** `registry/sources.yaml` → `channels:`. It is in git, and `make check` refuses a duplicate
  tag, a duplicate referrer or an unknown product.
- **The analytics DB:** D1 `superduper-stores`, table `channels`. `make deploy` (or `make channels`) replaces it
  whole, so the stores and the dashboard can join on it.
- **On disk:** `~/.solo/metrics/metrics.db`, table `channels`, copied from D1 every hour by
  `solopreneur/harness/analytics-loop/metrics_db.py`. solograph reads it there.
- **Publishing tools refer to these ids rather than copying them:** youtube-publish `channels.toml` has an
  `analytics` field.

Nothing is edited by hand except the YAML.

## The tagging rule

Every link we post carries `utm_source=<the channel's utm_source>`.
- `utm_campaign` names the post or video: `youtube-<video id>`, `dkim-census`.
- `utm_medium` is optional.
- Short links (superduperai.co `/x/…`, `/tg/…`, `/li/…` in `public/_redirects`) must carry the same
  `utm_source` as the registry entry.
- YouTube: `yt_upload.py` tags every description link with the channel's registry id (since 9 Dec 2026; links
  tagged earlier still say `youtube`).

## First read, 30 days to 9 Dec 2026

- **X: 1,606 visits, all untagged** (arrived via t.co), every one of them to superduperai.co (the library).
  This is the biggest channel by far, with only 12 goals. Tagging the links would show which posts work.
- **Telegram @deeplearning_ru:** 56 visits, all to rustman.org. **Personal @life2film:** 16, also rustman.org.
- **Instagram `ig`:** 27 visits, but 24 of them land on turtle-careta. The tag `ig` is reused by another
  account (the Caretta one?), so it needs its own value.
- **LinkedIn:** 6. **Newsletter:** 6. **All five YouTube channels:** 0 attributable visits. Old links say
  `youtube` (83 visits, channel unknown), and Shorts viewers do not open descriptions.
- **Tags no channel claims:**
  - `chatgpt.com` 1,135: now the `ai-chatgpt` channel; the second-largest source after X.
  - `youtube` 83: legacy.
  - `telegram` 8: the `/tg/*` short links; retag them to `tg_deeplearning` or `tg_life2film`.
  - `disclosure` 12.
- **Referrers no channel claims:** facebook.com 10, web.telegram.org 3.

## Gaps, in order

1. Tag X links: `/x/<slug>` short links with `utm_source=x`. Most of the traffic is here and none of it is tagged.
2. ~~Retag the `/tg/*` short links~~ done 9 Dec: they were posted in @life2film (post 672), now
   `tg_life2film`. Telegram posts can be audited with `harness/promo/tg_links.py <channel>`, which reads the
   links and views of every post. Of 106 links to our sites in @life2film and @deeplearning_ru, 86 are untagged.
3. Give the Caretta Instagram its own entry and tag.
4. YouTube: the in-player related-video link for Shorts (Studio only), and a pinned comment with the link.
5. Facebook: decide whether it is a channel we post to; if yes, add it.
