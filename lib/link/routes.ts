// The doors partners' servers call. Nobody else has business here: no browser, no session, no cookie. Every one but the first asks
// for the partner's key before it reads a byte of the body.
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { moduleSwitchOf } from '../db/common.js';
import { declaredWithin } from '../../api/importBody.js';
import { ORG, log } from './store.js';
import { PairingCrossed, PairingDenied, PairingMisdirected, answerPairing, cardForPartners, fleetFor, partnerOfKey, rosterFor, type CallingPartner } from './partners.js';
import { currentFor, intelFor, sinceOf, withSent } from './share.js';
import { NotTheirs, acceptedBy, answeredBy, declinedBy, manifestFor, operationFor } from './host.js';
import { invited, pushed, takenBack } from './guest.js';
import { Malformed } from './projection.js';

const PAIR_BODY = '4kb';
/** An operation with a full board, and some air. */
const PARTNER_BODY = '2mb';

const partnerOf = (res: Response): CallingPartner => res.locals.partner as CallingPartner;
const bodyOf = (req: Request): Record<string, unknown> => (req.body !== null && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {});
const forbidden = (res: Response): void => { res.status(403).json({ error: 'forbidden' }); };

/** Answers a partner. What is refused is `forbidden` whatever the reason; what broke says only that it did. */
function answer(what: string, failed: string, work: (req: Request, res: Response) => Promise<unknown>) {
    return async (req: Request, res: Response): Promise<void> => {
        try {
            const out = await work(req, res);
            if (out === null) return forbidden(res);
            res.json(out);
        } catch (err) {
            if (err instanceof PairingCrossed || err instanceof PairingMisdirected) { res.status(409).json({ error: err.message }); return; }
            if (err instanceof NotTheirs || err instanceof Malformed || err instanceof PairingDenied) {
                log.warn('a partner call was refused', { what, partnerId: partnerOf(res)?.id ?? null, kind: err.name });
                return forbidden(res);
            }
            log.error('a partner call failed', { what, partnerId: partnerOf(res)?.id ?? null, kind: err instanceof Error ? err.name : typeof err, code: (err as { code?: unknown } | null)?.code ?? null });
            if (!res.headersSent) res.status(500).json({ error: failed });
        }
    };
}

/** Switched off, the link is closed both ways: a partner is told no more than any stranger. */
const whileOn = (module: string) => async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    const on = await moduleSwitchOf(ORG, module).catch(() => null);
    if (on === null) { res.status(503).json({ error: 'unavailable' }); return; }
    if (!on) return forbidden(res);
    next();
};

async function whoCalls(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        const partner = await partnerOfKey(req.headers['x-api-key']);
        if (!partner) return forbidden(res);
        res.locals.partner = partner;
    } catch (err) {
        log.error('a partner\'s key could not be checked', { kind: err instanceof Error ? err.name : typeof err });
        res.status(500).json({ error: 'failed' });
        return;
    }
    next();
}

/** Mounted behind server.ts's own limit for partners. */
export function linkRoutes(): Router {
    const r = express.Router();
    const json = (limit: '4kb' | '2mb') => declaredWithin(limit, 'application/json', express.json({ limit, inflate: false }));
    r.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
    r.use(whileOn('alliances'));

    r.post('/pair', json(PAIR_BODY), answer('pair', 'pairing_failed', async (req) => answerPairing(bodyOf(req))));

    r.use(whoCalls);
    r.get('/profile', answer('profile', 'profile_failed', async () => cardForPartners()));
    r.get('/data', answer('data', 'data_failed', async (req, res) => {
        // Only to whoever asks for it, which no 15.x server does: what still stands, so that the rest can be taken back. Before the
        // records, so that none is listed that this answer should have had and has not
        const listed = req.query.current === '1' ? await currentFor(partnerOf(res)).catch(() => undefined) : undefined;
        const d = await intelFor(partnerOf(res), sinceOf(req.query.since));
        const current = withSent(listed, d);
        // The same instant in both places: a partner reads whichever it finds, and carries on from there
        return { countReports: d.reports.length, countWarrants: d.warrants.length, countBulletins: d.bulletins.length, fetchedAt: d._meta.fetchedAt, reports: d.reports, warrants: d.warrants, bulletins: d.bulletins, _meta: d._meta, ...(current ? { current } : {}) };
    }));
    r.get('/roster', answer('roster', 'failed', async (_req, res) => rosterFor(partnerOf(res))));
    r.get('/fleet', answer('fleet', 'failed', async (_req, res) => fleetFor(partnerOf(res))));

    r.use(['/op-manifest', '/op', '/op-mirror'], whileOn('operations'));
    // Our operations, for a partner that is on them
    r.get('/op-manifest', answer('manifest', 'failed', async (_req, res) => manifestFor(partnerOf(res))));
    r.get('/op/:opId', answer('operation', 'failed', async (req, res) => {
        const since = typeof req.query.since === 'string' && req.query.since !== '' ? Number(req.query.since) : NaN;
        return operationFor(req.params.opId, partnerOf(res), Number.isFinite(since) ? since : undefined);
    }));
    const partnerJson = json(PARTNER_BODY);
    r.post('/op/:opId/accept', partnerJson, answer('accept', 'failed', async (req, res) => acceptedBy(req.params.opId, partnerOf(res))));
    r.post('/op/:opId/decline', partnerJson, answer('decline', 'failed', async (req, res) => { await declinedBy(req.params.opId, partnerOf(res)); return { ok: true }; }));
    r.post('/op/:opId/rsvp', partnerJson, answer('answer', 'failed', async (req, res) => { await answeredBy(req.params.opId, partnerOf(res), bodyOf(req)); return { ok: true }; }));

    // A partner's operations, from the server that runs them
    for (const [path, take] of [['invite', invited], ['push', pushed], ['revoke', takenBack]] as const) {
        r.post(`/op-mirror/${path}`, partnerJson, answer(path, 'failed', async (req, res) => { await take(partnerOf(res).id, bodyOf(req)); return { ok: true }; }));
    }

    r.use((_req, res) => { res.status(404).json({ error: 'not_found' }); });
    // A body too long, or no JSON
    r.use((err: { status?: unknown }, _req: Request, res: Response, next: NextFunction) => {
        if (res.headersSent) return next(err);
        const status = typeof err?.status === 'number' && err.status >= 400 && err.status < 500 ? err.status : 500;
        res.status(status).json({ error: status === 413 ? 'too_large' : status < 500 ? 'malformed' : 'failed' });
    });
    return r;
}
