// Standalone helper script. Not imported by any app or service.
// Usage: node scripts/hello.mjs [name]

const name = process.argv[2] ?? 'world';

function greet(who) {
    return `Hello, ${who}! Node ${process.version} on ${process.platform}.`;
}

console.log(greet(name));
