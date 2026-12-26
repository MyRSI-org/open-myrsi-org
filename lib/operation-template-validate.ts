import type {
    CommsPlanEntry,
    OperationTemplateElement,
    OperationTemplatePayload,
    OperationTemplatePhase,
    OperationTemplateMilestone,
    OperationTemplateTask,
    TaskPriority,
} from '../types.js';
import { COMMS_PLAN_PROVIDERS } from './commsNets.js';
import { sanitizePublicLinkUrl } from './linkUrl.js';
import { stripHtml, stripHtmlSingleLine } from './textSanitize.js';
import { OPERATION_TEXT_LIMITS } from './operations/phase.js';
import { SEAT_ROLE_TOO_LONG_WORDS, seatRoleToStore, seatRoleTooLong } from './operations/splitBasis.js';
import { seatCertificateIdOf } from './operations/seatCertificate.js';

// Pure validator extracted from lib/db/operation-templates.ts so it can be
// imported from tests without dragging in the Supabase client. Throws on the
// first invalid field with a descriptive message; the action handler turns
// that into a 4xx for the client.

const VALID_PHASE_TYPES = new Set(['sequential', 'contingency']);
const VALID_TASK_TYPES = new Set(['primary', 'secondary', 'assignment']);
const VALID_PRIORITIES = new Set<string>(['Low', 'Normal', 'High', 'Critical']);

/** The rules of engagement a template or a new operation carries (the order's own cap). */
export const TEMPLATE_ROE_MAX = 4000;
/** Nets in one comms plan (a template's, or a new operation's). */
export const COMMS_PLAN_MAX = 20;
const COMMS_TEXT_MAX = 120;
const COMMS_NOTES_MAX = 500;
const COMMS_TEXT_KEYS = ['id', 'purpose', 'label', 'discordChannelId', 'address', 'channel', 'frequency', 'callsign'] as const;

/**
 * A comms plan off the wire, rebuilt from an allowlist (never spread): each net's text fields stripped
 * and capped, the carrier one of COMMS_PLAN_PROVIDERS, a port a real port, a link through
 * sanitizePublicLinkUrl (a link that fails it is dropped, not stored). A net with nothing to name it by
 * is refused. Used for a template's plan and for the plan operation:create writes.
 */
export function sanitizeCommsPlan(raw: unknown): CommsPlanEntry[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw new Error('The comms plan must be a list of nets.');
    if (raw.length > COMMS_PLAN_MAX) throw new Error(`A comms plan has ${COMMS_PLAN_MAX} nets at most.`);
    return raw.map((entry: unknown, i: number) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`Comms net #${i + 1} must be an object.`);
        const e = entry as Record<string, unknown>;
        const out: CommsPlanEntry = {};
        for (const key of COMMS_TEXT_KEYS) {
            const text = stripHtmlSingleLine(e[key], COMMS_TEXT_MAX);
            if (text) out[key] = text;
        }
        const notes = stripHtml(e.notes, COMMS_NOTES_MAX);
        if (notes) out.notes = notes;
        if (e.provider !== undefined && e.provider !== null && e.provider !== '') {
            if (typeof e.provider !== 'string' || !(COMMS_PLAN_PROVIDERS as readonly string[]).includes(e.provider)) {
                throw new Error(`Comms net #${i + 1} has a carrier this app does not know.`);
            }
            out.provider = e.provider as CommsPlanEntry['provider'];
        }
        if (typeof e.port === 'number' && Number.isInteger(e.port) && e.port >= 1 && e.port <= 65535) out.port = e.port;
        const url = sanitizePublicLinkUrl(e.url);
        if (url) out.url = url;
        if (!out.label && !out.channel && !out.purpose && !out.frequency) throw new Error(`Comms net #${i + 1} needs a name.`);
        return out;
    });
}

/** An element's or a seat's name, and a seat's role: operation:create's own caps (lib/db/ops.ts planOperationElements). */
export const ELEMENT_LABEL_MAX = 60;
export const SEAT_ROLE_MAX = 40;

/** A template's elements, in operation:create's own shape and caps (≤ 30 elements × 30 seats). */
function validateTemplateElements(raw: unknown): OperationTemplateElement[] {
    if (!Array.isArray(raw)) throw new Error('Template elements must be a list.');
    if (raw.length > OPERATION_TEXT_LIMITS.elements) throw new Error(`A template has ${OPERATION_TEXT_LIMITS.elements} elements at most.`);
    return raw.map((el: unknown, i: number) => {
        if (!el || typeof el !== 'object') throw new Error(`Element #${i + 1} must be an object.`);
        const e = el as Record<string, unknown>;
        const label = stripHtmlSingleLine(e.label, ELEMENT_LABEL_MAX + 1);
        if (!label || label.length > ELEMENT_LABEL_MAX) throw new Error(`Element #${i + 1} needs a name of up to ${ELEMENT_LABEL_MAX} characters.`);
        const seatsRaw = e.seats === undefined || e.seats === null ? [] : e.seats;
        if (!Array.isArray(seatsRaw)) throw new Error(`The seats of "${label}" must be a list.`);
        if (seatsRaw.length > OPERATION_TEXT_LIMITS.seatsPerElement) throw new Error(`"${label}" has ${OPERATION_TEXT_LIMITS.seatsPerElement} seats at most.`);
        const seats = seatsRaw.map((s: unknown, j: number) => {
            const seat = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
            const seatLabel = stripHtmlSingleLine(seat.label, ELEMENT_LABEL_MAX + 1);
            if (!seatLabel || seatLabel.length > ELEMENT_LABEL_MAX) throw new Error(`Seat #${j + 1} of "${label}" needs a name of up to ${ELEMENT_LABEL_MAX} characters.`);
            // Cleaned as the settings' list is (seatRoleToStore, at most SEAT_ROLE_MAX), so a template's role matches its label.
            if (seatRoleTooLong(seat.role)) throw new Error(SEAT_ROLE_TOO_LONG_WORDS);
            const role = seatRoleToStore(seat.role);
            // The shape only; the writer asserts the id in the org (lib/db/operation-templates.ts).
            const cert = seatCertificateIdOf(seat.requiredCertificationId);
            return { label: seatLabel, ...(role ? { role } : {}), ...(cert ? { requiredCertificationId: cert } : {}) };
        });
        const out: OperationTemplateElement = { label };
        const shipId = typeof e.shipId === 'number' && Number.isInteger(e.shipId) && e.shipId > 0 ? e.shipId : null;
        if (shipId !== null) out.shipId = shipId;
        // An element with seats is a ship: only a seat names a certificate (planOperationElements' rule).
        const ownCert = seats.length ? null : seatCertificateIdOf(e.requiredCertificationId);
        if (ownCert) out.requiredCertificationId = ownCert;
        if (seats.length) out.seats = seats;
        return out;
    });
}

export function validateTemplatePayload(raw: unknown): OperationTemplatePayload {
    if (!raw || typeof raw !== 'object') throw new Error('Template payload must be an object.');
    const r = raw as any;
    if (!Array.isArray(r.phases)) throw new Error('Template payload.phases must be an array.');

    const phases: OperationTemplatePhase[] = r.phases.map((p: any, idx: number) => {
        if (!p || typeof p !== 'object') throw new Error(`Phase #${idx + 1} must be an object.`);
        if (typeof p.name !== 'string' || !p.name.trim()) throw new Error(`Phase #${idx + 1} requires a non-empty name.`);

        const phaseType = p.phaseType ?? p.phase_type;
        if (phaseType !== undefined && !VALID_PHASE_TYPES.has(phaseType)) {
            throw new Error(`Phase #${idx + 1} has invalid phaseType "${phaseType}".`);
        }

        const milestones: OperationTemplateMilestone[] | undefined = Array.isArray(p.milestones)
            ? p.milestones.map((m: any, mi: number) => {
                if (!m || typeof m !== 'object' || typeof m.label !== 'string' || !m.label.trim()) {
                    throw new Error(`Milestone #${mi + 1} of phase "${p.name}" requires a non-empty label.`);
                }
                const out: OperationTemplateMilestone = { label: m.label.trim() };
                if (typeof m.notes === 'string' && m.notes.trim()) out.notes = m.notes.trim();
                if (typeof m.offsetMinutes === 'number' && Number.isFinite(m.offsetMinutes)) {
                    out.offsetMinutes = Math.trunc(m.offsetMinutes);
                }
                return out;
            })
            : undefined;

        const tasks: OperationTemplateTask[] | undefined = Array.isArray(p.tasks)
            ? p.tasks.map((t: any, ti: number) => {
                if (!t || typeof t !== 'object' || typeof t.title !== 'string' || !t.title.trim()) {
                    throw new Error(`Task #${ti + 1} of phase "${p.name}" requires a non-empty title.`);
                }
                if (t.taskType !== undefined && !VALID_TASK_TYPES.has(t.taskType)) {
                    throw new Error(`Task #${ti + 1} of phase "${p.name}" has invalid taskType "${t.taskType}".`);
                }
                if (t.priority !== undefined && !VALID_PRIORITIES.has(t.priority)) {
                    throw new Error(`Task #${ti + 1} of phase "${p.name}" has invalid priority "${t.priority}".`);
                }
                const out: OperationTemplateTask = { title: t.title.trim() };
                if (typeof t.description === 'string' && t.description.trim()) out.description = t.description.trim();
                if (t.taskType) out.taskType = t.taskType;
                if (t.priority) out.priority = t.priority as TaskPriority;
                return out;
            })
            : undefined;

        const out: OperationTemplatePhase = { name: p.name.trim() };
        if (typeof p.description === 'string' && p.description.trim()) out.description = p.description.trim();
        if (phaseType) out.phaseType = phaseType;
        if (typeof p.color === 'string' && p.color.trim()) out.color = p.color.trim();
        if (milestones?.length) out.milestones = milestones;
        if (tasks?.length) out.tasks = tasks;
        return out;
    });

    const out: OperationTemplatePayload = { phases };
    // The ROE, the comms plan and the elements ride with the phases. Each key is written only when the
    // template carries it, so an older template reads back as it was.
    if (r.roe !== undefined && r.roe !== null) {
        if (typeof r.roe !== 'string') throw new Error('Template roe must be text.');
        const roe = stripHtml(r.roe, TEMPLATE_ROE_MAX + 1);
        if (roe.length > TEMPLATE_ROE_MAX) throw new Error(`Template roe is ${TEMPLATE_ROE_MAX.toLocaleString('en-US')} characters at most.`);
        if (roe) out.roe = roe;
    }
    if (r.commsPlan !== undefined && r.commsPlan !== null) {
        const commsPlan = sanitizeCommsPlan(r.commsPlan);
        if (commsPlan.length) out.commsPlan = commsPlan;
    }
    if (r.elements !== undefined && r.elements !== null) {
        const elements = validateTemplateElements(r.elements);
        if (elements.length) out.elements = elements;
    }
    return out;
}
