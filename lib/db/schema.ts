// Local-first data store (design doc, "Decision — local-first, no mandatory
// backend"). Three lifecycles kept structurally separate per the design
// doc's Database Schema section: the job posting (objective, dedupable),
// the application (personal, stateful), and collections (user-organized).
//
// `extracted_terms` is not its own table: it is stored inline on the job
// record (see design doc, "Storage note") and queried via a multiEntry
// index on resolved taxonomy entry IDs.

export type TermCategory = 'tool' | 'credential' | 'method' | 'domain' | 'interpersonal';
export type TermSection = 'required' | 'preferred' | 'responsibilities' | 'other';
export type HardRequirementDimension = 'yoe' | 'education' | 'certification' | 'clearance';
export type ApplicationStage = 'applied' | 'phone_screen' | 'onsite' | 'offer' | 'rejected';

/** `{ dimension, minimum, preferred }`, both nullable — see design doc, Hard Requirements & the Verdict. */
export interface HardRequirement {
  dimension: HardRequirementDimension;
  /** Ordinal value, or a required set (certifications/clearances), or null if not stated. */
  minimum: string | number | string[] | null;
  preferred: string | number | string[] | null;
  /** The posting's own words for this requirement; it must appear verbatim, which is how it's grounded. */
  evidence?: string;
}

export type WorkArrangement = 'remote' | 'hybrid' | 'on-site';

/** Whether the employer sponsors work visas, in the posting's own words. */
export interface VisaSponsorship {
  status: 'offered' | 'not-offered';
  /** Must appear verbatim in the posting; grounded at merge time like hard requirements. */
  evidence: string;
}

/** A UK contract's IR35 status, in the posting's own words. */
export interface Ir35Status {
  status: 'inside' | 'outside';
  /** Must appear verbatim in the posting, like visa sponsorship's. */
  evidence: string;
}

/** How long a contract or temporary role runs. */
export interface ContractLength {
  /** The posting's words ("initial 6-month contract"), grounded like salary. */
  text: string;
  /** The model's reading of it in months; the shortest end of a range. Null when it can't be put in months. */
  months: number | null;
}

export interface LlmFields {
  title: string | null;
  company: string | null;
  location: string | null;
  employmentType: string | null;
  seniority: string | null;
  /** May be inferred, like seniority. Absent on reads made before it was asked for. */
  workArrangement?: WorkArrangement | null;
  /** Null when the posting doesn't mention it. Absent on reads made before it was asked for. */
  visaSponsorship?: VisaSponsorship | null;
  /** Permanent, contract, temporary… — separate from full/part-time. Absent on reads made before it was asked for. */
  contractType?: string | null;
  /** The employer's industry in a few words. Absent on reads made before it was asked for. */
  industry?: string | null;
  /** One sentence on what the employer does, written by the model from the posting, so not grounded word for word. */
  companySummary?: string | null;
  /** Absent on reads made before it was asked for. */
  ir35?: Ir35Status | null;
  /** Absent on reads made before it was asked for. */
  contractLength?: ContractLength | null;
  /** Absent on reads made before it was asked for. */
  clearanceEligibility?: ClearanceEligibility | null;
  /** `text` appears verbatim in the posting; the numbers are the model's reading of it. */
  salary: { text: string; min: number | null; max: number | null; currency: string | null } | null;
}

/**
 * The posting asks that candidates be eligible for, or able to obtain, a
 * clearance, without requiring one already held: mostly a matter of
 * nationality and residency, so it's shown, not scored.
 */
export interface ClearanceEligibility {
  /** "SC", "DV"… when the posting names one. */
  level: string | null;
  /** The posting's own words; must appear verbatim, like visa sponsorship's. */
  evidence: string;
}

/**
 * The LLM pass's output for one version of a posting, stored as returned
 * after validation (design doc, "Merging the two passes"). Terms and
 * requirements are grounded and combined at merge time, so changing the
 * merge rules never needs a new model call. Fields are grounded before
 * storing, since that needs the page, which isn't kept.
 */
export interface LlmExtraction {
  /** The `JobRecord.contentHash` this was produced from. A match is a cache hit. */
  contentHash: string;
  /**
   * The extraction prompt's version. A read from an older prompt is stale
   * even for unchanged text — it lacks whatever was added since — so it
   * misses the cache. Absent means version 1.
   */
  promptVersion?: number;
  model: string;
  extractedAt: number;
  /** Skill-like terms, verbatim as the model copied them. */
  terms: string[];
  hardRequirements: HardRequirement[];
  fields: LlmFields;
}

/** What the merge had to reconcile, shown under the card's extraction details. */
export interface ExtractionNotes {
  /** Fields where the page and the LLM read disagreed; the page's value was kept. */
  disagreements: { field: 'title' | 'company' | 'location'; page: string; llm: string }[];
  /** LLM terms not found verbatim in the posting. */
  ungroundedTerms: number;
  /** LLM requirements whose evidence wasn't found verbatim in the posting. */
  ungroundedRequirements: number;
}

/** What the page itself said, before the LLM layer is merged in. Stored because the page isn't. */
export interface PageFields {
  title: string | null;
  company: string | null;
  location: string | null;
  postedDate: string | null;
  /** From the page's structured JobPosting, when it states them. Absent on jobs read before CeeCee read structured data. */
  employmentType?: string | null;
  contractType?: string | null;
  workArrangement?: WorkArrangement | null;
  salary?: { text: string; min: number | null; max: number | null; currency: string | null } | null;
}

export interface JobSection {
  kind: TermSection | 'about' | 'benefits';
  heading: string | null;
  /** Offset into `JobRecord.rawDescription`. */
  offset: number;
  length: number;
}

export interface ExtractedTerm {
  /** Verbatim as it appeared in the posting — never normalized at extraction time. */
  surfaceForm: string;
  charOffset: number;
  section: TermSection;
  /** Nullable by design: unresolved terms wait for the taxonomy to catch up. */
  resolvedEntryId?: string | null;
  /** Which pass found it. Absent on terms saved before the LLM pass existed, which were all taxonomy matches. */
  /** `user`: added by the user to this job; it isn't in the posting, so its offset is -1. */
  source?: 'taxonomy' | 'llm' | 'user';
}

/**
 * The user's own values for a job's facts, applied after the page and the
 * full read (design doc, "The user has the last word on a job's facts").
 * Null means the user cleared the field ("not stated"); an absent field
 * means "use what was extracted".
 */
export interface JobOverrides {
  title?: string | null;
  company?: string | null;
  location?: string | null;
  seniority?: string | null;
  employmentType?: string | null;
  contractType?: string | null;
  contractLength?: ContractLength | null;
  workArrangement?: WorkArrangement | null;
  salary?: { text: string; min: number | null; max: number | null; currency: string | null } | null;
  visaSponsorship?: VisaSponsorship['status'] | null;
  ir35?: Ir35Status['status'] | null;
  industry?: string | null;
  companySummary?: string | null;
  /** ISO date. */
  postedDate?: string | null;
  /**
   * The user's decision on a skill, by taxonomy entry ID: count it as
   * required or a nice-to-have, or not at all. A skill the posting doesn't
   * mention is added with `name` as its text.
   */
  skills?: Record<string, SkillDecision>;
  /** Replaces the extracted hard requirements entirely. */
  hardRequirements?: HardRequirement[];
}

export interface SkillDecision {
  name: string;
  section: 'required' | 'preferred' | 'removed';
}

export interface JobRecord {
  /** Opaque UUID/nanoid — never derived from the URL. See design doc, "Decision — the job ID is opaque and stable." */
  id: string;
  /** Null until something identifies it — never guessed, so the card can say it's missing. */
  title: string | null;
  company: string | null;
  location?: string;
  /** Full-time or part-time. Reads before prompt version 3 may hold a contract type here instead. */
  employmentType?: string;
  /** Permanent, contract, temporary, internship or freelance. */
  contractType?: string;
  seniority?: string;
  /** The employer's industry, from the full read. */
  industry?: string;
  /** One sentence on what the employer does, from the full read: a summary, not a quote. */
  companySummary?: string;
  /** From the full read, or from CeeCee's own rule when the posting uses a standard phrasing. */
  ir35?: Ir35Status;
  /** From the full read. */
  contractLength?: ContractLength;
  /** From the full read: the posting asks for eligibility for a clearance, not one already held. */
  clearanceEligibility?: ClearanceEligibility;
  salaryRange?: { min?: number; max?: number; currency?: string };
  /** The salary as the posting wrote it. */
  salaryText?: string;
  workArrangement?: WorkArrangement;
  /** Only when the posting mentions it, with evidence found in the posting. */
  visaSponsorship?: VisaSponsorship;
  sourceUrl: string;
  sourcePlatform?: string;
  postedDate?: string;
  /** The posting as markdown, with platform chrome trimmed. Term offsets point into this. */
  rawDescription: string;
  /** Where each part of the posting starts, so required-vs-preferred survives into scoring. */
  sections: JobSection[];
  hardRequirements: HardRequirement[];
  extractedTerms: ExtractedTerm[];
  /**
   * Derived from `extractedTerms[].resolvedEntryId` and kept in sync on every
   * write — IndexedDB can't put a multiEntry index on a path inside an array
   * of objects, only on a flat array. This is what "which jobs mention
   * Kubernetes" queries against (see design doc, "Storage note").
   */
  resolvedEntryIds: string[];
  extractionConfidence: number;
  extractionTimestamp: number;
  firstSeenAt: number;
  /**
   * The layers the fields above are merged from (design doc, "Merging the
   * two passes"). Absent on jobs saved before layering; the top-level fields
   * stand in for `pageFields` then.
   */
  pageFields?: PageFields;
  llm?: LlmExtraction;
  extractionNotes?: ExtractionNotes;
  /** The user's corrections, kept across re-extraction and applied last. */
  overrides?: JobOverrides;
  /**
   * SHA-256 of `rawDescription` with whitespace collapsed. Detects an
   * unchanged posting on revisit (the extraction cache) and, scoped to
   * `company`, the same posting reached from a different URL.
   */
  contentHash: string;
}

export interface JobSource {
  id?: number;
  /** Hash of the canonicalized URL (tracking params stripped, host lowercased, no fragment/trailing slash). */
  urlHash: string;
  /** The URL that was hashed, kept so the source can be shown and the rule audited. */
  canonicalUrl: string;
  platform?: string;
  jobId: string;
}

export interface TaxonomyEntry {
  id: string;
  canonicalName: string;
  /**
   * Null only for candidates found in postings by the LLM pass: category is
   * a property of the term, decided once at promotion (design doc,
   * "Categorize and group at promotion, not per job").
   */
  category: TermCategory | null;
  subtype?: string;
  aliases: string[];
  source: 'onet' | 'curated' | 'promoted' | 'user';
  status: 'active' | 'candidate';
  occurrenceCount: number;
  firstSeenAt: number;
  /** e.g. O*NET's Hot Technology / In Demand flag. */
  demandSignal?: string;
  versionAdded: number;
  /** Substitution groups: members earn half credit for each other (design doc, "Substitution groups"). */
  groupIds: string[];
  /** Entries this one satisfies in full, one-way: SageMaker → AWS, TypeScript → JavaScript (design doc, "Satisfies links"). */
  satisfiesIds: string[];
  /** Match only with the exact capitalization of its names — for names that are also ordinary words ("Spark", "React"). */
  caseSensitive?: boolean;
  /** When the entry was promoted from candidate, for listing what the vocabulary learned. */
  promotedAt?: number;
  /**
   * The user renamed it, changed its kind or spellings, removed or restored
   * it. Re-applying the curated seed leaves such an entry as the user left it.
   */
  userEdited?: boolean;
}

/** A set of interchangeable peers within one category (design doc, "Substitution groups"). */
export interface TaxonomyGroup {
  id: string;
  name: string;
  category: TermCategory;
  source: 'curated' | 'llm' | 'user';
  /** Proposed groups don't affect scores until the user accepts them. */
  status: 'active' | 'proposed';
  versionAdded: number;
}

/**
 * How a requirement was met: named directly in the profile, satisfied by
 * something in it (SageMaker for AWS), met by a substitute (AWS for Azure),
 * or not at all.
 */
export type RequirementMatch = 'exact' | 'satisfied' | 'substitute' | 'missing';

/** One requirement in the match score: a term the posting asked for, or several interchangeable ones it listed together. */
export interface TermRequirementResult {
  /** The strongest section any of its terms appeared in. Preferred requirements are bonuses, outside the percentage. */
  section: TermSection;
  /** Canonical names of what the posting named — several when it listed alternatives ("AWS, GCP or Azure"). */
  named: string[];
  credit: 0 | 0.5 | 1;
  match: RequirementMatch;
  /** The profile term that earned the credit, e.g. "SageMaker" for AWS or "AWS" for Azure. */
  via: string | null;
  /** The substitution group that linked them, when matched by substitute. */
  group: string | null;
}

/** Three outcomes plus "can't tell" (design doc, "Three outcomes per requirement, not two"). */
/**
 * - `fail`: below a stated minimum; fails the verdict.
 * - `pass`: meets the minimum (and there's no preferred level, or it isn't met).
 * - `exceeds`: meets the preferred level.
 * - `short`: nothing is required, and the preferred level isn't met: a
 *   nice-to-have the user lacks, which never gates.
 * - `unevaluated`: the profile doesn't say, so it can't be judged.
 */
export type HardRequirementOutcome = 'fail' | 'pass' | 'exceeds' | 'short' | 'unevaluated';

export interface HardRequirementResult {
  dimension: HardRequirementDimension;
  outcome: HardRequirementOutcome;
}

/**
 * Derived, never irreplaceable: one row per job, rebuilt whenever the
 * profile or taxonomy changes (design doc, "Scores are recomputed, never
 * frozen").
 */
export interface Score {
  id?: number;
  jobId: string;
  /**
   * Share of credit over the required requirements (everything not in a
   * preferred section), 0–1. Null when there's nothing to compare —
   * `unavailable` says why — or when the posting only lists nice-to-haves.
   */
  requiredScore: number | null;
  /** The same over every requirement, nice-to-haves included. Null only when `unavailable` is set. */
  overallScore: number | null;
  /**
   * True only when no hard requirement fails and the required score is at
   * least 80%. False on any failed hard requirement. Otherwise null when
   * there's no required score, or too few required requirements to judge.
   */
  verdict: boolean | null;
  unavailable: 'empty-profile' | 'no-job-terms' | null;
  unevaluated: HardRequirementDimension[];
  requirements: TermRequirementResult[];
  hardRequirements: HardRequirementResult[];
  taxonomyVersion: number;
  computedAt: number;
}

export interface Collection {
  id: string;
  name: string;
  sortOrder: number;
  /** Room for a saved-query "smart collection" (Phase 2). Null for a manual pile. */
  filterJson?: string | null;
}

export interface CollectionItem {
  id?: number;
  collectionId: string;
  jobId: string;
  addedAt: number;
}

export interface Application {
  id?: number;
  /** Zero-or-one per job. */
  jobId: string;
  currentStage: ApplicationStage;
  appliedAt?: number;
}

export interface ApplicationEvent {
  id?: number;
  applicationId: number;
  stage: ApplicationStage;
  occurredAt: number;
}

export interface ApplicationQuestion {
  id?: number;
  applicationId: number;
  questionText: string;
  answerId?: number | null;
}

export interface AnswerLibraryEntry {
  id?: number;
  normalizedQuestion: string;
  answer: string;
  reuseCount: number;
}

export interface TargetJobOccupation {
  code: string;
  /** Canonical O*NET-SOC title, denormalized for display. */
  title: string;
}

export interface TargetJob {
  /** The title the user picked, as it appears in O*NET's title index (e.g. "Machine Learning Engineer"). Its name is its identity. */
  title: string;
  /** Every O*NET occupation the title is filed under; seeding uses all of them. */
  occupations: TargetJobOccupation[];
}

/** Ordinal ladder, lowest first (design doc, "Hard Requirements & the Verdict"). */
export const EDUCATION_LEVELS = ['none', 'high_school', 'associate', 'bachelor', 'master', 'doctorate'] as const;
export type EducationLevel = (typeof EDUCATION_LEVELS)[number];

/**
 * Every field is optional. An empty list or missing value means "not
 * provided", which makes the matching requirement unevaluable rather than
 * failed (design doc, "Unfilled profile fields make a requirement
 * unevaluable, not failed").
 *
 * List fields hold terms verbatim as entered — resolving them to taxonomy
 * entries happens at scoring time, same as extracted job terms.
 */
export interface UserProfile {
  /** Single row. */
  id: 'singleton';
  /** Tool category: software, platforms, languages, equipment. */
  skillsAndTools: string[];
  /** Certifications and licences (Credential category). */
  credentials: string[];
  methods: string[];
  domainKnowledge: string[];
  /** Gates the verdict on its own; field of study is kept separate (design doc, "Degree level and field of study are separate"). */
  educationLevel?: EducationLevel;
  /** Domain terms that feed the match score, not the education gate. */
  fieldsOfStudy: string[];
  /** Global total only — per-skill years aren't collected yet (design doc, "Scoped YOE is stored but does not gate"). */
  yearsOfExperience?: number;
  /** Levels within a country's scheme (design doc, "Clearances are levels within a country"). */
  clearances: string[];
  /**
   * The user said they hold no security clearance, so a required clearance
   * fails rather than going unchecked. An empty `clearances` alone means
   * "not provided".
   */
  holdsNoClearance?: boolean;
  /** Drives taxonomy seeding (design doc, "Seeding from O*NET"). Stored with occupation codes, since that's what seeding keys on. */
  targetJobs: TargetJob[];
  targetIndustries: string[];
}
