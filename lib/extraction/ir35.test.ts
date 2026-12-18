import { describe, expect, it } from 'vitest';
import { detectIr35 } from './ir35';

describe('detectIr35', () => {
  it('reads the standard phrasings, keeping the posting’s words as evidence', () => {
    expect(detectIr35('This is a 6 month contract, Outside IR35, fully remote.')).toEqual({ status: 'outside', evidence: 'Outside IR35' });
    expect(detectIr35('The role sits inside of IR35.')).toEqual({ status: 'inside', evidence: 'inside of IR35' });
    expect(detectIr35('Rate: £550/day\nIR35 status: Outside')).toEqual({ status: 'outside', evidence: 'IR35 status: Outside' });
    expect(detectIr35('IR35 - inside')).toEqual({ status: 'inside', evidence: 'IR35 - inside' });
    expect(detectIr35('IR35 determination is outside')).toMatchObject({ status: 'outside' });
    expect(detectIr35('outside IR 35')).toMatchObject({ status: 'outside' });
  });

  it('agrees with itself when a posting repeats the status', () => {
    expect(detectIr35('Outside IR35. ... To confirm, this contract is outside IR35.')).toEqual({ status: 'outside', evidence: 'Outside IR35' });
  });

  it('says nothing when the posting names both or neither', () => {
    expect(detectIr35('We hire contractors whether inside or outside IR35.')).toBeNull();
    expect(detectIr35('Inside/outside IR35 to be confirmed.')).toBeNull();
    expect(detectIr35('Outside IR35 for the first phase, then inside IR35.')).toBeNull();
    expect(detectIr35('IR35 status to be confirmed.')).toBeNull();
    expect(detectIr35('A permanent role based inside the M25.')).toBeNull();
  });
});
