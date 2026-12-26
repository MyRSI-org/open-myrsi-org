// The setup page's own addresses. They answer from memory; only an act reads the database. Everything a visitor who has proved
// nothing can learn from them is that the site is being set up.
import { timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import { visitorKey } from '../clientIp.js';
import { publicAddress } from '../installation.js';
import { securityAudit } from '../audit.js';
import { log as baseLog } from '../log.js';
import { isOpen, SETUP_STATE_PATH } from '../start.js';
import { type FontWeight, licenceText, setupFont, setupText } from './files.js';
import { agreementNow, type Agreement } from './licence.js';
import { beginSignIn, endSignIn, readSession, writeSession, type SetupSession } from './session.js';
import { activeAdmin, CouldNotTell, discordAccount, discordKeys, discordSignInAddress } from './who.js';
import { agreeNow, check, codeWasUsed, look, run, setup, setupCode } from './startUp.js';
import { setupPage } from './page.js';

const log = baseLog.child({ module: 'setup.door' });

/** A refusal in words, with its status. */
class No extends Error {
    constructor(readonly status: number, words: string) { super(words); }
}
const ASK_ADMIN = "Only an admin of this organisation can do this. Ask your org's admin.";
const SIGN_IN_FIRST = 'Sign in first.';
const LICENCE_FIRST = 'Agree to the licence first.';
const BACKUP_FIRST = 'Say that you have a backup first.';
const CHECK_FIRST = 'Check your data first.';
const BUSY = 'It is already running. Give it a minute.';
const TOO_MANY = 'Too many tries. Wait a minute.';
const NOT_NOW = 'There is nothing to do here right now. Reload the page.';

// ── Who is asking, and how often ───────────────────────────────────────────────────────────────────────────────────────

/** So many a minute from one address, and so many in all. A request over its own address's limit takes nothing from the others. */
function allowance(perAddress: number, inAll = Infinity) {
    let minute = 0;
    let total = 0;
    const by = new Map<string, number>();
    return (who: string): boolean => {
        const now = Math.floor(Date.now() / 60_000);
        if (now !== minute) { minute = now; total = 0; by.clear(); }
        const mine = (by.get(who) ?? 0) + 1;
        if (by.size < 10_000 || by.has(who)) by.set(who, mine);
        if (mine > perAddress) return false;
        total += 1;
        return total <= inAll;
    };
}
/** Wrong codes from everybody together. A code has 64 bits: at this rate nobody guesses one. The right one is never held up by it. */
const WRONG_CODES = 3_000;
const limits = () => ({
    any: allowance(60),
    /** Asks the database, and one look at a time answers everybody. */
    look: allowance(10),
    /** Each may ask Discord. */
    signIn: allowance(10, 600),
    code: allowance(10),
    wrongCodes: { minute: 0, n: 0 },
});
let limit = limits();
/** For tests. */
export function _resetAllowance(): void { limit = limits(); }

function wrongCodes(add: 0 | 1): number {
    const now = Math.floor(Date.now() / 60_000);
    if (limit.wrongCodes.minute !== now) limit.wrongCodes = { minute: now, n: 0 };
    limit.wrongCodes.n += add;
    return limit.wrongCodes.n;
}

const OWN_LIMIT: Readonly<Record<string, 'look' | 'signIn' | 'code'>> = { '/setup/look': 'look', '/setup/sign-in': 'signIn', '/setup/signed-in': 'signIn', '/setup/code': 'code' };
/** Whoever has proved to be the owner is not held up by what strangers ask. */
function mayAsk(req: Request): boolean {
    if (readSession(req) !== null) return true;
    const who = visitorKey(req);
    const own = OWN_LIMIT[req.path];
    return limit.any(who) && (own === undefined || limit[own](who));
}

const originOf = (u: string | null): string | null => { try { return u === null ? null : new URL(u).origin; } catch { return null; } };

/** The address of the page that is asking, when it is one of this server's own pages. */
function ownOrigin(req: Request): string {
    const origin = req.headers.origin;
    const site = req.headers['sec-fetch-site'];
    const parsed = typeof origin === 'string' ? originOf(origin) : null;
    const own = parsed !== null && parsed === origin && /^https?:$/.test(new URL(parsed).protocol)
        && (site === undefined || site === 'same-origin')
        // A proxy that changes the Host is no reason to refuse where the browser itself says it, or APP_URL does.
        && (new URL(parsed).host === req.headers.host || site === 'same-origin' || parsed === originOf(publicAddress()));
    if (!own) throw new No(403, 'This can only be asked from this site itself. Reload the page and try again.');
    return parsed;
}

const BODY_LIMIT = 8_192;
function readJson(req: Request): Promise<Record<string, unknown>> {
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new No(415, 'This takes JSON only.');
    return new Promise((ok, no) => {
        const parts: Buffer[] = [];
        let size = 0;
        req.on('data', (d: Buffer) => { size += d.length; if (size > BODY_LIMIT) { no(new No(413, 'That is too long.')); req.destroy(); } else parts.push(d); });
        req.on('error', () => no(new No(400, 'That did not arrive whole.')));
        req.on('end', () => {
            try {
                const v: unknown = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
                if (v !== null && typeof v === 'object' && !Array.isArray(v)) return ok(v as Record<string, unknown>);
            } catch { /* said below */ }
            no(new No(400, 'That did not arrive whole.'));
        });
    });
}

// ── What a page may see ────────────────────────────────────────────────────────────────────────────────────────────────

function view(session: SetupSession | null): Record<string, unknown> {
    if (setup.phase === 'ready') return { state: 'ready', notes: session ? setup.notes : [] };
    // The file is offered to everybody: it is published with the release, and whoever runs this site has no way to sign in yet.
    const all = {
        state: setup.phase, kind: setup.kind, door: setup.door, working: setup.job !== null || setup.phase === 'finishing',
        discord: setup.kind === 'upgrade' && setup.discord, needsAgreement: setup.phase === 'finishing' && setup.asksLicence,
        stuck: setup.phase === 'finishing' ? setup.stuck : null,
        // Names of settings, never what is in them.
        weakKeys: setup.weakKeys,
    };
    if (!session) return all;
    return {
        ...all,
        me: { by: session.by, name: session.name },
        agreed: hasAgreed(session), backup: session.backup, checked: setup.checked !== null && setup.checked === setup.kind,
        job: setup.job, refusal: setup.refusal, steps: setup.phase === 'finishing' ? setup.progress?.steps ?? [] : [],
        noDiscordKeys: setup.kind === 'install' && !setup.discord,
    };
}

const hasAgreed = (s: SetupSession): boolean => s.agreedAt !== null && s.textSha256 === licenceText().sha256;
const agreementOf = (s: SetupSession): Agreement => ({ ...agreementNow({ by: s.by, userId: s.userId, name: s.name }), at: s.agreedAt ?? new Date().toISOString() });

/** The holder of the cookie, still allowed: an admin who has lost the role since is nobody here. */
async function holder(req: Request): Promise<SetupSession> {
    const s = readSession(req);
    if (!s) throw new No(401, SIGN_IN_FIRST);
    if (s.by === 'discord' && (s.userId === null || !await activeAdmin({ userId: s.userId }))) throw new No(403, ASK_ADMIN);
    return s;
}

// ── The acts ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const proven = (res: Response, by: SetupSession['by'], userId: number | null, name: string | null): SetupSession =>
    writeSession(res, { by, userId, name, agreedAt: null, textSha256: null, backup: false });

/** Whether there is anything to sign in for: the wizard, or an agreement the site still waits for. */
const wanted = (): boolean => setup.weakKeys.length === 0 && ((setup.phase === 'empty' || setup.phase === 'upgrade') ? setup.door : setup.phase === 'finishing' && setup.asksLicence);

/** The kind the page may run now: the functions answer, nothing is running, and the licence (and the backup) came first. */
function readyToRun(s: SetupSession): 'install' | 'upgrade' {
    if (setup.job !== null || setup.phase === 'finishing') throw new No(409, BUSY);
    if (setup.weakKeys.length > 0 || (setup.phase !== 'empty' && setup.phase !== 'upgrade') || !setup.door || setup.kind === null) throw new No(409, NOT_NOW);
    if (!hasAgreed(s)) throw new No(409, LICENCE_FIRST);
    if (setup.kind === 'upgrade' && !s.backup) throw new No(409, BACKUP_FIRST);
    return setup.kind;
}

type Act = (req: Request, res: Response, body: Record<string, unknown>, origin: string) => Promise<Record<string, unknown> | void>;
const ACTS: Readonly<Record<string, Act>> = {
    /** Off to Discord. The address it comes back to is this page's own, which 15.x has registered with Discord. */
    '/setup/sign-in': async (_req, res, _body, origin) => {
        if (!wanted() || setup.kind !== 'upgrade') throw new No(409, NOT_NOW);
        const keys = await discordKeys();
        if (!keys) throw new No(409, "Discord sign-in is not set up on this server. Use the code in your server's console.");
        return { go: discordSignInAddress(keys.clientId, origin, beginSignIn(res, origin)) };
    },
    /** Back from Discord. */
    '/setup/signed-in': async (req, res, body) => {
        const redirect = endSignIn(req, res, body.state);
        if (redirect === null) throw new No(400, 'That sign-in has run out. Start it again.');
        if (!wanted()) throw new No(409, NOT_NOW);
        if (typeof body.code !== 'string' || body.code === '' || body.code.length > 512) throw new No(400, 'Discord did not finish the sign-in. Start it again.');
        const admin = await activeAdmin({ discordId: await discordAccount(body.code, redirect) });
        if (!admin) {
            securityAudit({ event: 'setup.sign_in.not_admin', outcome: 'denied' });
            throw new No(403, ASK_ADMIN);
        }
        log.info('an admin signed in to the setup', { userId: admin.userId });
        return view(proven(res, 'discord', admin.userId, admin.name));
    },
    '/setup/code': async (_req, res, body) => {
        if (!wanted()) throw new No(409, NOT_NOW);
        const typed = Buffer.from(typeof body.code === 'string' ? body.code.trim().toUpperCase().slice(0, 100) : '');
        const right = Buffer.from(setupCode() ?? '');
        if (right.length === 0 || typed.length !== right.length || !timingSafeEqual(typed, right)) {
            if (wrongCodes(0) >= WRONG_CODES) throw new No(429, TOO_MANY);
            wrongCodes(1);
            securityAudit({ event: 'setup.code.miss', outcome: 'denied' });
            throw new No(403, "That is not the code. It is in your server's console, and a restart of the server prints a new one.");
        }
        codeWasUsed();
        log.info('the setup was opened with the console code');
        return view(proven(res, 'console', null, null));
    },
    '/setup/agree': async (req, res, body) => {
        const s = await holder(req);
        if (body.agree !== true) throw new No(400, LICENCE_FIRST);
        if (body.text !== licenceText().sha256) throw new No(409, 'The licence on this page is not the one on this server any more. Reload the page and read it again.');
        const now = writeSession(res, { ...s, agreedAt: new Date().toISOString(), textSha256: licenceText().sha256 });
        if (setup.phase === 'finishing' && setup.asksLicence) await agreeNow(agreementOf(now));
        return view(now);
    },
    '/setup/backup': async (req, res, body) => {
        const s = await holder(req);
        if (!hasAgreed(s)) throw new No(409, LICENCE_FIRST);
        if (body.backup !== true) throw new No(400, BACKUP_FIRST);
        return view(writeSession(res, { ...s, backup: true }));
    },
    '/setup/check': async (req) => {
        const s = await holder(req);
        const kind = readyToRun(s);
        void check(kind).catch((e: unknown) => log.error('the check stopped', { err: e }));
        return view(s);
    },
    '/setup/run': async (req) => {
        const s = await holder(req);
        const kind = readyToRun(s);
        if (setup.checked !== kind) throw new No(409, CHECK_FIRST);
        log.info(kind === 'install' ? 'the install was started from the setup page' : 'the upgrade was started from the setup page', { by: s.by, userId: s.userId });
        void run(kind, agreementOf(s)).catch((e: unknown) => log.error('the run stopped', { err: e }));
        return view(s);
    },
    /** "I have run it": a look now rather than at the next half minute. */
    '/setup/look': async (req) => { await look(); return view(readSession(req)); },
};

async function act(req: Request, res: Response): Promise<void> {
    try {
        const work = ACTS[req.path];
        // A page elsewhere is turned away before anything is counted, so it cannot use up a visitor's tries.
        if (req.headers['x-myrsi-setup'] !== '1') throw new No(403, 'This can only be asked from this site itself. Reload the page and try again.');
        const origin = ownOrigin(req);
        if (!mayAsk(req)) throw new No(429, TOO_MANY);
        const answer = await work(req, res, await readJson(req), origin);
        res.status(200).json(answer ?? {});
    } catch (e) {
        if (res.headersSent) return;
        if (e instanceof No) { if (e.status === 429) res.setHeader('Retry-After', '60'); res.status(e.status).json({ message: e.message }); return; }
        if (e instanceof CouldNotTell) { res.status(503).json({ message: e.message }); return; }
        log.error('a setup act failed', { path: req.path, err: e });
        res.status(500).json({ message: 'That did not work. Try again. If it happens again, look in the log of your server.' });
    }
}

const TEXTS: Readonly<Record<string, string>> = { '/setup/setup.sql': 'setup.sql', '/setup/licence': 'LICENCE.md' };
const FONTS: Readonly<Record<string, FontWeight>> = { '/setup/font-400': '400', '/setup/font-500': '500', '/setup/font-700': '700' };

/** Everything but the API while the site is closed; once it is open, only the question whether it is. */
export function answerSetup(req: Request, res: Response): void {
    if (req.path === SETUP_STATE_PATH) { res.status(200).json(view(readSession(req))); return; }
    if (isOpen()) { res.status(404).end(); return; }
    if (req.method === 'POST' && Object.hasOwn(ACTS, req.path)) { void act(req, res); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.status(405).json({ message: 'This server is not ready yet. Try again in a minute.' }); return; }
    if (Object.hasOwn(TEXTS, req.path)) {
        try { res.status(200).type('text/plain').send(setupText(TEXTS[req.path])); }
        catch (e) { log.error('a file of the release is missing', { err: e }); res.status(500).type('text/plain').send('This file is missing on the server. Deploy the whole of the release again.'); }
        return;
    }
    if (Object.hasOwn(FONTS, req.path)) {
        const font = setupFont(FONTS[req.path]);
        if (!font) { res.status(404).end(); return; }
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.status(200).type('font/woff2').send(font);
        return;
    }
    res.setHeader('Retry-After', '30');
    // A picture or a script an old page still asks for is not answered with a page.
    if (/\.\w{2,5}$/.test(req.path) && !/\.html?$/.test(req.path)) { res.status(503).type('text/plain').send('This server is not ready yet. Try again in a minute.'); return; }
    res.status(503).type('text/html').send(setupPage(String(res.locals.cspNonce ?? ''), licenceText().sha256));
}
