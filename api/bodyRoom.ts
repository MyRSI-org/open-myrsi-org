// How much of what callers send may be held at once.
//
// The minute's counts are only added to after the parse (a sign-out is known by its body), so bodies sent at the same moment all
// met the same free allowance and were held together: a burst ended the process for every org. Here a body takes room, in bytes,
// before one of them is read, and gives it back when its request is over. A parsed body can take thirty times its size on the
// wire, so the four rooms together (60 MB) are what one process can hold beside its own work.
//
//   large      a signed-in save over 64 kB, or a file import: 12 MB for one member (three of the largest saves, or one import)
//   middling   a signed-in save over 8 kB: 2 MB for one member (32 of the largest at once)
//   small      a signed-in save over 1 kB: 2 MB for one member (256 of the largest at once)
//   anyone     a body over 1 kB with no session: 1 MB for one address
//
// Four rooms, so a full one never refuses what another holds. A body of 1 kB or less takes none and always passes: every sign-in
// and every sign-out.

import type { Socket } from 'node:net';
import type { Request, RequestHandler } from 'express';

const MB = 1024 * 1024;
export const BODY_ROOMS = Object.freeze({
    large: Object.freeze({ each: 12 * MB, all: 32 * MB }),
    middling: Object.freeze({ each: 2 * MB, all: 12 * MB }),
    small: Object.freeze({ each: 2 * MB, all: 12 * MB }),
    anyone: Object.freeze({ each: 1 * MB, all: 4 * MB }),
});
export type BodyRoomName = keyof typeof BODY_ROOMS;
/** What one request takes: which room, on whose share, and how much. */
export interface BodyPlace { readonly room: BodyRoomName; readonly who: string; readonly bytes: number }

/** The longest a body that arrived whole is counted after its sender left: its handler still holds it, and gives it back by answering. */
export const LEFT_BODY_HOLD_MS = 120_000;
/**
 * A body slower than this, this long after we began to read it, gives its place up when the room is full: room is taken on what a
 * sender says it will bring, so one who brings nothing would hold it for the whole of the server's request time. One we have not
 * begun to read (an import whose sender is being judged) waits on us, and is never slow.
 */
export const BODY_PACE_GRACE_MS = 5_000;
export const BODY_PACE_BYTES_PER_SECOND = 64 * 1024;
export const BODY_ROOM_WORDS = 'Too many large requests at once. Try again in a moment.';

interface Arriving { readonly room: BodyRoomName; readonly tooSlow: (now: number) => boolean; readonly cut: () => void }

/**
 * `placeOf` says what a request may bring (null: nothing worth counting). Mount it with NO path: Express cuts `req.path` under a
 * mount, and the size rule reads the whole of it.
 *
 * Every way out gives the room back once: answered, cut off half-way, or left by its sender after the whole body arrived (when its
 * handler answers all the same, or after LEFT_BODY_HOLD_MS). The socket is listened to as well as the answer: an answer still
 * waiting its turn on a connection says nothing when that connection closes.
 */
export function bodyRoom(placeOf: (req: Request) => BodyPlace | null): RequestHandler {
    const rooms = {
        large: { held: 0, by: new Map<string, number>() },
        middling: { held: 0, by: new Map<string, number>() },
        small: { held: 0, by: new Map<string, number>() },
        anyone: { held: 0, by: new Map<string, number>() },
    };
    const arriving = new Set<Arriving>();
    // One listener a connection, however many requests are sent down it together.
    const closings = new WeakMap<Socket, Set<() => void>>();
    const onClosing = (socket: Socket, tell: () => void): (() => void) => {
        let told = closings.get(socket);
        if (!told) {
            const all = new Set<() => void>();
            closings.set(socket, all);
            socket.once('close', () => { for (const each of [...all]) each(); });
            told = all;
        }
        told.add(tell);
        return () => { told.delete(tell); };
    };
    return (req, res, next) => {
        const asked = placeOf(req);
        if (!asked || asked.bytes <= 0) return next();
        const { room, who, bytes } = asked;
        const { socket } = req;
        // Gone while its counts were read: nobody to answer, and its closing has been and gone, so it takes no room.
        if (socket.destroyed) return;
        const { each, all } = BODY_ROOMS[room];
        const now = rooms[room];
        const mine = (now.by.get(who) ?? 0) + bytes <= each;
        if (mine && now.held + bytes > all) {
            const at = Date.now();
            for (const body of arriving) {
                if (now.held + bytes <= all) break;
                if (body.room === room && body.tooSlow(at)) body.cut();
            }
        }
        if (!mine || now.held + bytes > all) {
            // The connection stays: closed on a body half sent, a proxy in front answers a bare 502 in place of these words. Node
            // reads the rest of it and keeps none.
            res.setHeader('Retry-After', '2');
            res.setHeader('Cache-Control', 'private, no-store');
            res.status(429).json({ success: false, message: BODY_ROOM_WORDS });
            return;
        }
        now.held += bytes;
        now.by.set(who, (now.by.get(who) ?? 0) + bytes);
        let held = true;
        let longest: ReturnType<typeof setTimeout> | undefined;
        const giveBack = (): void => {
            if (!held) return;
            held = false;
            // Left waiting, it would keep the body itself in memory after its room was given back.
            clearTimeout(longest);
            now.held -= bytes;
            const left = (now.by.get(who) ?? 0) - bytes;
            if (left > 0) now.by.set(who, left); else now.by.delete(who);
        };
        let reading: { since: number; before: number } | null = null;
        // What of the body is already here when its reading begins counts as brought.
        const begun = (): void => { reading = { since: Date.now(), before: socket.bytesRead - req.readableLength }; };
        req.once('resume', begun);
        const place: Arriving = {
            room,
            tooSlow: (at) => !req.complete && reading !== null && at - reading.since > BODY_PACE_GRACE_MS
                && socket.bytesRead - reading.before < ((at - reading.since) / 1000) * BODY_PACE_BYTES_PER_SECOND,
            cut: () => { over(); socket.destroy(); },
        };
        arriving.add(place);
        // The handler has answered, its sender still there or not. The answer may wait on a slow reader: until it is sent the
        // body stays on the request, and counted.
        const end = res.end;
        let answered = false;
        res.end = function (this: typeof res, ...args: unknown[]) {
            answered = true;
            if (ended) giveBack();
            return Reflect.apply(end, this, args) as typeof res;
        } as typeof res.end;
        let ended = false;
        const over = (): void => {
            if (ended) return;
            ended = true;
            arriving.delete(place);
            res.off('close', over);
            stopTelling();
            // An answer already on its way counts as given: a compressed one cut short never reaches our `end`.
            if (answered || res.headersSent || !req.complete) giveBack();
            else {
                longest = setTimeout(giveBack, LEFT_BODY_HOLD_MS);
                longest.unref();
            }
        };
        res.on('close', over);
        const stopTelling = onClosing(socket, over);
        next();
    };
}
