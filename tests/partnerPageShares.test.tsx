// What a partner's page says of a roster and a fleet: shown, not shared, or not known.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { LinkPartner, LinkPartnersAnswer, LinkShares } from '../lib/link/types';
import { healthOf } from '../components/views/alliances/shared/linkWords';

const h = vi.hoisted(() => ({ shares: null as unknown }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => false }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAlliances: vi.fn() }) }));
vi.mock('../components/views/alliances/shared/useLinkRead', () => ({ useLinkRead: () => ({ status: 'ready', data: h.shares, reload: () => undefined }) }));

const PartnerPage = (await import('../components/views/alliances/partners/PartnerPage')).default;
const read = { status: 'ready' as const, data: { managed: false, partners: [{ id: 'p', name: 'Atlas', theirName: null, tag: null, blurb: null, status: 'Active', type: 'Alliance', lastContactAt: null }] } as LinkPartnersAnswer, reload: () => undefined };
const page = (shares: LinkShares) => { h.shares = shares; render(<PartnerPage id="p" read={read as never} onPairAgain={() => undefined} />); };
afterEach(cleanup);

describe('their roster and fleet', () => {
    it('no answer and nothing held is not "they don\'t share"', () => {
        page({ roster: null, fleet: null, unread: ['roster', 'fleet'] });
        for (const id of ['partner-roster', 'partner-fleet']) {
            expect(screen.getByTestId(id)).not.toHaveTextContent("don't share");
            expect(screen.getByTestId(id).querySelector('[data-alliance-unavailable]')).not.toBeNull();
        }
    });
    it('a no is said as one', () => {
        page({ roster: null, fleet: null, unread: [] });
        expect(screen.getByTestId('partner-roster')).toHaveTextContent("They don't share their roster.");
        expect(screen.getByTestId('partner-fleet')).toHaveTextContent("They don't share their fleet.");
    });
});

describe('the line to a partner', () => {
    it('is not in sync while it needs somebody', () => {
        const p = { health: 'healthy', alert: null } as Pick<LinkPartner, 'health' | 'alert'>;
        expect(healthOf(p).word).toBe('In sync');
        expect(healthOf({ ...p, alert: 'Pair again.' }).word).not.toBe('In sync');
        expect(healthOf({ health: 'down', alert: 'Pair again.' }).word).toBe('Not answering');
    });
});
