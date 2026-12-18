import { describe, expect, it } from 'vitest';
import { contractLengthLabel } from './job-card';

describe('contractLengthLabel', () => {
  it('puts a length in months into a short label', () => {
    expect(contractLengthLabel({ text: 'initial 6-month contract', months: 6 })).toBe('6 months');
    expect(contractLengthLabel({ text: '12 months', months: 12 })).toBe('1 year');
    expect(contractLengthLabel({ text: '24 months', months: 24 })).toBe('2 years');
    expect(contractLengthLabel({ text: '1 month', months: 1 })).toBe('1 month');
    expect(contractLengthLabel({ text: '18 months', months: 18 })).toBe('18 months');
    expect(contractLengthLabel({ text: '3 weeks', months: 0.7 })).toBe('3 weeks');
  });

  it('falls back to the posting’s words when there is no number', () => {
    expect(contractLengthLabel({ text: 'until the end of the project', months: null })).toBe('until the end of the project');
  });
});
