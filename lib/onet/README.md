# O*NET taxonomy seed data

Source data for the Tool category (design doc, "Seeding from O*NET"). See
[NOTICE.md](NOTICE.md) for the required CC BY 4.0 attribution.

## What's here

- `types.ts` — the shared seed-data shape, used by both the build script and
  the runtime loader
- `loader.ts` — runtime fetch of the bundled seed via
  `browser.runtime.getURL`

The processed seed (`public/onet/seed.json.gz`) **is** committed — the extension
needs it to build, and you don't need the raw data below unless you're
regenerating it. It's gzipped JSON: uncompressed it's 5.6 MB, over the 4 MB
that addons.mozilla.org's validator will parse ("File is too large to parse").
`zcat public/onet/seed.json.gz` shows it.

## Raw O*NET data is not in the repository

The raw O*NET exports this folder's build step reads (~20 MB) are
deliberately kept out of git history and ignored via `.gitignore`: they're
large, public, and only needed when regenerating the seed. Download them
yourself when you need to.

1. Go to the O*NET database page: https://www.onetcenter.org/database.html.
   It offers the current release; the committed seed was built from
   **O*NET 31.0**.
2. Download these three tables individually, in **JSON** format:

   | O*NET table     | Save as                         |
   | --------------- | ------------------------------- |
   | Occupation Data | `lib/onet/occupation_data.json` |
   | Software Skills | `lib/onet/software_skills.json` |
   | Job Titles      | `lib/onet/job_titles.json`      |

   Each file should be an object with a `row` array (the `table_id` field
   inside matches the filename). No other tables are needed.
3. Regenerate the seed:

   ```
   npm run onet:build
   ```

   This runs `scripts/onet/build-seed.ts`, which reads the three files above
   and writes `public/onet/seed.json.gz` (`public/` is WXT's static-asset
   directory, so that's what ships inside the extension). It logs the row
   and dedupe counts — for 31.0: 31,821 Software Skills rows → 8,753 unique
   tools, 1,016 occupations, 59,589 title index entries.
4. If you downloaded a newer O*NET release, update `ONET_VERSION` in
   `scripts/onet/build-seed.ts` and the release number in
   [NOTICE.md](NOTICE.md) before committing the new seed.

The output is always regenerated from scratch, never hand-edited.

## Deliberately not used

**Knowledge** was reviewed by hand and dropped — it's ~33 broad knowledge
areas rated per occupation on a fixed 1–5 scale, not a list of concrete
named terms a posting would ever use verbatim. Domain-category seeding is
left entirely to the runtime automatic-promotion pipeline instead, same as
Method and Credential already were (O*NET has no table for either).

**Essential Skills / Transferable Skills / Abilities / Work Styles**:
skipped for the same reason — closed rating-scale constructs, not open
vocabularies.

## Runtime pieces (elsewhere)

- `lib/taxonomy/title-matching.ts` — finds job titles in the bundled title
  index matching what the user typed (word-level matching: exact, then
  type-ahead prefix, then broader title), one result per distinct title with
  every occupation it's filed under
- `lib/taxonomy/onet-seeding.ts` — given a set of occupation codes, inserts
  their referenced Tool entries into the user's own taxonomy
- `lib/profile/index.ts` — `saveTargetJobs`, which seeds and then saves the
  profile
- `entrypoints/options/target-jobs.ts` — the settings-page form that ties
  these together (up to 5 target jobs)

## Still open

- Removing a target job doesn't remove the tools it seeded (by design — the
  taxonomy only grows — but not yet explained anywhere in the UI)
- O*NET licence/attribution requirements are satisfied for the data itself;
  update cadence for future O*NET releases is still an open question from
  the design doc
