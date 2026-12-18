import { describe, expect, it } from 'vitest';
import { withoutPersonalContent, withoutPersonalLines } from './personal-content';

describe('withoutPersonalContent', () => {
  it('removes a block about the reader’s network up to the next real heading, bold lines included', () => {
    const page = [
      '## Insider Connection @Verisk',
      '',
      '2 email credits available today',
      '',
      '**Get 3x more responses when you reach out via email instead of LinkedIn.**',
      '',
      'A. Person & 4 connections',
      '',
      '## Responsibilities',
      '',
      'Build predictive models',
    ].join('\n');
    expect(withoutPersonalContent(page)).toBe('## Responsibilities\n\nBuild predictive models');
  });

  it('removes LinkedIn’s hiring team and people you can reach out to', () => {
    const page = '## Meet the hiring team\n\nA. Recruiter\n\n## People you can reach out to\n\nB. Colleague\n\n## About the job\n\nWe build things.';
    expect(withoutPersonalContent(page)).toBe('## About the job\n\nWe build things.');
  });

  it('removes the board’s match analysis of the reader', () => {
    const page = ['85%GOOD MATCH', '', 'Experience Level100%', '', 'Skill 75%', '', 'Industry Exp.41%', '', 'Represents the skills you have', '', 'Python and SQL'].join('\n');
    expect(withoutPersonalContent(page)).toBe('\n\nPython and SQL');
  });

  it('keeps a posting that has none of it, word for word', () => {
    const page = '## About the job\n\n**Requirements:**\n\n- 3+ years of Python\n- 100% remote team';
    expect(withoutPersonalContent(page)).toBe(page);
  });
});

describe('withoutPersonalLines', () => {
  it('cleans a header block the same way', () => {
    expect(withoutPersonalLines('Data Scientist\nHybrid\n81%GOOD MATCH\nSkill75%\nMid Level')).toBe('Data Scientist\nHybrid\nMid Level');
  });
});
