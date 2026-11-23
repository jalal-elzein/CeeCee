import { describe, expect, it } from 'vitest';
import { buildPromotionUserMessage, parsePromotionReply } from './term-promotion';

describe('parsePromotionReply', () => {
  it('reads decisions, dropping malformed ones', () => {
    const decisions = parsePromotionReply(
      JSON.stringify({
        decisions: [
          { term: 'Postgres DB', isSkill: true, canonicalName: 'PostgreSQL', category: 'tool', aliases: ['pg', ''], joinGroups: [], satisfies: [], newGroup: null },
          { term: 'real users', isSkill: false },
          { term: 'mystery', category: 'gadget' },
          { category: 'tool' },
          { term: 'Mage', category: 'tool', newGroup: { name: 'Pipelines', members: ['Dagster'] } },
        ],
      }),
    );
    expect(decisions).toEqual([
      { term: 'Postgres DB', isSkill: true, canonicalName: 'PostgreSQL', category: 'tool', aliases: ['pg'], joinGroups: [], satisfies: [], newGroup: null },
      expect.objectContaining({ term: 'real users', isSkill: false }),
      expect.objectContaining({ term: 'Mage', canonicalName: 'Mage', newGroup: { name: 'Pipelines', members: ['Dagster'] } }),
    ]);
  });

  it('rejects replies without a decisions list', () => {
    expect(parsePromotionReply('{"terms": []}')).toBeNull();
    expect(parsePromotionReply('nothing')).toBeNull();
  });
});

describe('buildPromotionUserMessage', () => {
  it('lists groups and each candidate with its evidence', () => {
    const message = buildPromotionUserMessage({
      groups: [{ name: 'Vector databases', category: 'tool', members: ['Pinecone', 'Qdrant'] }],
      candidates: [{ term: 'LanceDB', spellings: ['lancedb'], contexts: ['store embeddings in LanceDB'], suggestedCategory: 'tool' }],
    });
    expect(message).toContain('- Vector databases (tool): Pinecone, Qdrant');
    expect(message).toContain('- term: "LanceDB"');
    expect(message).toContain('also written: "lancedb"');
    expect(message).toContain('the user filed it as: tool');
    expect(message).toContain('seen in: "store embeddings in LanceDB"');
  });
});
