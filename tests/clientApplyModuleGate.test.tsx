import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import React from 'react';

// =============================================================================
// My account × Desk & Openings.
// =============================================================================
// With the `hr` module OFF the dispatcher refuses the whole `hr:` namespace (api/services.ts
// OPTIONAL_FEATURE_NAMESPACES → 403 'Desk & Openings is not enabled…'). The client's membership
// card used to read `hr:my_application` anyway, swallow the 403 and offer 'Apply to join' — a live
// control whose only outcome was a refusal. Pinned here, against the REAL ClientAccountView and
// mocked contexts:
//   - `features.hr.enabled === false` → NO membership card, NO Apply control, NO modal mount, and
//     the `hr:my_application` read is never made; the identity row and the settings card remain;
//   - `features = {}` (every org that existed before the registry) → the card, the control and the
//     read are present: hr is default-ON, so the gate is `moduleOn`, never `!!enabled`;
//   - no `orgMeta` yet (the bundle has not landed) → present, for the same reason;
//   - `enabled: true` → present.
// Gating on `features.hr?.enabled === true` (the `{}` and no-orgMeta rows go dark); dropping the
// `deskOpen` guard from the effect (the OFF row's read count is 1, not 0); rendering the card or
// the modal unconditionally (the OFF row finds them).

type Features = Record<string, { enabled?: boolean } | undefined>;

const h = vi.hoisted(() => ({
    currentUser: null as Record<string, unknown> | null,
    orgMeta: undefined as undefined | { features?: Features },
    rpcAction: vi.fn(),
    setActiveView: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser, hasPermission: () => false }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: [], rpcAction: h.rpcAction, orgMeta: h.orgMeta }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Lyra Org' } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: h.setActiveView }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn() }) }));
// The apply form is the applicant card's (hr:apply over people_openings); here only whether it is MOUNTED matters.
vi.mock('../components/views/peopleOps/applicant/ApplicantCard', () => ({
    ApplicantCard: ({ orgName }: { orgName: string }) => <div data-testid="apply-modal"><p>Apply to join {orgName} as a member.</p><button type="button">Apply to join</button></div>,
}));

const ClientAccountView = (await import('../components/views/client/ClientAccountView')).default;
const { moduleOn } = await import('../lib/modules');

const client = { id: 7, name: 'Tala Renn', rsiHandle: 'tala', avatarUrl: '/t.png', role: 'Client', reputation: 58, permissions: [] as string[] };

/** What the dispatcher answers for `hr:*` while the module is off — the card must never get this far. */
const refused = () => Promise.reject(new Error('Desk & Openings is not enabled for this organization.'));

beforeEach(() => {
    vi.clearAllMocks();
    h.currentUser = { ...client };
    h.orgMeta = undefined;
    h.rpcAction.mockImplementation(async (action: string) => (action === 'hr:my_application' ? null : undefined));
});
afterEach(cleanup);

const membership = () => screen.queryByRole('region', { name: 'Membership' });
const applyControl = () => screen.queryByRole('button', { name: 'Apply to join' });

describe('Desk & Openings OFF — the control is rendered out, not greyed', () => {
    it('no membership card, no Apply control, no modal, and the hr:my_application read is never made', async () => {
        h.orgMeta = { features: { hr: { enabled: false } } };
        h.rpcAction.mockImplementation(refused);
        render(<ClientAccountView />);
        // Let any effect that WOULD read run first, then assert it did not.
        await waitFor(() => expect(screen.getByRole('region', { name: 'Settings' })).toBeInTheDocument());
        await Promise.resolve();
        expect(h.rpcAction).not.toHaveBeenCalled();
        expect(membership()).toBeNull();
        expect(applyControl()).toBeNull();
        expect(screen.queryByTestId('apply-modal')).toBeNull();
        expect(screen.queryByText(/Apply to join/)).toBeNull();
        // The rest of the account page is untouched by the module switch.
        expect(screen.getByRole('region', { name: 'Who you are' })).toHaveTextContent('Tala Renn');
        expect(screen.getByRole('region', { name: 'Settings' })).toBeInTheDocument();
    });

    it('the gate is the registry\'s answer, not a raw flag read: `hr` is default-ON', () => {
        expect(moduleOn({ hr: { enabled: false } }, 'hr')).toBe(false);
        expect(moduleOn({}, 'hr')).toBe(true);
        expect(moduleOn(undefined, 'hr')).toBe(true);
    });
});

describe('Desk & Openings ON (explicitly, by default at `{}`, or before the bundle lands) — the card is there', () => {
    it.each([
        ['features = {} — an org from before the registry keeps its desk', { features: {} as Features }],
        ['no orgMeta yet (the bundle has not landed)', undefined],
        ['hr.enabled === true', { features: { hr: { enabled: true } } }],
    ] as const)('%s', async (_label, orgMeta) => {
        h.orgMeta = orgMeta;
        render(<ClientAccountView />);
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('hr:my_application', {}));
        expect(h.rpcAction).toHaveBeenCalledTimes(1);
        expect(membership()).toHaveTextContent('Apply to join Lyra Org as a member.');
        expect(applyControl()).toBeInTheDocument();
        expect(screen.getByTestId('apply-modal')).toBeInTheDocument();
    });

    it('flipping the module OFF after mount takes the card, the control and the modal with it', async () => {
        h.orgMeta = { features: {} };
        const view = render(<ClientAccountView />);
        await waitFor(() => expect(applyControl()).toBeInTheDocument());
        h.orgMeta = { features: { hr: { enabled: false } } };
        view.rerender(<ClientAccountView />);
        expect(membership()).toBeNull();
        expect(applyControl()).toBeNull();
        expect(screen.queryByTestId('apply-modal')).toBeNull();
        // One read, from before the switch — none after it.
        expect(h.rpcAction).toHaveBeenCalledTimes(1);
    });
});
