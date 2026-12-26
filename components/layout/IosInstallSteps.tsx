import React from 'react';
import Modal from '../shared/ui/surface/Modal';
import ActionButton from '../shared/ui/surface/ActionButton';

/**
 * Install app on iOS Safari: Safari offers no install prompt, so the sidebar's Install app opens these steps. The words are
 * Apple's own (Share, Add to Home Screen, Add); on an iPhone or iPad alerts reach only the installed app.
 */
export default function IosInstallSteps({ open, onClose }: { open: boolean; onClose: () => void }) {
    return (
        <Modal
            open={open}
            onClose={onClose}
            size="confirm"
            title="Install the app"
            footer={<ActionButton onClick={onClose}>Done</ActionButton>}
            data-testid="ios-install-steps"
        >
            <ol className="m-0 flex list-decimal flex-col gap-2.5 pl-5 text-[13.5px] leading-[1.55] text-ink-2 marker:text-mute">
                <li>
                    Tap <strong className="font-semibold text-ink">Share</strong>{' '}
                    <i className="fa-solid fa-arrow-up-from-bracket text-accent" aria-hidden="true" /> in Safari’s toolbar.
                </li>
                <li>
                    Tap <strong className="font-semibold text-ink">Add to Home Screen</strong>, then <strong className="font-semibold text-ink">Add</strong>.
                </li>
                <li>Open the app from its new Home Screen icon, and turn on alerts there.</li>
            </ol>
        </Modal>
    );
}
