import { describe, expect, it } from 'vitest';
import { canonicalClearance, clearanceLevel, meetsClearance } from './clearance';

describe('clearanceLevel and canonicalClearance', () => {
  it('reads the usual ways each level is written', () => {
    expect(canonicalClearance('Security Check (SC) clearance')).toBe('SC');
    expect(canonicalClearance('Developed Vetting')).toBe('DV');
    expect(canonicalClearance('enhanced DV')).toBe('eDV');
    expect(canonicalClearance('Enhanced SC')).toBe('eSC');
    expect(canonicalClearance('NATO Secret')).toBe('NATO Secret');
    expect(canonicalClearance('eDV')).toBe('eDV');
    expect(canonicalClearance('Counter Terrorist Check')).toBe('CTC');
    expect(canonicalClearance('BPSS')).toBe('BPSS');
    expect(canonicalClearance('NPPV 3')).toBe('NPPV3');
    expect(canonicalClearance('TS/SCI with polygraph')).toBe('TS/SCI');
    expect(canonicalClearance('Top Secret clearance')).toBe('Top Secret');
    expect(canonicalClearance('Secret')).toBe('Secret');
  });

  it('keeps NATO apart from the US levels it shares words with, and a name outside the known schemes as written', () => {
    expect(clearanceLevel('NATO Secret')).toMatchObject({ scheme: 'nato', rank: 2 });
    expect(clearanceLevel('Secret')).toMatchObject({ scheme: 'us', rank: 2 });
    expect(canonicalClearance('  Some  Agency Badge ')).toBe('Some Agency Badge');
  });
});

describe('meetsClearance', () => {
  const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  it('meets the same or a lower level in the same scheme only', () => {
    expect(meetsClearance('eDV', 'DV', sameName)).toBe(true);
    expect(meetsClearance('CTC', 'SC', sameName)).toBe(false);
    expect(meetsClearance('Top Secret', 'DV', sameName)).toBe(false);
    expect(meetsClearance('Top Secret', 'NATO Secret', sameName)).toBe(false);
    expect(meetsClearance('COSMIC Top Secret', 'NATO Secret', sameName)).toBe(true);
  });
});
