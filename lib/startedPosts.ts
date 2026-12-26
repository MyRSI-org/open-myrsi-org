// Discord posts started beside a member's act and not waited for: the act answers first. Each is held here while it is out,
// because an answered act no longer holds the server open for it: a process told to stop asks postsSettled before it exits
// (server.ts gracefulShutdown), so a deploy does not lose the post unsaid.

import { log as baseLog } from './log.js';

const log = baseLog.child({ module: 'lib.startedPosts' });

const out = new Set<Promise<void>>();

/** Holds a post already started until it settles. One that rejects is logged here, once, and never thrown. */
export function startPost(what: string, post: Promise<unknown>): void {
    const settled: Promise<void> = post
        .then(() => undefined, (err: unknown) => { log.warn('discord post failed', { what, err }); })
        .finally(() => { out.delete(settled); });
    out.add(settled);
}

/** Answers once every post that is out has settled, or after `ms`: then how many are left is logged. */
export async function postsSettled(ms: number): Promise<void> {
    if (out.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
        Promise.all(out),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); }),
    ]);
    clearTimeout(timer);
    if (out.size > 0) log.warn('discord posts still out, lost with the process', { count: out.size });
}
