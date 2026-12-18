/**
 * What a job board shows about the person reading the posting, never about
 * the job: their network ("Meet the hiring team", "Insider Connection"),
 * the board's own match analysis of them ("85% GOOD MATCH", "Skill 100%"),
 * their account ("2 email credits available today"). It's removed from the
 * page before anything is stored or sent to the model: it isn't the
 * posting, it can name other people, and it's the board's profile of the
 * user, which CeeCee doesn't send anywhere.
 *
 * Keyword-driven like segmentation's chrome lists, so it degrades to
 * removing nothing on a page that has none of it.
 */

/** Headings whose whole block (up to the next heading) is about the reader's network. */
const PERSONAL_BLOCK_HEADINGS = [/^people you can reach out to$/i, /^meet the hiring team$/i, /^insider connection\b/i, /^your network$/i];

/** Single lines about the reader: match scores and account state. */
const PERSONAL_LINES = [
  // "85%GOOD MATCH", "72% Fair match"
  /^\d{1,3}\s*%\s*(?:good|great|fair|strong|excellent|weak|low|poor|top)?\s*match$/i,
  // "Experience Level100%", "Skill 75%", "Industry Exp.41%"
  /^(?:experience level|skills?|industry exp(?:erience|\.)?|education|location)\s*\d{1,3}\s*%$/i,
  /^\d+\s+email credits? available/i,
  /^represents the skills you have$/i,
  /^find out how your skills align with this job/i,
];

/**
 * Only a real `#` heading starts or ends a block: inside one, boards bold
 * their own call-to-action lines ("**Get 3x more responses…**"), which must
 * not end it early.
 */
function headingText(line: string): string | null {
  const heading = line.match(/^#{1,6}\s+(.+?)\s*$/);
  return heading?.[1] ? heading[1].replace(/\*\*/g, '').trim() : null;
}

/** Plain text (a header block) or markdown, line by line, without the personal lines. */
export function withoutPersonalLines(text: string): string {
  return text
    .split('\n')
    .filter((line) => !PERSONAL_LINES.some((pattern) => pattern.test(line.replace(/\*\*/g, '').trim())))
    .join('\n');
}

/** Markdown without personal blocks or lines, and without the blank runs they leave. */
export function withoutPersonalContent(markdown: string): string {
  let inPersonalBlock = false;
  const kept = markdown.split('\n').filter((line) => {
    const heading = headingText(line);
    if (heading !== null) inPersonalBlock = PERSONAL_BLOCK_HEADINGS.some((pattern) => pattern.test(heading));
    return !inPersonalBlock;
  });
  return withoutPersonalLines(kept.join('\n')).replace(/\n{3,}/g, '\n\n');
}
