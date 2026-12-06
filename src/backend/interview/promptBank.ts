import { bundledPromptBank } from './promptBankData';

export type InterviewStyle = 'friendly' | 'standard' | 'strict' | 'rapid';
export type PromptKind = 'greeting' | 'reaction' | 'reaction-high' | 'reaction-low' | 'transition';
export type PromptBank = Record<PromptKind, Record<InterviewStyle, string[]>>;

export async function loadInterviewPromptBank(): Promise<PromptBank> {
  return bundledPromptBank;
}

export function takeInterviewPhrase(
  kind: PromptKind,
  style: InterviewStyle,
  bank: PromptBank,
  used: Set<string>,
): string | undefined {
  const variants = bank[kind][style];
  for (let index = 0; index < variants.length; index += 1) {
    const key = `${kind}:${style}:${index}`;
    if (used.has(key)) continue;
    used.add(key);
    return variants[index];
  }
  return undefined;
}
