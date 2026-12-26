import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { OrgMeta, User } from '../types';

// =============================================================================
// The last hand-rolled overlays on the kit Modal.
//   - A wall (the org's lock, a Client's services paused) is the kit Modal's `wall`: shown modally (the platform makes the
//     page beneath inert, so what it walls off cannot be reached), named, no X; Esc, the backdrop and a close the browser
//     forces leave it open; focus is inside it from the start and stays there.
//   - Who sees which wall is unchanged: a Client the services wall (no plan facts), a member the lock with no way out, the
//     one who may change roles the lock with Bulk demote, which opens over it.
//   - OnlyCitizens is a kit Modal: a named dialog that holds focus, Esc and its X close it.
// =============================================================================

const h = vi.hoisted(() => ({
    viewer: null as unknown,
    orgMeta: null as unknown,
    setActiveView: vi.fn(),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.viewer }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: h.orgMeta }) }));
vi.mock('../contexts/useNavActions', () => ({ useNavActions: () => ({ setActiveView: h.setActiveView }) }));
// Bulk demote as the kit Modal it is, so the order the dialogs are shown in (the later one is on top) can be read.
vi.mock('../components/ui/BulkDemoteModal', async () => {
    const { default: KitModal } = await import('../components/shared/ui/surface/Modal');
    return { default: ({ onClose }: { onClose: () => void }) => <KitModal open onClose={onClose} title="Demote members to Client" data-testid="bulk-demote"><p>Pick members</p></KitModal> };
});
vi.mock('../components/ui/OverCapGraceBanner', () => ({
    default: ({ onOpenBulkDemote }: { onOpenBulkDemote: () => void }) => <button type="button" onClick={onOpenBulkDemote}>Banner bulk demote</button>,
}));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(async () => []) } }));

import Modal from '../components/shared/ui/surface/Modal';
import OrgCapEnforcementOverlay from '../components/ui/OrgCapEnforcementOverlay';
import OnlyCitizensOverlay from '../components/shared/OnlyCitizensOverlay';

const viewer = (over: Partial<User> = {}): User => ({ id: 7, name: 'Ann', role: 'Member', permissions: [], ...over } as unknown as User);
const locked = (over: Partial<OrgMeta> = {}): OrgMeta => ({
    memberCount: 53, memberLimit: 50, pricingTier: 'standard', subscriptionStatus: 'active', suspended: false, isLocked: true, lockedSince: null,
    gracePeriodEndsAt: null, ...over,
} as OrgMeta);
const MEMBER = viewer();
const CLIENT = viewer({ role: 'Client' } as Partial<User>);
const ROLES_EDITOR = viewer({ role: 'Admin', permissions: ['admin:access', 'admin:user:update_role'] } as Partial<User>);

let showModal: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
    showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
    h.setActiveView.mockClear();
});
afterEach(() => { cleanup(); showModal.mockRestore(); vi.useRealTimers(); });

const esc = async (dialog: HTMLElement, cancelable = true) => {
    await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable })); });
};
const backdrop = async (dialog: HTMLElement) => {
    await act(async () => { fireEvent.pointerDown(dialog); fireEvent.click(dialog); });
};
/** The browser closes the dialog itself (an Esc it would not let us prevent, a back gesture). */
const forcedClose = async (dialog: HTMLDialogElement) => {
    await act(async () => { dialog.close(); });
};

/** What every wall holds to: modal, named, no X, nothing the member does closes it, focus inside. */
async function holdsAsAWall(dialog: HTMLDialogElement, onClose?: ReturnType<typeof vi.fn>) {
    // Shown modally: the platform's inert page and top layer, never `show()`.
    expect(showModal.mock.contexts).toContain(dialog);
    expect(dialog).toHaveAttribute('open');
    expect(within(dialog).queryByRole('button', { name: 'Close' })).toBeNull();
    expect(dialog.contains(document.activeElement)).toBe(true);
    await esc(dialog);
    await backdrop(dialog);
    // A close the browser forces on its own (a back gesture), then after an Esc it would not let us prevent.
    await forcedClose(dialog);
    expect(dialog).toHaveAttribute('open');
    await esc(dialog, false);
    await forcedClose(dialog);
    expect(dialog).toHaveAttribute('open');
    expect(dialog.contains(document.activeElement)).toBe(true);
    if (onClose) expect(onClose).not.toHaveBeenCalled();
}

describe('the kit Modal as a wall', () => {
    it('no X; Esc (preventable or not), the backdrop and a forced close leave it open, and onClose is never asked', async () => {
        const onClose = vi.fn();
        render(<><button type="button">On the page</button><Modal open wall onClose={onClose} title="Walled">Nothing to press here.</Modal></>);
        const dialog = screen.getByRole('dialog', { name: 'Walled' }) as HTMLDialogElement;
        await holdsAsAWall(dialog, onClose);
    });

    it('a dialog that is not a wall still closes on Esc and has its X (the mode is the wall\'s alone)', async () => {
        const onClose = vi.fn();
        render(<Modal open onClose={onClose} title="Plain">Body</Modal>);
        const dialog = screen.getByRole('dialog', { name: 'Plain' });
        expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument();
        await esc(dialog);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

describe('the org\'s lock past its grace: who sees which wall is unchanged', () => {
    it('a member: the lock, its words, no way out drawn, held as a wall', async () => {
        h.viewer = MEMBER;
        h.orgMeta = locked();
        render(<OrgCapEnforcementOverlay />);
        const dialog = screen.getByRole('dialog', { name: 'Organisation over member limit' }) as HTMLDialogElement;
        expect(dialog).toHaveTextContent('Please contact your organisation administrator for assistance.');
        expect(within(dialog).queryByRole('button', { name: 'Bulk demote' })).toBeNull();
        expect(within(dialog).queryByRole('button', { name: 'Upgrade plan' })).toBeNull();
        await holdsAsAWall(dialog);
    });

    it('the one who may change roles: the lock with its ways out; Bulk demote opens over it and the lock stays', async () => {
        h.viewer = ROLES_EDITOR;
        h.orgMeta = locked();
        render(<OrgCapEnforcementOverlay />);
        const dialog = screen.getByRole('dialog', { name: 'Organisation over member limit' }) as HTMLDialogElement;
        expect(dialog).toHaveTextContent('3 more members');
        await holdsAsAWall(dialog);
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Bulk demote' })); });
        const bulk = screen.getByTestId('bulk-demote');
        expect(dialog.contains(bulk)).toBe(false);
        // Shown after the wall, so above it in the top layer.
        expect(showModal.mock.contexts.at(-1)).toBe(bulk);
        expect(dialog).toHaveAttribute('open');
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Open the Admin console' })); });
        expect(h.setActiveView).toHaveBeenCalledWith('admin');
    });

    it('Bulk demote open from the grace banner when the lock lands: shown again after the wall, so it stays above it', async () => {
        h.viewer = ROLES_EDITOR;
        h.orgMeta = locked({ isLocked: false, gracePeriodEndsAt: new Date(Date.now() + 3_600_000).toISOString() });
        const view = render(<OrgCapEnforcementOverlay />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Banner bulk demote' })); });
        const fromBanner = screen.getByRole('dialog', { name: 'Demote members to Client' });
        expect(showModal.mock.contexts).toEqual([fromBanner]);
        h.orgMeta = locked();
        await act(async () => { view.rerender(<OrgCapEnforcementOverlay />); });
        const wall = screen.getByRole('dialog', { name: 'Organisation over member limit' });
        const bulk = screen.getByRole('dialog', { name: 'Demote members to Client' });
        expect(showModal.mock.contexts.indexOf(wall)).toBeGreaterThan(-1);
        expect(showModal.mock.contexts.at(-1)).toBe(bulk);
        expect(bulk).toHaveAttribute('open');
        // Closed, it goes back to the wall, and the wall's own Bulk demote opens it above the wall again.
        await act(async () => { fireEvent.click(within(bulk).getByRole('button', { name: 'Close' })); });
        expect(screen.queryByRole('dialog', { name: 'Demote members to Client' })).toBeNull();
        await act(async () => { fireEvent.click(within(wall).getByRole('button', { name: 'Bulk demote' })); });
        expect(showModal.mock.contexts.at(-1)).toBe(screen.getByRole('dialog', { name: 'Demote members to Client' }));
    });

    it('a Client: the services wall, with no plan, count or member words, held as a wall; its panel holds focus', async () => {
        h.viewer = CLIENT;
        h.orgMeta = locked();
        render(<OrgCapEnforcementOverlay />);
        expect(screen.queryByRole('dialog', { name: 'Organisation over member limit' })).toBeNull();
        const dialog = screen.getByRole('dialog', { name: 'Services unavailable' }) as HTMLDialogElement;
        for (const words of ['standard', '53', '50', 'member', 'administrator']) expect(dialog.textContent ?? '', words).not.toContain(words);
        expect(within(dialog).queryAllByRole('button')).toEqual([]);
        await holdsAsAWall(dialog);
    });

    it('the lock lifting unmounts the wall', async () => {
        h.viewer = MEMBER;
        h.orgMeta = locked();
        const view = render(<OrgCapEnforcementOverlay />);
        expect(screen.getByRole('dialog', { name: 'Organisation over member limit' })).toBeInTheDocument();
        h.orgMeta = locked({ isLocked: false, memberCount: 50 });
        view.rerender(<OrgCapEnforcementOverlay />);
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});

function CitizensHost({ onClose }: { onClose: () => void }) {
    const [open, setOpen] = React.useState(false);
    return (
        <>
            <button type="button" onClick={() => setOpen(true)}>Open it</button>
            {open && <OnlyCitizensOverlay onClose={() => { onClose(); setOpen(false); }} />}
        </>
    );
}

describe('OnlyCitizens on the kit Modal', () => {
    it('a named dialog shown modally, focus inside it; Esc closes it, and focus goes back to its opener', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const onClose = vi.fn();
        render(<CitizensHost onClose={onClose} />);
        const opener = screen.getByRole('button', { name: 'Open it' });
        opener.focus();
        await act(async () => { fireEvent.click(opener); });
        const dialog = screen.getByRole('dialog', { name: 'OnlyCitizens' }) as HTMLDialogElement;
        expect(showModal.mock.contexts).toContain(dialog);
        expect(dialog.contains(document.activeElement)).toBe(true);
        await esc(dialog);
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('dialog', { name: 'OnlyCitizens' })).toBeNull();
        expect(opener).toHaveFocus();
        vi.useRealTimers();
    });

    it('its own close button still closes it', async () => {
        const onClose = vi.fn();
        render(<OnlyCitizensOverlay onClose={onClose} />);
        const dialog = screen.getByRole('dialog', { name: 'OnlyCitizens' });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Close OnlyCitizens' })); });
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
