# CeeCee — Job Acquisition Assistant: Design Doc

2026-09-17 · @u_X2UAQTZWwdOMonCE2akWfQ

## Vision & Problem

CeeCee is a browser extension that acts as a job-acquisition assistant: it reads job postings as the user browses, scores them against the user's profile, and tracks the ones worth pursuing. The goal is to cut the time and guesswork out of mass-applying without turning into another job board.

**Who it's for:** people applying to multiple jobs at once (active job seekers, career switchers) who are already using LinkedIn, Indeed, Hacker News "who's hiring", or direct company career pages.

**Pains it addresses:**

- Applying to jobs is slow and repetitive, especially at volume
- Tracking which jobs have been applied to (and their stage) becomes unmanageable across tabs and sites
- It's unclear whether a given posting is actually a good match before investing time reading it
- It's unclear whether the applicant's skill-set matches what the target market is asking for
- Existing tools (LinkedIn Premium's AI features, hackajob, Jobright, CV Library) either don't work well or solve the wrong problem

## Objectives & Value Proposition

**Objectives:**

1. Track applications automatically, without manual spreadsheet upkeep
2. Surface whether the user's skill-set matches the market they're targeting
3. Score whether a given job is worth reading in full, before they read it
4. Shorten the time spent answering repetitive application questions

**Value proposition:** CeeCee turns "read 40 postings, guess which are worth it, lose track of what I applied to" into a single loop: browse → get a match score and rationale in seconds → track with one click → get help on the ones that matter. It competes on doing the narrow thing (extraction, scoring, tracking) well and locally, rather than being a job board with AI bolted on.

## Feature Scope

The original feature list is regrouped below by what unlocks the core loop first versus what layers on top of it.

**MVP — the core loop (must work end-to-end before anything else):**

- Settings: paste a Groq API key, stored locally
- Extract job info from a posting on manual trigger (user clicks the extension icon)
- Taxonomy layer: O\*NET seeding from target job titles, a curated seed of substitution groups and the entries O\*NET lacks, alias resolution, automatic promotion of terms seen in 3+ postings
- Compute a match score (keyword/alias overlap between the user's profile and the job's requirements, with partial credit for curated substitutes such as Azure for AWS) and an application verdict (pass/fail on hard requirements, combined with an 80% match-score threshold — see Hard Requirements & the Verdict)
- User profile settings: tools, credentials, methods, domain knowledge, education, YOE, clearances, target job titles
- Manual tracking: save a job I like, mark a job as applied, file jobs into user-created collections ("MLOps jobs", "dream jobs")
- A single list view of tracked jobs with the match score and application verdict visible

**Phase 2 — organization & reach:**

- Kanban board for interview stages (applied → phone screen → onsite → offer)
- Job-tailored cover letters and personal statements, delivered as an "Ask about this job" request box that also answers application-form questions
- Filtering/sorting in the job list; smart collections (a list backed by a saved filter rather than a manual pile)
- DB export, dark mode

**Phase 3 — coaching & application help:**

- Coach on skills often in demand but missing from the user's profile
- Surface which job types are converting for the user
- Company background checks (industry, stack, connections, controversies)
- Optional auto-tracking of jobs similar to the user's saved corpus
- Optional auto-tracking of jobs above a match-score threshold

**Phase 4 — stretch:**

- Interview prep: company research, skills quizzes from the job description
- Local LLM connection (for users who don't want to use a hosted API)
- Retrospective application analysis (which matched-score bands actually convert)

**Explicitly out of scope (for now):**

- Training a custom ML model — no model is being trained for this project; matching relies on deterministic keyword/alias overlap plus LLM extraction APIs, not a bespoke trained model
- Building CeeCee into a job board or ATS
- Auto-submitting applications on the user's behalf

## Architecture & Key Design Decisions

**Flow:** Content script reads the current page → Background service worker orchestrates extraction and calls the LLM provider → result is written to local storage → the popup UI renders the job card, match score, and tracker from the single response (see Merging the two passes).

**Decision — local-first, no mandatory backend.** All job data, the user's profile, and cached extractions live in the browser (IndexedDB). This avoids hosting/auth costs for an MVP and sidesteps sending resume/profile data to a server the user doesn't control. A sync backend is a later, optional addition (Phase 3+) for cross-device use, not a Phase 1 dependency.

IndexedDB comfortably handles the expected scale here: browsers typically grant an origin up to \~50–60% of free disk space, and a job record (title, description, extracted fields) runs 5–20KB, so even 10,000+ tracked jobs stays in the tens-of-MB range. Capacity isn't a reason to bring in a backend earlier — cross-device sync still is, later.

**Decision — extraction is content-agnostic, not per-site scrapers.** Rather than writing and maintaining CSS selectors per job board (LinkedIn, Indeed, Greenhouse, Lever, company career pages, etc.), the content script extracts the page's main readable content generically, then a deterministic pass matches known taxonomy terms and an LLM pass discovers unknown ones against a fixed JSON schema (see Taxonomy & Extraction). This is more resilient to site redesigns than selector-based scraping, at the cost of a small amount of latency and API cost per extraction — mitigated by caching.

**Two more general sources, and what's never read.** Many job sites embed a schema.org JobPosting for search engines; it's the site's own statement of the job, so when a page has one, its title, company, location, hours, contract kind, remote flag, posting date and salary are page facts that win a clash with the full read, as the page title does. It's one public standard, not a per-site scraper, and sites fill it unevenly, so a field is taken only when it's well formed (a London job's addressCountry of "US" is ignored when a city is given; an empty baseSalary is no salary). Boards also list the job's facts in a header beside the title (location, hours, hybrid or on-site, seniority, pay), which Readability drops as navigation-like; CeeCee reads the visible text of the block around the page's main heading, capped to header size, and gives it to the full read, which is how hybrid and seniority are found, and a salary quoted from it counts as grounded. Title parsing reads "Role @ Company" (Jobright) like "Role | Company". Finally, what a board shows about the person reading (their network, such as "Meet the hiring team" or "Insider Connection"; its match analysis, such as "85% GOOD MATCH"; their account) is removed from the page before anything is stored or sent to the model: it isn't the posting, it names other people, and it's the board's profile of the user.

**Decision — cache extractions by URL + content hash.** Re-visiting a posting, or a teammate visiting the same URL, should not re-trigger an LLM call. Cache is checked before any extraction call; this is also what keeps the "answer in under 5 seconds" metric achievable on repeat views. The popup's Re-extract button is the one way past it: it drops the stored read and asks the model again from scratch, while the job keeps its ID, so whatever is tracked about it (saved, collections, stage history) survives. Going further, the popup checks the tab's address against saved jobs as it opens and, on a match, shows the stored card at once without reading the page; the card says when the posting was read, and Re-extract is there if it may have changed. This only reads what the user already extracted, so it doesn't widen the "manually triggered" decision: the page itself is never read until they ask.

**Decision — match score is keyword overlap with curated substitutes, not semantic similarity; "application verdict" is a separate boolean.** The percentage a user sees is computed over the job's extracted terms in the hard categories (Tool, Credential, Method, Domain — after alias resolution). An exact or alias match earns full credit, as does anything that satisfies the requested term (SageMaker when the job asks for AWS, TypeScript when it asks for JavaScript); a match through a curated **substitution group** (the user lists AWS, the job asks for Azure) earns half credit; anything else earns none. There is still no embedding-based "close enough" scoring: companies typically filter on exact stack keywords, so inferred similarity would risk showing false confidence on skills the user doesn't actually have. Substitution is different in kind — an explicit, reviewable list of interchangeable alternatives, deterministic and recomputable like the rest of the taxonomy (see Substitution groups under Taxonomy & Extraction). Hard requirements (YOE, education, clearance, certifications) are evaluated separately as pass/fail and are not part of the percentage. Two scores are shown: the **required score**, over everything outside the posting's preferred / nice-to-have sections, and the **overall score**, over everything including them. A term named in both counts once, as required. The **application verdict** is a boolean, true only when all hard requirements pass AND the required score — substitutes included at their partial weight — is ≥ 80%; nice-to-haves never count against it, consistent with a preferred hard requirement never gating. With fewer than three required terms recognized, the score is shown but no verdict is given — "100%" over two terms says little about fit — except that a failed hard requirement is still a "no". The UI shows both: the score (with which keywords matched, which were met only by a substitute, and which were missed) and the verdict (with which hard requirement, if any, failed it).

**Decision — extraction is lossless; the taxonomy is a derived layer.** Skill terms are stored verbatim at extraction time with no vocabulary filtering, and resolution to a canonical taxonomy entry happens at scoring time. Scores are therefore recomputable rather than frozen, so growing the vocabulary re-scores the whole corpus consistently instead of splitting history into before and after. This is the design decision the market-analysis and coaching features depend on; Taxonomy & Extraction covers it in full.

**Decision — pluggable LLM provider layer.** The extraction, scoring, and writing calls all go through one provider interface. Default provider is Groq for MVP; the interface leaves the door open for Ollama (local), Claude, and OpenAI as alternate providers without changing the rest of the app.

**Decision — cross-browser by construction, Chromium-first by priority.** Nothing in the stack is browser-specific: Readability, Turndown, Dexie and IndexedDB are plain JS/standard web APIs (the "Mozilla" in Mozilla Readability is the publisher, not a Firefox dependency). WXT builds Chromium and Firefox targets from one codebase, so shipping one first and adding the other later is a build-target and testing change, not a rewrite. Two rules keep it that way: route browser API calls through WXT's abstractions rather than calling `chrome.*` directly, and don't build MVP features on an API that exists on only one side. The known divergences are the background layer (Chromium service worker vs. Firefox non-persistent background script, which WXT abstracts) and the side panel (`chrome.sidePanel` vs. Firefox's `sidebarAction`, which have no shared API). Keeping the MVP to the popup and options page avoids the side-panel split entirely until it's worth solving.

**Decision — one shared look, with light and dark themes.** Every page imports one stylesheet of tokens (colours as light/dark pairs, radii, spacing) and shared controls: round buttons, pills, cards, segmented controls and score rings. Pages add only their own layout. The popup reads top to bottom as title and company; the job's facts as pills (seniority, contract, hours, arrangement, location, then salary and visa sponsorship, which stand out); two rings for the required score and the score with nice-to-haves, coloured green at the verdict threshold, amber within 20 points of it, red below; what the company does; and the posting's skills sorted into Matched, Equivalent experience (met by a substitute or by a product that includes it) and Missing, with nice-to-haves outlined in the same groups and hard requirements as pills in Matched or Missing. Settings puts the profile in its own column beside target jobs, LLM settings, vocabulary and backups. The theme follows the system unless the user picks light or dark with the toggle in each page's header; the choice is a per-browser preference kept in localStorage, which every CeeCee page shares and can read before drawing, so no page flashes the wrong theme.

**The full read also returns the contract type, the industry and a one-line company summary.** Prompt version 3 splits contract type (permanent, contract, temporary, internship, freelance) from hours (full- or part-time), which postings state separately and the card shows as separate pills, and adds the employer's industry and one sentence on what it does. The summary is the model's words, not a quote, so unlike title, company, salary and visa sponsorship it isn't grounded against the posting; it describes, and nothing is scored or filtered on it. Saved postings gain these fields the next time they are extracted.

**Contract details: IR35 status and contract length.** Prompt version 4 asks for both. IR35 status (inside or outside) is grounded like visa sponsorship: it stands only if its evidence is in the posting. Because UK postings state it in a few fixed phrasings ("outside IR35", "IR35 status: inside"), CeeCee also reads it with its own rule, so it's known without a Groq key and the full read's answer is preferred when it has a grounded one; a posting naming both ("inside or outside IR35") states neither. Contract length is the posting's own phrase, grounded like salary, plus the model's reading of it in months (the shortest end of a range) for display ("6 months", "1 year"); its phrasing varies too much for a rule. The job list can filter by IR35 status, and search finds both. Neither affects the match score: they describe the terms, not the fit.

**Decision — writing help is a request box, and it sends the posting and the profile's keywords.** Rather than a fixed cover-letter generator, the popup's "Ask about this job" takes any request — "write a cover letter", "answer: why do you want to join us?", a question pasted from the application form — with suggestions for the common ones and an optional limit in words or characters. The model gets the request plus everything extracted from the page: title, company, the card's details, the posting's own words for its hard requirements, the required and nice-to-have skills, and the posting text. It also gets the keyword lists from the user's profile (target roles, skills and tools, methods, domain knowledge, credentials, fields of study, clearances, target industries), because a cover letter that can't say what the applicant knows is mostly placeholders. Nothing else from the profile is sent, and extraction still sends only the posting; Settings says exactly that. Keywords say what the applicant knows, not where or how, so the model may claim listed skills (favouring those the posting asks for), must never claim an unlisted one even when the posting requires it, and leaves a short [bracketed placeholder] wherever an employer, project, result or other personal detail belongs. A length limit is checked rather than trusted: an answer over it gets one request to shorten it, sending the answer alone rather than the posting again so the retry stays inside Groq's per-minute token budget, and an answer still over is shown with a warning, never cut mid-sentence. The popup closes when the user clicks the page to paste, so the request and answer are kept per job (the latest one only) and come back when the popup is opened on that job again.

**Decision — the user supplies their own API key.** The key is pasted into settings and stored locally, consistent with the no-backend decision. This is an onboarding cost and a barrier for non-technical users, accepted for now. Handling inference on behalf of users is a later-phase possibility that would require revisiting the no-backend decision; the provider interface should not assume the key is always user-held.

**Decision — extraction is always manually triggered.** The user clicks the extension icon on a posting they are looking at. This keeps the manifest to `activeTab` rather than broad host permissions, which simplifies Chrome Web Store review and avoids asking users to justify an extension that reads every page they visit. It also removes the need to detect whether an arbitrary page is a job posting, and spends no API calls on pages that aren't. Automatic triggering on known job boards remains possible later, but it widens permission scope — which forces re-review and re-consent from installed users — so it is not a change to make casually.

**Decision — Dexie migrations are append-only.** `version(N).stores({...})` blocks are declared from v1 and a shipped version block is never edited, only added to; Dexie replays them in order, so editing an old block corrupts upgrades for existing installs. `.upgrade()` is reserved for backfills that need real work. The derived-data design limits the blast radius: `scores` never needs migrating because it can be rebuilt from stored raw terms, so only `jobs`, `applications`, `collections` and `answer_library` hold anything irreplaceable.

**Decision — every failure degrades to something actionable.** Five states, each with a distinct response: **no API key** is treated as a setup step surfaced on first use, not an error mid-extraction; **network failure** shows the cached extraction if one exists and a retry affordance otherwise; **rate limiting** gets one automatic retry with backoff and then an explicit message rather than silence; **malformed LLM output** is caught by schema validation, retried once, then degrades to a "couldn't read this page" state with manual entry available; **partial extraction** is never written as though complete — low `extraction_confidence` is visible on the job card rather than hidden. The rule is that the popup never degrades to a spinner or a blank state.

## Tech Stack & Tool Choices

| Layer | Choice | Why |
| --- | --- | --- |
| Extension framework | WXT (Vite-based, Manifest V3) | Modern DX, hot reload, first-class React + TypeScript support, cross-browser (Chrome/Edge/Firefox) build output from one codebase, over hand-rolled MV3 boilerplate or the less-actively-maintained Plasmo |
| UI | Vanilla TypeScript + WXT's HTML/CSS/JS template (no UI framework) | No new mental model to learn beyond HTML/CSS/JS. Trade-off: the Phase 2 kanban board will need more manual DOM code than a framework would give for free — acceptable cost for staying simple now. |
| Local storage | IndexedDB via Dexie.js | Structured queries (filter tracked jobs, look up by URL) that `chrome.storage` alone doesn't give cleanly; stays entirely client-side |
| Content extraction | Mozilla Readability + Turndown | Readability isolates the main article/posting content agnostic of site layout; Turndown converts to Markdown, which is cheaper and more reliable for the LLM to parse than raw HTML |
| LLM provider | Groq API by default, behind a provider interface | Fast inference for a snappy extraction/scoring loop; the interface leaves room for Ollama (local), Claude, or OpenAI as alternate providers. The model is a free-text setting passed through unchanged, because Groq's catalogue changes on its own schedule; blank falls back to a default, and model IDs Groq has retired are mapped to its recommended replacement |
| Taxonomy seed data | O\*NET Technology Skills + Skills/Knowledge/Abilities/Tools, preprocessed and bundled with the extension | Public-domain US government data covering \~900 occupations across all industries, with Hot Technology and In Demand demand signals. Bundled rather than called live: the Web Services API needs credentials, and any key shipped in an extension is readable by anyone who installs it. Also keeps setup offline-capable and deterministic. Licence/attribution terms to be confirmed before shipping. |
| Embeddings (not in MVP) | Not used | Match score is keyword/alias overlap plus curated substitution groups, not semantic similarity (see Architecture). Kept as a possible option for the Phase 3 "similar jobs" auto-tracking feature only if keyword overlap proves too blunt there. |
| Testing | Vitest (unit) + Playwright (e2e against real job board pages) | Extraction correctness needs testing against actual page structures, not just mocked HTML |

No model training or ML pipeline is needed for this project — matching and extraction lean on hosted LLM calls plus deterministic keyword/rule-based scoring, not a custom-trained model, so there's no training data or model-serving infrastructure to stand up.

## Data, Job Schema & Matching Approach

**Job record (extracted per posting):** title, company, location, employment type, seniority, salary range, source URL, source platform, posted date, raw description, hard requirements (YOE, education, certifications, clearances — each stored as a minimum/preferred range, see Hard Requirements & the Verdict), extracted terms (stored verbatim with character offset and source section — see Taxonomy & Extraction), extraction confidence, extraction timestamp.

**User profile:** skills and tools, credentials, methods, domain knowledge, education, years of experience, clearances, target job titles, target industries — entered as free text with autocomplete against the taxonomy, editable anytime. Onboarding presents the full form but almost every field is optional — the user is never forced to disclose anything, and blank fields make the corresponding requirements unevaluable rather than failed. Target job titles are the one field that materially affects setup, since they drive the initial taxonomy seed.

**Alias mapping, substitution and vocabulary:** handled by the versioned taxonomy layer described in Taxonomy & Extraction — seeded from O\*NET against the user's target occupations plus a curated seed of substitution groups, grown automatically by promoting terms seen in 3 or more postings, and applied to stored raw terms at scoring time rather than at extraction time.

**Evaluation dataset:** no training data is required since no model is being trained. A small benchmark of \~50–100 real postings with hand-labeled expected extractions (and expected match scores against a couple of sample profiles) is needed to validate extraction accuracy and catch regressions as prompts/schemas change.

**User data:** a small amount of voluntarily-provided profile information (skills, YOE, etc.) — no resume file parsing is assumed for MVP; that's a natural Phase 2/3 addition once the schema is stable.

## Taxonomy & Extraction

The taxonomy is a versioned, derived layer sitting over losslessly-stored raw terms. That split is the central design decision here: it means growing the vocabulary later recomputes history consistently instead of invalidating it.

**The failure mode this avoids.** A closed-vocabulary system that filters at extraction time destroys every term outside the pool at write time, so vocabulary added later can never be applied to jobs already seen. That creates a permanent discontinuity between pre-change and post-change records, and it forces the user to know the market before they can track it. Nothing here is gated on the pool.

**Lossless extraction.** Every skill-like term is stored verbatim as it appeared in the posting (`k8s`, `React.js`), with its character offset and the section it came from. The taxonomy plays no role at extraction time. Resolution to a canonical entry is a separate, nullable step: unresolved terms simply sit in the record until the taxonomy catches up, then resolve on the next recompute.

**Scores are recomputed, never frozen.** A match score is a function of (stored raw terms × taxonomy version), not a stored fact. Matching is deterministic string/alias comparison with no model call, so re-scoring the whole corpus is a local pass over IndexedDB measured in milliseconds. When the taxonomy grows — or the user adds a skill to their profile in month 6 — every job is re-scored under the same version, keeping the corpus internally consistent. Each score carries the `taxonomy_version` it was computed under.

**Category set.** One schema for every profession; profession-specificity lives in the data, not the structure. Per-profession schemas would break career switchers (an explicit user segment), require classifying a job's profession before extraction could run, and multiply maintenance. The structure below is universal — only its contents differ by field.

| Category | Covers | Examples |
| --- | --- | --- |
| Tool | Software, systems, equipment | Kubernetes, AutoCAD, Epic EHR, MIG welder |
| Credential | Certifications, licences, clearances | AWS Solutions Architect, RN license, CPA, SC clearance |
| Method | Methodologies, practices, standards | Agile, Six Sigma, HACCP, IFRS |
| Domain | Knowledge areas | Machine learning, computer vision, causal inference, tax law, paediatrics |
| Interpersonal | Working and communication expectations | Stakeholder management, client-facing communication |

Language, framework, platform and cloud collapse into Tool with an optional `subtype`, since they don't score differently — the distinction is display sugar ("you're missing 2 languages and 1 cloud platform"), and subtype is a property of the taxonomy entry rather than something extraction has to decide. Credential is the vocabulary that hard requirements are expressed in; hard requirements stay structurally separate as the pass/fail gate they already are.

**Tool is for named entities; Domain is for bodies of knowledge.** PyTorch, AWS and W&B are Tools — proper nouns, which makes them easier to extract, easier to alias, and the category O\*NET seeds directly. Machine learning, computer vision, time-series and causal inference are Domains: real requirements that tie to no named product, and which need more alias entries because they are written many ways.

**Domain is flat — no parent/child relation.** "Computer vision" does not partially match a profile that says "machine learning": a broad area does not satisfy a specific one or vice versa, and substitution groups (below) are sets of peers, never a hierarchy. The one parent/child relation in the taxonomy — "satisfies" links, below — never involves Domains: it covers products and their components, languages and their supersets, and methods and their frameworks, where the link is a fact rather than a judgement about how knowledge areas nest. Precision comes from data entry instead: profile autocomplete suggests specific subdomains when a broad term is typed, which makes the profile sharper without introducing a hierarchy to populate or a "close enough" match rule.

**Only the Interpersonal boundary affects the score among categories.** Tool, Credential, Method and Domain are all inside the scoring set, so filing a term under Method rather than Domain changes which heading it appears under in the UI and nothing numerically. Only the line between Interpersonal and everything else needs to be drawn tightly. The working test: Method is a prescribed way of working an organization adopts ("we're an Agile shop", "we're HACCP-certified"); Domain is a body of knowledge a person holds. Substitution group membership, by contrast, does change the number, which is why groups are curated and reviewable rather than inferred.

**Scoring uses categories, or the percentage is meaningless.** If `communication skills` and `fast-paced environment` land in the same bucket as `Kubernetes`, they inflate the denominator and the 80% verdict threshold stops meaning anything. The headline score is computed over the hard categories (Tool, Credential, Method, Domain) only.

**Substitution groups.** Some terms are interchangeable alternatives rather than the same thing: AWS, GCP and Azure; PyTorch and TensorFlow; Qdrant, Weaviate and Pinecone. A user with AWS experience is a credible candidate for an Azure role in a way that a user with no orchestration experience is not for a Kubernetes role, and exact-only matching scores the two cases identically. The taxonomy therefore distinguishes three relations between terms:

| Relation | Example | Credit |
| --- | --- | --- |
| Alias — the same thing | `k8s` → Kubernetes | Full |
| Satisfies — a component or superset of the requested term | SageMaker for AWS, TypeScript for JavaScript | Full |
| Substitute — members of one substitution group | Azure for AWS, Pinecone for Qdrant | Half (0.5) |
| Unrelated | — | None |

A group is a flat set of peers within a single category, not a tree; one-way implication is modelled separately (see Satisfies links). An entry may belong to more than one group (Elasticsearch is both a search engine and a vector store). Group changes bump the taxonomy version and re-score the corpus, exactly like vocabulary growth.

*Granularity is the whole game.* The test for putting X and Y in a group: a hiring manager who asked for X would accept Y with weeks, not months, of ramp-up. Cloud providers, deep-learning frameworks and vector databases pass. "Databases" fails — Postgres, MongoDB and Redis are not interchangeable — and splits into relational, document and key-value. "Programming languages" fails outright. Groups that are too broad inflate every score and quietly break the 80% threshold, which is the false-confidence failure the scoring decision exists to prevent.

*Scoring is per requirement, not per term.* Postings routinely list alternatives ("AWS, GCP or Azure"), and scoring each term independently would under-credit a user who has one of them (1 + 0.5 + 0.5 out of 3). So before scoring, the job's terms that share a group within the same section collapse into a single requirement. That requirement earns full credit if the user has any member the job named (or something that satisfies one), half credit if the user has only a group member the job didn't name (or something that satisfies one), and nothing otherwise. This deliberately ignores the rarer "both PyTorch and TensorFlow" phrasing: a user who knows one of two interchangeable tools is close enough to the other that splitting the requirement isn't worth detecting the phrasing. Requirements met only by a substitute are shown as such on the card ("Azure — ≈ you have AWS"), never folded silently into the matched list.

*O\*NET's software categories are not substitution groups.* They were checked and are unusable for this: AWS is filed under "Data base user interface and query software", Azure under "Development environment software" and Google Cloud under "Cloud-based management software", while vector databases are absent entirely. They remain display-only `subtype` values, as before.

**Satisfies links.** Platforms are asked for by name ("AWS", "Azure", "Databricks") but experience is usually listed by service ("SageMaker", "EC2", "Azure Data Factory"). An entry can therefore name the entries it *satisfies*, and a user who lists it fully meets a requirement for any of them: SageMaker counts as AWS. The same one-way implication covers more than product components — a superset satisfies what it contains (TypeScript → JavaScript, PySpark → Apache Spark), a framework satisfies its practice (Scrum → Agile), and a tool can satisfy a method it embodies (Terraform → Infrastructure as code). It never involves Domains. The relation is followed upward through any number of levels, and composes with substitution at most once — SageMaker against an Azure requirement goes SageMaker → AWS (satisfies, full) → Azure (substitute, half) for half credit. It does not run downward: listing AWS earns nothing toward a SageMaker requirement, since experience with a platform says little about any particular service on it. An entry can satisfy more than one other (EKS satisfies both AWS and Kubernetes). A member of a substitution group never satisfies another member of the same group, since that would offer full and half credit for the same pair.

Unlike substitution, a satisfies link is a fact rather than a judgement call, so the LLM's proposed link is applied automatically at promotion when the target is already in the taxonomy, and the user can remove it. The curated seed covers the major platforms' services, languages and frameworks up front.

**Seeding from O\*NET.** At setup the user enters a few target job titles; CeeCee matches them to the closest O\*NET occupations and aggregates those occupations' technology skills — including the Hot Technology and In Demand designations, which flag what employers most frequently ask for — into a starting taxonomy. This scopes the initial vocabulary to the user's actual market rather than dumping a generic 30,000-skill list on them, and it works outside tech: O\*NET covers roughly 900 occupations across every industry. O\*NET's per-occupation technology lists cover software and tools only, so the separate Skills, Knowledge, Abilities and Tools elements are pulled to seed the non-Tool categories — which matters most for professions where software is a small part of the picture.

**Curated seed alongside O\*NET.** O\*NET supplies no substitution groups, lags fast-moving tooling (no vector databases), and names tools in ways postings don't ("Amazon Web Services AWS software", "IBM Terraform"). A hand-reviewed seed file, bundled with the extension the same way as the O\*NET snapshot, fills all three gaps: roughly a hundred substitution groups for common families (cloud providers, deep-learning frameworks, vector databases, relational databases, data warehouses, infrastructure-as-code, CI/CD, container orchestration, BI tools, agile frameworks, and so on), the entries those groups need that O\*NET lacks, satisfies links (SageMaker → AWS, TypeScript → JavaScript), and aliases mapping O\*NET's names to the forms postings actually use. It is drafted with LLM help, reviewed by hand, committed, and covered by regression tests, so its contents are as deterministic as the matching that uses them. It deliberately omits the broadest domains — artificial intelligence, data science, data analysis, statistics, software engineering — which nearly every technical posting names in passing; with only a handful of scored terms per posting, each one missing from a profile cost a large share of the score without saying anything about fit. Curated entries dropped from a later seed version are demoted to candidates rather than deleted.

**Growth by automatic promotion.** Every extraction contributes candidate terms. An unrecognized term is recorded with an occurrence count, and once it appears in 3 or more distinct postings it is promoted into the active taxonomy automatically, with the LLM proposing a canonical form, alias links, substitution group membership and what it satisfies (if anything) at promotion time only. Joining an existing group is applied automatically; a *new* group is only proposed and waits for the user to accept it, because a bad group inflates scores silently, where a bad alias or category does not.

*How promotion runs.* It happens during the extraction whose posting takes a candidate to the threshold, so that card already reflects what was learned, within its own time budget; a failure leaves candidates as they are, to retry on the next extraction. All due candidates go in one model call, with passages from the postings that mention them and the existing groups. The model may also answer that a candidate is another name for a term the vocabulary already has — it is then folded in as an alias and saved jobs are repointed — or that it isn't a skill at all, which puts it on a **never-learn list**. That list starts with the broad domains the curated seed omits, so promotion can't quietly bring them back, and the user can edit it. Every decision is checked against the same rules the curated seed is tested on — groups hold one category and never domains or interpersonal terms; satisfies links never involve domains, the entry itself, or a member of its own group; every name must resolve to a real entry — and whatever fails a check is left out rather than guessed at. Afterwards saved jobs are re-matched and re-scored. Settings lists proposed groups to accept or reject and learned terms to remove; removing one demotes it to a candidate and adds it to the never-learn list, so it isn't simply re-learned. The user doesn't have to wait for the threshold either: *Add a term* puts a term in the vocabulary immediately with the category they choose (no model call; a matching candidate is promoted in place so postings already counted keep pointing at it, and a name already belonging to a term is refused rather than duplicated), and *Learn now* runs the normal promotion on a chosen candidate before its third posting. The threshold is a flat count rather than relative to corpus size: specialized, legacy and emerging technologies are low-frequency by nature, and a relative threshold would systematically suppress exactly the signal the market analysis exists to surface.

This loop is what removes the burden of knowing the market in advance. If the user is browsing platform engineering roles and Pulumi appears across their postings, it enters their taxonomy on its own and surfaces in the Phase 3 coaching feature as an in-demand skill they're missing. The corpus is the market analysis — and it's scoped to the jobs they are actually looking at.

**Profile entry is free-text, not pool-picking.** The user types; autocomplete nudges toward canonical forms; anything unrecognized is accepted and stored raw, becoming a candidate like any other. The user is never blocked by gaps in the vocabulary.

**Groups are user-editable.** Interchangeability is partly a judgement call, so Settings lets the user move a term between groups, merge or split groups, accept or reject proposed ones, and add or remove satisfies links ("Postgres and MySQL aren't equivalent for the roles I want"). Edits are stored with `source: user` and win over curated and LLM-proposed membership, and like any group change they trigger a re-score.

**Extraction pipeline.**

1. **Segment.** Readability and Turndown preserve headings, so the posting is split into Requirements / Nice-to-have / Responsibilities / About / Benefits before extraction. This yields required-vs-preferred for free and stops keywords being harvested out of the benefits blurb.
2. **Deterministic pass.** Every term already in the taxonomy (canonical forms and aliases) is found by exact string matching, longest-match-wins so `machine learning` doesn't fragment into `learning`. No model call, fully reliable.
3. **LLM discovery pass.** The model's only job is finding terms not already known — not normalizing, not categorizing. Combining those jobs is what tempts a model to rewrite `k8s` into something it prefers or invent a plausible-sounding skill.
4. **Span grounding.** Each returned term must be a verbatim substring of the input with a character offset, verified programmatically; anything that fails is dropped before storage. This removes hallucination structurally rather than by prompt instruction, and the offsets are reused to highlight matches in the UI.
5. **Categorize and group at promotion, not per job.** A term's category and substitution groups are properties of the term, so classification happens once per promoted candidate — dozens of calls total, not one per extraction. Seeds arrive pre-categorized (O\*NET technology entries are Tools by construction), and the posting context that surfaced a candidate disambiguates most cases.

Reliance on the least reliable component shrinks with use: as the taxonomy fills out, more of each posting is resolved by step 2 and less by step 3.

**Merging the two passes.** Each pass's output is kept as its own layer and the job record shown everywhere is derived from them by one pure merge function, rather than one pass overwriting the other:

- *Rule-based layer* — never stored as such for terms: the deterministic matcher re-runs over the stored description whenever needed, since it's cheap. Fields read from the page (title, company, location, posted date) are stored, because the page isn't.
- *LLM layer* — stored as returned (after schema validation) under the job, with the content hash, prompt version and model that produced it. This is the extraction cache: a posting whose content hash and prompt version match its stored LLM layer never calls the model again. The prompt version is part of the key because a read from an older prompt lacks whatever was asked for since (work arrangement and visa sponsorship were added in version 2), so saved postings pick new fields up the next time they're extracted.
- *User layer* — reserved for manual corrections later; it will sit on top (user > LLM > rule-based).

Because the merge is pure, any taxonomy change (promotion, a seed update, a new target job) re-matches every stored description and re-merges it with its stored LLM layer before re-scoring — no model calls — so vocabulary learned later reaches postings saved earlier.

*Flow.* Clicking Extract runs the rule-based pass, the LLM pass (when an API key is set and the cache misses), the merge, the save and the score, and returns once: the popup waits and shows the whole card at once rather than updating in place. The model call has a time limit; if it fails or runs out, the card still shows the rule-based result with a note saying the full read didn't complete. If the user closes the popup mid-wait, the background worker still finishes and saves, and extracting again hits the cache. A result whose content hash no longer matches the stored job (the posting was re-extracted with different text meanwhile) is discarded rather than merged, and concurrent requests for the same job share one call.

*Clash rules.*

| Clash | Rule |
| --- | --- |
| Both passes find the same span | Keep one — the rule-based term, already resolved |
| LLM span inside a rule-based span | Drop the LLM term |
| LLM span contains a rule-based span ("Apache Spark Streaming" around "Apache Spark") | Keep both: the inner term resolves and scores, the outer one is stored unresolved and can be promoted later |
| Spans cross partially | Drop the LLM term — usually a tokenization disagreement, not a new term |
| LLM term not found verbatim in the description | Drop it (span grounding); many drops lower extraction confidence |
| LLM term matches a taxonomy entry the matcher skipped for case ("spark" in lowercase) | Resolve it — case sensitivity exists because the matcher lacks context, and the model has it |
| Section of an LLM term | Always from segmentation, by offset; the model never labels sections |
| Title, company or location differ between passes | Rule-based wins, the LLM fills only blanks; the disagreement is shown in the extraction details and lowers confidence. Because the page wins, the rule reads a company only where it's unambiguous: after a pipe ("Role \| Company \| Site"), never after a dash, which is as often part of the role ("Machine Learning Engineer - Computer Vision") and whose order boards disagree on. A title left holding the company ("Data Scientist - Acme", "Acme – Data Scientist") is trimmed once the company is known |
| Fields only the LLM provides (salary, employment type, seniority, work arrangement, visa sponsorship) | From the LLM; salary and the visa-sponsorship quote must appear verbatim in the posting, seniority and work arrangement may be inferred |
| Two values for one hard-requirement dimension | Keep the most lenient minimum; certification and clearance sets are unioned |
| A hard requirement's minimum whose evidence quote sits in a preferred section | Demoted to preferred |

Unresolved terms the LLM finds are recorded as candidates. A candidate's occurrence count is the number of saved jobs that mention it, counted from the jobs themselves rather than incremented, so re-extracting a posting never counts it twice.

**Schema sketch.**

```
TaxonomyEntry
  id, canonical_name, category, subtype?
  aliases[]                 # surface forms that resolve here
  group_ids[]               # substitution groups; multiEntry index
  satisfies_ids[]           # entries this one fully satisfies; never Domains
  case_sensitive?           # for names that are also ordinary words (Spark, React)
  source: onet | curated | promoted | user
  status: active | candidate
  occurrence_count, first_seen_at
  demand_signal?            # e.g. O*NET hot-technology flag
  version_added

TaxonomyGroup
  id, name, category        # one category per group
  source: curated | llm | user
  status: active | proposed # proposed groups don't score until accepted
  version_added

JobRecord.extracted_terms[]
  surface_form              # verbatim, always stored
  char_offset               # grounding + UI highlight
  section: required | preferred | responsibilities | other
  resolved_entry_id?        # nullable by design
```

Candidates live in the same table as active entries behind a status flag, so promotion is a status change rather than a migration.

## Hard Requirements & the Verdict

Hard requirements gate the application verdict, so the comparison has to be specified precisely. Postings almost always express them as a range rather than a threshold — "3-5 years", "Bachelor's required, PhD preferred" — so the model is a range, not a single value.

**Every hard requirement is `{ dimension, minimum, preferred }`, both nullable.** The nullability does the work:

| Posting says | minimum | preferred |
| --- | --- | --- |
| "5+ years" | 5 | null |
| "3-5 years" | 3 | 5 |
| "Bachelor's required, PhD preferred" | bachelor | doctorate |
| "Master's preferred" | null | master |
| (nothing stated) | null | null |

A null minimum never gates, so "a preferred requirement never gates the verdict" falls out of the data model rather than depending on remembering to check which section the text came from. Not gating isn't the same as being met, though: a preferred-only requirement the user doesn't meet is "short", shown with what's missing, and one the profile doesn't speak to is unevaluated, never passed. (Treating "doesn't gate" as "pass" once showed a preferred SC clearance as matched for someone who'd said nothing about clearances.) Segmentation still helps extraction *find* these, but it is no longer load-bearing for correctness.

**Four outcomes per requirement, plus "can't tell":**

| Comparison | Result |
| --- | --- |
| Below minimum | Fail — gates the verdict |
| At or above minimum, below preferred (or no preferred) | Pass |
| At or above preferred | Pass, exceeds |
| No minimum, below preferred | Short — a nice-to-have the user lacks; shown as missing, never gates |
| The profile doesn't say | Unevaluated |

The verdict only ever consults the first row. The third feeds the UI ("meets all requirements, exceeds preferred on 2 of 3") and gives the Phase 3 retrospective a sharper variable than a binary.

**Two comparison mechanisms.** *Ordinal* dimensions (YOE, education) compare on a scale; education uses a fixed ladder of `none < high_school < associate < bachelor < master < doctorate`. *Set membership* dimensions (certifications, clearances) are held or not held — minimum is a required set, preferred a nice-to-have set.

**Clearances are levels within a country.** A clearance requirement is a set, but each member is compared by level within its scheme: UK (BPSS < CTC < SC < eSC < DV < eDV), US (Public Trust < Confidential < Secret < Top Secret < TS/SCI), NATO (Restricted < Confidential < Secret < COSMIC Top Secret) and UK police vetting (NPPV1–3). Holding a higher level meets a lower one (DV meets SC); across schemes nothing compares, and a name outside them is compared as a name. Names are normalized by level on the way in ("Security Check (SC) clearance" → SC). Two more rules keep clearance honest. A clearance the candidate must *hold* is a hard requirement; one the posting only asks them to be *eligible for* (mostly a matter of nationality and residency) is recorded separately as clearance eligibility, shown as a warning pill and never scored. And because an empty clearances field means "not provided", the profile has an explicit "I don't hold any security clearance": with it, a required clearance fails the verdict and a preferred one is short, instead of both going unchecked.

**Degree level and field of study are separate.** "BSc in Computer Science" is an ordinal level plus a Domain term. The level gates the verdict; the field flows through normal taxonomy matching into the match score. Conflating them produces false fails for people with the right level in an adjacent field.

**Scoped YOE is stored but does not gate, for now.** "3+ years with Kubernetes" needs per-skill years in the profile, which is a heavy onboarding ask. Consistent with lossless extraction, scoped requirements are extracted and stored but shown as informational rather than applied to the verdict; only global YOE gates in the MVP. When per-skill years are added to the profile later, a recompute makes every historical job benefit — the same property the taxonomy design has.

**Unfilled profile fields make a requirement unevaluable, not failed.** Because profile fields are optional, a requirement on a dimension the user left blank is neither pass nor fail. Failing it punishes users for withholding data; passing it produces false confidence in the exact number they rely on. The verdict is computed over evaluable requirements only and carries an `unevaluated[]` list alongside it, so the UI can show "Yes — but you haven't told CeeCee your education level." That doubles as the most natural prompt to fill in a profile field, at the moment it actually matters, rather than a nag during onboarding.

## Database Schema

Three things are kept structurally separate because they have different lifecycles: the **job posting** (objective, extracted, dedupable — the same posting is the same regardless of who is looking at it), the **application** (personal, stateful, with its own timeline), and **collections** (the user's own way of organizing jobs).

**Decision — the job ID is opaque and stable, not derived from the URL.** `job_id` is a UUID/nanoid. The normalized-URL hash is the natural dedup key, but it lives in a separate `job_sources` lookup that points at the job rather than being the primary key. Dedup will get smarter later — the same role posted on LinkedIn and on the company's own careers page is one job at two URLs — and if the primary key were the URL hash, improving dedup would mean rewriting every foreign key in every table. With an opaque ID, merging two records is a repoint. Same principle as the lossless/derived split: whatever everything else joins on stays immune to changes in how it is computed.

**Entities:**

| Table | Holds | Notes |
| --- | --- | --- |
| `jobs` | The posting: title, company, hard requirements, first seen | Overwritable by re-extraction without touching user data |
| `job_sources` | URL hash, platform → `job_id` | Many URLs can point at one job; this is where dedup happens (see below) |
| `extracted_terms` | Verbatim term, offset, section, nullable `entry_id` | Conceptually a child of `jobs`; see storage note below |
| `taxonomy_entries` | Canonical name, category, status, occurrence count, group IDs, satisfies IDs | Active and candidate entries in one table (see Taxonomy & Extraction) |
| `taxonomy_groups` | Substitution group: name, category, source, status | Entries reference groups by ID, many-to-many; added in a new Dexie version block |
| `scores` | Match score, verdict, `unevaluated[]`, `taxonomy_version` | Own table so a version bump can truncate and rebuild it |
| `collections` | User-created list: name, sort order, and `filter_json` for a smart collection | A null `filter_json` is a list filled by hand; a set one makes the list a saved query |
| `collection_items` | `job_id` + `collection_id` + added timestamp | Join table — a job can be in many lists at once |
| `applications` | `job_id`, current stage, applied timestamp | Zero-or-one per job |
| `application_events` | Stage transitions with timestamps | The source of truth for stage history |
| `application_questions` | Question text per application, link to answer used | What this specific application asked |
| `answer_library` | Normalized question, reusable answer, reuse count | The asset behind Objective 4 |
| `user_profile` | Single row: skills, credentials, YOE, target titles | Drives taxonomy seeding and scoring |

**Dedup is deliberately minimal.** Duplicate jobs are a cosmetic annoyance in a personal tracker, not a correctness problem, so this gets two deterministic rules and nothing more: canonicalize the URL (strip tracking params, lowercase host, drop fragment and trailing slash), and compare an exact hash of the normalized description scoped to the same company. Both run at write time and neither can produce a wrong merge. Platform job-ID parsing, JSON-LD identifiers, fuzzy company+title+location matching and LLM adjudication are all deferred until duplicates actually become annoying in practice. Because `job_id` is opaque, adding any of them later changes how `job_sources` is populated rather than requiring a migration.

**Collections are a join table, not a field on the job.** A job belongs to many lists simultaneously ("MLOps jobs" and "dream jobs"), so it cannot be a column. This is also why it belongs in the MVP: two small tables and a filtered query, with no backfill cost either way — there is no reason to defer it.

**"Saved" is a built-in collection.** Every extraction is stored, so saving marks the jobs the user cares about rather than creating them. Making it a collection — one that can't be renamed or deleted — keeps it with the rest of the user's organization and off the job record, which re-extraction overwrites. The job list opens on Saved, with Applied and All extracted alongside, so nothing extracted is ever hidden for good. Deleting a job removes everything tracked about it and recounts the candidate terms it mentioned. The popup can put a job in a collection, or start a new one, right after extracting it. Collecting doesn't save: the two are independent, so a collected job that isn't saved is found under All extracted.

**Filters are plain data.** The job list's search and filters (verdict, minimum scores, stage, work arrangement, visa sponsorship, salary stated, first seen, skills mentioned) are one JSON-serializable object, so a smart collection can store it verbatim in `filter_json` and reproduce exactly the same list. Search matches words at word starts across the card's fields, the terms found and the posting text, ignoring case and accents; quotes match a phrase and a leading minus excludes. "Skills mentioned" matches by taxonomy entry rather than text, so aliases count.

**A smart collection is a saved query, not a pile.** It stores a filter in `filter_json` and holds no `collection_items`: its jobs are whichever match when the list is shown, so a new extraction joins it without anyone adding it, and a job leaves when it stops matching (say, after an application moves on). It draws from every extracted job. The jobs page's Saved or Applied tab, if one was chosen, becomes part of the filter (a "saved" flag, or every applied stage), and the tabs are set aside while a smart collection is shown, so the list never depends on which tab was left open. A filter with nothing in it is refused, since that would just be All extracted. "First seen within" is relative to today, so a smart collection can hold "the last week's jobs" on a rolling basis. Jobs can't be added to one by hand, and editing one loads its filter back into the page's own controls rather than a separate editor. The stored filter is cleaned field by field when read (it may have come from a backup file), and one that can't be read at all matches nothing rather than everything.

**The board is a layout of the job list, not a second list.** The Kanban board shows the same rows as the list (the same tab, collection, search, filters and sort) grouped into one column per stage, with "Not applied" first as the queue of jobs still to apply to (hidden on the Applied tab, where it is always empty). Building it on the list means everything that narrows the list, smart collections included, narrows the board for free. Moving a card calls the same stage change as the list's dropdown, so every move lands in the event log; moving a card back to "Not applied" deletes the application, and asks first once there is history beyond "applied". Cards are dragged with the mouse, and each also carries the stage dropdown, which is how keyboard and touch users move them, since HTML drag and drop supports neither. Each card shows how long it has sat in its column, from the last stage event.

**Applications are separate from jobs, zero-or-one.** Most tracked jobs never become applications, and an application carries state the posting does not have. Separating them means saving 200 interesting jobs doesn't create 200 empty application records, and re-extraction can overwrite a job freely without touching application history.

**Stage is an event log, not a mutable column.** `applications.current_stage` is a convenience denormalization; `application_events` is the truth. This matters because the Phase 3 retrospective question — does a higher match score correlate with reaching later stages — needs *when* things happened, not just where they ended up, and a mutable field silently destroys that. Derived metrics like median days from applied to first response fall out of the event log for free.

**The question bank is an asset, not a record.** Objective 4 (shortening repetitive application questions) is delivered by `answer_library`, not by `application_questions` alone. Storing what was asked per application gives history; normalizing the question text and linking it to a reusable answer gives autofill. "Why do you want to work here" arrives in dozens of phrasings — a stripped, lowercased normalized form catches most, and the same LLM-at-promotion-time approach used for taxonomy candidates catches the rest.

**The user has the last word on a job's facts.** Any of a job's facts (title, company, location, seniority, hours, contract and its length, work arrangement, salary, visa sponsorship, IR35, industry, the company summary, the posting date) can be corrected from the job list. Corrections are a layer of their own on the job, `overrides`, applied after the page and the full read, so re-matching, re-extracting (even from scratch) and restoring a backup never overwrite them; they aren't extraction, so nothing that redoes extraction touches them. A field set to empty is saved as "not stated", which is different from leaving it alone; Reset hands a field back to the extraction. A status the user sets (visa sponsorship, IR35) carries "Set by you" where the posting's quote would be. Skills and hard requirements are corrected the same way, and change the score. A skill decision is kept by taxonomy entry: count it as required, a nice-to-have, or not at all. Since a skill counts once in its strongest section, moving it moves every mention of it. A skill the posting doesn't mention can be added from the vocabulary as a term of the user's own, with no position in the text. Decisions follow an entry that's later merged into another. Corrected hard requirements (years, education, certifications, clearance) replace the extracted ones entirely, and the verdict follows them. Skills not yet in the vocabulary have to be added there first, so a job never scores against a term nothing else knows.

**The user has the last word on the vocabulary.** Every term, whatever its source (built in, O*NET, learned, the user's own), can be renamed, given another kind or other spellings, removed and restored from Settings. Renaming keeps the old name as another spelling, so postings and profile entries written that way keep matching and the O*NET seed doesn't re-add it as a new term; the user can delete it. Removing makes the term a candidate again (still counted, no longer matched), drops its groups and the links pointing at it, and puts it on the never-learn list. An edited term is marked `userEdited`, and re-applying the curated seed leaves it exactly as the user left it and never merges anything into it. Every edit re-matches and re-scores saved jobs.

**Backups replace; they don't merge.** Everything lives in one browser, so a backup file is the user's only copy elsewhere. It holds every table of user data plus the model setting and never-learn list, stamped with the schema version it was written under. It leaves out the API key (so a backup is safe to keep anywhere) and scores (derived, rebuilt after a restore). Restoring replaces everything in one transaction rather than merging: several tables number their rows automatically, so the same ID means different things in two databases, and a merge would cross-link them. The file is fully validated before anything is written; one from an older schema is upgraded by the same steps as the database's own migrations, and one from a newer CeeCee is refused. The restore screen shows what the file holds and offers to download the current data first. Merging, for using CeeCee across devices, belongs with the later sync backend.

**Storage note.** `extracted_terms` is listed as a table for conceptual clarity, but in Dexie it is stored as an array inline on the job record — it is always read with the job — with a `multiEntry` index on the resolved entry IDs. That answers "which jobs mention Kubernetes" without a separate store. The relationships above are unchanged.

## Metrics & Evaluation Plan

**Target metrics:**

- Extraction + scoring response in under 5 seconds (cache hit should be near-instant)
- All schema fields present when the posting contains them
- Extracted fields are correct against the source posting
- No hallucinated requirements or skills not present in the posting

**Offline evaluation:**

- Unit tests on response structure, latency, and token usage per call
- Benchmark run against the \~50–100 known-answer postings, scored for field-level precision/recall against the hand-labeled expected output
- Regression check any time the extraction prompt or schema changes

**Online evaluation (once in use):**

- Cache hit rate (proxy for cost and speed)
- Rate at which the user manually corrects an extracted field or overrides a match score (implicit accuracy signal)
- Retrospective: does a higher match score actually correlate with jobs that reach later interview stages, once the kanban tracker has enough data

## Implementation Roadmap

| Phase | Focus | Key deliverables | Rough duration |
| --- | --- | --- | --- |
| 0 — Foundations | Scaffolding | WXT extension scaffold, activeTab manifest, popup shell, API key settings, IndexedDB setup with versioned migrations, LLM provider interface stubbed, O\*NET data preprocessed and bundled | 1–2 weeks |
| 1 — MVP core loop | Extract → Score → Track | Readability + Turndown segmentation, deterministic term matching, LLM discovery pass with span grounding, taxonomy seeding and promotion, curated substitution-group seed, user profile settings, match score (with substitute credit) + application verdict, extraction caching, manual save/apply list view, collections | 3–5 weeks |
| 2 — Organization | Make tracking useful at volume | Kanban board for interview stages, tailored cover letters and application answers, filtering/sorting, DB export, dark mode | 2–3 weeks |
| 3 — Coaching & application help | Reduce repetitive work | Market/skill-gap coaching, company background checks, auto-tracking rules (similarity + threshold) | 3–4 weeks |
| 4 — Stretch | Depth for power users | Interview prep (company research, skills quizzes), local LLM support, retrospective match-score analysis | Open-ended |

Phase 1 is the point at which the product is usable end-to-end (extract, score, save) — treat it as the first real milestone rather than a partial build.

## Open Questions & Risks

- [ ] Finalize the exact job schema field list and types before Phase 1 extraction work starts
- [ ] Validate that Readability-based extraction reliably isolates job content on the highest-volume boards (LinkedIn, Indeed, Greenhouse, Lever) and typical company career pages
- [ ] Decide the exact confidence threshold below which a job card shows an extraction warning (the behavior is settled in Architecture; only the number is open)
- [ ] LLM API cost at scale — estimate cost per extraction and per user-month once cache hit rates are known from real usage
- [ ] Manifest V3 content-script injection and Chrome Web Store review requirements for a job-board-reading extension
- [ ] Privacy: profile and resume data stays local by design (see Architecture); revisit if/when a sync backend is added in a later phase
- [ ] Confirm O\*NET licence and attribution requirements for bundling a preprocessed snapshot inside the extension, and decide the update cadence for refreshing it
- [ ] Define the job-title → O\*NET occupation matching method used at setup (exact title lookup vs. fuzzy match vs. LLM-assisted)
- [ ] Validate that section segmentation (Requirements / Nice-to-have / Benefits) works across the highest-volume boards, since required-vs-preferred depends on it
- [ ] Decide how the user is told the taxonomy grew and scores were recomputed, so shifting numbers don't read as a bug
- [ ] Validate the 0.5 substitute weight against the benchmark postings — and whether it should vary by group (cloud providers may be closer substitutes than BI tools)- [ ] Revisit dedup only if duplicates become annoying in practice — the deterministic rules in Database Schema are deliberately the whole scope for now
- [ ] Define the question-normalization rule for `answer_library` so near-identical prompts collapse to one reusable answer
