export interface NoteMetadata {
  title?: string;
  level?: string;
  language?: string;
}

export interface ChunkDraft {
  content: string;
  heading_path: string[];
  topic: string;
  wordCount: number;
}

export interface ParsedNotes {
  metadata: NoteMetadata;
  content: string;
  chunks: ChunkDraft[];
}

interface Paragraph {
  content: string;
  headingPath: string[];
}

const FRONT_MATTER = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/;
const MIN_WORDS = 80;
const MAX_WORDS = 200;

function parseMetadata(text: string): NoteMetadata {
  const metadata: NoteMetadata = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(title|level|language)\s*:\s*(.*?)\s*$/i);
    if (!match) continue;
    const key = match[1].toLocaleLowerCase() as keyof NoteMetadata;
    const value = match[2].replace(/^(["'])(.*)\1$/, '$2').trim();
    if (value) metadata[key] = value;
  }
  return metadata;
}

function wordCount(value: string): number {
  return value.match(/\b[\p{L}\p{N}_+-]+\b/gu)?.length ?? 0;
}

function splitLongParagraph(paragraph: Paragraph): Paragraph[] {
  const words = paragraph.content.split(/\s+/).filter(Boolean);
  if (words.length <= MAX_WORDS) return [paragraph];
  const result: Paragraph[] = [];
  for (let offset = 0; offset < words.length; offset += MAX_WORDS) {
    result.push({
      content: words.slice(offset, offset + MAX_WORDS).join(' '),
      headingPath: paragraph.headingPath,
    });
  }
  return result;
}

function collectParagraphs(markdown: string): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  const headingPath: string[] = [];
  let lines: string[] = [];
  let inFence = false;

  const flush = (): void => {
    const content = lines.join('\n').trim();
    if (content) paragraphs.push({ content, headingPath: [...headingPath] });
    lines = [];
  };

  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      lines.push(line);
      continue;
    }
    const heading = inFence ? null : line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      flush();
      const depth = heading[1].length;
      headingPath.length = depth - 1;
      headingPath[depth - 1] = heading[2].trim();
      continue;
    }
    if (!inFence && !line.trim()) {
      flush();
      continue;
    }
    lines.push(line);
  }
  flush();
  return paragraphs;
}

function buildChunks(paragraphs: Paragraph[]): ChunkDraft[] {
  const chunks: ChunkDraft[] = [];
  let words: string[] = [];
  let headingPath: string[] = [];

  const flush = (): void => {
    if (!words.length) return;
    const chunkContent = words.join(' ');
    chunks.push({
      content: chunkContent,
      heading_path: headingPath,
      topic: headingPath[headingPath.length - 1] ?? 'General',
      wordCount: words.length,
    });
    words = [];
  };

  for (const paragraph of paragraphs.flatMap(splitLongParagraph)) {
    const remaining = paragraph.content.split(/\s+/).filter(Boolean);
    while (remaining.length) {
      if (!words.length) headingPath = paragraph.headingPath;
      const take = Math.min(MAX_WORDS - words.length, remaining.length);
      words.push(...remaining.splice(0, take));
      if (words.length >= 160 || words.length === MAX_WORDS) flush();
    }
  }
  flush();

  if (chunks.length > 1 && chunks[chunks.length - 1].wordCount < MIN_WORDS) {
    const lastIndex = chunks.length - 1;
    const previous = chunks[lastIndex - 1];
    const last = chunks[lastIndex];
    const previousWords = previous.content.split(/\s+/);
    const lastWords = last.content.split(/\s+/);
    if (previousWords.length + lastWords.length <= MAX_WORDS) {
      const mergedWords = [...previousWords, ...lastWords];
      chunks.splice(lastIndex - 1, 2, {
        content: mergedWords.join(' '),
        heading_path: previous.heading_path,
        topic: previous.topic,
        wordCount: mergedWords.length,
      });
    } else {
      const transfer = Math.min(MIN_WORDS - lastWords.length, previousWords.length - MIN_WORDS);
      if (transfer > 0) {
        const moved = previousWords.splice(-transfer);
        const balancedLast = [...moved, ...lastWords];
        chunks[lastIndex - 1] = {
          ...previous,
          content: previousWords.join(' '),
          wordCount: previousWords.length,
        };
        chunks[lastIndex] = {
          ...last,
          content: balancedLast.join(' '),
          wordCount: balancedLast.length,
        };
      }
    }
  }
  return chunks;
}

export function parseNotes(markdown: string): ParsedNotes {
  const normalized = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  const frontMatterMatch = normalized.match(FRONT_MATTER);
  const metadata = frontMatterMatch ? parseMetadata(frontMatterMatch[1]) : {};
  const content = frontMatterMatch
    ? normalized.slice(frontMatterMatch[0].length).trim()
    : normalized;
  return {
    metadata,
    content,
    chunks: buildChunks(collectParagraphs(content)),
  };
}

export function countWords(text: string): number {
  return wordCount(text);
}
