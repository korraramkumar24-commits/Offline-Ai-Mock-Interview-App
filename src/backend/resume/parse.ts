export type ResumeSection =
  | 'summary'
  | 'education'
  | 'experience'
  | 'projects'
  | 'skills'
  | 'certifications'
  | 'achievements';

export interface ParsedResume {
  sections: Partial<Record<ResumeSection, string>>;
  bullets: string[];
  dateRanges: string[];
  entities: {
    name?: string;
    email?: string;
    phone?: string;
    links: string[];
    degrees: string[];
    years: string[];
    cgpa?: string;
  };
}

const headings: Record<ResumeSection, RegExp> = {
  summary: /^(?:professional\s+)?summary|profile|objective|about\s+me$/i,
  education: /^education(?:al\s+background)?$/i,
  experience: /^(?:work\s+)?experience|employment|professional\s+history$/i,
  projects: /^projects?|selected\s+projects$/i,
  skills: /^(?:technical\s+)?skills|technologies|tools$/i,
  certifications: /^certifications?|licenses?$/i,
  achievements: /^achievements?|awards?|honors?|accomplishments?$/i,
};

function identifySection(line: string): ResumeSection | undefined {
  const normalized = line
    .replace(/^#+\s*/, '')
    .replace(/[\s:|*-]+$/g, '')
    .trim();
  return Object.entries(headings)
    .find(([, pattern]) => pattern.test(normalized))?.[0] as ResumeSection | undefined;
}

export function parseResume(text: string): ParsedResume {
  const normalized = text.replace(/\r\n?/g, '\n').replaceAll(String.fromCharCode(0), '');
  const sections: Partial<Record<ResumeSection, string[]>> = {};
  const lines = normalized.split('\n').map((line) => line.trim()).filter(Boolean);
  let current: ResumeSection = 'summary';
  sections[current] = [];

  for (const line of lines) {
    const heading = identifySection(line);
    if (heading) {
      current = heading;
      sections[current] ??= [];
      continue;
    }
    sections[current] ??= [];
    sections[current]?.push(line);
  }

  const sectionText = Object.fromEntries(
    Object.entries(sections).map(([name, body]) => [name, (body ?? []).join('\n').trim()]),
  ) as Partial<Record<ResumeSection, string>>;
  const allText = normalized;
  const bullets = lines
    .filter((line) => /^(?:[-*•▪]\s+|\d+[.)]\s+)/.test(line))
    .map((line) => line.replace(/^(?:[-*•▪]\s+|\d+[.)]\s+)/, '').trim())
    .filter(Boolean);
  const datePattern = /\b(?:19|20)\d{2}\b\s*(?:[-–—]|to)\s*(?:present|current|(?:19|20)\d{2})\b/gi;
  const dateRanges = [...allText.matchAll(datePattern)].map((match) => match[0]);
  const firstContactless = lines.slice(0, 5).find((line) => (
    !/@|https?:\/\/|www\.|^\+?[\d()\s.-]{7,}$/.test(line)
    && !identifySection(line)
    && line.split(/\s+/).length <= 6
  ));
  const email = allText.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
  const phone = allText.match(/(?:\+\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)?\d{3,4}[\s.-]?\d{4}\b/)?.[0];
  const links = [...new Set(allText.match(/(?:https?:\/\/|www\.)[^\s,;]+/gi) ?? [])];
  const degrees = [...new Set(allText.match(/\b(?:bachelor(?:'s)?|master(?:'s)?|ph\.?d\.?|b\.?tech|m\.?tech|b\.?sc|m\.?sc|b\.?s|m\.?s|b\.?e|m\.?e|mba|associate(?:'s)?)\b/gi) ?? [])];
  const years = [...new Set(allText.match(/\b(?:19|20)\d{2}\b/g) ?? [])];
  const cgpa = allText.match(/\b(?:cgpa|gpa)\s*[:=-]?\s*\d(?:\.\d{1,2})?(?:\s*\/\s*\d(?:\.\d{1,2})?)?/i)?.[0];

  return {
    sections: Object.fromEntries(
      Object.entries(sectionText).filter(([, value]) => Boolean(value)),
    ),
    bullets,
    dateRanges,
    entities: {
      ...(firstContactless ? { name: firstContactless.replace(/^[|•*-]+\s*/, '') } : {}),
      ...(email ? { email } : {}),
      ...(phone ? { phone: phone.trim() } : {}),
      links,
      degrees,
      years,
      ...(cgpa ? { cgpa } : {}),
    },
  };
}
