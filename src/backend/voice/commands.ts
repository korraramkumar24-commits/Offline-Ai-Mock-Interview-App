export type VoiceCommand = 'repeat' | 'hint' | 'skip' | 'pause' | 'resume' | 'stop';

const commandPhrases: ReadonlyArray<readonly [VoiceCommand, readonly string[]]> = [
  ['repeat', ['repeat']],
  ['hint', ['hint']],
  ['skip', ['skip']],
  ['pause', ['pause']],
  ['resume', ['resume']],
  ['stop', ["i'm done", 'im done', 'stop interview']],
];

function normalize(value: string): string {
  return value
    .toLocaleLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function similarity(left: string, right: string): number {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    let diagonal = previous[0];
    previous[0] = row;
    for (let column = 1; column <= right.length; column += 1) {
      const above = previous[column];
      previous[column] = Math.min(
        previous[column] + 1,
        previous[column - 1] + 1,
        diagonal + (left[row - 1] === right[column - 1] ? 0 : 1),
      );
      diagonal = above;
    }
  }
  const length = Math.max(left.length, right.length);
  return length === 0 ? 1 : 1 - previous[right.length] / length;
}

export function recognizeVoiceCommand(utterance: string): VoiceCommand | null {
  const normalized = normalize(utterance);
  if (!normalized || normalized.split(' ').length > 4) return null;

  for (const [command, phrases] of commandPhrases) {
    if (phrases.some((phrase) => similarity(normalized, normalize(phrase)) >= 0.85)) {
      return command;
    }
  }
  return null;
}
