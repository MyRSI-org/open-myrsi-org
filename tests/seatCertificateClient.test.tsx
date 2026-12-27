import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { OperationStatus, type HydratedOperation } from '../types';
import { applyTemplate, createPayload, blankElement, type CreateDraft } from '../components/views/operations/create/createModel';
import ElementsEditor from '../components/views/operations/seats/ElementsEditor';
import { openCertificatesOf, rankFill, seatBoardModel } from '../components/views/operations/seats/seatModel';
import { landSeatHoldings } from '../components/views/operations/seats/useSeatHoldings';
import { chipLine, flewOn } from '../components/views/operations/centre/calendarCtl';
import { landMyCommends } from '../components/views/operations/centre/useMyCommends';
import { mirrorOperationForAlly } from '../lib/operations/guestProjection';
import { toOperationShipSlot } from '../lib/db/mappers';
import { seatCertificateIdsOf, withoutSeatCertificates } from '../lib/operations/seatCertificate';
import { validateTemplatePayload } from '../lib/operation-template-validate';

// The rules on the browser's side of a seat's certificate and of the month's Flew cell, each read from what is drawn or sent.

afterEach(() => cleanup());

const SAR = { id: 71, name: 'SAR' };
const GUNNER = { id: 72, name: 'Gunner' };
const OPTIONS = [GUNNER, SAR];
const seat = (key: string, requiredCertificationId?: number) => ({ key, label: `Seat ${key}`, role: '', ...(requiredCertificationId ? { requiredCertificationId } : {}) });

describe('ElementsEditor: Needs a certificate', () => {
    const elements = [{ key: 'e1', label: 'Nightjar', seats: [seat('a'), seat('b', 71)] }, { key: 'e2', label: 'Solo', seats: [] }];

    it('is drawn on each seat and on an element that is a seat of its own, while there are certificates to pick', () => {
        render(<ElementsEditor elements={elements} onChange={() => undefined} certificates={OPTIONS} />);
        expect(screen.getAllByTestId('seat-certificate-field')).toHaveLength(3);
        expect(screen.getByRole('combobox', { name: 'Certificate required: Seat b' })).toHaveValue('71');
        expect(screen.getByRole('combobox', { name: 'Certificate required: Seat a' })).toHaveValue('');
        expect(screen.getByRole('combobox', { name: 'Certificate required: Solo' })).toBeInTheDocument();
    });

    it('is hidden, never greyed, with the Academy off (no options): nothing at all is drawn', () => {
        const { container } = render(<ElementsEditor elements={elements} onChange={() => undefined} certificates={null} />);
        expect(screen.queryByTestId('seat-certificate-field')).toBeNull();
        expect(container).not.toHaveTextContent('Certificate required');
    });

    it('a pick and a clear each change only that seat', () => {
        const onChange = vi.fn();
        render(<ElementsEditor elements={elements} onChange={onChange} certificates={OPTIONS} />);
        fireEvent.change(screen.getByRole('combobox', { name: 'Certificate required: Seat a' }), { target: { value: '72' } });
        expect(onChange.mock.calls[0][0][0].seats.map((s: { requiredCertificationId?: number }) => s.requiredCertificationId)).toEqual([72, 71]);
        fireEvent.change(screen.getByRole('combobox', { name: 'Certificate required: Seat b' }), { target: { value: '' } });
        expect(onChange.mock.calls[1][0][0].seats.map((s: { requiredCertificationId?: number }) => s.requiredCertificationId)).toEqual([undefined, undefined]);
        fireEvent.change(screen.getByRole('combobox', { name: 'Certificate required: Solo' }), { target: { value: '71' } });
        expect(onChange.mock.calls[2][0][1].requiredCertificationId).toBe(71);
    });
});

describe('the wizard carries it', () => {
    const draft = (elements: CreateDraft['elements']) => ({ name: 'Op', type: 'PvE', visibility: 'everyone', roe: '', nets: [], phases: [], allies: [], deputies: [], split: 'equal', elements, locationText: '', joinCode: '', clearanceLevel: 0, tracksUec: false, discordEvent: false, discordAnnounce: false, discordChannelId: '', discordStartNotice: false, templateId: null, mission: '', situation: '' }) as unknown as CreateDraft;

    it("createPayload sends each seat's certificate; an element with seats sends none of its own", () => {
        const payload = createPayload(draft([
            { key: 'e1', label: 'Nightjar', requiredCertificationId: 72, seats: [seat('a', 71), seat('b')] },
            { key: 'e2', label: 'Solo', requiredCertificationId: 72, seats: [] },
        ]), 'draft') as { elements: Array<Record<string, unknown> & { seats: Array<Record<string, unknown>> }> };
        expect(payload.elements[0]).not.toHaveProperty('requiredCertificationId');
        expect(payload.elements[0].seats.map((s) => s.requiredCertificationId)).toEqual([71, undefined]);
        expect(payload.elements[1].requiredCertificationId).toBe(72);
    });

    it("a template's certificate comes through; one the org no longer has is left behind", () => {
        const tpl = { id: 1, name: 'T', payload: { phases: [], elements: [
            { label: 'Nightjar', seats: [{ label: 'Seat 1', requiredCertificationId: 71 }, { label: 'Seat 2', requiredCertificationId: 999 }] },
            { label: 'Solo', requiredCertificationId: 999 },
        ] } } as never;
        const out = applyTemplate(draft([]), tpl, new Set([71, 72]));
        expect(out.elements[0].seats.map((s) => s.requiredCertificationId)).toEqual([71, undefined]);
        expect(out.elements[1].requiredCertificationId).toBeUndefined();
    });

    it('a blank element starts with no requirement', () => {
        expect(blankElement(0).seats[0]).not.toHaveProperty('requiredCertificationId');
    });
});

describe('the template payload', () => {
    it('keeps a certificate through the validator, on a seat and on a seat of its own; drops an element\'s own when it has seats', () => {
        const out = validateTemplatePayload({ phases: [], elements: [
            { label: 'Nightjar', requiredCertificationId: 72, seats: [{ label: 'Seat 1', requiredCertificationId: 71 }, { label: 'Seat 2' }] },
            { label: 'Solo', requiredCertificationId: 72 },
        ] });
        expect(out.elements).toEqual([
            { label: 'Nightjar', seats: [{ label: 'Seat 1', requiredCertificationId: 71 }, { label: 'Seat 2' }] },
            { label: 'Solo', requiredCertificationId: 72 },
        ]);
    });

    it('refuses a value that is no id, never repairs it', () => {
        expect(() => validateTemplatePayload({ phases: [], elements: [{ label: 'E', seats: [{ label: 'S', requiredCertificationId: '71' }] }] })).toThrow('Select a certificate');
        expect(() => seatCertificateIdsOf([{ label: 'E', requiredCertificationId: 1.5 }])).toThrow('Select a certificate');
    });

    it('seatCertificateIdsOf finds every id in a tree, once; a file loses them all', () => {
        const tree = [{ requiredCertificationId: 1, seats: [{ requiredCertificationId: 2 }, { requiredCertificationId: 1 }, {}] }, { seats: [{ requiredCertificationId: 3 }] }, null];
        expect(seatCertificateIdsOf(tree).sort()).toEqual([1, 2, 3]);
        expect(seatCertificateIdsOf('nope')).toEqual([]);
        expect(JSON.stringify(withoutSeatCertificates({ phases: [], elements: tree }))).not.toContain('requiredCertificationId');
    });
});

describe('the detail read and the ally mirror', () => {
    const row = { id: 1, operation_id: 'o', parent_slot_id: null, ship_id: null, label: 'Medic', seat_role: null, capacity: 1, sort_order: 0, notes: null, created_at: 'x', required_certification: { id: 71, name: 'SAR' } };

    it('a seat carries its certificate by id and name; one with none carries nothing', () => {
        expect(toOperationShipSlot(row as never)).toMatchObject({ requiredCertification: { id: 71, name: 'SAR' } });
        expect(toOperationShipSlot({ ...row, required_certification: null } as never)).not.toHaveProperty('requiredCertification');
    });

    it("an ally's mirror carries no certificate: the host's own structure, and an ally's member is never assessed", () => {
        const op = { id: 'o', organizationId: 'host', status: OperationStatus.Scheduled, participants: [], log: [], shipSlots: [{ id: 1, label: 'Medic', capacity: 1, assignments: [], requiredCertification: SAR }] } as unknown as HydratedOperation;
        const mirrored = mirrorOperationForAlly(op, 'ally', new Set<number>());
        expect(mirrored.shipSlots?.[0]).not.toHaveProperty('requiredCertification');
        expect(mirrored.shipSlots?.[0].label).toBe('Medic');
        expect(mirrorOperationForAlly(op, 'host', new Set<number>()).shipSlots?.[0]).toHaveProperty('requiredCertification');
    });
});

describe('the fill panel ranks holders first', () => {
    const people = [{ userId: 1, name: 'None' }, { userId: 2, name: 'Stale' }, { userId: 3, name: 'One' }, { userId: 4, name: 'Both' }, { userId: 5, name: 'Other' }];
    const holdings = landSeatHoldings({ holdings: [
        { userId: 2, certificationId: 71, stale: true },
        { userId: 3, certificationId: 71, stale: false },
        { userId: 4, certificationId: 71, stale: false },
        { userId: 4, certificationId: 72, stale: false },
        { userId: 5, certificationId: 73, stale: false },
    ] });

    it('current holders first, the most first, then needs review, then the roster order; only what an open seat asks for counts', () => {
        const rows = rankFill(people, [SAR, GUNNER], holdings);
        expect(rows.map((r) => r.name)).toEqual(['Both', 'One', 'Stale', 'None', 'Other']);
        expect(rows[0].holds).toEqual(['SAR', 'Gunner']);
        expect(rows[2].review).toEqual(['SAR']);
        expect(rows[4].holds).toEqual([]);
    });

    it('unread holdings, or nothing asked for, keep the roster and name nothing: never "nobody holds it"', () => {
        expect(rankFill(people, [SAR], null).map((r) => r.userId)).toEqual([1, 2, 3, 4, 5]);
        expect(rankFill(people, [SAR], null).every((r) => r.holds.length === 0)).toBe(true);
        expect(rankFill(people, [], holdings).map((r) => r.userId)).toEqual([1, 2, 3, 4, 5]);
    });

    it('the landing guard refuses what is not an answer', () => {
        expect(landSeatHoldings(null)).toBeNull();
        expect(landSeatHoldings({ holdings: null })).toBeNull();
        expect(landSeatHoldings({ holdings: [{ userId: 'x', certificationId: 1, stale: false }] })).toBeNull();
        expect(landSeatHoldings({ holdings: [{ userId: 1, certificationId: 1 }] })).toBeNull();
    });

    const op = (slots: unknown[]) => ({ shipSlots: slots, participants: [] }) as unknown as Pick<HydratedOperation, 'shipSlots' | 'participants'>;
    const open = (id: number, certificate?: typeof SAR, assignments: unknown[] = []) => ({ id, operationId: 'o', label: `S${id}`, capacity: 1, sortOrder: id, assignments, requiredCertification: certificate });

    it('asks only for what a seat with a place left names, and only while the Academy is on', () => {
        const held = [{ id: 1, operationId: 'o', slotId: 2, userId: 9, status: 'assigned' }];
        const model = seatBoardModel(op([open(1, SAR), open(2, GUNNER, held), open(3)]), null);
        expect(openCertificatesOf(model)).toEqual([SAR]);
        expect(model.elements[1].seats[0].certificate).toEqual(GUNNER);
        const off = seatBoardModel(op([open(1, SAR)]), null, { academyOn: false });
        expect(off.elements[0].seats[0].certificate).toBeNull();
        expect(openCertificatesOf(off)).toEqual([]);
    });
});

describe("the month's Flew cell (1j)", () => {
    const OP_ID = '00000000-0000-4000-8000-000000000001';
    const flew = {
        id: OP_ID, name: 'OP RAVENHOLD', status: OperationStatus.Concluded, scheduledStart: '2026-09-11T19:00:00.000Z',
        seatSummary: { total: 2, claimed: 1, mine: { slotId: 3, label: 'Seat 1', element: 'Nightjar' } }, viewer: { staff: false, deputy: false, onRoster: true },
    } as unknown as HydratedOperation;
    const line = (c?: Parameters<typeof chipLine>[3]) => chipLine(flew, 'UTC', Date.parse('2026-09-15T00:00:00Z'), c).line;

    it('gains the viewer\'s own count, one in the singular', () => {
        expect(line(new Map([[OP_ID, 3]]))).toBe('Flew · 3 commends');
        expect(line(new Map([[OP_ID, 1]]))).toBe('Flew · 1 commend');
    });

    it('with none, or not landed, keeps the time: never "0 commends"', () => {
        expect(line(new Map())).toBe('Flew · 19:00');
        expect(line(new Map([[OP_ID, 0]]))).toBe('Flew · 19:00');
        expect(line(null)).toBe('Flew · 19:00');
        expect(line()).toBe('Flew · 19:00');
    });

    it('a failed read says Unavailable, never 0, and never reads as none', () => {
        expect(line('unavailable')).toBe('Flew · Commends unavailable');
        expect(line('unavailable')).not.toMatch(/\b0\b/);
    });

    it("another operation's count is not this one's", () => {
        expect(line(new Map([['00000000-0000-4000-8000-000000000002', 5]]))).toBe('Flew · 19:00');
    });

    it('only the Flew cell changes: a closed operation you did not fly, and a live one you sit on, never count', () => {
        const closed = { ...flew, seatSummary: undefined } as HydratedOperation;
        expect(chipLine(closed, 'UTC', 0, new Map([[OP_ID, 3]])).line).toBe('Closed · 19:00');
        expect(chipLine(closed, 'UTC', 0, 'unavailable').line).toBe('Closed · 19:00');
        const sitting = { ...flew, status: OperationStatus.Active } as HydratedOperation;
        expect(chipLine(sitting, 'UTC', 0, new Map([[OP_ID, 3]])).line).toBe('Your seat · 19:00');
    });

    it('the read is asked for only when the month draws something flown, never for a withheld stub', () => {
        expect(flewOn(flew)).toBe(true);
        expect(flewOn({ ...flew, seatSummary: undefined } as HydratedOperation)).toBe(false);
        expect(flewOn({ ...flew, status: OperationStatus.Scheduled } as HydratedOperation)).toBe(false);
        expect(flewOn({ ...flew, withheld: 'code' } as HydratedOperation)).toBe(false);
    });

    it('the landing guard: rows or unavailable, never a partial map', () => {
        expect(landMyCommends({ rows: [{ operationId: OP_ID, commends: 3 }] })).toEqual(new Map([[OP_ID, 3]]));
        expect(landMyCommends({ rows: [] })).toEqual(new Map());
        for (const bad of [null, undefined, {}, { rows: 'x' }, { rows: [{ operationId: OP_ID, commends: -1 }] }, { rows: [{ operationId: 7, commends: 1 }] }, { rows: [{ operationId: OP_ID, commends: 1 }, null] }]) {
            expect(landMyCommends(bad)).toBe('unavailable');
        }
    });
});
