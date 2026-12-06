import type { ResumeAnalysis } from '../../contracts';

export interface AtsParts {
  structure: number;
  skillsMatch: number;
  bulletQuality: number;
  impact: number;
  hygiene: number;
}

export function calculateAtsScore(parts: AtsParts): Pick<ResumeAnalysis, 'atsScore' | 'parts'> {
  const normalized = {
    structure: clamp(parts.structure),
    skillsMatch: clamp(parts.skillsMatch),
    bulletQuality: clamp(parts.bulletQuality),
    impact: clamp(parts.impact),
    hygiene: clamp(parts.hygiene),
  };
  const atsScore = Math.round(
    normalized.structure * 0.2
    + normalized.skillsMatch * 0.3
    + normalized.bulletQuality * 0.25
    + normalized.impact * 0.15
    + normalized.hygiene * 0.1,
  );
  return { atsScore, parts: normalized };
}

function clamp(value: number): number {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
}
