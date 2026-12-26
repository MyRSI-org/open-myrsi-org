// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// =============================================================================
// The platform's Discord alerts: the bus (lib/platformAlertBus.ts). Every writer emits here after its row has committed; the
// emit answers nothing, never throws and never waits, and does nothing until the server's sink is set. The REAL bus runs here
// (tests/setup.ts's capture unmocked).
// =============================================================================

vi.unmock('../lib/platformAlertBus.js');

const { emitPlatformAlert, setPlatformAlertSink, PLATFORM_ALERT_KINDS } = await import('../lib/platformAlertBus');

const ALERT = { kind: 'payment_failed', organizationId: '11111111-1111-4111-8111-111111111111' } as const;

afterEach(() => { setPlatformAlertSink(null); });

describe('the bus', () => {
    it('does nothing without a sink', () => {
        expect(() => emitPlatformAlert(ALERT)).not.toThrow();
        expect(emitPlatformAlert(ALERT)).toBeUndefined();
    });

    it('hands the alert to the sink, as it is', () => {
        const got: unknown[] = [];
        setPlatformAlertSink((a) => { got.push(a); });
        emitPlatformAlert(ALERT);
        expect(got).toEqual([ALERT]);
    });

    it('never throws, whatever the sink does', () => {
        setPlatformAlertSink(() => { throw new Error('the sink broke'); });
        expect(() => emitPlatformAlert(ALERT)).not.toThrow();
    });

    it('never waits: a sink whose work never settles leaves the emit answered at once', () => {
        let started = false;
        setPlatformAlertSink(() => { started = true; void new Promise(() => undefined); });
        const answer = emitPlatformAlert(ALERT);
        expect(started).toBe(true);
        expect(answer).toBeUndefined();
    });

    it('imports nothing (lib/db writers emit without reaching lib/discord.ts)', () => {
        const src = readFileSync(join(__dirname, '../lib/platformAlertBus.ts'), 'utf8');
        expect(src).not.toMatch(/^\s*import\s/m);
    });

    it('names every kind once', () => {
        expect(new Set(PLATFORM_ALERT_KINDS).size).toBe(PLATFORM_ALERT_KINDS.length);
    });
});
