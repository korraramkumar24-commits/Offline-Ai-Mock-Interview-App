function isConsonant(word: string, index: number): boolean {
  const character = word[index];
  if ('aeiou'.includes(character)) return false;
  return character === 'y' ? index === 0 || !isConsonant(word, index - 1) : true;
}

function measure(word: string): number {
  let count = 0;
  let inVowelSequence = false;
  for (let index = 0; index < word.length; index += 1) {
    if (!isConsonant(word, index)) inVowelSequence = true;
    else if (inVowelSequence) {
      count += 1;
      inVowelSequence = false;
    }
  }
  return count;
}

function hasVowel(word: string): boolean {
  return [...word].some((_, index) => !isConsonant(word, index));
}

function isDoubleConsonant(word: string): boolean {
  const end = word.length - 1;
  return end > 0 && word[end] === word[end - 1] && isConsonant(word, end);
}

function isCvc(word: string): boolean {
  if (word.length < 3) return false;
  const end = word.length - 1;
  return isConsonant(word, end)
    && !isConsonant(word, end - 1)
    && isConsonant(word, end - 2)
    && !'wxy'.includes(word[end]);
}

function replaceSuffix(word: string, suffix: string, replacement: string, minMeasure: number): string {
  if (!word.endsWith(suffix)) return word;
  const stem = word.slice(0, -suffix.length);
  return measure(stem) > minMeasure ? stem + replacement : word;
}

export function porterStem(input: string): string {
  let word = input.toLocaleLowerCase().replace(/[^a-z]/g, '');
  if (word.length < 3) return word;
  if (word.startsWith('y')) word = `Y${word.slice(1)}`;

  if (word.endsWith('sses')) word = word.slice(0, -2);
  else if (word.endsWith('ies')) word = `${word.slice(0, -3)}i`;
  else if (word.endsWith('s') && !word.endsWith('ss')) word = word.slice(0, -1);

  if (word.endsWith('eed')) {
    const stem = word.slice(0, -3);
    if (measure(stem) > 0) word = `${stem}ee`;
  } else if (word.endsWith('ed') && hasVowel(word.slice(0, -2))) {
    word = word.slice(0, -2);
    if (/(at|bl|iz)$/.test(word)) word += 'e';
    else if (isDoubleConsonant(word) && !/[lsz]$/.test(word)) word = word.slice(0, -1);
    else if (measure(word) === 1 && isCvc(word)) word += 'e';
  } else if (word.endsWith('ing') && hasVowel(word.slice(0, -3))) {
    word = word.slice(0, -3);
    if (/(at|bl|iz)$/.test(word)) word += 'e';
    else if (isDoubleConsonant(word) && !/[lsz]$/.test(word)) word = word.slice(0, -1);
    else if (measure(word) === 1 && isCvc(word)) word += 'e';
  }

  if (word.endsWith('y') && hasVowel(word.slice(0, -1))) {
    word = `${word.slice(0, -1)}i`;
  }

  const stepTwo: ReadonlyArray<readonly [string, string]> = [
    ['ational', 'ate'], ['tional', 'tion'], ['enci', 'ence'], ['anci', 'ance'],
    ['izer', 'ize'], ['abli', 'able'], ['alli', 'al'], ['entli', 'ent'],
    ['eli', 'e'], ['ousli', 'ous'], ['ization', 'ize'], ['ation', 'ate'],
    ['ator', 'ate'], ['alism', 'al'], ['iveness', 'ive'], ['fulness', 'ful'],
    ['ousness', 'ous'], ['aliti', 'al'], ['iviti', 'ive'], ['biliti', 'ble'],
    ['logi', 'log'],
  ];
  for (const [suffix, replacement] of stepTwo) {
    if (word.endsWith(suffix)) {
      word = replaceSuffix(word, suffix, replacement, 0);
      break;
    }
  }

  const stepThree: ReadonlyArray<readonly [string, string]> = [
    ['icate', 'ic'], ['ative', ''], ['alize', 'al'], ['iciti', 'ic'],
    ['ical', 'ic'], ['ful', ''], ['ness', ''],
  ];
  for (const [suffix, replacement] of stepThree) {
    if (word.endsWith(suffix)) {
      word = replaceSuffix(word, suffix, replacement, 0);
      break;
    }
  }

  const stepFour = [
    'al', 'ance', 'ence', 'er', 'ic', 'able', 'ible', 'ant', 'ement', 'ment',
    'ent', 'ou', 'ism', 'ate', 'iti', 'ous', 'ive', 'ize',
  ];
  for (const suffix of stepFour) {
    if (!word.endsWith(suffix)) continue;
    const stem = word.slice(0, -suffix.length);
    if (measure(stem) > 1) word = stem;
    break;
  }
  if (word.endsWith('ion')) {
    const stem = word.slice(0, -3);
    if (measure(stem) > 1 && /[st]$/.test(stem)) word = stem;
  }

  if (word.endsWith('e')) {
    const stem = word.slice(0, -1);
    const stemMeasure = measure(stem);
    if (stemMeasure > 1 || (stemMeasure === 1 && !isCvc(stem))) word = stem;
  }
  if (word.endsWith('ll') && measure(word) > 1) word = word.slice(0, -1);
  if (word.startsWith('Y')) word = `y${word.slice(1)}`;
  return word;
}
