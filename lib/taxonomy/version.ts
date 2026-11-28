/**
 * Taxonomy content version stamped on every entry added (design doc:
 * "Scores are recomputed, never frozen... each score carries the
 * taxonomy_version it was computed under"). This is a placeholder until the
 * real promotion/recompute versioning is built — it only needs to be
 * stable, not meaningful, until then.
 */
export const CURRENT_TAXONOMY_VERSION = 1;
