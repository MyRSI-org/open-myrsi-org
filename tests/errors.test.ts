import { describe, it, expect } from 'vitest';
import { isOpaqueServerError } from '../lib/errors';

describe('isOpaqueServerError', () => {
    it('flags Supabase PostgrestError shape (string code)', () => {
        const shape = { message: 'column "deleted_at_at" does not exist', code: 'PGRST204', details: null, hint: null };
        expect(isOpaqueServerError(shape)).toBe(true);
        expect(isOpaqueServerError(Object.assign(new Error(shape.message), shape))).toBe(true);
    });

    it('flags Supabase AuthError by name', () => {
        const err = Object.assign(new Error('Invalid JWT'), { name: 'AuthError' });
        expect(isOpaqueServerError(err)).toBe(true);
    });

    it('flags AuthApiError variant', () => {
        const err = Object.assign(new Error('rate limit'), { name: 'AuthApiError' });
        expect(isOpaqueServerError(err)).toBe(true);
    });

    it('flags Node system errors (ECONNREFUSED)', () => {
        const err = Object.assign(new Error('connect ECONNREFUSED'), {
            code: 'ECONNREFUSED',
            errno: -111,
            syscall: 'connect',
        });
        expect(isOpaqueServerError(err)).toBe(true);
    });

    it('flags errors with a details string (PostgrestError variant)', () => {
        const shape = { message: 'duplicate key', details: 'Key (email)=(x@y) already exists.' };
        expect(isOpaqueServerError(shape)).toBe(true);
        // The same shape on an Error: the arm itself, since any plain object is opaque.
        expect(isOpaqueServerError(Object.assign(new Error(shape.message), shape))).toBe(true);
    });

    it('does NOT flag plain user-facing Error', () => {
        expect(isOpaqueServerError(new Error('Alliance not found'))).toBe(false);
    });

    it('does NOT flag Error with no structured fields', () => {
        expect(isOpaqueServerError(new Error('Account name is required.'))).toBe(false);
    });

    it('does NOT flag null/undefined/primitives', () => {
        expect(isOpaqueServerError(null)).toBe(false);
        expect(isOpaqueServerError(undefined)).toBe(false);
        expect(isOpaqueServerError('a string')).toBe(false);
        expect(isOpaqueServerError(42)).toBe(false);
    });

    it('does NOT flag a code field that is not a string', () => {
        expect(isOpaqueServerError(Object.assign(new Error('x'), { code: 42 }))).toBe(false);
    });

    it('does NOT flag a code field that is an empty string', () => {
        expect(isOpaqueServerError(Object.assign(new Error('x'), { code: '' }))).toBe(false);
    });

    it('flags a plain object, whatever it carries: PostgREST behind a non-JSON page is { message: <the HTML> } alone', () => {
        expect(isOpaqueServerError({ message: '<!DOCTYPE html><title>probe.supabase.co | 522: Connection timed out</title>' })).toBe(true);
        expect(isOpaqueServerError({ message: 'x', code: '' })).toBe(true);
        expect(isOpaqueServerError({})).toBe(true);
    });
});
