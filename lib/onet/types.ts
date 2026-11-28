// Shared between the build-time preprocessor (scripts/onet/build-seed.ts)
// and the runtime loader (lib/onet/loader.ts) so the two can never drift
// apart on shape.

export type DemandSignal = 'hot' | 'in_demand' | 'hot_and_in_demand' | null;

export interface SeedTool {
  canonicalName: string;
  category: 'tool';
  /** Most common O*NET software category this tool was filed under. Display sugar only — never scored. */
  subtype: string | null;
  demandSignal: DemandSignal;
  occupationCodes: string[];
}

export interface SeedOccupation {
  code: string;
  title: string;
}

export interface SeedTitleIndexEntry {
  text: string;
  occupationCode: string;
}

export interface OnetSeed {
  onetVersion: string;
  generatedAt: string;
  tools: SeedTool[];
  occupations: SeedOccupation[];
  titleIndex: SeedTitleIndexEntry[];
}
