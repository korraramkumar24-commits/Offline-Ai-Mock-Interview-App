import { cosine, hashEmbedding, retrieveChunks, type SearchChunk } from '../nlp/retrieval';

export type ChatIntent =
  | 'explain_concept'
  | 'give_example'
  | 'compare'
  | 'hr_tip'
  | 'resume_tip'
  | 'start_interview'
  | 'open_code_lab'
  | 'small_talk';

export interface ChatSource {
  id: string;
  title: string;
}

export interface ChatAnswer {
  text: string;
  sources: string[];
}

export interface ChatChunk extends SearchChunk {
  noteSetId: string;
  heading_path: string[];
}

const INTENT_EXAMPLES: Record<ChatIntent, string[]> = {
  explain_concept: ['explain this concept', 'what does it mean', 'how does this work'],
  give_example: ['give me an example', 'show a practical use', 'illustrate this idea'],
  compare: ['compare these concepts', 'what is the difference', 'how are they different'],
  hr_tip: ['help me answer a behavioral question', 'give an interview tip', 'how should I answer hr'],
  resume_tip: ['help improve my resume', 'resume advice', 'how can I improve this bullet'],
  start_interview: ['start a mock interview', 'begin interview practice', 'practice interview questions'],
  open_code_lab: ['open coding practice', 'start code lab', 'help me solve a coding problem'],
  small_talk: ['hello', 'hi there', 'thank you'],
};

const INTENT_TERMS: Record<ChatIntent, string[]> = {
  explain_concept: ['explain', 'what is', 'meaning', 'how does', 'define'],
  give_example: ['example', 'for instance', 'illustrate', 'sample'],
  compare: ['compare', 'difference', 'versus', 'vs', 'contrast'],
  hr_tip: ['behavioral', 'hr', 'strength', 'weakness', 'team', 'conflict', 'star'],
  resume_tip: ['resume', 'cv', 'bullet', 'ats', 'experience'],
  start_interview: ['start interview', 'mock interview', 'practice interview'],
  open_code_lab: ['code lab', 'coding problem', 'code practice', 'algorithm'],
  small_talk: ['hello', 'hi', 'hey', 'thanks', 'thank you'],
};

const INTENTS = Object.keys(INTENT_EXAMPLES) as ChatIntent[];

function classifyIntent(query: string): ChatIntent {
  const normalized = query.toLocaleLowerCase();
  const vector = hashEmbedding(normalized);
  let best: ChatIntent = 'explain_concept';
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const intent of INTENTS) {
    const lexical = INTENT_TERMS[intent].reduce(
      (score, term) => score + (normalized.includes(term) ? 1 : 0),
      0,
    );
    const semantic = Math.max(...INTENT_EXAMPLES[intent].map((example) => (
      cosine(vector, hashEmbedding(example))
    )));
    const score = lexical * 2 + semantic;
    if (score > bestScore) {
      best = intent;
      bestScore = score;
    }
  }
  if (bestScore < 0.3) return 'small_talk';
  return best;
}

function sentenceSummary(content: string): string {
  const cleaned = content
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[`*_>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [cleaned])
    .slice(0, 2)
    .join(' ')
    .slice(0, 480);
}

function scrub(text: string): string {
  return text
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\bwww\.\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(/\s+/)
    .slice(0, 220)
    .join(' ');
}

function sourceTitles(
  chunks: readonly ChatChunk[],
  sources: readonly ChatSource[],
): string[] {
  const titleById = new Map(sources.map((source) => [source.id, source.title]));
  return [...new Set(chunks
    .map((chunk) => titleById.get(chunk.noteSetId))
    .filter((title): title is string => Boolean(title)))];
}

export function answerWithRules(
  query: string,
  chunks: readonly ChatChunk[],
  sources: readonly ChatSource[],
): ChatAnswer {
  const intent = classifyIntent(query);
  const retrieved = retrieveChunks(query, chunks, 3)
    .filter((result) => result.score > 0.05)
    .map((result) => result.chunk);
  let answer = '';

  switch (intent) {
    case 'explain_concept':
      answer = retrieved.length
        ? `From your notes: ${sentenceSummary(retrieved[0].content)}`
        : 'I could not find this topic in your saved notes. Add relevant notes and ask again.';
      break;
    case 'give_example':
      answer = retrieved.length
        ? `Your notes describe this example: ${sentenceSummary(retrieved[0].content)}`
        : 'I could not find an example in your saved notes. Add a relevant note set and ask again.';
      break;
    case 'compare':
      answer = retrieved.length > 1
        ? `Your notes distinguish these ideas. ${sentenceSummary(retrieved[0].content)} ${sentenceSummary(retrieved[1].content)}`
        : retrieved.length
          ? `I found one relevant note section: ${sentenceSummary(retrieved[0].content)} Add notes about the other concept for a grounded comparison.`
          : 'I could not find both concepts in your saved notes, so I cannot compare them reliably.';
      break;
    case 'hr_tip':
      answer = 'Use a concise Situation, Task, Action, and Result structure. Keep context brief, describe your own actions clearly, and finish with an observable outcome.';
      break;
    case 'resume_tip':
      answer = 'Make each resume bullet specific: start with an action, name the scope of the work, and include a measurable result when you can support it.';
      break;
    case 'start_interview':
      answer = 'Choose a saved note topic and interview mode, then start a practice session. I can help you review a concept before you begin.';
      break;
    case 'open_code_lab':
      answer = 'Open Code Lab, choose a problem, and try a solution. Share the problem topic here if you want an explanation from your saved notes.';
      break;
    case 'small_talk':
      answer = 'I can help explain and practice topics from your saved notes. What would you like to work on?';
      break;
  }

  const titles = sourceTitles(retrieved, sources);
  const citation = titles.length ? ` Sources: ${titles.join(', ')}.` : '';
  return {
    text: scrub(`${answer}${citation}`),
    sources: titles,
  };
}
