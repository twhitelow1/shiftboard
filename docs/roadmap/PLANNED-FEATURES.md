# ShiftBoard roadmap: planned features and progress

The one list of what's planned, what's being built and what's live. Updated with every merge.
Status: **Live** (merged, deployed) · **Building** (a branch/PR in progress) · **Next** (queued) · **Planned** · **Owner** (waiting on Todd/the GM).

_Working name "ShiftBoard"; a new product name is still to be chosen (see Business)._

## Live
| Feature | PR | Notes |
|---|---|---|
| Scheduling, swaps, time off, forecasting, events & BEOs, venue/floor plans | ≤ #10 | |
| Training portal, 86 List, tips, Spanish everywhere, phone-friendly web, PWA push, Twilio texts, Toast | ≤ #10 | |
| Multi-restaurant platform (phase 1), DubLow console, ADP | #11 | |
| Tripleseat sync, BEO PDF import, Rooms & positions, Settings → Integrations, phone app v2 | #12 | |
| Events: tentative counts as confirmed within 2 weeks | #12 | |
| Onboarding, consent records, STOP handling, two-step sign-in | #13 | |
| Phone app in a browser at /app; Expo Go publishing via GitHub | #14 | |
| Roadmap, seasons for reports, legal name vs common name | #15 | |
| View as + Roles & features; Reports + 86 List report (86 List for stock/supplies); Unpublish (notify on/off); Trades & pickups by season; Announcements | #16 | live Nov 26 |
| OpenTable (CSV import today; API once OpenTable approves DubLow as a partner) + Positive impact (5-star mentions, guest requests, kudos; a card in Reports, My Kudos for staff) | #16 | live Nov 26 |
| Claude connector (MCP) for claude.ai / Claude Code: OAuth with two-step sign-in, 36 tools by role | #16 | first real Claude connection still to do |
| Beta error tracking + "Report a problem", console Errors & reports, email alerts + daily digest | #16 | live Nov 26 |
| Schedule PDF (like the wall sheet), Publish options (notify on/off, attach PDF), editable notification emails (EN/ES), all managers on duty | #16 | live Nov 26 |
| **Ask ShiftBoard** (built-in Claude chat for staff and managers, EN/ES, web + phone app + /app): Claude Haiku 5.5, the connector's tools as the signed-in person, changes only on Confirm (audited); **usage metered and capped per restaurant** ($5/month default on Pro and Beta, console override, 80% warning, 50 messages/person/day, bring-your-own key); `server/ai/` for every AI feature | #18 | live Nov 26 |
| Google Business Profile + Yelp reviews: daily sync, staff mentions, review alerts (all / ≤3★ / off), replies posted to Google, **AI-drafted replies** (via `server/ai/`; Yelp: copy and open Yelp, its API can't reply) | #18 | live Nov 26 |
| Day list sorting: who's on by room, position, start time or name (web day view, new desktop Day view, phone app schedule and Today on the floor); desktop grid By position | #18 | live Nov 26 |
| Phone app matches the website's Branding: brand, nav and background colors, light/dark, logo, room-colored banners (website day view and grid too), sign-in backdrop, live refresh | #18 | live Nov 26 |
| Full BEO import: every non-money detail (timeline, menus, dietary, bar, setup, rentals/AV, vendors, notes), shown only where the BEO has it; re-import shows what changed; AI reading for non-Tripleseat BEOs | #19 | live Nov 26 |
| Smart import for employees and menu items: CSV / PDF / DOCX, field matching, preview with changes, AI reading for unstructured files; connector tools to import menus and employees from Claude | #19 | live Nov 26 |
| Admins can make themselves Super Admin (re-auth, audited, others alerted), with a Super-Admin-only switch to turn it off | #20 | live Nov 26 |
| Floor plan: import from Toast / a picture or PDF (AI) / CSV, Toast-style editor (shapes, bar seats, walls, sections), export + "set this up in Toast" helper | #20 | live Nov 26 |
| Managers on duty: every manager on the day with time in–out and phone number written out, on Today on the floor, My shifts and Training; in every plan (not only with Training); a switch per person for who shows | #21 | |
| Feedback box: anonymous (or signed) suggestions, feedback, concerns and shout-outs; follow-up code; readers' inbox, replies, internal notes; "You said, we did" board | #22 | live Nov 26 |
| Stock lists + product library: photos and aliases, anyone adds products (manager review/merge), quick lists sent to barbacks on duty, Got it / Short / Out → 86 List → buyer → purchase list (Ordered, Received) | #23 | |
| Schedule posted: notify everyone on the schedule and every manager, even without a shift that week; schedule PDF defaults to Tabloid 11×17 landscape, fit to one page (publish email and Download PDF) | #50 | merged Dec 5; a restaurant's saved paper choice still wins; event-only publishes still tell only the people on those shifts |

## Building
| Feature | Notes |
|---|---|
| Employee sync from other platforms | later (after the import) |
| Ratings & skill mix (phase 1) | ratings per person per position (custom scale, default 1–5, named levels, history; managers only, never staff), skill-mix rules, schedule alerts with suggestions, publish warning, `get_skill_mix` / `set_rating` tools |
| Learning: AI quiz generator, AI policy builder, policy sign-offs + onboarding checklists, points & badges | **AI quizzes** (10 multiple-choice questions, EN/ES, from menu items, recipes or a manual page; managers edit, then publish as a Training quiz; scores feed the leaderboard, staff reviews' menu knowledge and ratings). **Policy builder** (admins chat with the AI per topic: uniform, call-outs, time off, employee discount, drinking as a guest, or their own; EN/ES draft, versions, publish into the manual). **Sign-offs** (typed name + time, new versions ask again, due dates, reminders). **Onboarding checklists** (policies + quizzes, by hand or auto-assigned to new hires by position). **Points & badges** (off by default; leaderboard is the managers' switch). Web `#/learning`, phone My learning. AI purposes `quiz_generate`, `policy_builder`; only content is sent, staff names/emails/phones removed |

## Next
| Feature | Notes |
|---|---|
| Push notifications in the /app browser version | the website already has them |

## Planned: AI
- Schedule drafting for managers (draft → review → publish). It will use ratings per position and the skill-mix rules (`skillMix.week` with `includeRatings`, the `get_skill_mix` tool), forecast covers and sales, staffing pars, history (who worked what before) and availability, time off and days off; drafts only, a manager reviews and publishes. Later inputs to a suggested rating (reviews, write-ups, Training quiz scores, attendance, kudos) go in `ratingSignals` (core/ratings.js).
- Monday digest (labor vs forecast, 86 trends, trades, kudos, upcoming events)
- Review insights (themes, sentiment) on top of review matching
- Writing helper (announcements, SMS-length, Spanish versions)
- Training generator (quiz questions, flashcards, menu translations; manager approves)
- AI BEO parsing for PDFs that aren't Tripleseat's format
- Gamification, phase 2: streaks, kudos and attendance points (points & badges for quizzes, sign-offs and onboarding are being built)
- Video training course maker: turn policies, procedures and the handbook into short video lessons (script → slides or voiceover → video) with quizzes, assigned by position, completion tracked in Training; EN/ES

## Planned: product and platform
- Stripe billing (card, monthly) + self-serve sign-up with free trial (phase 2)
- Per-restaurant time zones
- Tip pool formula (with the GM)
- App Store / Google Play: developer accounts, TestFlight build, store listing (skill: app-store-registration)
- Verify dublowdigital.com in Resend (email from platform@dublowdigital.com)
- Multi-manager draft collaboration: several managers editing the same draft week at once (live presence, who's editing which cell, changes appearing for everyone, conflict-safe saves), comments/notes on a draft, and version control for drafts (named versions, compare two versions, restore an earlier one, see who changed what)
- Schedule events row on full-buyout days: keep showing other events and room programming that happen outside the buyout's time (e.g. a DJ night after the event); only what overlaps the buyout is dropped. Today a buyout day shows only the buyout (sheet and PDF)
- Draft with AI par table rework (paused): editable covers, every schedule position as a row, save all rows and defaults, remove added rows (work in progress kept on a branch)

## Business / owner
- New product name
- Terms page at dublowdigital.com/terms; privacy policy SMS clause; Anthropic listed as a service provider
- Twilio inbound webhook + 10DLC campaign text
- Anthropic API key in Vercel (`ANTHROPIC_API_KEY`) with a spend limit
- OpenTable partner application (Sync API + Reviews API)
- Google: Cloud project, Business Profile API access form, OAuth consent screen + verification, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, a redirect URI per restaurant host; Yelp: Places API Enhanced plan + `YELP_API_KEY` ([GOOGLE-YELP.md](../integrations/GOOGLE-YELP.md))
- Decide which plans get Positive impact and the Claude connector (now Pro and Beta)
- Resend rate vs. the 30-second function limit before turning on "attach PDF" for restaurants with more than ~50 staff (publish now emails everyone on the schedule + managers, #50, so this matters sooner)
- GM questions doc: https://claude.ai/artifact/KAcj1WFSkXzktm78FX5zoC
