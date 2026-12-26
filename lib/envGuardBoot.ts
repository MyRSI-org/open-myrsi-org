// Runs the checks of lib/envGuard.ts as it loads. The server imports this first, so nothing else reads a setting before they pass.
import { assertBootSecrets, bootSecretsWarnings, leakedKeyWords, NOT_PRODUCTION, openCookieWords } from './envGuard.js';
import { log } from './log.js';

assertBootSecrets();
const production = process.env.NODE_ENV === 'production';
if (!production) log.warn(NOT_PRODUCTION);
for (const words of bootSecretsWarnings()) log[production ? 'error' : 'warn']('server setting needs attention', { words });
const leaked = leakedKeyWords();
if (leaked) log.error('server setting needs attention', { words: leaked });
const cookies = openCookieWords();
if (cookies) log.warn('server setting needs attention', { words: cookies });
