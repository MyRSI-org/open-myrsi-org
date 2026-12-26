/**
 * Start a read now and judge it later, beside others (the gates of lib/live/admit.ts and api/query.ts, the boot). Its
 * rejection has a handler from the moment it starts, so a return that never reaches it (a refusal judged first) leaves
 * nothing unhandled; awaiting it still rejects. A read that throws before its first await rejects the same way.
 */
export function startRead<T>(read: () => Promise<T> | T): Promise<T> {
    const started = (async () => read())();
    started.catch(() => undefined);
    return started;
}
