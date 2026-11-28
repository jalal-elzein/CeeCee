// Build-time only — never runs in the browser. Reads the raw O*NET 31.0
// table exports checked into lib/onet/*.json and produces the deduplicated,
// occupation-indexed seed asset the extension bundles at
// public/onet/seed.json.gz. Rerun (`npm run onet:build`) whenever the source
// files are refreshed to a new O*NET release; the output is regenerated
// from scratch each time, never hand-edited.
//
// Knowledge is deliberately not an input here: reviewed by hand and judged
// not usable as taxonomy seed vocabulary (closed, coarsely-rated constructs,
// not the kind of concrete named terms a posting would use verbatim).
// Domain-category seeding is left entirely to the runtime automatic-
// promotion pipeline instead — same as Method and Credential already were.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DemandSignal, OnetSeed, SeedOccupation, SeedTitleIndexEntry, SeedTool } from '../../lib/onet/types';

const HERE = dirname(fileURLToPath(import.meta.url));
const ONET_DIR = join(HERE, '../../lib/onet');
// public/ is WXT's static-asset directory: anything here is copied verbatim
// into the built extension and reachable at runtime via
// browser.runtime.getURL() — see lib/onet/loader.ts.
// Gzipped: the JSON is 5.6 MB, over the 4 MB addons.mozilla.org's validator
// will parse, and 0.7 MB compressed. The loader decompresses it.
const OUTPUT_PATH = join(HERE, '../../public/onet/seed.json.gz');

const ONET_VERSION = '31.0';

// --- Raw table row shapes, as exported by onetcenter.org's JSON download ---
// (field names verified against the actual files, not the HTML data dictionary)

interface OccupationDataRow {
  onetsoc_code: string;
  title: string;
  description: string;
}

interface SoftwareSkillsRow {
  onetsoc_code: string;
  title: string;
  workplace_example: string;
  element_id: string;
  element_name: string;
  hot_technology: 'Y' | 'N';
  in_demand: 'Y' | 'N';
}

interface JobTitlesRow {
  onetsoc_code: string;
  title: string;
  job_title: string;
  short_title: string | null;
  sources: string;
}

interface OnetTable<Row> {
  row: Row[];
}

// Output shape (SeedTool, SeedOccupation, SeedTitleIndexEntry, OnetSeed,
// DemandSignal) lives in lib/onet/types.ts, shared with the runtime loader.

function readTable<Row>(filename: string): Row[] {
  const raw = readFileSync(join(ONET_DIR, filename), 'utf8');
  const parsed = JSON.parse(raw) as OnetTable<Row>;
  return parsed.row;
}

function combineDemandSignal(hot: boolean, inDemand: boolean): DemandSignal {
  if (hot && inDemand) return 'hot_and_in_demand';
  if (hot) return 'hot';
  if (inDemand) return 'in_demand';
  return null;
}

/**
 * Software Skills has one row per (occupation, tool) pair — the same tool
 * (e.g. "Kubernetes") appears once per occupation that references it, and
 * the hot/in-demand flags are set per occupation context (~240 tools
 * disagree across occupations in the 31.0 data). Dedupe by the normalized
 * tool name, OR the flags together, and keep every occupation that
 * referenced it — matching TaxonomyEntry's single demand_signal field.
 */
function buildTools(rows: SoftwareSkillsRow[]): SeedTool[] {
  interface Group {
    canonicalName: string;
    occupationCodes: Set<string>;
    hot: boolean;
    inDemand: boolean;
    categoryCounts: Map<string, number>;
  }

  const groups = new Map<string, Group>();

  for (const row of rows) {
    const canonicalName = row.workplace_example.trim();
    const key = canonicalName.toLowerCase();

    let group = groups.get(key);
    if (!group) {
      group = {
        canonicalName,
        occupationCodes: new Set(),
        hot: false,
        inDemand: false,
        categoryCounts: new Map(),
      };
      groups.set(key, group);
    }

    group.occupationCodes.add(row.onetsoc_code);
    if (row.hot_technology === 'Y') group.hot = true;
    if (row.in_demand === 'Y') group.inDemand = true;
    group.categoryCounts.set(row.element_name, (group.categoryCounts.get(row.element_name) ?? 0) + 1);
  }

  const tools: SeedTool[] = [];
  for (const group of groups.values()) {
    // Most-frequent element_name wins; alphabetical tie-break keeps this
    // deterministic across reruns. ~2% of tools span more than one category
    // across occupations in the 31.0 data.
    let subtype: string | null = null;
    let bestCount = -1;
    const sortedCategories = [...group.categoryCounts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    for (const [name, count] of sortedCategories) {
      if (count > bestCount) {
        bestCount = count;
        subtype = name;
      }
    }

    tools.push({
      canonicalName: group.canonicalName,
      category: 'tool',
      subtype,
      demandSignal: combineDemandSignal(group.hot, group.inDemand),
      occupationCodes: [...group.occupationCodes].sort(),
    });
  }

  return tools.sort((a, b) => a.canonicalName.localeCompare(b.canonicalName));
}

function buildOccupations(rows: OccupationDataRow[]): SeedOccupation[] {
  return rows.map((row) => ({ code: row.onetsoc_code, title: row.title })).sort((a, b) => a.code.localeCompare(b.code));
}

/**
 * Flat, normalized lookup for matching a user's free-text target job title
 * to an O*NET occupation at setup — the canonical O*NET-SOC titles plus
 * every alternate/short title from Job Titles, so real-world phrasings
 * ("Backend Engineer") resolve without a fuzzy-match or LLM step.
 */
function buildTitleIndex(occupationRows: OccupationDataRow[], jobTitleRows: JobTitlesRow[]): SeedTitleIndexEntry[] {
  const seen = new Set<string>();
  const entries: SeedTitleIndexEntry[] = [];

  const add = (text: string, occupationCode: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const dedupeKey = `${trimmed.toLowerCase()}\u0000${occupationCode}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    entries.push({ text: trimmed, occupationCode });
  };

  for (const row of occupationRows) {
    add(row.title, row.onetsoc_code);
  }
  for (const row of jobTitleRows) {
    add(row.job_title, row.onetsoc_code);
    if (row.short_title) add(row.short_title, row.onetsoc_code);
  }

  return entries.sort((a, b) => a.text.localeCompare(b.text));
}

function main() {
  const occupationRows = readTable<OccupationDataRow>('occupation_data.json');
  const softwareSkillsRows = readTable<SoftwareSkillsRow>('software_skills.json');
  const jobTitleRows = readTable<JobTitlesRow>('job_titles.json');

  const tools = buildTools(softwareSkillsRows);
  const occupations = buildOccupations(occupationRows);
  const titleIndex = buildTitleIndex(occupationRows, jobTitleRows);

  const seed: OnetSeed = {
    onetVersion: ONET_VERSION,
    generatedAt: new Date().toISOString(),
    tools,
    occupations,
    titleIndex,
  };

  mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
  // No timestamp in the gzip header, so an unchanged seed rebuilds byte for byte.
  writeFileSync(OUTPUT_PATH, gzipSync(JSON.stringify(seed), { level: 9 }));

  console.log(`Software Skills: ${softwareSkillsRows.length} rows -> ${tools.length} unique tools`);
  console.log(`Occupations: ${occupations.length}`);
  console.log(`Title index: ${titleIndex.length} entries (${occupationRows.length} canonical + ${jobTitleRows.length} alternate, deduped)`);
  console.log(`Wrote ${OUTPUT_PATH}`);
}

main();
