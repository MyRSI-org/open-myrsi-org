import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

// =============================================================================
// Branding › Sounds (named Sounds, the sounds alone). Pinned (the sounds' own rules are
// consoleIdentityTheme's).
//   - no members' shell beside the sounds;
//   - its Save sends only the changed sounds, never the identity, the colour or a partner signal's worth of anything.
// =============================================================================

const h = vi.hoisted(() => ({
    branding: {} as Record<string, unknown>,
    page: {} as Record<string, unknown>,
    updateBranding: vi.fn<(c: Record<string, unknown>) => Promise<void>>(),
    updateIdentity: vi.fn(),
    updateTheme: vi.fn(),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        brandingConfig: h.branding, publicPageConfig: h.page, themeConfig: { enabled: true, accent: '#d94f5c', surface: 'dark' }, openGraphConfig: {},
        updateBrandingConfig: h.updateBranding, updateBrandingIdentity: h.updateIdentity, updateThemeConfig: h.updateTheme,
    }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 7, name: 'Jim Halloran', timezone: 'UTC' }, hasPermission: () => true }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: vi.fn(async () => true), addToast: vi.fn() }) }));
vi.mock('../components/views/admin/console/shell/ConsolePage', () => ({
    default: ({ meta, children }: { meta?: React.ReactNode; children?: React.ReactNode }) => <section data-console-page-stub="">{meta}{children}</section>,
}));

const SoundsPage = (await import('../components/views/admin/console/publicFace/SoundsPage')).default;
const { clearKeptDrafts } = await import('../components/views/admin/console/publicFace/draftStore');

const show = () => render(<SoundsPage page="public.sounds" item={null} />);

beforeEach(() => {
    h.branding = { name: 'Jim’s Rescue', iconUrl: '', bootSoundUrl: 'https://cdn.example.org/boot.mp3' };
    h.page = { motto: 'Nobody stays stranded', heroImageUrl: '' };
    h.updateBranding.mockReset().mockResolvedValue(undefined);
    h.updateIdentity.mockReset();
    h.updateTheme.mockReset();
    clearKeptDrafts();
});
afterEach(cleanup);

describe('the sounds alone', () => {
    it('draws no members shell beside the sounds', () => {
        show();
        expect(screen.queryByTestId('members-preview')).toBeNull();
        expect(screen.queryByTestId('tile-greeting')).toBeNull();
        expect(screen.getByTestId('page-sounds')).toBeInTheDocument();
    });
});

describe('its Save', () => {
    it('sends the changed sounds alone: never the identity, the colour or the stored sounds untouched', async () => {
        show();
        expect(screen.getByTestId('sounds-count')).toHaveTextContent('1 of 6 set');
        fireEvent.change(screen.getByLabelText('Radio squelch'), { target: { value: 'https://cdn.example.org/squelch.mp3' } });
        fireEvent.change(screen.getByLabelText('Assignment sound'), { target: { value: 'https://cdn.example.org/assign.mp3' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save sounds' }));
        await waitFor(() => expect(h.updateBranding).toHaveBeenCalledTimes(1));
        expect(h.updateBranding.mock.calls[0][0]).toEqual({ radioSquelchUrl: 'https://cdn.example.org/squelch.mp3', assignmentSoundUrl: 'https://cdn.example.org/assign.mp3' });
        expect(h.updateIdentity).not.toHaveBeenCalled();
        expect(h.updateTheme).not.toHaveBeenCalled();
    });

    it('a sound cleared is sent as cleared', async () => {
        show();
        fireEvent.change(screen.getByLabelText('Sign-in sound'), { target: { value: '' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save sounds' }));
        await waitFor(() => expect(h.updateBranding).toHaveBeenCalledWith({ bootSoundUrl: '' }));
    });
});
