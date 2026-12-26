import { BOT_CLOSED, BOT_REFUSAL, BOT_SOMETHING_WRONG, plainForDiscord } from './words.js';

/**
 * What the bot says back, and how a dispatcher answer becomes those words. Every reply is ephemeral and carries empty `allowed_mentions`:
 * this file is the one place either is written. No database, no Express: the route and the commands both read it.
 */

const API_ENDPOINT = 'https://discord.com/api/v10';
const FINISH_TIMEOUT_MS = 8_000;
/** Discord's flag for a reply only its caller sees. */
export const FLAG_EPHEMERAL = 64;

export const pongAnswer = () => ({ type: 1 });
/** "Thinking", privately: the first answer to a command, inside Discord's 3 seconds, before any gate. */
export const deferredReply = () => ({ type: 5, data: { flags: FLAG_EPHEMERAL } });
/** A button that edits the message it sits on (a Claim): nothing shows until the finish lands. */
export const deferredUpdate = () => ({ type: 6 });
/** Fixed words at once. The words are made plain here: a caller of this never needs to. */
export const wordsAnswer = (words: string) => ({ type: 4, data: { content: plainForDiscord(words), flags: FLAG_EPHEMERAL, allowed_mentions: { parse: [] } } });

export interface BotChoice { name: string; value: string }
/** Discord takes at most 25. */
export const autocompleteAnswer = (choices: readonly BotChoice[]) => ({ type: 8, data: { choices: choices.slice(0, 25) } });

/** A finished reply. `content` is the command's, which escapes what is a member's (`plainForDiscord`) and writes the markup that is its own (a channel link). */
export interface BotReply {
    content: string;
    components?: readonly unknown[];
}

export const replyBody = (reply: BotReply) => ({
    content: reply.content,
    ...(reply.components ? { components: reply.components } : {}),
    allowed_mentions: { parse: [] },
});

/** A fixed-word error: a thrown fetch error can carry its URL, and this URL holds the interaction's 15-minute token. */
export class BotFinishFailed extends Error {
    readonly upstreamStatus: number | null;
    constructor(upstreamStatus: number | null) {
        super('The bot could not finish its reply.');
        this.name = 'BotFinishFailed';
        this.upstreamStatus = upstreamStatus;
    }
}

/** The second half of a deferred answer. The webhook token is the only credential it needs, and it is never logged. */
export async function finishInteraction(applicationId: string, interactionToken: string, reply: BotReply): Promise<void> {
    let status: number;
    try {
        const res = await fetch(`${API_ENDPOINT}/webhooks/${encodeURIComponent(applicationId)}/${encodeURIComponent(interactionToken)}/messages/@original`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(replyBody(reply)),
            signal: AbortSignal.timeout(FINISH_TIMEOUT_MS),
        });
        status = res.status;
        await res.body?.cancel().catch(() => undefined);
    } catch {
        throw new BotFinishFailed(null);
    }
    if (status < 200 || status >= 300) throw new BotFinishFailed(status);
}

// ── The recorder: what the dispatcher answered, on the bot's side of it ─────────────────

export interface RecordedAnswer {
    status: number;
    body: unknown;
}

/** A subset read refused (api/query.ts assertSubsetReadable): the status and body handleState would send. */
export interface SubsetRefusal {
    status: number;
    body: Record<string, unknown>;
}

/** The response the dispatcher writes to when no browser is there: it keeps the last status and body, and any header it set. */
export function answerRecorder() {
    let status = 0;
    let body: unknown;
    const headers = new Map<string, string | string[]>();
    const recorder = {
        status(code: number) {
            status = code;
            return {
                json(b: unknown) {
                    body = b;
                    return recorder;
                },
            };
        },
        getHeader: (name: string): unknown => headers.get(name),
        setHeader(name: string, value: string | string[]): void {
            headers.set(name, value);
        },
        recorded: (): RecordedAnswer => ({ status, body }),
    };
    return recorder;
}

const REFUSED_CODES: ReadonlySet<string> = new Set(['ORG_BANNED', 'ORG_SUSPENDED', 'OAUTH_STATE_INVALID']);
/** The 403s whose words are the app's own and tell a member something true of the org, not of them. */
const WORDS_CODES: ReadonlySet<string> = new Set(['ORG_LOCKED', 'PLATFORM_PAUSED', 'NEEDS_SIGN']);
const MODULE_OFF = /^[A-Za-z ]+ is not enabled for this organization\.$/;
const GENERIC_FAULT = 'An internal server error occurred.';

const fieldOf = (body: unknown, key: 'message' | 'code'): string | null => {
    const v = (body as Record<string, unknown> | null | undefined)?.[key];
    return typeof v === 'string' ? v : null;
};

/**
 * The words a member reads for a dispatcher answer that did not succeed. A refusal keeps the app's own words when they are words (a BadRequest, a
 * mode's refusal, the plan lock, the pause); a bare 403 is the one sentence, so it cannot tell a member apart from a stranger; an opaque fault
 * says something went wrong and never whose fault. Null when the answer succeeded.
 */
export function refusalWords(answer: RecordedAnswer): string | null {
    const { status, body } = answer;
    if (status >= 200 && status < 300) return null;
    const message = fieldOf(body, 'message');
    const code = fieldOf(body, 'code');
    if (code === 'PLATFORM_CLOSED') return BOT_CLOSED;
    if (status === 401 || (code && REFUSED_CODES.has(code))) return BOT_REFUSAL;
    if (status === 403) {
        if (message && code && WORDS_CODES.has(code)) return message;
        if (message && MODULE_OFF.test(message)) return message;
        return BOT_REFUSAL;
    }
    // A handler's own sentence reaches the dispatcher as a 500 with its words; a fault's words were already replaced by the generic ones.
    if (status === 500) return message && message !== GENERIC_FAULT ? message : BOT_SOMETHING_WRONG;
    if (status > 500) return BOT_SOMETHING_WRONG;
    if (message && message !== 'Invalid action') return message;
    return BOT_SOMETHING_WRONG;
}
