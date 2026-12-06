const fs = require('node:fs');
const path = require('node:path');

const source = path.join(__dirname, '..', 'src', 'data', 'question-bank.json');
const destination = path.join(__dirname, '..', 'data', 'question-bank.json');
const bank = JSON.parse(fs.readFileSync(source, 'utf8'));

for (const category of ['technical', 'hr']) {
  if (!Array.isArray(bank[category]) || bank[category].length === 0) {
    throw new Error(`Question bank category is missing or empty: ${category}`);
  }
}

fs.mkdirSync(path.dirname(destination), { recursive: true });
fs.writeFileSync(destination, `${JSON.stringify(bank, null, 2)}\n`, { flag: 'w' });
console.log(`Seeded ${bank.technical.length} technical and ${bank.hr.length} HR questions.`);
