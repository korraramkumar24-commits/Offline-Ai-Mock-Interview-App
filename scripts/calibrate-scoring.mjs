import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

function parseCsvRow(line) {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === ',' && !quoted) {
      cells.push(cell);
      cell = '';
    } else {
      cell += character;
    }
  }
  if (quoted) throw new Error('CSV contains an unclosed quoted field');
  cells.push(cell);
  return cells;
}

async function main() {
  const inputPath = process.argv[2];
  if (!inputPath) throw new Error('Usage: npm run calibrate -- <scores.csv>');
  const contents = await readFile(resolve(inputPath), 'utf8');
  const lines = contents.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) throw new Error('CSV must contain a header and at least one score row');
  const header = parseCsvRow(lines[0]).map((column) => column.trim());
  const predictedIndex = header.indexOf('predicted_score');
  const teacherIndex = header.indexOf('teacher_score');
  if (predictedIndex < 0 || teacherIndex < 0) {
    throw new Error('CSV must include predicted_score and teacher_score columns');
  }

  const differences = lines.slice(1).map((line, index) => {
    const row = parseCsvRow(line);
    const predicted = Number(row[predictedIndex]);
    const teacher = Number(row[teacherIndex]);
    if (!Number.isFinite(predicted) || !Number.isFinite(teacher)) {
      throw new Error(`Invalid numeric score on CSV row ${index + 2}`);
    }
    if (predicted < 0 || predicted > 100 || teacher < 0 || teacher > 100) {
      throw new Error(`Scores must be between 0 and 100 on CSV row ${index + 2}`);
    }
    return Math.abs(predicted - teacher);
  });
  const mae = differences.reduce((sum, difference) => sum + difference, 0) / differences.length;
  console.log(`Examples: ${differences.length}`);
  console.log(`Mean absolute difference: ${mae.toFixed(2)}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Score calibration failed');
  process.exitCode = 1;
});
