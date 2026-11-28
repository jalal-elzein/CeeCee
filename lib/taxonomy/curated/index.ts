import type { TermCategory } from '@/lib/db';
import { analytics, workplace } from './business';
import { cloudPlatforms, cloudServices } from './cloud';
import { databases, dataEngineering } from './data';
import { llmTooling, mlLibraries, mlops } from './ml';
import { domains, methods } from './practice';
import { devops, languages, webAndMobile } from './software';
import type { CuratedFamily, CuratedGroup } from './types';

export type { CuratedEntry, CuratedFamily, CuratedGroup } from './types';

/**
 * Bump when the seed's content changes, so installs that already applied
 * an older version know to re-apply it.
 */
export const CURATED_SEED_VERSION = 2;

export const CURATED_FAMILIES: readonly CuratedFamily[] = [
  cloudPlatforms,
  cloudServices,
  mlLibraries,
  mlops,
  llmTooling,
  dataEngineering,
  databases,
  languages,
  webAndMobile,
  devops,
  analytics,
  workplace,
  methods,
  domains,
];

function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/\+/g, 'plus')
    .replace(/#/g, 'sharp')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Stable IDs derived from names, so re-applying the seed updates entries in
 * place rather than duplicating them. Renaming an entry changes its ID;
 * keeping the old name as an alias lets re-seeding find and migrate it.
 */
export const curatedEntryId = (name: string) => `curated:${slug(name)}`;
export const curatedGroupId = (name: string) => `curated-group:${slug(name)}`;

/** An entry with its family's defaults applied and every optional list present. */
export interface ResolvedCuratedEntry {
  name: string;
  family: string;
  category: TermCategory;
  subtype: string | null;
  aliases: string[];
  onet: string[];
  satisfies: string[];
  caseSensitive: boolean;
}

export function curatedEntries(families: readonly CuratedFamily[] = CURATED_FAMILIES): ResolvedCuratedEntry[] {
  return families.flatMap((family) =>
    family.entries.map((entry) => ({
      name: entry.name,
      family: family.family,
      category: entry.category ?? family.category,
      subtype: entry.subtype ?? family.subtype ?? null,
      aliases: entry.aliases ?? [],
      onet: entry.onet ?? [],
      satisfies: entry.satisfies ?? [],
      caseSensitive: entry.caseSensitive ?? false,
    })),
  );
}

export function curatedGroups(families: readonly CuratedFamily[] = CURATED_FAMILIES): (CuratedGroup & { family: string })[] {
  return families.flatMap((family) => family.groups.map((group) => ({ ...group, family: family.family })));
}
