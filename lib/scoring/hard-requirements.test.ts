import { describe, expect, it } from 'vitest';
import type { HardRequirement, UserProfile } from '@/lib/db';
import { evaluateHardRequirement } from './hard-requirements';

const profile = (more: Partial<UserProfile> = {}): UserProfile => ({
  id: 'singleton',
  skillsAndTools: [],
  credentials: [],
  methods: [],
  domainKnowledge: [],
  fieldsOfStudy: [],
  clearances: [],
  targetJobs: [],
  targetIndustries: [],
  ...more,
});

const sameTerm = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const evaluate = (requirement: HardRequirement, more?: Partial<UserProfile>) => evaluateHardRequirement(requirement, profile(more), sameTerm);

describe('evaluateHardRequirement', () => {
  describe('years of experience', () => {
    const yoe = (minimum: number | null, preferred: number | null): HardRequirement => ({ dimension: 'yoe', minimum, preferred });

    it('fails below the minimum, passes at it', () => {
      expect(evaluate(yoe(5, null), { yearsOfExperience: 3 })).toBe('fail');
      expect(evaluate(yoe(5, null), { yearsOfExperience: 5 })).toBe('pass');
    });

    it('exceeds at or above the preferred value ("3-5 years")', () => {
      expect(evaluate(yoe(3, 5), { yearsOfExperience: 4 })).toBe('pass');
      expect(evaluate(yoe(3, 5), { yearsOfExperience: 6 })).toBe('exceeds');
    });

    it('cannot evaluate a stated minimum when the profile leaves it blank', () => {
      expect(evaluate(yoe(5, null))).toBe('unevaluated');
    });

    it('never calls a preferred-only requirement met when the profile doesn’t say', () => {
      expect(evaluate(yoe(null, 5))).toBe('unevaluated');
    });

    it('marks a preferred level the user lacks as short, never failed', () => {
      expect(evaluate(yoe(null, 5), { yearsOfExperience: 3 })).toBe('short');
      expect(evaluate(yoe(null, 5), { yearsOfExperience: 6 })).toBe('exceeds');
      // With a minimum met, missing the preferred level is still a pass.
      expect(evaluate(yoe(2, 5), { yearsOfExperience: 3 })).toBe('pass');
    });
  });

  describe('education', () => {
    const education = (minimum: string | null, preferred: string | null): HardRequirement => ({ dimension: 'education', minimum, preferred });

    it('compares on the ladder', () => {
      expect(evaluate(education('bachelor', null), { educationLevel: 'master' })).toBe('pass');
      expect(evaluate(education('bachelor', null), { educationLevel: 'high_school' })).toBe('fail');
      expect(evaluate(education('bachelor', 'doctorate'), { educationLevel: 'doctorate' })).toBe('exceeds');
    });

    it('treats a preferred-only degree as never gating, and never as met when it isn’t', () => {
      // "Master's preferred"
      expect(evaluate(education(null, 'master'), { educationLevel: 'bachelor' })).toBe('short');
      expect(evaluate(education(null, 'master'), { educationLevel: 'doctorate' })).toBe('exceeds');
    });

    it('ignores values that are not on the ladder', () => {
      expect(evaluate(education('phd-ish', null), { educationLevel: 'bachelor' })).toBe('pass');
    });
  });

  describe('certifications and clearances', () => {
    const certification = (minimum: string[] | null, preferred: string[] | null = null): HardRequirement => ({
      dimension: 'certification',
      minimum,
      preferred,
    });

    it('fails unless every required item is held', () => {
      expect(evaluate(certification(['CPA', 'CFA']), { credentials: ['CPA'] })).toBe('fail');
      expect(evaluate(certification(['CPA', 'CFA']), { credentials: ['cfa', 'CPA'] })).toBe('pass');
    });

    it('exceeds when every preferred item is held too', () => {
      expect(evaluate(certification(['CPA'], ['CFA']), { credentials: ['CPA', 'CFA'] })).toBe('exceeds');
    });

    it('cannot evaluate when the profile list is empty', () => {
      expect(evaluate(certification(['CPA']))).toBe('unevaluated');
    });

    it('treats an empty required list as nothing stated', () => {
      expect(evaluate(certification([]), { credentials: ['CPA'] })).toBe('pass');
    });

    it('checks clearances against the clearances list', () => {
      const clearance: HardRequirement = { dimension: 'clearance', minimum: ['SC'], preferred: null };
      expect(evaluate(clearance, { clearances: ['SC'], credentials: [] })).toBe('pass');
      expect(evaluate(clearance, { credentials: ['SC'] })).toBe('unevaluated');
    });
  });
});

describe('clearances', () => {
  const clearance = (minimum: string[] | null, preferred: string[] | null = null): HardRequirement => ({ dimension: 'clearance', minimum, preferred });

  it('never counts a clearance as met when the profile names none', () => {
    // The bug: "SC preferred" showed as matched for someone who'd said nothing about clearances.
    expect(evaluate(clearance(null, ['SC']))).toBe('unevaluated');
    expect(evaluate(clearance(['SC']))).toBe('unevaluated');
  });

  it('fails a required clearance, and marks a preferred one short, for someone who holds none', () => {
    expect(evaluate(clearance(['SC']), { holdsNoClearance: true })).toBe('fail');
    expect(evaluate(clearance(null, ['SC']), { holdsNoClearance: true })).toBe('short');
  });

  it('compares levels within a country: a higher clearance meets a lower one', () => {
    expect(evaluate(clearance(['SC']), { clearances: ['DV'] })).toBe('pass');
    expect(evaluate(clearance(['DV']), { clearances: ['SC clearance'] })).toBe('fail');
    expect(evaluate(clearance(['Secret']), { clearances: ['Top Secret'] })).toBe('pass');
    expect(evaluate(clearance(null, ['TS/SCI']), { clearances: ['Secret'] })).toBe('short');
  });

  it('never lets one country’s clearance meet another’s', () => {
    expect(evaluate(clearance(['Secret']), { clearances: ['DV'] })).toBe('fail');
  });

  it('compares a clearance outside the known schemes by name', () => {
    expect(evaluate(clearance(['Agency Badge']), { clearances: ['agency badge'] })).toBe('pass');
    expect(evaluate(clearance(['NATO Secret']), { clearances: ['Secret'] })).toBe('fail');
  });
});
