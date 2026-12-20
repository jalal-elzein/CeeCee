import { STAGE_LABELS } from './applications';
import type { JobFilter, StageFilter, VerdictFilter } from './filters';

/**
 * A filter in words, for showing what a smart collection holds:
 * "saved · remote or hybrid · at least 70% required match".
 */

const VERDICT_WORDS: Record<VerdictFilter, string> = {
  'worth-applying': 'worth applying',
  'not-a-match': 'not a match',
  'no-verdict': 'no verdict',
};

const ARRANGEMENT_WORDS: Record<NonNullable<JobFilter['workArrangements']>[number], string> = {
  remote: 'remote',
  hybrid: 'hybrid',
  'on-site': 'on-site',
  unknown: 'work arrangement not stated',
};

const VISA_WORDS: Record<NonNullable<JobFilter['visa']>[number], string> = {
  offered: 'sponsors visas',
  'not-offered': "doesn't sponsor visas",
  unknown: 'visa sponsorship not stated',
};

const IR35_WORDS: Record<NonNullable<JobFilter['ir35']>[number], string> = {
  inside: 'inside IR35',
  outside: 'outside IR35',
  unknown: 'IR35 not stated',
};

const stageWord = (stage: StageFilter) => (stage === 'not-applied' ? 'not applied' : STAGE_LABELS[stage].toLowerCase());

const either = (words: string[]) => (words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`);
const both = (words: string[]) => (words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);
const percent = (value: number) => `${Math.round(value * 100)}%`;

function seenWithin(days: number): string {
  if (days === 1) return 'first seen in the last day';
  if (days === 7) return 'first seen in the last week';
  if (days === 30) return 'first seen in the last month';
  return `first seen in the last ${days} days`;
}

/** One phrase per field that narrows; `nameOf` turns taxonomy IDs into names. */
export function describeFilter(filter: JobFilter, nameOf: (entryId: string) => string | undefined): string[] {
  const parts: string[] = [];
  if (filter.saved) parts.push('saved');
  if (filter.search?.trim()) parts.push(`matching “${filter.search.trim()}”`);
  if (filter.verdicts?.length) parts.push(either(filter.verdicts.map((verdict) => VERDICT_WORDS[verdict])));
  if (filter.minRequiredScore != null) parts.push(`at least ${percent(filter.minRequiredScore)} required match`);
  if (filter.minOverallScore != null) parts.push(`at least ${percent(filter.minOverallScore)} with nice-to-haves`);
  if (filter.stages?.length) parts.push(either(filter.stages.map(stageWord)));
  if (filter.workArrangements?.length) parts.push(either(filter.workArrangements.map((arrangement) => ARRANGEMENT_WORDS[arrangement])));
  if (filter.visa?.length) parts.push(either(filter.visa.map((status) => VISA_WORDS[status])));
  if (filter.ir35?.length) parts.push(either(filter.ir35.map((status) => IR35_WORDS[status])));
  if (filter.salaryStated) parts.push('salary stated');
  if (filter.seenWithinDays != null) parts.push(seenWithin(filter.seenWithinDays));
  if (filter.mentions?.length) parts.push(`mentions ${both(filter.mentions.map((id) => nameOf(id) ?? 'a removed term'))}`);
  return parts;
}
