# O*NET Attribution Notice

This extension bundles data derived from the O*NET 31.0 Database, released
under a [Creative Commons Attribution 4.0 International License](https://creativecommons.org/licenses/by/4.0/).

> This [extension] includes information from the O*NET 31.0 Database by the
> U.S. Department of Labor, Employment and Training Administration (USDOL/ETA).
> USDOL/ETA has not approved, endorsed, or tested these modifications, and
> does not guarantee the accuracy of this product.
>
> CeeCee has modified all or some of this information. USDOL/ETA has not
> approved, endorsed, or tested these modifications.

## What was used, and what changed

Source tables (O*NET 31.0, JSON format, from https://www.onetcenter.org/database.html):

- **Occupation Data** — O*NET-SOC codes, titles, descriptions (unmodified content, reshaped)
- **Software Skills** — workplace tool/technology examples per occupation, including the Hot Technology and In Demand flags
- **Job Titles** — alternate/lay occupational titles per O*NET-SOC code

Changes made (`scripts/onet/build-seed.ts`, output at `public/onet/seed.json`):

- Deduplicated ~31,800 (occupation, tool) rows in Software Skills down to one
  entry per unique tool name, merging its Hot Technology / In Demand flags
  and the O*NET software-category label across every occupation that
  referenced it
- Flattened Occupation Data and Job Titles into a single normalized
  title → occupation-code lookup
- Discarded the Knowledge table entirely (reviewed manually, judged
  unsuitable as taxonomy vocabulary — not a modification to O*NET's data,
  just a table we chose not to use)

This license, and this notice, cover only the three source tables above. It
does not cover O*NET's Career Exploration Tools or other onetcenter.org
website content, both under separate licenses — neither is used here.

## Outstanding

This notice isn't yet surfaced anywhere in the extension's UI (e.g. an
options-page "About" section) — it only exists as this file for now. It
should be before the extension ships anywhere.
