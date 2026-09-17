# O*NET taxonomy seed data

Not done yet — placeholder folder only. This is a separate task from the rest
of Phase 0 scaffolding because it means pulling and preprocessing real data,
not just wiring code:

1. Download the O*NET database (Technology Skills, plus Skills / Knowledge /
   Abilities / Tools) from https://www.onetcenter.org/database.html.
2. Confirm the licence/attribution terms for bundling a preprocessed snapshot
   inside the extension (open question in the design doc).
3. Preprocess into the seed shape `lib/db/schema.ts`'s `TaxonomyEntry` expects
   — one entry per technology/skill, tagged with the occupation(s) it came
   from and O*NET's Hot Technology / In Demand flags as `demandSignal`.
4. Bundle the result as static JSON under this folder (e.g.
   `lib/onet/data/seed.json`) so setup stays offline-capable, per design doc's
   Tech Stack table.
5. Decide the job-title → O*NET occupation matching method used at setup
   (exact title lookup vs. fuzzy match vs. LLM-assisted — open question in
   the design doc).

This feeds the taxonomy seeding step in Phase 1 (design doc, "Seeding from
O*NET"); it isn't needed for the Phase 0 build to compile or run.
