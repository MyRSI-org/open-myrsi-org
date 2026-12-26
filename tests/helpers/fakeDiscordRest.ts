// A stand-in for Discord's REST API at the fetch: every request lib/discord.ts sends is recorded (method, path, the parsed body, the
// Authorization header) and answered by the first route whose method and path match, else 404. Nothing reaches the network. `sent()` is
// what left the server: a test that a name or a mention never went to Discord reads it here, at the fetch.

export interface SentToDiscord {
    method: string;
    path: string;
    body: unknown;
    auth: string | null;
}

export type DiscordRoute = (req: SentToDiscord) => { status: number; json?: unknown } | null;

const API = 'https://discord.com/api/v10';

export function makeFakeDiscord() {
    const log: SentToDiscord[] = [];
    let routes: DiscordRoute[] = [];
    const fetchImpl = async (input: unknown, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) => {
        const url = String(input);
        if (!url.startsWith(API)) throw new Error(`fake Discord: an address that is not Discord's: ${url}`);
        const req: SentToDiscord = {
            method: init?.method ?? 'GET',
            path: url.slice(API.length),
            body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
            auth: init?.headers?.Authorization ?? null,
        };
        log.push(req);
        for (const route of routes) {
            const answer = route(req);
            if (answer) {
                const text = answer.json === undefined ? '' : JSON.stringify(answer.json);
                return new Response(answer.status === 204 ? null : text, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
            }
        }
        return new Response(JSON.stringify({ code: 10003, message: 'Unknown Channel' }), { status: 404 });
    };
    return {
        fetch: fetchImpl,
        sent: (): SentToDiscord[] => [...log],
        clear: (): void => { log.length = 0; },
        /** Replace the routes (first match answers). */
        on: (...r: DiscordRoute[]): void => { routes = r; },
        /** Every byte that left for Discord, bodies and paths together, for a needle that must never be there. */
        wire: (): string => log.map((r) => `${r.method} ${r.path} ${JSON.stringify(r.body)}`).join('\n'),
    };
}

/** A route by method and a path pattern. */
export const route = (method: string, path: RegExp, answer: (req: SentToDiscord) => { status: number; json?: unknown }): DiscordRoute =>
    (req) => (req.method === method && path.test(req.path) ? answer(req) : null);
