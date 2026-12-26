import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import Modal from '../components/shared/ui/surface/Modal';
import DeployUpdateBanner from '../components/utility/DeployUpdateBanner';

// The org lock's wall (a modal dialog over an inert page, open for as long as the lock stands) covered the deploy banner, so a
// locked member could not reach Reload. While a wall stands the banner draws itself inside it; with none it floats as before.

const stayPut = () => undefined;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    (window as unknown as { __BUILD_ID__?: string }).__BUILD_ID__ = 'build-booted';
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ buildId: 'build-new' }) })));
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete (window as unknown as { __BUILD_ID__?: string }).__BUILD_ID__;
});

const deployLands = async () => {
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
};

describe('the deploy banner under the org lock', () => {
    it('a wall stands: the banner, with its Reload, is drawn inside the wall', async () => {
        render(
            <>
                <Modal open wall onClose={stayPut} title="Organisation over member limit" data-testid="org-cap-lock">
                    <p>Over the limit.</p>
                </Modal>
                <DeployUpdateBanner />
            </>,
        );
        await deployLands();
        const banner = screen.getByTestId('deploy-update');
        const wall = screen.getByTestId('org-cap-lock');
        expect(wall).toHaveAttribute('data-wall');
        expect(wall.contains(banner)).toBe(true);
        expect(banner.textContent).toContain('Reload');
        expect(banner.querySelector('[data-update-notice="card"]')).not.toBeNull();
    });

    it('no wall (an ordinary dialog or none): the banner floats outside any dialog, as before', async () => {
        render(
            <>
                <Modal open onClose={stayPut} title="Edit"><p>A form.</p></Modal>
                <DeployUpdateBanner />
            </>,
        );
        await deployLands();
        const banner = screen.getByTestId('deploy-update');
        expect(banner.closest('dialog')).toBeNull();
    });
});
