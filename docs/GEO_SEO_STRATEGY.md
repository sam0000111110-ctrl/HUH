# GEO + SEO strategy for HUH

How HUH gets found on the open web (SEO) and inside AI assistant answers (GEO, generative
engine optimization), based on Google's own generative-AI guidance (developers.google.com,
updated 2026-12) and current GEO practice.

## The one-sentence version

There are no GEO hacks: Google's AI features are built on the normal Search index, so solid
SEO plus clear, unique, well-structured content is what gets HUH cited by AI assistants.

## What Google says actually matters (mythbusting included)

From Google's generative-AI optimization guide:
- AI Overviews and AI Mode retrieve pages from the normal Search index (RAG + query
  fan-out). If a page can rank in Search, it can be cited. No separate AI index exists.
- No special files or markup are needed: llms.txt, "chunking" content into tiny pieces,
  rewriting text "for AI", and buying mentions do nothing (some violate spam policy).
- Structured data (schema.org) is not required for AI features but remains good SEO, so
  the landing page carries a MobileApplication JSON-LD block.
- What works: unique people-first content, clear headings, one idea per paragraph,
  accurate and current facts, fast crawlable pages, and real mentions of the brand across
  the web (blogs, forums, videos).

## Web presence plan

1. Landing page (`web/index.html`, deployed with `firebase deploy --only hosting`).
   Done in this branch: bilingual ar-EG/en copy, meta description, Open Graph and Twitter
   cards, canonical URL, and MobileApplication structured data. Content answers the
   questions people actually ask assistants ("what is HUH", "is it free", "is it safe",
   "how do gifts work") in short, extractable sections.
2. Entity clarity: use one name everywhere ("HUH"), one sentence of identity everywhere
   ("random video chat and live streaming app for adults, Arabic-first"). AI systems build
   an entity from consistent repetition across the Play listing, the site and socials.
3. Search Console: verify huh-2026.web.app once hosting is deployed; the Generative AI
   report shows which queries cite the site and where impression share is low.
4. Content that earns citations (later, highest leverage): 3-5 short articles on the same
   site, in Arabic, answering real questions with real experience, for example "إزاي تتكلم
   مع ناس من دول تانية من غير لغة مشتركة" (featuring the translation feature) and "آداب
   وأمان اللايف: إزاي تحمي نفسك في تطبيقات البث المباشر". Non-commodity, first-hand,
   locally relevant. One page per real question, not one page per keyword.
5. Multi-platform presence: a TikTok/YouTube Shorts channel with 10-15 second clips of the
   product (a match connecting, a gift animation) drives branded searches, and branded
   search volume is the strongest entity signal both for Play and for AI answers.

## What NOT to do

- No llms.txt gymnastics, no AI-only hidden text, no scaled AI-generated article farms
  (violates Google's scaled content abuse policy), no fake reviews or paid "mention"
  networks, no fake ratings or download counts anywhere (the landing page deliberately
  carries none).
- Don't duplicate the Play description onto the site; each surface gets its own wording so
  both can rank.

## Measuring

- Search Console weekly: impressions, CTR, and the generative-AI report.
- Manual GEO check monthly: ask Gemini/ChatGPT "إيه أحسن تطبيق دردشة فيديو عشوائي في مصر"
  and "best random video chat app for Arabic speakers" and see whether HUH is mentioned and
  how it is described. Fix the source content when the description is wrong.

## Dependencies (owner)

- Deploy hosting after legal placeholders in privacy/delete pages are replaced.
- Real domain later (huh.app style) beats huh-2026.web.app for trust and memorability;
  redirect the Firebase domain to it when bought.
