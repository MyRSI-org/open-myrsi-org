// The first setup of a site keeps the rings of the browser setup; a member's own arrival keeps the plain rail.
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import WizardShell from '../components/views/onboarding/WizardShell';
import { MEMBER_STEPS, SETUP_STEPS } from '../components/views/onboarding/setup/setupTypes';

const names = () => [...screen.getByTestId('setup-rings').querySelectorAll('[data-step]')].map((g) => `${g.textContent} ${g.getAttribute('data-state')}`);

describe('the rings around the first setup', () => {
    it('show each step, the ones behind it lit', () => {
        render(<WizardShell org={null} rail={{ steps: SETUP_STEPS, current: 'identity', label: 'Setup', rings: true }}>card</WizardShell>);
        expect(names()).toEqual(['Claim done', 'Verify done', 'Identity now', 'Alerts next', 'Features next', 'Done next']);
        expect(screen.getByTestId('setup-rings')).toHaveAttribute('aria-hidden', 'true');
        expect(screen.getByTestId('setup-rings').querySelector('image')).toHaveAttribute('href', '/icon.svg');
    });
    it("wear the org's own picture once it has one", () => {
        render(<WizardShell org={{ name: 'Lyra', iconUrl: '/media/x.png' }} rail={{ steps: SETUP_STEPS, current: 'done', label: 'Setup', rings: true }}>card</WizardShell>);
        expect(screen.getByTestId('setup-rings').querySelector('image')).toHaveAttribute('href', '/media/x.png');
    });
    it('leave the plain rail to a narrow screen, never show both, and keep one size beside every card', () => {
        const drawn = () => [...screen.getByTestId('setup-rings').querySelectorAll('svg > circle')].map((c) => c.getAttribute('r')).join(' ');
        const { unmount } = render(<WizardShell org={null} rail={{ steps: SETUP_STEPS, current: 'claim', label: 'Setup', rings: true }}>card</WizardShell>);
        const size = drawn(); expect(screen.getByTestId('setup-rings').querySelector('svg')).toHaveAttribute('width', '460');
        expect(screen.getByTestId('setup-rings')).toHaveClass('hidden', 'min-[1001px]:block'); expect(screen.getByLabelText('Setup').closest('.min-\\[1001px\\]\\:hidden')).not.toBeNull();
        unmount();
        render(<WizardShell org={null} width="wide" rail={{ steps: SETUP_STEPS, current: 'identity', label: 'Setup', rings: true }}>card</WizardShell>);
        expect(screen.getByTestId('setup-rings')).toHaveClass('hidden', 'min-[1001px]:block'); expect(screen.getByLabelText('Setup').closest('.min-\\[1001px\\]\\:hidden')).not.toBeNull();
        expect(drawn()).toBe(size);
    });
    it('start each step at its top', () => {
        const to = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined); vi.stubGlobal('scrollY', 700);
        const shell = (current: string) => <WizardShell org={null} rail={{ steps: SETUP_STEPS, current, label: 'Setup', rings: true }}>card</WizardShell>;
        const { rerender } = render(shell('identity')); to.mockClear();
        rerender(shell('identity')); expect(to).not.toHaveBeenCalled();
        rerender(shell('alerts')); expect(to).toHaveBeenCalledWith(0, 0);
        const two = (card: string) => <WizardShell org={null} rail={{ steps: SETUP_STEPS, current: 'verify', card, label: 'Setup', rings: true }}>card</WizardShell>;
        rerender(two('handle')); to.mockClear(); rerender(two('verify')); expect(to).toHaveBeenCalledWith(0, 0);
        vi.unstubAllGlobals(); to.mockRestore();
    });
    it('keep the keyboard clear of the bar and the buttons, and give the page back after', () => {
        const { unmount } = render(<WizardShell org={null} rail={{ steps: SETUP_STEPS, current: 'alerts', label: 'Setup', rings: true }}>card</WizardShell>);
        expect(document.documentElement.style.scrollPadding).toBe('78px 0px 90px'); unmount(); expect(document.documentElement.style.scrollPadding).toBe('');
    });
    it("are not in a member's own arrival", () => {
        render(<WizardShell org={null} rail={{ steps: MEMBER_STEPS, current: 'handle', label: 'Joining' }}>card</WizardShell>);
        expect(screen.queryByTestId('setup-rings')).toBeNull(); expect(screen.getByLabelText('Joining')).toBeInTheDocument();
    });
});
