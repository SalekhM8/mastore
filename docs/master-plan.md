# Mastore master plan

Agreed 18 Oct 2026. Every decision below is made by a number, checked every Monday. If a rule says do X, do X; don't re-argue it.

**Targets**
- 10 paying customers by 1 Dec 2026.
- £5k+ profit a month by July 2027.
- 1,000 customers by Oct 2027.

**Honesty note:** nothing here guarantees the result. What the plan guarantees is that you find out early, from your own numbers, which part is failing, and that every pound and hour goes to the part that works.

---

## 1. The maths

### 10 by 1 Dec

The trial is 14 days, so **a trial must start by Mon 17 Nov** to convert before 1 Dec. That leaves 4 weeks of signups.

| Step | Target | Basis |
|---|---|---|
| Paying | 10 | goal |
| Trials started by 17 Nov | 40 | 25% trial → paid |
| Trials per week | **10** | 4 weeks |
| Activated trials | 20+ | 50% activation (assumed) |
| Site visits | ~1,350 | 3% visit → trial (assumed; cold B2B traffic is usually 1–5%) |
| Max ad cost per trial | **£19** | £75 per customer × 25% |
| Total ad spend | ~£750 | 40 × £19 |

The rates marked "assumed" are guesses. Week 1's real numbers replace them.

### £5k profit a month by July 2027

Assumptions:
- about £2 a month per customer in Stripe fees and running costs
- about £3.5k a month on ads and tools

| Average price per customer | Customers needed |
|---|---|
| £25 (everyone on Starter) | ~370 |
| £40 (mix of plans) | **~225** |

From 10 in December, 225 by July means about 30 new customers a month, rising. That is only possible once the December test shows customers can be won for £75 or less each.

---

## 2. Definitions (fixed)

- **Trial:** signed up.
- **Activated:** within 72 hours, connected **2+ marketplaces** and has **1+ product syncing**.
- **Paid:** first Stripe payment succeeded.
- **Very disappointed:** answered "very disappointed" to "How would you feel if you could no longer use Mastore?", asked on trial day 10 and paid day 30.
- **Oversell prevented:** a sale on one marketplace took an item to 0 and Mastore ended or zeroed it everywhere else.
- **Main metric (north star):** orders synced per week, across all customers.

---

## 3. Pricing

| Plan | Monthly | Annual (2 months free) | Includes |
|---|---|---|---|
| Starter | £25 | £250 | up to 150 orders a month, all marketplaces, sync, returns, sales dashboard, weekly email |
| Growth | £49 | £490 | up to 1,000 orders a month, plus Claude/ChatGPT |
| Pro | £99 | £990 | unlimited orders, plus team logins (5), priority support |

- Trials get Growth for 14 days, then the seller picks a plan.
- No founding coupon.
- **Going over the order limit never stops sync.** The seller gets a banner and an email asking them to upgrade.

**Rules**

| ID | Trigger | Action |
|---|---|---|
| P1 | After 30 trials, more than half of paying sellers are above 150 orders a month | Raise Growth's price or lower Starter's limit |
| P2 | Nearly everyone picks Starter and churn is at most 6% | Test Starter at £29 |
| P3 | "Price" is the top exit reason in 3+ answers | Test a lower Starter (£19) for new trials for 2 weeks; keep it only if trial → paid rises |
| P4 | After 20 ended trials, trial → paid is under 15% (no card is asked at sign-up today) | Ask for a card at sign-up for new trials for 2 weeks; keep it only if paying customers per week rise |

---

**Own website set-up (added 11 Nov 2026).** A seller with their own website can have it connected by the founder: £300 one-off set-up, on the Pro plan only. Sold by conversation (hello@mastorehq.com), not self-serve; the site is checked before any money is taken. There is no website connector in the product yet, so each one is built by hand. **Update 19 Nov 2026:** WooCommerce and Wix now connect self-serve on every plan (connectors live; Shopify follows once its app is approved); the £300 done-for-you set-up remains for any other kind of website.

## 4. Gates

### Gate 0: launch readiness (Mon 20 to Wed 22 Oct)

All must be yes before any ad money is spent.

1. Etsy, Amazon and TikTok journeys pass, plus all four together.
2. Plans live on the site and in Stripe.
3. All 8 secrets pasted in chat have been rotated.
4. One real card signup, start to finish.
5. Cookie consent, Meta and TikTok pixels, and `?src=` tracking all firing.
6. Site claims are honest: no Depop, and TikTok says "coming soon" until the app is published.
7. Demo video: 30–45 seconds.
8. TikTok app submitted for publishing.
9. Mastore Facebook Page, Instagram and TikTok accounts exist, each with 6 posts.
10. Trial emails live: day 1 setup call, day 2 nudge.

### Gate 1: does anyone want it? (week 1, 20–26 Oct, £200)

Meta and TikTok, about £15/day each. Four ads, one hook each:

1. Overselling: "sold the last one on eBay, still live on Etsy"
2. Time: "stop updating stock on 4 sites"
3. AI: "ask Claude or ChatGPT to list it everywhere"
4. Price: "£25/mo, UK-built"

| Per ad | Action |
|---|---|
| £38 spent, 0 trials | Turn it off |
| Link click-through under 0.8% after 1,000 impressions | Hook problem: replace the ad |
| Clicks fine, visit → trial under 1.5% | Landing page or offer problem: change the page, not the ads |
| Cost per trial ≤ £19 over 5+ trials | Winner: +30% budget every 3 days |

- **Pass:** 5+ trials in week 1.
- **Fail:** spend nothing more until the losing part is changed. Re-run one week. Two failed weeks means it's the offer, so go to rule P3.

### Gate 2: do trials get it working? (weeks 1–3)

Target: activation ≥ 50%.

| Activation | Action |
|---|---|
| ≥ 50% | Leave onboarding alone |
| 30–50% | Find the step most trials stop at; fix that one step |
| < 30% | Offer every trial a 15-minute setup call on day 1; each call shows which step broke |

### Gate 3: do they pay? (weeks 3–6)

Target: trial → paid ≥ 25%.

Every trial that ends unpaid gets "What stopped you?", answered with one click: price / missing something / bug / didn't need it.

| ID | Trigger | Action |
|---|---|---|
| E1 | Price is the top reason | Go to rule P3 |
| E2 | Same "missing X" in 3+ answers | Build X |
| E3 | Any "bug" | Fix it before spending another pound |
| E4 | "Didn't need it" is the top reason | Retarget ads to sellers on 2+ marketplaces |

### 1 Dec checkpoint

| Result | Action |
|---|---|
| ≥10 paying, ≥25% trial → paid, ≤£75 per customer, ≥40% very disappointed | Gate 4: scale |
| 5–9 paying, numbers near the bars | Same channel, double the budget, 4 more weeks |
| <5 paying, or <15% trial → paid | Stop spend. Interview every trial. Fix the top reason. Re-run Gate 1. |

With under 30 answers, the "very disappointed" percentage is a direction, not a verdict.

### Gate 4: scaling (monthly, from Dec)

Raise ad spend 50% next month only if **all three** held last month:
- cost per customer ≤ 3× monthly price
- churn ≤ 6%
- very disappointed ≥ 40%

Otherwise keep spend flat and fix the one that failed.

Add channels in this order, each only after the previous one works:
1. The winning ad channel.
2. Referrals: a free month for both sides.
3. Directories: TikTok Shop app store, Claude and ChatGPT connector directories, Amazon app store (application starts at 15 Amazon sellers).
4. Content: oversell-save videos, posted where UK sellers gather.

---

## 5. The Monday scoreboard (30 minutes)

| Week | Spend | Visits | Trials (by source) | Cost per trial | Activated % | Paid | Trial → paid | Very disappointed | Cost per customer | Orders synced |
|---|---|---|---|---|---|---|---|---|---|---|

- Spend and visits come from the ad dashboards.
- Everything else comes from `scripts/ops/scoreboard.mts`.
- Apply the rules in this plan, and nothing else.

---

## 6. Social and content

### Two accounts, two jobs

| | Salekh Ventures (TikTok 800, Insta 200) | Mastore (new) |
|---|---|---|
| Job | The founder building it | The product |
| Posts | Talking heads: why you built it, seller pain, building in public, launch, first customer | Screen recordings: how-tos, oversell save, AI listing, seller tips, updates, customer proof |
| Cadence | 3 a week | 2 a week |
| Ads | Founder videos as TikTok Spark Ads | Product ads |
| Link | `mastorehq.com/?src=tt-salekh` / `ig-salekh` | `?src=tt-mastore` / `ig-mastore` / `fb-mastore` |

### Production

Film once a week for 1 hour and record 6 clips.

Professional here means trustworthy, not polished:
- accurate claims
- one point per video
- good audio (a clip-on mic)
- window light, phone at eye level
- captions burned in
- real screen recordings
- no AI voices, no stock-music slop

### Talking-head formula (20–40 seconds)

1. Hook, under 2 seconds.
2. The pain, 10 seconds.
3. Cut to the product fixing it, 10 seconds.
4. "14 days free, link in bio."

### First 6 founder videos

1. Why I built Mastore.
2. The oversell story.
3. Four marketplaces, one stock count.
4. "I asked Claude to list my product everywhere."
5. UK-built, £25, and why.
6. Launch day.

### Rules

| Trigger | Action |
|---|---|
| Each Monday | The 2 organic posts with the highest average watch time become paid ads |
| After 4 weeks, 0 tracked signups from Mastore's own account | Drop it to 1 post a week |

---

## 7. Product build list

**Status 19 Oct 2026:** items 1–8 are built on branch `feat/launch-readiness` and tested locally. They are not live until the founder reviews and merges them (billing, migrations), the two migrations are applied to production, and `pnpm stripe:setup` creates the Stripe prices.

### Launch blockers (before ads)

1. **Tracking**
   - cookie consent banner
   - Meta and TikTok pixels, loaded only after consent, firing page view, signup, activated and paid
   - `?src=` stored on the workspace
   - privacy policy names the pixels
2. **Honest site**
   - Depop removed
   - TikTok "coming soon" until the app is published
   - the old £50 price removed everywhere
3. **Plans and billing**
   - 3 plans, monthly and annual
   - Growth trial
   - choose, upgrade, downgrade and cancel through Stripe's customer page
   - monthly order count, over-limit banner and email (sync never stops)
   - feature gates with upgrade prompts
   - downgrade handling: extra members and AI tokens switched off, with a warning first
   - pricing page and terms updated
   - tests
4. **Trial emails**
   - day 1: setup call
   - day 2: nudge if under 2 marketplaces connected
   - day 10: disappointment question
   - 3 days before the end: reminder
   - trial ended: "what stopped you?" (one click, saved)
   - paid day 30: disappointment question again

### Launch week (before the first trial can pay, about 3 Nov)

5. **Teams (Pro)**
   - invites table with access rules
   - Team page: invite, resend, cancel, remove
   - invite email with a 7-day link, for new and existing users
   - roles: owner and member
   - workspace switcher
   - removing a member cuts access instantly, including AI tokens
   - activity log shows who made each change
   - 5 seats
   - tests
6. **Sales dashboard (every plan, from 15 Nov 2026)**
   - revenue, orders and units by marketplace
   - 7, 30 or 90 days, compared with the previous period
   - trend chart, best sellers, best marketplace
   - oversells prevented
   - refunds and cancellations subtracted
   - empty state and phone layout
7. **Weekly email**: Monday 8am, sales, best marketplace, oversells prevented, top seller, low stock. Skipped when there was no activity; opt-out setting.
8. **Scoreboard script**

### Later (with triggers)

| Item | Trigger |
|---|---|
| Referral scheme | after 1 Dec |
| True profit after fees | 3 paying customers ask |
| Amazon app store listing | 15 Amazon sellers |
| New-ASIN creation on Amazon | customers ask |
| eBay sign-in renewal reminder | ~Feb 2028 |

**Feature rule:** build nothing else unless 3+ paying customers or 3+ lost trials ask for it.

---

## 8. Marketplace readiness (18 Oct 2026)

| | eBay | Etsy | Amazon | TikTok |
|---|---|---|---|---|
| Real sellers can connect | yes | yes | yes (25-seller cap until app store listing) | **no, until the app is published** |
| Live journeys tested | yes | 19 Oct | 19 Oct | 19 Oct (test shop) |

TikTok next actions:
1. Run the test-shop journey.
2. Check the Return & Refund permission.
3. Submit the app for publishing.
4. Once approved, run the real-shop test.

Until it's approved, ads and the site say TikTok Shop is coming soon.

---

## 9. Founder actions

- 19 Oct: marketplace journeys (TikTok first), submit the TikTok app, rotate secrets, real card test.
- Before ads: social accounts plus 6 posts, demo video, ad accounts.
- Every Monday: scoreboard, apply the rules.
