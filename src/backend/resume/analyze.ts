import type { ResumeAnalysis } from '../../contracts';
import type { EventBus } from '../../contracts/events';
import Fuse from 'fuse.js';
import { embedTexts } from '../nlp/embeddings';
import { cosine } from '../nlp/retrieval';
import { calculateAtsScore } from './atsScore';
import type { ParsedResume } from './parse';
import taxonomy from './skills.json';

export interface SkillEntry {
  name: string;
  category: string;
  aliases: string[];
}

const actionVerbs = /\b(?:achieved|automated|built|created|delivered|designed|developed|implemented|improved|increased|led|launched|managed|optimized|reduced|resolved|scaled|shipped|streamlined)\b/i;
const weakPhrases = /\b(?:responsible for|worked on|helped with|involved in|duties included)\b/i;
const metricPattern = /(?:\b\d+(?:\.\d+)?%|\b\d+(?:,\d{3})*\+?\s*(?:users|customers|requests|records|hours|days|teams|projects|ms|seconds|minutes)\b|\$\s?\d+)/i;

function clamp(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value)));
}

export async function loadSkillTaxonomy(): Promise<SkillEntry[]> {
  return taxonomy as SkillEntry[];
}

export async function matchResumeSkills(
  text: string,
  entries: readonly SkillEntry[],
): Promise<{ name: string; category: string; evidence: string }[]> {
  const fuse = new Fuse([...entries], {
    keys: ['name', 'aliases'],
    threshold: 0.4,
    ignoreLocation: true,
    includeScore: true,
  });
  const lines = text.split(/\n|[;|,]/).map((line) => line.trim()).filter(Boolean);
  const matches = new Map<string, { name: string; category: string; evidence: string }>();
  for (const line of lines) {
    const normalizedLine = ` ${line.toLocaleLowerCase().replace(/[^a-z0-9+#.]+/g, ' ')} `;
    for (const skill of entries) {
      const exact = [skill.name, ...skill.aliases].find((variant) => {
        const normalized = variant.toLocaleLowerCase().replace(/[^a-z0-9+#.]+/g, ' ').trim();
        return normalized.length >= 2 && normalizedLine.includes(` ${normalized} `);
      });
      if (exact) {
        matches.set(skill.name, { name: skill.name, category: skill.category, evidence: line });
      }
    }

    const tokens = line.match(/[\p{L}\p{N}+#]+/gu) ?? [];
    for (let span = 1; span <= 4; span += 1) {
      for (let index = 0; index + span <= tokens.length; index += 1) {
        const phrase = tokens.slice(index, index + span).join(' ');
        if (phrase.length < 3) continue;
        const candidate = fuse.search(phrase).find((result) => (result.score ?? 1) <= 0.4);
        if (candidate && !matches.has(candidate.item.name)) {
          matches.set(candidate.item.name, {
            name: candidate.item.name,
            category: candidate.item.category,
            evidence: line,
          });
        }
      }
    }
  }
  return entries.flatMap((skill) => {
    const match = matches.get(skill.name);
    return match ? [match] : [];
  });
}

function extractJdSkills(text: string, entries: readonly SkillEntry[]): SkillEntry[] {
  const lower = ` ${text.toLocaleLowerCase().replace(/[^a-z0-9+#.]+/g, ' ')} `;
  return entries.filter((entry) => [entry.name, ...entry.aliases].some((alias) => {
    const normalized = alias.toLocaleLowerCase().replace(/[^a-z0-9+#.]+/g, ' ').trim();
    return normalized.length >= 2 && lower.includes(` ${normalized} `);
  }));
}

function dateStyleIssues(text: string): boolean {
  const yearFirst = /\b(?:19|20)\d{2}\s*[-–—]/.test(text);
  const monthFirst = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(?:19|20)\d{2}/i.test(text);
  return yearFirst && monthFirst;
}

export async function analyzeResume(
  parsed: ParsedResume,
  rawText: string,
  jdText: string | undefined,
  events: EventBus,
  taxonomyEntries: readonly SkillEntry[] = taxonomy as SkillEntry[],
): Promise<ResumeAnalysis> {
  const skills = await matchResumeSkills(rawText, taxonomyEntries);
  const bullets = parsed.bullets;
  const jobSkills = jdText?.trim() ? extractJdSkills(jdText, taxonomyEntries) : [];
  const matchedJdSkills = jobSkills.filter((skill) => skills.some((match) => match.name === skill.name));
  const missingKeywords = jobSkills
    .filter((skill) => !matchedJdSkills.some((match) => match.name === skill.name))
    .map((skill) => skill.name);

  let bulletSimilarity = 0;
  if (jdText?.trim() && bullets.length) {
    const vectors = await embedTexts([jdText, ...bullets], events);
    bulletSimilarity = bullets.reduce((sum, _bullet, index) => (
      sum + Math.max(0, cosine(vectors[0], vectors[index + 1]))
    ), 0) / bullets.length;
    if (bulletSimilarity < 0.08 && missingKeywords.length === 0) {
      const inferredMissing = extractJdSkills(jdText, taxonomyEntries)
        .filter((skill) => !skills.some((match) => match.name === skill.name))
        .map((skill) => skill.name);
      missingKeywords.push(...inferredMissing);
    }
  }

  const sections = parsed.sections;
  const wordCount = rawText.trim().split(/\s+/).filter(Boolean).length;
  const requiredSections = ['experience', 'education', 'skills'] as const;
  const presentSections = requiredSections.filter((name) => Boolean(sections[name])).length;
  const structure = clamp(
    presentSections / requiredSections.length * 75
    + (wordCount >= 250 && wordCount <= 1100 ? 25 : wordCount > 0 ? 12 : 0),
  );
  const skillDenominator = jdText?.trim() ? Math.max(1, jobSkills.length) : 6;
  const skillsMatch = clamp(
    jdText?.trim()
      ? matchedJdSkills.length / skillDenominator * 100
      : Math.min(1, skills.length / skillDenominator) * 100,
  );
  const actionRate = bullets.length
    ? bullets.filter((bullet) => actionVerbs.test(bullet)).length / bullets.length
    : 0;
  const bulletQuality = clamp(actionRate * 70 + Math.min(30, bullets.length * 5));
  const metricRate = bullets.length
    ? bullets.filter((bullet) => metricPattern.test(bullet)).length / bullets.length
    : 0;
  const impact = clamp(
    metricRate * 75 + (jdText?.trim() ? bulletSimilarity * 25 : Math.min(25, bullets.length * 5)),
  );
  const hygieneDeductions = [
    !parsed.entities.email && !parsed.entities.phone ? 25 : 0,
    dateStyleIssues(rawText) ? 20 : 0,
    bullets.some((bullet) => weakPhrases.test(bullet)) ? 20 : 0,
    wordCount < 150 || wordCount > 1400 ? 20 : 0,
  ].reduce((sum, deduction) => sum + deduction, 0);
  const hygiene = clamp(100 - hygieneDeductions);
  const scored = calculateAtsScore({ structure, skillsMatch, bulletQuality, impact, hygiene });

  const issues: ResumeAnalysis['issues'] = [];
  const addIssue = (
    condition: boolean,
    severity: ResumeAnalysis['issues'][number]['severity'],
    rule: string,
    message: string,
    fix: string,
  ): void => {
    if (condition) issues.push({ severity, rule, message, fix });
  };
  addIssue(wordCount < 250 || wordCount > 1100, 'medium', 'length', 'The resume length is outside the usual one-to-two-page range.', 'Keep the content focused on relevant evidence and outcomes.');
  addIssue(bullets.length === 0, 'high', 'bullets', 'No achievement bullets were detected.', 'Use concise bullets that describe an action, scope, and result.');
  addIssue(bullets.length > 0 && actionRate < 0.5, 'medium', 'action-verbs', 'Several bullets do not start with a clear action.', 'Lead each bullet with a specific action verb.');
  addIssue(bullets.length > 0 && metricRate === 0, 'medium', 'metrics', 'No measurable outcomes were detected in the bullets.', 'Add truthful numbers, scale, time saved, or quality improvements where available.');
  addIssue(bullets.some((bullet) => weakPhrases.test(bullet)), 'medium', 'weak-phrases', 'One or more bullets use vague phrases.', 'Replace vague wording with your specific contribution and result.');
  for (const section of requiredSections) {
    addIssue(!sections[section], section === 'experience' ? 'high' : 'medium', `missing-${section}`, `The ${section} section was not detected.`, `Add a clearly labeled ${section} section if it applies.`);
  }
  addIssue(dateStyleIssues(rawText), 'low', 'date-format', 'Date formats appear inconsistent.', 'Use one consistent month-year or year format throughout.');
  addIssue(!parsed.entities.email && !parsed.entities.phone, 'high', 'contact', 'No email address or phone number was detected.', 'Add at least one reliable contact method.');
  addIssue(Boolean(jdText?.trim() && missingKeywords.length), 'medium', 'job-keywords', 'Some job-description skills are not demonstrated in the resume.', 'Add relevant evidence for these skills only where it reflects your experience.');

  return {
    id: '',
    ...scored,
    sections: Object.fromEntries(Object.entries(sections).filter(([, value]) => Boolean(value))),
    skills: skills.map(({ name, category }) => ({ name, category })),
    issues,
    missingKeywords: [...new Set(missingKeywords)],
    contact: {
      ...(parsed.entities.email ? { email: parsed.entities.email } : {}),
      ...(parsed.entities.phone ? { phone: parsed.entities.phone } : {}),
      links: parsed.entities.links,
    },
  };
}
