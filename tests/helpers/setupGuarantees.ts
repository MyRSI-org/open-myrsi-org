// What tests/setup.ts guarantees every test file, whatever environment it runs in. A server test file (.test.ts) runs in
// node and a screen test file (.test.tsx) in jsdom (vite.config.ts, the two projects); a .test.ts that needs the DOM
// says `// @vitest-environment jsdom` on its first line. Each kind of file runs these checks
// (tests/testEnvironmentNode.test.ts, tests/testEnvironmentDom.test.tsx, tests/testEnvironmentDocblock.test.ts).
import { expect, it } from 'vitest';
import { publishOrgSignal } from '../../lib/db/realtimePublish.js';
import { signalCutOff } from '../../lib/db/commsCutSignal.js';
import { capturedRealtimeSignals } from './realtimeCapture';
import { capturedCutSignals } from './commsCutCapture';

export function itKeepsTheSetupGuarantees(): void {
    it('stubs the env the server modules read at import', () => {
        expect(process.env.SUPABASE_URL).toBeTruthy();
        expect(process.env.SUPABASE_SERVICE_ROLE_KEY).toBeTruthy();
        expect(process.env.JWT_SECRET).toBeTruthy();
        expect(process.env.SECRETS_ENCRYPTION_KEY).toBeTruthy();
        expect(process.env.LOG_LEVEL).toBeTruthy();
    });

    it('lands an org signal in the realtime capture, never on the network', async () => {
        await publishOrgSignal('db-changes-org-env', 'probe_update', { id: 7 });
        expect(capturedRealtimeSignals()).toEqual([{ channel: 'db-changes-org-env', event: 'probe_update', payload: { id: 7 } }]);
    });

    it('empties the realtime capture before every test', () => {
        expect(capturedRealtimeSignals()).toEqual([]);
    });

    it('lands a comms cut in the cut capture, never behind the writer', () => {
        signalCutOff('org-env', [7], 'unit_move');
        expect(capturedCutSignals()).toEqual([{ kind: 'cut', org: 'org-env', ids: [7], reason: 'unit_move' }]);
    });

    it('empties the cut capture before every test', () => {
        expect(capturedCutSignals()).toEqual([]);
    });

    it('refuses a request to the Realtime network and the stub database', async () => {
        await expect(fetch('https://example.supabase.co/realtime/v1/api/broadcast', { method: 'POST' })).rejects.toThrow('the Realtime network is closed');
        await expect(fetch('http://localhost:54321/rest/v1/users?select=id')).rejects.toMatchObject({ name: 'AbortError' });
    });
}
