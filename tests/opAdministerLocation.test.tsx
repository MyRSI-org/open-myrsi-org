import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, act, within } from '@testing-library/react';
import React from 'react';
import { OperationStatus, OperationType, type HydratedOperation } from '../types';

// =============================================================================
// The order's location field, rendered
// =============================================================================
// The field was once a <select> over the org's seeded `public.locations`, writing `locationId`, while the server dropped any location text it was sent.
// It is the platform-location combobox (LocationInput) under the label "Location", optional, seeded with what the op shows: the text, else the legacy
// location's name. What a save sends: unchanged → no location keys at all (a legacy location survives an unrelated edit); changed → `locationText` only;
// cleared → `{ locationText: null, locationId: null }`. Nothing reads `useConfig().locations` (the seed that fed it is gone): the config mock below
// throws if anything touches it. A server refusal's words are shown under the field.

const h = vi.hoisted(() => {
    const config: Record<string, unknown> = { discordConfig: null };
    Object.defineProperty(config, 'locations', { get() { throw new Error('the order dialog read useConfig().locations'); } });
    return { onSave: vi.fn(), onClose: vi.fn(), rpc: vi.fn(), config };
});

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: (...args: unknown[]) => h.rpc(...args) } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ units: [] }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => h.config }));

const { OrderDetailsInPlace } = await import('../components/views/operations/plan/OrderDetails');

const PATH = 'Stanton > Crusader > Yela > Grim HEX';

function makeOp(over: Partial<HydratedOperation> = {}): HydratedOperation {
    return {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'RUSTED CROWN',
        description: '',
        type: OperationType.PvE,
        status: OperationStatus.Planning,
        scheduledStart: undefined,
        scheduledEnd: undefined,
        clearanceLevel: 0,
        limitingMarkers: [],
        isSpecial: false,
        isJoint: false,
        isTraining: false,
        tracksUec: false,
        unitId: undefined,
        locationText: PATH,
        location: undefined,
        alliedOrgs: [],
        ...over,
    } as unknown as HydratedOperation;
}

/** Let LocationInput's debounced suggestion search (and the RPC it fires) settle inside act. */
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });
const openDialog = async (op: HydratedOperation) => {
    render(<OrderDetailsInPlace onDone={h.onClose} operation={op} timeZone="UTC" zone="UTC" onSave={h.onSave} />);
    await settle();
};
const locationField = () => screen.getByLabelText('Location') as HTMLInputElement;
const typeLocation = async (value: string) => {
    fireEvent.change(locationField(), { target: { value } });
    await settle();
};
/** The field's pause passes: what it holds is sent. */
const pause = () => act(async () => { await vi.advanceTimersByTimeAsync(900); });
/** An unrelated edit: the kind, as picked. */
const pickKind = async () => {
    fireEvent.change(screen.getByRole('combobox', { name: 'Kind' }), { target: { value: OperationType.Mixed } });
    await settle();
};
const sentUpdates = () => h.onSave.mock.calls[0]?.[0] as Record<string, unknown>;

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.clearAllMocks();
    h.onSave.mockResolvedValue({});
    h.rpc.mockResolvedValue({ success: true, data: [] });
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('leaving a place sends it; Add a place puts the cursor in the new row', () => {
    it('the location goes on leaving the field, before the pause', async () => {
        await openDialog(makeOp());
        await typeLocation('Stanton > Hurston > Lorville');
        expect(h.onSave).not.toHaveBeenCalled();
        fireEvent.blur(locationField());
        await act(async () => { await Promise.resolve(); });
        expect(h.onSave.mock.calls.map((c) => c[0])).toEqual([{ locationText: 'Stanton > Hurston > Lorville' }]);
    });

    it('Add a place: the cursor is in the new row; leaving it sends the list before the pause', async () => {
        await openDialog(makeOp());
        fireEvent.click(screen.getByRole('button', { name: 'Add a place' }));
        const place = screen.getByLabelText('Other place 1') as HTMLInputElement;
        expect(document.activeElement).toBe(place);
        fireEvent.change(place, { target: { value: 'Port Tressler' } });
        await settle();
        expect(h.onSave).not.toHaveBeenCalled();
        fireEvent.blur(place);
        await act(async () => { await Promise.resolve(); });
        expect(h.onSave).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(h.onSave.mock.calls[0][0])).toContain('Port Tressler');
    });
});

describe('the Location field', () => {
    it('is the labelled, optional location combobox, seeded with the op\'s text', async () => {
        await openDialog(makeOp());
        const field = locationField();
        expect(field.getAttribute('role')).toBe('combobox');
        expect(field.value).toBe(PATH);
        expect(field.required).toBe(false);
        expect(field.getAttribute('aria-required')).toBeNull();
    });

    it('falls back to the legacy location\'s name when the op has no text', async () => {
        await openDialog(makeOp({ locationText: undefined, locationId: 12, location: { id: 12, name: 'Port Olisar' } } as Partial<HydratedOperation>));
        expect(locationField().value).toBe('Port Olisar');
    });

    it('is empty when the op has no location at all', async () => {
        await openDialog(makeOp({ locationText: undefined }));
        expect(locationField().value).toBe('');
    });
});

describe('what a save sends', () => {
    it('unchanged: no location keys, so a legacy location survives an unrelated edit', async () => {
        await openDialog(makeOp({ locationText: undefined, locationId: 12, location: { id: 12, name: 'Port Olisar' } } as Partial<HydratedOperation>));
        await pickKind();
        await waitFor(() => expect(h.onSave).toHaveBeenCalledTimes(1));
        expect(sentUpdates()).toEqual({ type: OperationType.Mixed });
        expect(h.onClose).not.toHaveBeenCalled();
    });

    it('unchanged but for surrounding spaces: still nothing', async () => {
        await openDialog(makeOp());
        await typeLocation(`  ${PATH} `);
        await pause();
        expect(h.onSave).not.toHaveBeenCalled();
    });

    it('changed: the new text, trimmed, and the legacy link is not touched', async () => {
        await openDialog(makeOp());
        await typeLocation('  Stanton > Hurston > Lorville ');
        await pause();
        await waitFor(() => expect(h.onSave).toHaveBeenCalledTimes(1));
        expect(sentUpdates()).toEqual({ locationText: 'Stanton > Hurston > Lorville' });
    });

    it('cleared: the text and the legacy link are both cleared', async () => {
        await openDialog(makeOp({ locationId: 12, location: { id: 12, name: 'Port Olisar' } } as Partial<HydratedOperation>));
        await typeLocation('');
        await pause();
        await waitFor(() => expect(h.onSave).toHaveBeenCalledTimes(1));
        expect(sentUpdates()).toEqual({ locationText: null, locationId: null });
    });

    it('a server refusal shows its own words under the field, and the panel stays', async () => {
        h.onSave.mockRejectedValue(new Error('Location must be 200 characters or fewer.'));
        await openDialog(makeOp());
        await typeLocation('x'.repeat(201));
        await pause();
        expect(await screen.findByRole('alert')).toHaveTextContent('Not saved. Location must be 200 characters or fewer.');
        expect(h.onClose).not.toHaveBeenCalled();
    });
});

describe('what Discord could not be kept in step with (review fix 2026-11-21)', () => {
    it('a save whose op channel was not renamed: the words under the panel, which stays until Done', async () => {
        h.onSave.mockResolvedValue({ id: 'x', discordChannelFailed: 'The Discord channel couldn\'t be renamed. Check Connections.' });
        await openDialog(makeOp());
        await pickKind();
        expect(await screen.findByTestId('order-details-discord')).toHaveTextContent('The Discord channel couldn\'t be renamed. Check Connections.');
        expect(h.onClose).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        expect(h.onClose).toHaveBeenCalled();
    });

    it('a coding save whose Discord posts could not be taken back: the words under the panel (the day\'s review, 055)', async () => {
        h.onSave.mockResolvedValue({ id: 'x', discordPostsKept: 'MyRSI couldn\'t take this operation\'s comms log off Discord.' });
        await openDialog(makeOp());
        await pickKind();
        expect(await screen.findByTestId('order-details-discord')).toHaveTextContent('MyRSI couldn\'t take this operation\'s comms log off Discord.');
    });

    it("a later save of another field keeps the channel's words while the channel is still wrong; a name that renames it clears them", async () => {
        const RENAME = "The Discord channel couldn't be renamed. Check Connections.";
        h.onSave.mockResolvedValueOnce({ id: 'x', discordChannelFailed: RENAME }).mockResolvedValueOnce({ id: 'x' }).mockResolvedValueOnce({ id: 'x' });
        await openDialog(makeOp());
        const name = screen.getByRole('textbox', { name: /^Name/ });
        fireEvent.change(name, { target: { value: 'Night raid' } });
        fireEvent.blur(name);
        await settle();
        expect(await screen.findByTestId('order-details-discord')).toHaveTextContent(RENAME);
        await pickKind();
        await waitFor(() => expect(h.onSave).toHaveBeenCalledTimes(2));
        expect(screen.getByTestId('order-details-discord')).toHaveTextContent(RENAME);
        fireEvent.change(name, { target: { value: 'Night raid on Daymar' } });
        fireEvent.blur(name);
        await settle();
        await waitFor(() => expect(h.onSave).toHaveBeenCalledTimes(3));
        await waitFor(() => expect(screen.queryByTestId('order-details-discord')).toBeNull());
    });

    it('a save with nothing to say about Discord says nothing about it', async () => {
        h.onSave.mockResolvedValue({ id: 'x' });
        await openDialog(makeOp());
        await pickKind();
        await waitFor(() => expect(h.onSave).toHaveBeenCalledTimes(1));
        expect(screen.queryByTestId('order-details-discord')).toBeNull();
    });
});

describe("the name goes once per edit: each save renames the op's Discord channel (review fix 2026-11-23)", () => {
    it('a pause mid-name sends nothing; leaving the box sends the whole name once', async () => {
        await openDialog(makeOp());
        const name = screen.getByRole('textbox', { name: /^Name/ });
        fireEvent.change(name, { target: { value: 'Night r' } });
        await pause();
        fireEvent.change(name, { target: { value: 'Night raid on Daymar' } });
        await pause();
        expect(h.onSave).not.toHaveBeenCalled();
        fireEvent.blur(name);
        await settle();
        expect(h.onSave.mock.calls.map((c) => c[0])).toEqual([{ name: 'Night raid on Daymar' }]);
    });

    it("Done sends the typed name and closes once it is saved; a refused one keeps the panel open in the server's words", async () => {
        h.onSave.mockRejectedValueOnce(new Error('Name the operation in 120 characters or fewer.'));
        await openDialog(makeOp());
        fireEvent.change(screen.getByRole('textbox', { name: /^Name/ }), { target: { value: 'Night raid' } });
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        await settle();
        expect(h.onSave).toHaveBeenCalledWith({ name: 'Night raid' });
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('Not saved. Name the operation in 120 characters or fewer.');
        expect(h.onClose).not.toHaveBeenCalled();
        fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
        await settle();
        expect(h.onClose).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        await settle();
        expect(h.onClose).toHaveBeenCalledTimes(1);
        expect(h.onSave).toHaveBeenLastCalledWith({ name: 'Night raid' });
    });
});

describe('a start time that does not parse holds Done open with its words (verify fix 2026-11-23)', () => {
    const TIME_WORDS = 'Give a start date and a 24-hour time, like 20:00.';
    const timed = () => makeOp({ scheduledStart: '2026-12-01T20:00:00.000Z', scheduledEnd: '2026-12-01T22:00:00.000Z' } as Partial<HydratedOperation>);
    const at = () => screen.getByRole('textbox', { name: 'At' }) as HTMLInputElement;

    it('a time left unparsed keeps the panel open over Done; put right, it is sent and Done closes once it is saved', async () => {
        await openDialog(timed());
        fireEvent.change(at(), { target: { value: '9pm' } });
        fireEvent.blur(at());
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        await settle();
        expect(screen.getByText(TIME_WORDS)).toBeInTheDocument();
        expect(h.onClose).not.toHaveBeenCalled();
        expect(h.onSave).not.toHaveBeenCalled();
        fireEvent.change(at(), { target: { value: '21:00' } });
        fireEvent.blur(at());
        await settle();
        expect(h.onSave.mock.calls.map((c) => c[0])).toEqual([{ scheduledStart: '2026-12-01T21:00:00.000Z', scheduledEnd: '2026-12-01T23:00:00.000Z' }]);
        expect(screen.queryByText(TIME_WORDS)).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        await settle();
        expect(h.onClose).toHaveBeenCalledTimes(1);
    });

    it('a length picked while the time does not parse waits with it: nothing is sent, Done stays open, and the length goes with the time once it parses', async () => {
        await openDialog(timed());
        fireEvent.change(at(), { target: { value: '21' } });
        fireEvent.change(screen.getByRole('combobox', { name: 'Runs for' }), { target: { value: '180' } });
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        await settle();
        expect(screen.getByText(TIME_WORDS)).toBeInTheDocument();
        expect(h.onClose).not.toHaveBeenCalled();
        expect(h.onSave).not.toHaveBeenCalled();
        fireEvent.change(at(), { target: { value: '21:00' } });
        fireEvent.blur(at());
        await settle();
        expect(h.onSave.mock.calls.map((c) => c[0])).toEqual([{ scheduledStart: '2026-12-01T21:00:00.000Z', scheduledEnd: '2026-12-02T00:00:00.000Z' }]);
    });

    it('Done checks a time still in its box: one that does not parse keeps the panel open with the words', async () => {
        await openDialog(timed());
        fireEvent.change(at(), { target: { value: '9pm' } });
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        await settle();
        expect(screen.getByText(TIME_WORDS)).toBeInTheDocument();
        expect(h.onClose).not.toHaveBeenCalled();
        expect(h.onSave).not.toHaveBeenCalled();
    });

    it('Done sends a time still in its box that parses, and closes only once it is saved', async () => {
        let land!: (v: unknown) => void;
        h.onSave.mockImplementationOnce(() => new Promise((res) => { land = res; }));
        await openDialog(timed());
        fireEvent.change(at(), { target: { value: '2130' } });
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        await settle();
        expect(h.onSave.mock.calls.map((c) => c[0])).toEqual([{ scheduledStart: '2026-12-01T21:30:00.000Z', scheduledEnd: '2026-12-01T23:30:00.000Z' }]);
        expect(h.onClose).not.toHaveBeenCalled();
        await act(async () => { land({}); });
        await settle();
        expect(h.onClose).toHaveBeenCalledTimes(1);
    });
});
