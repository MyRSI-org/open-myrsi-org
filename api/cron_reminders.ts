
import { supabase } from '../lib/db/common.js';
import { sendPushToUsers, type PushPayload } from '../lib/push.js';
import { opRecipientsByOrg, readOperationCoded } from '../lib/db/ops.js';
import { keepStartNoticePost, takeBackStartNotice } from '../lib/db/opStartNotice.js';
import { log } from '../lib/log.js';
import { postOperationStartingEmbed } from '../lib/discord.js';
import { buildAnnouncementEmbedInput } from './actions/operations.js';
import { applyMinuteDue, opReminderDue, opStartNoticeDue, START_NOTICE_LEAD_MS } from '../lib/db/sweeps/minuteDue.js';

/**
 * Deliver due operation reminders to participants via web push.
 *
 * Wired as an in-process node-cron job in server.ts (every minute, under the
 * `op_reminders` cron lease — see lib/cronLock.ts). lib/db/ops.ts writes
 * operation_reminders rows but nothing ever delivered them. No route reaches
 * it.
 *
 * EGRESS GATE: web push fans out to participants with NO clearance/marker
 * filter, and `operation:join` is not yet gated by viewerCanSeeOperation — so
 * for a RESTRICTED op (clearance > 0 or any limiting marker) the push must not
 * carry the operation NAME. Restricted reminders send a generic title/body;
 * the recipient opens the dashboard and reads the op through the
 * permission-gated fetch paths.
 */
type ReminderRow = { id: string; operation: { id: string; name: string; organization_id: string; scheduled_start: string; status?: string | null } | null };

/**
 * A reminder goes out only for an operation that is published or live. A draft's (or one moved
 * back to planning) is claimed and dropped — its time has come and gone either way.
 */
export const REMINDER_STATUSES: readonly string[] = Object.freeze(['Scheduled', 'Active']);

export async function sendDueOperationReminders(nowMs: number = Date.now()): Promise<number> {
    // Get pending reminders that are due: opReminderDue, the definition the minute's due question (073) asks too.
    const { data: reminders, error } = await applyMinuteDue(supabase.from('operation_reminders')
        .select('id, operation:operations(id, name, organization_id, scheduled_start, status)'), opReminderDue(nowMs))
        .limit(50);

    if (error) {
        // The code alone: the server's cron catch logs this whole, and the database's message, details and hint can carry
        // schema and constraint fragments. 42P01 = operation_reminders table not migrated yet; nothing to do.
        if (error.code === '42P01') return 0;
        throw new Error(`Failed to fetch reminders: ${error.code ?? 'no code'}`);
    }

    const rows = ((reminders || []) as unknown as ReminderRow[]).filter((r): r is ReminderRow & { operation: NonNullable<ReminderRow['operation']> } => !!r.operation);
    if (rows.length === 0) return 0;

    // CLAIM-FIRST: atomically flip sent=true for the due rows that are STILL unsent.
    // The conditional `.eq('sent', false)` makes two overlapping cron runs (e.g. after a
    // >60s lease overrun) each claim a DISJOINT subset — so a reminder is pushed by AT
    // MOST one run. Marking before egress trades a (rare) un-retried reminder for the
    // guarantee of no DUPLICATE user-facing push — the lesser evil.
    //
    // That trade is ONE reminder, never the batch. The old push helper could not throw
    // (it ignored its read errors and settled every send). Every claimed row is already
    // `sent: true` by then, so a throw that escaped the loop would silently lose the
    // rest of the batch with nothing to retry it. The per-send try/catch in the loop
    // below is what keeps the loss at one.
    const reminderIds = rows.map(r => r.id);
    const { data: claimed } = await supabase.from('operation_reminders')
        .update({ sent: true })
        .in('id', reminderIds)
        .eq('sent', false)
        .select('id');
    const claimedIds = new Set((claimed || []).map((r: { id: string }) => r.id));
    const claimedRows = rows.filter(r => claimedIds.has(r.id) && REMINDER_STATUSES.includes(String(r.operation.status ?? '')));
    if (claimedRows.length === 0) return 0;

    const opIds = Array.from(new Set(claimedRows.map(r => r.operation.id)));

    // Batch restriction (clearance + markers) in O(1) queries — FAIL CLOSED: every op
    // starts RESTRICTED and is only relaxed to unrestricted when positively confirmed
    // clearance-0 AND marker-free, mirroring operationIsRestricted (a markered op must
    // never leak its name through the unfiltered push fan-out).
    const restrictedOps = new Set<string>(opIds);
    const { data: opRows, error: opErr } = await supabase.from('operations')
        .select('id, clearance_level')
        .in('id', opIds);
    if (!opErr && opRows) {
        const { data: markerRows, error: markerErr } = await supabase.from('operation_limiting_markers')
            .select('operation_id')
            .in('operation_id', opIds);
        if (!markerErr) {
            const markered = new Set((markerRows || []).map((m: { operation_id: string }) => m.operation_id));
            for (const op of opRows as { id: string; clearance_level: number | null }[]) {
                if ((op.clearance_level || 0) === 0 && !markered.has(op.id)) restrictedOps.delete(op.id);
            }
        }
    }

    // Batch participants in one query, grouped by op. A member who declined is not reminded.
    const { data: participantRows } = await supabase.from('operation_participants')
        .select('operation_id, user_id, rsvp_status')
        .in('operation_id', opIds);
    const participantsByOp = new Map<string, number[]>();
    for (const p of (participantRows || []) as { operation_id: string; user_id: number; rsvp_status?: string | null }[]) {
        if (p.rsvp_status === 'Declined') continue;
        const arr = participantsByOp.get(p.operation_id) || [];
        arr.push(p.user_id);
        participantsByOp.set(p.operation_id, arr);
    }

    const now = Date.now();
    let sentCount = 0;
    for (const reminder of claimedRows) {
        const op = reminder.operation;
        const minsUntil = Math.max(0, Math.round((new Date(op.scheduled_start).getTime() - now) / 60000));
        const when = minsUntil > 0 ? `in ${minsUntil} minute${minsUntil === 1 ? '' : 's'}` : 'now';

        const restricted = restrictedOps.has(op.id);
        const title = restricted ? 'Operation Reminder' : `Operation Reminder: ${op.name}`;
        const body = restricted
            ? `An operation you joined starts ${when}. Open the dashboard to view.`
            : (minsUntil > 0 ? `Starting ${when}` : 'Starting now!');

        const userIds = participantsByOp.get(op.id) || [];
        let failed = false;
        if (userIds.length > 0) {
            // One `ops_duty` bell row per participant per reminder. A row belongs to the
            // recipient's OWN org (their client reads and subscribes under it), and a JOINT
            // op's participants span the host and its allies — so the fan-out is grouped by
            // each participant's org and sent once per org. The audience is the op's READ
            // audience (opRecipientsByOrg, the same rule as broadcastOperationAlert): live
            // members of the HOST org (`op.organization_id` rides the embedded operation row
            // the scan selects) and its ACCEPTED allies. A former or pending ally's member,
            // a deleted account and an id the read cannot place get nothing; a failed read
            // sends nothing for this op (logged) and the reminder is not counted. The 30-min
            // and 5-min reminders for one op share a subject and fold at read time.
            const payload: PushPayload = {
                title,
                body,
                tag: 'op-reminder',
                data: { type: 'operation_reminder', operationId: op.id },
                notice: { category: 'ops_duty', source: 'operation', sourceId: String(op.id), link: 'operations' },
            };
            const byOrg = await opRecipientsByOrg(op.id, op.organization_id, userIds);
            if (!byOrg) failed = true;
            for (const [orgId, ids] of byOrg ?? []) {
                // Per SEND, not per op: an allied org's failure must not cost the host's
                // rows, and one op's failure must not cost the rest of the claimed batch
                // (CLAIM-FIRST above). Logged with ids only, never rethrown.
                try {
                    await sendPushToUsers(ids, payload, orgId);
                } catch (err) {
                    failed = true;
                    // Our label and the code: the send's error may carry another service's words.
                    const code = (err as { code?: unknown } | null)?.code;
                    log.warn('op reminder notification failed', { operationId: op.id, organizationId: orgId, code: typeof code === 'string' ? code : null, kind: err instanceof Error ? err.name : typeof err });
                }
            }
        }
        // A reminder whose send failed is not "sent" — the count the caller logs stays honest.
        if (!failed) sentCount++;
    }

    return sentCount;
}


/** How far ahead of the start the notice goes out (defined beside its due predicate, lib/db/sweeps/minuteDue.ts). */
export { START_NOTICE_LEAD_MS };

/** One tick's worth of operations, so a bad minute cannot fan out unbounded. */
const START_NOTICE_BATCH = 25;

/**
 * Post a "starting soon" Discord embed for operations due within the lead window.
 *
 * SCANS `operations` DIRECTLY rather than reusing operation_reminders, whose
 * remind_at is written once at op-create and never rebuilt — so a rescheduled op
 * already fires its push reminders at the old time. Publishing that mistiming to a
 * Discord channel would make an existing bug louder. A window scan is self-healing
 * across reschedule, cancellation and short-notice creation.
 *
 * CLAIM FIRST. The row is stamped with `discord_start_notice_sent_at` in a
 * conditional UPDATE (`.is('discord_start_notice_sent_at', null)`) and only the ids
 * that UPDATE returns are acted on. That is what makes this safe under a
 * FAIL-OPEN cron lease (lib/cronLock.ts): if two runners tick at once, exactly one
 * wins each row. It also means a Discord failure loses that notice — deliberate,
 * and the same trade sendDueOperationReminders already documents: a duplicate embed in
 * the channel is worse than a missed one, and the window is only 15 minutes wide so a
 * retry would usually land after the operation had already started. Note it does not
 * PING — this path sends embeds only and inherits the default mention suppression — so
 * the cost of a duplicate is channel noise, not a false alert.
 *
 * EGRESS GATE. A RESTRICTED operation (clearance > 0 or any limiting marker) posts
 * ONLY when that operation has its own `discord_announcement_channel_id` — never
 * via the org-wide default. That is the one case where the org has demonstrably
 * consented to THIS operation appearing in THAT channel. The embed itself is still
 * the restricted/generic variant, which carries the name and nothing else.
 */
export async function sendDueOperationStartNotices(now: number = Date.now()): Promise<number> {
    const nowIso = new Date(now).toISOString();

    // opStartNoticeDue (lib/db/sweeps/minuteDue.ts, the definition the minute's due question asks too): asking for a notice,
    // published, not yet sent, starting after now and within the lead.
    const { data: due, error } = await applyMinuteDue(supabase.from('operations')
        // 055's discord_start_notice_message_id is read so a database without it posts nothing it could not take back.
        .select('id, organization_id, clearance_level, scheduled_start, status, discord_announcement_channel_id, discord_start_notice_message_id'),
        opStartNoticeDue(now))
        .order('scheduled_start', { ascending: true })
        .limit(START_NOTICE_BATCH);

    if (error) {
        // Nothing to do until then. ONLY the missing-COLUMN codes. `operations`
        // itself always exists, so a missing-RELATION code here would be a real
        // fault (or a stale PostgREST schema cache on a healthy database) and must
        // stay loud — see lib/db/missingRelation.ts on why that swallow list is
        // deliberately small.
        const code = (error as { code?: string }).code;
        if (code === '42703' || code === 'PGRST204') {
            log.warn('start-notice scan: a column is missing (add-operation-start-notice.sql or v16 055); nothing is posted', { code });
            return 0;
        }
        log.error('start-notice scan failed', { code });
        return 0;
    }
    if (!due || due.length === 0) return 0;

    // Claim before posting. Only rows this UPDATE returns are ours.
    const ids = due.map(o => o.id);
    const { data: claimed, error: claimErr } = await supabase.from('operations')
        .update({ discord_start_notice_sent_at: nowIso })
        .in('id', ids)
        .is('discord_start_notice_sent_at', null)
        .select('id');
    if (claimErr) {
        log.error('start-notice claim failed', { code: (claimErr as { code?: string }).code });
        return 0;
    }
    const wonIds = new Set((claimed || []).map((r: { id: string }) => r.id));
    const mine = due.filter(o => wonIds.has(o.id));
    if (mine.length === 0) return 0;

    let sent = 0;
    // Bounded concurrency, not a serial await loop: each post is a network round
    // trip and the whole job runs inside a one-minute cron tick.
    const results = await Promise.allSettled(mine.map(async (op) => {
        // getOrgSecret falls back to the PLATFORM bot token when the org is falsy,
        // which would post a tenant's operation into the platform guild. Refuse
        // before any Discord work, not inside it.
        if (!op.organization_id) {
            log.warn('start notice skipped: operation has no organization_id', { operationId: op.id });
            return false;
        }
        const input = await buildAnnouncementEmbedInput(op.id, op.organization_id);
        if (!input) return false;

        const channelId = input.restricted
            ? op.discord_announcement_channel_id   // restricted: per-op channel ONLY
            : op.discord_announcement_channel_id || await getDefaultAnnounceChannelId(op.organization_id);
        if (!channelId) return false;

        const post = await postOperationStartingEmbed(String(channelId).trim(), input, op.organization_id);
        if (!post.messageId) return false;
        // 055: where it went, so an edit that codes the operation can take it back (lib/db/opStartNotice.ts). An open operation's post
        // that crossed such an edit is taken back here: the edit read nothing to delete before this record.
        if (await keepStartNoticePost(op.organization_id, op.id, String(channelId).trim(), post.messageId)
            && !input.restricted && (await readOperationCoded(op.id, op.organization_id)) === true) {
            await takeBackStartNotice(op.organization_id, op.id);
        }
        return true;
    }));

    for (const r of results) if (r.status === 'fulfilled' && r.value) sent++;
    return sent;
}

/** Org-wide fallback channel. Unrestricted operations only — see the egress gate. The one field of discordConfig is read (`->`). */
export async function getDefaultAnnounceChannelId(organizationId: string): Promise<string | null> {
    try {
        const { data } = await supabase.from('settings')
            .select('channel:value->defaultOperationAnnounceChannelId')
            .eq('organization_id', organizationId)
            .eq('key', 'discordConfig')
            .maybeSingle();
        const channel = (data as { channel?: string | null } | null)?.channel;
        return channel || null;
    } catch {
        return null;
    }
}
