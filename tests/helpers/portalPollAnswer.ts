// org:portal_poll for a screen rig that answers each portal action on its own. The server's poll is org:list_mine's read and
// org:transfer_list_incoming's in one call, each half null when it could not tell; here each half is asked through the rig's
// own answer for that action (so a rig counts it, holds it or fails it as before), and a half is a list only when its answer
// was a 200 carrying one.

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

export async function composePortalPoll(ask: (action: string) => Response | Promise<Response>): Promise<Response> {
    const half = async (action: string): Promise<unknown[] | null> => {
        try {
            const res = await ask(action);
            if (!res.ok) return null;
            const body = await res.json() as { data?: unknown } | null;
            return Array.isArray(body?.data) ? body.data : null;
        } catch {
            return null;
        }
    };
    const [orgs, transfers] = await Promise.all([half('org:list_mine'), half('org:transfer_list_incoming')]);
    return json({ data: { orgs, transfers } });
}
