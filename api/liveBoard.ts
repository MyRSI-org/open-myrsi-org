// GET /api/live/board/:operationId: the tactical board's stream. The door's own steps apply (the method, the header,
// tenant hosts only, a draining process, the window, admission: api/live.ts liveDoorSteps; then the caps and the headers),
// and it grows no gate of its own: it admits by running `operation:board_admit` through the ONE dispatcher
// (dispatchAsMember onto a recorder, the Discord bot's pattern), so the stream meets every gate the board's read meets:
// the Client refusal by role id, operations:view, the Operations switch, the phase rule, the org or accepted-ally boundary
// and the viewer's projection. The same run every 30 s re-judges it (lib/live/recheck.ts), and a cut signal on the
// operation's room or its viewers re-judges it at once; a refusal ends it (`access`). Only admitted viewers receive the
// board's deltas (lib/db/ops.ts hands each to the hub).

import type { Request, Response } from 'express';
import * as db from '../lib/db.js';
import { maintenancePhase } from '../lib/maintenanceWindow.js';
import { answerRecorder } from '../lib/commsBot/reply.js';
import { liveHub, type LiveHub } from '../lib/live/hub.js';
import { setBoardJudge, boardVerdictOf, type BoardJudge } from '../lib/live/recheck.js';
import { LIVE_NOT_FOUND_WORDS } from '../lib/liveWire.js';
import { liveDoorSteps, openLiveStream } from './live.js';
import { dispatchAsMember, rejudgeAsMember } from './services.js';

/** The action the board stream admits by. */
export const BOARD_ADMIT_ACTION = 'operation:board_admit';

/** An operation id as the database prints it: a uuid, lower case. Anything else names no operation. */
const OPERATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * operation:board_admit through the one dispatcher, onto a recorder, from one settings read (as dispatchBotAction). The
 * door's open is the member's request and spends their action throttle; the server's re-judging (`rejudge`) runs every
 * gate below it, so a viewer who keeps their own bucket spent cannot hold a stream they have lost.
 */
export const admitBoard: BoardJudge = async ({ ctx, user, operationId, actorIp, token, rejudge }) => {
    const res = answerRecorder();
    const platformSettings = await db.getPlatformSettings();
    const maintenanceNowMs = Date.now();
    const platformPhase = maintenancePhase(platformSettings, maintenanceNowMs);
    await (rejudge ? rejudgeAsMember : dispatchAsMember)({
        ctx,
        user,
        action: BOARD_ADMIT_ACTION,
        payload: { operationId },
        actorIp,
        reqSecure: true,
        token,
        platformSettings,
        platformPhase,
        maintenanceNowMs,
        res,
    });
    return res.recorded();
};

// The board pass and the cut's re-judging run the same admission.
setBoardJudge(admitBoard);

/** The board door. `hub` is the process's own outside the tests. */
export async function handleLiveBoard(req: Request, res: Response, hub: LiveHub = liveHub): Promise<void> {
    const pass = await liveDoorSteps(req, res, hub);
    if (!pass) return;

    const raw = typeof req.params?.operationId === 'string' ? req.params.operationId.toLowerCase() : '';
    if (!OPERATION_ID_RE.test(raw)) {
        res.status(404).json({ message: LIVE_NOT_FOUND_WORDS });
        return;
    }

    const answer = await admitBoard({ ctx: pass.ctx, user: pass.admission.user, operationId: raw, actorIp: pass.actorIp, token: pass.token, rejudge: false });
    if (boardVerdictOf(answer) !== 'admitted') {
        // What the dispatcher answered, verbatim (a hold is its 429 or 503); never a stream.
        const status = answer.status >= 400 ? answer.status : 403;
        res.status(status).json(answer.status >= 400 ? answer.body : { message: 'Insufficient permissions' });
        return;
    }
    openLiveStream(req, res, hub, pass, raw);
}

export default handleLiveBoard;
