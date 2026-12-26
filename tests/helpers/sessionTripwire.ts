// The lean session member as a gate must take it. Every field the lean read leaves out (SESSION_READ_OMITS, handed in so this
// file imports nothing and tests/setup.ts can load it inside a mock) reads by a getter that THROWS, so a gate, a handler or a
// projection that reads one goes red in whatever suite drives it, instead of quietly reading `undefined`. The getters are not
// enumerable: a spread, Object.keys, JSON and toEqual never touch them, so only a read by name trips. tripwireOf(copy) carries
// the mark onto a copy (the acting user's resolution copies the row).

const MARK = Symbol.for('myrsi.test.sessionTripwire');

/** The tripped reads, newest last: a suite that swallows the throw (a gate's catch) still sees what was read. */
export const trippedReads: string[] = [];

export class SessionTripwireRead extends Error {
    constructor(readonly field: string) {
        super(`a gate read "${field}", a field the lean session member does not carry (lib/sessionUser.ts SESSION_READ_OMITS)`);
    }
}

/** Arm `user` (in place) against reads of `omits`. A non-object passes through. */
export function sessionTripwire<T>(user: T, omits: readonly string[]): T {
    if (!user || typeof user !== 'object') return user;
    for (const field of omits) {
        Object.defineProperty(user, field, {
            enumerable: false,
            configurable: true,
            get() {
                trippedReads.push(field);
                throw new SessionTripwireRead(field);
            },
        });
    }
    Object.defineProperty(user, MARK, { enumerable: false, configurable: true, value: omits });
    return user;
}

/** Whether `user` is armed, and with which fields. */
export function tripwireOf(user: unknown): readonly string[] | null {
    if (!user || typeof user !== 'object') return null;
    const omits = (user as Record<symbol, unknown>)[MARK];
    return Array.isArray(omits) ? omits : null;
}

/** Arm `copy` as `from` is armed (nothing when `from` is not). */
export function carryTripwire<T>(from: unknown, copy: T): T {
    const omits = tripwireOf(from);
    return omits ? sessionTripwire(copy, omits) : copy;
}
