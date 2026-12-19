import { randomInt } from 'node:crypto';

function parseArgs(args) {
  const options = { count: 10, length: 13 };
  for (let index = 0; index < args.length; index += 1) {
    const option = args[index];
    if (option === '--help' || option === '-h') {
      console.log('Usage: npm run generate:eans -- [--count N] [--length 8|13|14]');
      process.exit(0);
    }
    const value = args[index + 1];
    if (option === '--count') {
      options.count = Number(value);
      index += 1;
    } else if (option === '--length') {
      options.length = Number(value);
      index += 1;
    } else {
      throw new Error(`Unknown option: ${option}`);
    }
  }
  if (!Number.isInteger(options.count) || options.count < 1 || options.count > 10_000) {
    throw new Error('--count must be an integer from 1 to 10000.');
  }
  if (![8, 13, 14].includes(options.length)) {
    throw new Error('--length must be 8, 13, or 14.');
  }
  return options;
}

function generateEan(length) {
  const digits = Array.from({ length: length - 1 }, () => randomInt(0, 10));
  let sum = 0;
  let weight = 3;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    sum += digits[index] * weight;
    weight = weight === 3 ? 1 : 3;
  }
  const checkDigit = (10 - (sum % 10)) % 10;
  return `${digits.join('')}${checkDigit}`;
}

try {
  const { count, length } = parseArgs(process.argv.slice(2));
  const generated = new Set();
  while (generated.size < count) generated.add(generateEan(length));
  console.log([...generated].join('\n'));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
