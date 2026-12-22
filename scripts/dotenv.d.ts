// dotenv.js stays plain JS because five .mjs scripts import it with no build
// step. next.config.ts is the one TypeScript caller, and needs this to type it.
export function readDotEnv(path: string): Record<string, string>;
