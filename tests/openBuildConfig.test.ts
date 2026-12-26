import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// The build puts a setting into the pages only when its name starts with VITE_. An empty prefix, or reading every setting while the
// site is built, would let the server's own keys into a file every visitor downloads.
const vite = readFileSync(join(process.cwd(), 'vite.config.ts'), 'utf8');

it('only settings that start with VITE_ can reach the browser', () => {
    expect(vite.match(/envPrefix:.*/g)).toEqual(["envPrefix: 'VITE_',"]);
    expect(vite).not.toMatch(/loadEnv\([^)]*,\s*['"`]['"`]\s*\)/);
    expect(vite).not.toMatch(/\bdefine\s*:/);
});
