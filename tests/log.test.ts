import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { log, refreshLogLevel, LOG_STRING_MAX } from '../lib/log';
import { timeBudget } from './helpers/timeBudget';

describe('lib/log', () => {
    let stdoutSpy: ReturnType<typeof vi.spyOn>;
    let stderrSpy: ReturnType<typeof vi.spyOn>;
    let savedLevel: string | undefined;

    beforeEach(() => {
        savedLevel = process.env.LOG_LEVEL;
        process.env.LOG_LEVEL = 'debug';
        refreshLogLevel();
        stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    });

    afterEach(() => {
        stdoutSpy.mockRestore();
        stderrSpy.mockRestore();
        if (savedLevel === undefined) delete process.env.LOG_LEVEL;
        else process.env.LOG_LEVEL = savedLevel;
        refreshLogLevel();
    });

    function lastLine(spy: ReturnType<typeof vi.spyOn>): Record<string, unknown> {
        const calls = spy.mock.calls;
        const last = calls[calls.length - 1]?.[0] as string;
        return JSON.parse(last.trim());
    }

    it('emits JSON with ts/level/msg', () => {
        log.info('hello');
        const rec = lastLine(stdoutSpy);
        expect(rec.level).toBe('info');
        expect(rec.msg).toBe('hello');
        expect(typeof rec.ts).toBe('string');
        // ts is a valid ISO 8601 timestamp
        expect(new Date(rec.ts as string).toISOString()).toBe(rec.ts);
    });

    it('routes warn/error to stderr, info/debug to stdout', () => {
        log.debug('d');
        log.info('i');
        expect(stdoutSpy).toHaveBeenCalledTimes(2);
        expect(stderrSpy).toHaveBeenCalledTimes(0);

        log.warn('w');
        log.error('e');
        expect(stdoutSpy).toHaveBeenCalledTimes(2);
        expect(stderrSpy).toHaveBeenCalledTimes(2);
    });

    it('merges fields into the JSON record', () => {
        log.info('hi', { userId: 42, action: 'foo' });
        const rec = lastLine(stdoutSpy);
        expect(rec.userId).toBe(42);
        expect(rec.action).toBe('foo');
    });

    it('serializes Error under `err` to {name,message,stack}', () => {
        const e = new Error('boom');
        log.error('failed', { err: e });
        const rec = lastLine(stderrSpy);
        const err = rec.err as { name: string; message: string; stack: string };
        expect(err.name).toBe('Error');
        expect(err.message).toBe('boom');
        expect(typeof err.stack).toBe('string');
    });

    it("a Storage error (storage-js's StorageError shape) keeps its name and status code, never the Storage service's words", () => {
        const words = 'The resource was not found: org-media/aaaa/secret-plan.png';
        const e = Object.assign(new Error(words), { name: 'StorageApiError', __isStorageError: true, status: 404, statusCode: '404' });
        log.warn('org media sign failed', { err: e });
        const rec = lastLine(stderrSpy);
        expect(rec.err).toEqual({ name: 'StorageApiError', code: '404' });
        expect(JSON.stringify(rec)).not.toContain('secret-plan');
    });

    it('a Discord id never reaches a line, wherever it was: a field, a list, a message, a stack, a child\'s context', () => {
        const id = '123456789012345678';
        const err = new Error(`no guild ${id}`);
        log.child({ guild: id }).error(`member ${id} left`, { a: id, b: [`<@${id}>`], c: { d: `/channels/${id}/messages/22345678901234567890` }, err });
        const line = stderrSpy.mock.calls.at(-1)?.[0] as string;
        expect(line).not.toMatch(/[0-9]{17}/);
        const rec = JSON.parse(line) as Record<string, unknown>;
        expect(rec).toMatchObject({ guild: '[discord id]', msg: 'member [discord id] left', a: '[discord id]', b: ['<@[discord id]>'], c: { d: '/channels/[discord id]/messages/[discord id]' } });
        expect((rec.err as { message: string }).message).toBe('no guild [discord id]');
    });

    it('keeps what is not one: an in-app id, a uuid, an instant, a request id, a longer number', () => {
        const kept = { userId: 4242, org: '11111111-1111-4111-8111-111111111111', at: '2026-11-25T01:02:03.456Z', hash: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678901234567', stripe: 'cus_Ab12345678901234567', long: '1'.repeat(21), short: '1'.repeat(16), n: 123456789012345 };
        log.info('kept', kept);
        expect(lastLine(stdoutSpy)).toMatchObject(kept);
    });

    it('child() adds context to every record', () => {
        const reqLog = log.child({ requestId: 'r1' });
        reqLog.info('x', { extra: true });
        const rec = lastLine(stdoutSpy);
        expect(rec.requestId).toBe('r1');
        expect(rec.extra).toBe(true);
    });

    it('respects LOG_LEVEL=warn — suppresses debug/info, passes warn/error', () => {
        process.env.LOG_LEVEL = 'warn';
        refreshLogLevel();
        log.debug('d');
        log.info('i');
        log.warn('w');
        log.error('e');
        expect(stdoutSpy).toHaveBeenCalledTimes(0);
        expect(stderrSpy).toHaveBeenCalledTimes(2);
    });

    // A field a caller filled was written whole (4 MB a line). Every log site inherits the cap.
    it('writes a 1 MB string field as a bounded line, cut and marked with its length, the other fields as they were', () => {
        const big = 'Z'.repeat(1024 * 1024);
        log.child({ module: 'm' }).error(big, { action: big, userId: 7, nested: { note: big }, list: [big], err: new Error(big) });
        const line = stderrSpy.mock.calls.at(-1)?.[0] as string;
        expect(line.length).toBeLessThan(6 * (LOG_STRING_MAX + 64));
        const rec = JSON.parse(line) as Record<string, any>;
        const cut = `${'Z'.repeat(LOG_STRING_MAX)}...[cut, ${big.length} characters]`;
        expect(rec).toMatchObject({ level: 'error', module: 'm', msg: cut, action: cut, userId: 7, nested: { note: cut }, list: [cut] });
        expect(rec.err.message).toBe(cut);
        expect(rec.err.stack.length).toBeLessThanOrEqual(cut.length);
        // A string at the cap is written whole.
        log.info('x', { action: 'Q'.repeat(LOG_STRING_MAX) });
        expect(lastLine(stdoutSpy).action).toBe('Q'.repeat(LOG_STRING_MAX));
    });

    it('a Discord id the cut falls inside leaves no digits of it on the line', () => {
        const id = '123456789012345678';
        const value = `${'a'.repeat(LOG_STRING_MAX - 9)}${id}${'b'.repeat(100)}`;
        log.info('x', { v: value });
        const rec = lastLine(stdoutSpy);
        expect(rec.v).toBe(`${'a'.repeat(LOG_STRING_MAX - 9)}...[cut, ${value.length} characters]`);
        // Whole inside the cut, it is still replaced.
        const inside = `${id} ${'c'.repeat(LOG_STRING_MAX)}`;
        log.info('x', { v: inside });
        expect(String(lastLine(stdoutSpy).v).startsWith('[discord id] ccc')).toBe(true);
    });

    // The digit run the cut splits is found by a loop from the end, not a regex anchored at the end that retries from every start
    // (about 10 ms a string on this crafted head; a hundred in one line, a second). The same cut, in time.
    it('a crafted head (4,000 digits, a letter, digits to the cut and past it) cuts the same, in linear time', () => {
        const crafted = `${'1'.repeat(4000)}x${'1'.repeat(95)}${'2'.repeat(50)}`;
        const started = performance.now();
        log.info('x', { many: Array.from({ length: 100 }, () => crafted) });
        const took = performance.now() - started;
        const rec = lastLine(stdoutSpy);
        expect((rec.many as string[])[0]).toBe(`${'1'.repeat(4000)}x...[cut, ${crafted.length} characters]`);
        expect(took).toBeLessThan(timeBudget(250));
    });

    it('respects LOG_LEVEL=silent — suppresses every level', () => {
        process.env.LOG_LEVEL = 'silent';
        refreshLogLevel();
        log.debug('d');
        log.info('i');
        log.warn('w');
        log.error('e');
        expect(stdoutSpy).toHaveBeenCalledTimes(0);
        expect(stderrSpy).toHaveBeenCalledTimes(0);
    });
});
