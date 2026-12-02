# Gaurav Classes — Research (Phase 1: Finding)

Date: 2026-12-02. Public business information only. No student or private-individual data was collected. Sources are third-party listings surfaced by web search. Several pages (Justdial, LyfSkills) returned HTTP 403 to fetch tools, so those facts are **search-snippet level, not page-verified**. Nothing here was obtained by bypassing access controls.

## 1. Which "Gaurav Classes" is it? (honest status)

**Not conclusively confirmed.** "Gaurav Classes" is a common name. Candidates found, ranked by fit to Shubh's description (branches near Geeta Nagar / Kalyanpur plus a "Kakade" branch):

| # | Candidate | What public sources say | Fit | Confidence |
|---|---|---|---|---|
| A | **Gaurav Classes, Kakadeo** (Dr Jha Lane, N Block, near Devki Chauraha) | Justdial listing: tutorials / competitive-exam tutorials, 4.9 stars from 146 reviews, founded 2011, mentions CPO, CRPF, IBPS exam help plus Accounts and Maths tutoring. Facebook page "Gaurav Classes \| Kanpur": Personal Coach category, address 117/N/113 Kakadeo, Dr. Jha Lane, ~1,000 followers, 16 reviews, links a Telegram channel and an app download. | Best match for the "Kakade(o)" branch | Medium (search snippets only) |
| B | Gaurav Classes, Armapur / Ambedkar Nagar-Navin Nagar | LyfSkills directory: abacus and Vedic maths plus SSC / banking / police prep, 4.9 stars from 126 reviews. Ambedkar Nagar sits in the Kakadeo / Geeta Nagar belt. | Possible same or sister centre | Low |
| C | Gaurav Coaching Institute, Lal Bangla | UrbanPro: 33/E Shiv Katra Road, Lal Bangla. JEE/GATE, NEET/PMT, Java, AutoCAD, bank clerical, school maths 9-12. In person only, fees not listed, no reviews. | Probably a different business | Low |
| D | Instagram @gauravclasses.in (~175 followers, last visible post Feb 2022) and @gaurav_career_foundation (~1,600 followers; self-described since 1997; scholarships, boards, JEE/NEET, B.Com) | Location not shown | Unknown | Very low |

Not found: any listing explicitly placing a "Gaurav Classes" branch in **Geeta Nagar** or **Kalyanpur**; no official website; no official YouTube channel. The Facebook link to a Telegram channel and an app suggests they already push content through Telegram plus a third-party app (likely Classplus-type; unverified).

**"Kakade" = Kakadeo (confidence: high).** Kakadeo (Kaka Deo) is Kanpur's coaching hub (https://en.wikipedia.org/wiki/Kakadeo). Geeta Nagar is a locality within the Kakadeo belt (other centres list "O Block, Geeta Nagar, Kakadeo"), and Kalyanpur is a separate nearby locality. So the three "branches" may be three sites within a few km. Working assumption: Branch 1 Geeta Nagar, Branch 2 Kalyanpur, Branch 3 Kakadeo, to be confirmed by Shubh.

**Action:** Q1 in QUESTIONS-FOR-SHUBH.md asks Shubh to confirm with the client (name, branch addresses, courses). Do not hardcode candidate A's details into seed data.

### What candidate A suggests about the client (hypothesis, not fact)
- Small, local, word-of-mouth business: 100+ Justdial reviews, ~1k Facebook followers, 2011 founding.
- Mix of exam prep (CPO/CRPF/IBPS, i.e. SSC/bank/police) and school-level tuition (Accounts and Maths, i.e. commerce 11-12). Boards and classes unconfirmed; likely UP Board and CBSE.
- Fees: not publicly listed anywhere found. Do not invent. Receipts must support per-student custom fee plans.
- Review themes: only star ratings were seen (4.9 on both Justdial and LyfSkills). No review text retrieved, so no theme claims.

Sources: https://www.justdial.com/Kanpur/Gaurav-Classes-Next-Dr-Jha-Clinic-Near-Devki-Chauraha-Kaka-Deo/0512PX512-X512-130711125015-N5H6_BZDET , https://www.facebook.com/Gauravclass , https://discover.lyfskills.com/listing/140189 , https://www.urbanpro.com/kanpur/gaurav-coaching-institute-lal-bangla/9914706 , https://www.instagram.com/gauravclasses.in/ , https://www.instagram.com/gaurav_career_foundation/

## 2. Local context (Kakadeo market)
Kakadeo is crowded. PW has an offline centre for govt exams in Kanpur (https://www.pw.live/offline-centres/batches/govt-wallah/kanpur-up/kanpur-center-549521), Aakash is present (https://www.aakash.ac.in/kanpur-city), and local brands such as Vishnoi Classes show 4.8 stars from ~1,859 Google reviews (https://s3.collegedunia.com/institute/8986-vishnoi-classes-kanpur/google-reviews). A small institute competes on trust, personal attention and fee flexibility, not content volume. Implication: the app must feel like **"our own teachers, our own batches"**, not a PW clone. Parents want attendance and fee transparency; students want recorded classes, notes, DPPs and doubts.

## 3. Competitor / market analysis

### Student-facing platforms (PW, Unacademy, Vedantu, Allen)
Sourced from App Store review aggregates (Kimola summary, G2, Trustpilot; small samples, directional only): https://apps.apple.com/in/app/physics-wallah/id1641443555 , https://kimola.com/reports/unlock-insights-physics-wallah-app-user-feedback-report-app-store-in-156485 , https://www.g2.com/products/physicswallah/reviews . Unacademy, Vedantu and Allen were not individually scraped; their feature sets are well known and assumed similar to PW, so treat them as lower-confidence.

| Feature pattern (PW-style) | Students love | Students hate |
|---|---|---|
| Batch-centric home (enrolled batches, schedule, continue watching) | One place for everything; low friction | Too many batches; crowded batches |
| Live class + recording + chat | Never feel disconnected; recordings for revision | Crashes during live classes; lectures not showing |
| Notes / DPP PDFs per lecture | Notes tied to the lecture | Hard to find old notes |
| Doubt engine (ask, teacher/TA reply) | Fast answers | Slow or canned replies (generally reported for big apps) |
| Test series, rank, analysis | Rank and weak-topic analysis | Server load at test time |
| In-app offline download | Study on low network | **Missing/broken offline download is the most repeated complaint**; no resolution control; landscape-only; account-suspension grievances |
| Playback speed, quality | Speed control | No quality choice in some versions |

Takeaways for a local centre: (1) speed control, resume position and quality choice are table stakes; (2) **offline downloads are the gap big apps fumble and low-bandwidth students want**; (3) doubts and fee/attendance transparency matter more than marketing polish.

Permutations examined (these drive the SPEC): live vs recorded; batch-gated vs open content; free preview lectures; paid per batch vs per subject; test types (MCQ, subjective upload, timed, topic practice); parent view vs student-only; offline vs streaming-only; single vs multi-branch; WhatsApp-first vs app-first notifications; self-registration vs admin-created accounts; share-link access vs login-only.

### Coaching-management SaaS (what the centre could buy instead)
| Product | Positioning | Pricing (public info is thin) |
|---|---|---|
| Classplus | Branded mobile app + live classes for tutors; free Lite funnel, advanced tests on premium | No concrete price found. Third-party estimate Rs 15,000-50,000/yr (CodingClave; low confidence). https://www.getapp.com/education-childcare-software/a/classplus/ |
| Teachmint | Live-class tool grown into school/coaching management | Contact vendor; third-party estimate free basic, premium ~Rs 2,000-8,000/mo (low confidence). https://www.capterra.in/software/163105/teachmint |
| Edmingle | LMS for training businesses, plans by monthly active learners | Power plan Rs 29,999/mo (Edmingle's own blog). https://www.edmingle.com/blog/lms-pricing-in-india/ |
| Others (Graphy, Learnyst, white-label apps) | Not researched in depth | - |

Honest read: SaaS gives a branded app fast, but multi-branch ops, fee control and ownership of student data are weak or paid, and the cost is continuous. A custom build on free tiers is justified for **multi-branch admin + fees + attendance + owning the data**. It is NOT justified for live-class infrastructure: use YouTube Live / Google Meet links.

## 4. Hosting facts that shape the spec (from docs, as of search date)
- **Supabase Free:** 500 MB DB per project, 1 GB storage, 5 GB egress (org-wide), **50 MB max file size**, project **paused after 1 week of inactivity**, 2 active projects. https://supabase.com/pricing , https://supabase.com/docs/guides/storage/uploads/file-limits
- **Vercel Hobby:** limited to **non-commercial personal use**; commercial use needs Pro. https://vercel.com/docs/limits/fair-use-guidelines . A paying coaching centre is commercial. See Q2.
- **Cloudflare R2 Free:** 10 GB-month, 1M Class A / 10M Class B ops per month, **zero egress fees**. https://developers.cloudflare.com/r2/pricing
- **Cloudflare Stream:** NOT free. $5 per 1,000 min stored + $1 per 1,000 min delivered. https://developers.cloudflare.com/stream/pricing
- **Bunny Stream:** pay-as-you-go, storage from $0.01/GB-mo, delivery roughly $0.01-0.06/GB by region (Asia ~$0.03 standard), $1/mo minimum, free standard encoding. https://docs.bunny.net/stream/pricing
- **YouTube unlisted embed:** free, unlimited, adaptive streaming, but the link is shareable and has no DRM (common platform behaviour; no single source cited).

## 5. Gaps / not found
No fee list, teacher roster, review text, website, or confirmation of the Geeta Nagar/Kalyanpur branches. All to be gathered from the client directly (Q1).
