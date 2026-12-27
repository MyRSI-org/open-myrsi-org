// The server ends itself, as on a signal, and whoever runs it starts it again: what this process still holds in memory is from before.
// It ends with 1, as a host set to start a server again "on failure" leaves one alone that ended with 0.
let end: (() => void) | null = null;
/** server.ts says how, once it listens. */
export const letRestart = (how: () => void): void => { end = how; };
export const askRestart = (): void => { end?.(); };
