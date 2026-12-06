import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/backend/core/db';
import { createBackend } from '../../src/backend';
import { calculateAtsScore } from '../../src/backend/resume/atsScore';
import { matchResumeSkills } from '../../src/backend/resume/analyze';
import { parseResume } from '../../src/backend/resume/parse';
import type { SkillEntry } from '../../src/backend/resume/analyze';

const skillEntries: SkillEntry[] = [
  { name: 'TypeScript', category: 'Programming', aliases: ['ts'] },
  { name: 'React', category: 'Web', aliases: ['reactjs'] },
];

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe('resume parser and ATS scoring', () => {
  it('parses labeled sections, contact entities, bullets and dates from a one-page fixture', () => {
    const parsed = parseResume(`Alex Morgan
alex@example.com | +1 555 555 1212 | https://github.com/alex

SUMMARY
Software engineer with five years of experience.

EXPERIENCE
2021 - Present
- Built a service that reduced processing time by 35%.

EDUCATION
B.S. Computer Science, 2020, CGPA: 3.8/4.0

SKILLS
TypeScript, React`);

    expect(parsed.entities).toMatchObject({
      name: 'Alex Morgan',
      email: 'alex@example.com',
      links: ['https://github.com/alex'],
      cgpa: 'CGPA: 3.8/4.0',
    });
    expect(parsed.sections.experience).toContain('Built a service');
    expect(parsed.bullets).toEqual(['Built a service that reduced processing time by 35%.']);
    expect(parsed.dateRanges).toEqual(['2021 - Present']);
    expect(parsed.entities.degrees).toContain('B.S');
  });

  it('keeps content in separate sections for a multi-column-like text fixture', () => {
    const parsed = parseResume(`Taylor Quinn
taylor@example.com

EXPERIENCE
2020 - 2022
- Delivered API improvements.

PROJECTS
Inventory dashboard
- Created a dashboard for warehouse reports.

CERTIFICATIONS
AWS Certified Developer

ACHIEVEMENTS
Hackathon finalist`);

    expect(parsed.sections.experience).toContain('Delivered API improvements');
    expect(parsed.sections.projects).toContain('Inventory dashboard');
    expect(parsed.sections.certifications).toContain('AWS Certified Developer');
    expect(parsed.sections.achievements).toContain('Hackathon finalist');
  });

  it('fuzzy matches skill aliases and returns evidence', async () => {
    const matches = await matchResumeSkills(
      'Built a reactjs dashboard with typescrpt.',
      skillEntries,
    );

    expect(matches.map((skill) => skill.name)).toEqual(['TypeScript', 'React']);
    expect(matches.every((skill) => skill.evidence.length > 0)).toBe(true);
  });

  it('applies the published ATS weights to a golden score', () => {
    expect(calculateAtsScore({
      structure: 100,
      skillsMatch: 50,
      bulletQuality: 80,
      impact: 40,
      hygiene: 90,
    })).toEqual({
      atsScore: 70,
      parts: {
        structure: 100,
        skillsMatch: 50,
        bulletQuality: 80,
        impact: 40,
        hygiene: 90,
      },
    });
  });
});

describe('ResumeApi', () => {
  it('analyzes, lists, reads and removes encrypted resume data', async () => {
    const backend = createBackend({ useMock: false });
    await backend.auth.register(`resume-${crypto.randomUUID()}`, 'secure-resume-pass');
    const file = new File([`Alex Morgan
alex@example.com

SUMMARY
Software engineer.

EXPERIENCE
- Built a TypeScript service used by 1,200 customers.

EDUCATION
B.S. Computer Science, 2022

SKILLS
TypeScript, React, SQL`], 'resume.txt', { type: 'text/plain' });

    const analysis = await backend.resume.analyze(file);
    expect(analysis.atsScore).toBeGreaterThan(0);
    expect(analysis.skills.map((skill) => skill.name)).toContain('TypeScript');
    await expect(backend.resume.list()).resolves.toMatchObject([
      { id: analysis.id, fileName: 'resume.txt', atsScore: analysis.atsScore },
    ]);
    await expect(backend.resume.get(analysis.id)).resolves.toEqual(analysis);

    const stored = await db.resumes.get(analysis.id);
    expect(stored?.raw_text).toMatchObject({ iv: expect.any(String), ct: expect.any(String) });
    expect(stored?.parsed_json).toMatchObject({ iv: expect.any(String), ct: expect.any(String) });

    await backend.resume.remove(analysis.id);
    await expect(backend.resume.get(analysis.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    backend.auth.lock();
  });
});
