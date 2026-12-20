// Standalone sandbox script: prints a random quote and a random number.
// Not imported by any app or service. Run with: node scripts/sandbox/random-quote.mjs

const quotes = [
    'Simplicity is prerequisite for reliability.',
    'Make it work, make it right, make it fast.',
    'Code is read more often than it is written.',
    'Premature optimization is the root of all evil.',
];

function pick(items) {
    return items[Math.floor(Math.random() * items.length)];
}

const max = Number(process.argv[2]) || 100;

console.log(`Quote: ${pick(quotes)}`);
console.log(`Random number (1-${max}): ${Math.floor(Math.random() * max) + 1}`);
