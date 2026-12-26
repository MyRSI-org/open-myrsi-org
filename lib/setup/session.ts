// The setup's own sign-in: a short signed cookie, good for the setup pages alone and for nothing else in the app. It carries what
// its holder has already agreed to, so a reload or a restart does not ask twice.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import { cookiesAreSecure } from '../installation.js';

export interface SetupSession {
    /** `discord`: an admin of the organisation. `console`: somebody with the code from the server's own console. */
    by: 'discord' | 'console';
    userId: number | null;
    name: string | null;
    /** When they agreed to the licence, and to which text. */
    agreedAt: string | null;
    textSha256: string | null;
    backup: boolean;
    exp: number;
}

const HOURS_2 = 2 * 3_600_000;
const SIGN_IN_MS = 10 * 60_000;
/** Without a secret of its own (development), a sign-in lasts as long as the process. */
const fallback = randomBytes(32).toString('hex');
/** A key of its own: nothing signed here reads as a session of the app, and nothing of the app's reads as one here. */
const keyFor = (use: string) => createHmac('sha256', process.env.JWT_SECRET || fallback).update(`myrsi-setup:${use}`).digest();

function seal(use: string, body: object): string {
    const text = Buffer.from(JSON.stringify(body)).toString('base64url');
    return `${text}.${createHmac('sha256', keyFor(use)).update(text).digest('base64url')}`;
}
function unseal(use: string, sealed: string | null): Record<string, unknown> | null {
    const [text, mark] = (sealed ?? '').split('.');
    if (!text || !mark) return null;
    const want = createHmac('sha256', keyFor(use)).update(text).digest();
    const got = Buffer.from(mark, 'base64url');
    if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
    try {
        const v = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as Record<string, unknown>;
        return typeof v.exp === 'number' && v.exp > Date.now() ? v : null;
    } catch {
        return null;
    }
}

const cookieName = (what: string) => `${cookiesAreSecure() ? '__Host-' : ''}myrsi_setup${what}`;
function readCookie(req: Request, name: string): string | null {
    for (const part of String(req.headers.cookie ?? '').split(';')) {
        const at = part.indexOf('=');
        if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
    }
    return null;
}
function setCookie(res: Response, name: string, value: string, seconds: number): void {
    res.append('Set-Cookie', `${name}=${value}; Max-Age=${seconds}; Path=/; HttpOnly; SameSite=Strict${cookiesAreSecure() ? '; Secure' : ''}`);
}

export function readSession(req: Request): SetupSession | null {
    const v = unseal('session', readCookie(req, cookieName('')));
    return v && (v.by === 'discord' || v.by === 'console') ? v as unknown as SetupSession : null;
}
export function writeSession(res: Response, s: Omit<SetupSession, 'exp'> & { exp?: number }): SetupSession {
    const full: SetupSession = { ...s, exp: s.exp ?? Date.now() + HOURS_2 };
    setCookie(res, cookieName(''), seal('session', full), Math.max(1, Math.round((full.exp - Date.now()) / 1000)));
    return full;
}

/** A Discord sign-in on its way: the browser that began it is the one that may finish it, at the address it began from. */
export function beginSignIn(res: Response, redirect: string): string {
    const state = randomBytes(24).toString('base64url');
    setCookie(res, cookieName('_go'), seal('go', { state, redirect, exp: Date.now() + SIGN_IN_MS }), SIGN_IN_MS / 1000);
    return state;
}
export function endSignIn(req: Request, res: Response, state: unknown): string | null {
    const v = unseal('go', readCookie(req, cookieName('_go')));
    setCookie(res, cookieName('_go'), '', 0);
    if (!v || typeof state !== 'string' || typeof v.state !== 'string' || typeof v.redirect !== 'string') return null;
    const a = Buffer.from(v.state), b = Buffer.from(state);
    return a.length === b.length && timingSafeEqual(a, b) ? v.redirect : null;
}
