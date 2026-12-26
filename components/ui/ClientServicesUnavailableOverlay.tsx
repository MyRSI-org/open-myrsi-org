import React from 'react';
import Modal from '../shared/ui/surface/Modal';

/** A wall's close request: nothing the member does lifts it. */
const stayPut = (): void => undefined;

/**
 * Shown to Client-tier users when their org has gone past its over-cap grace window and is hard-locked. Distinct from the
 * Member/Dispatcher lock (which names the organisation's plan and a contact-admin nudge): Clients are end-users of the
 * org's services, not staff, and are told nothing of its billing. A wall on the kit Modal: no X, Esc and the backdrop keep
 * it, the dashboard beneath is inert and the panel holds focus (there is no control in it).
 */
const ClientServicesUnavailableOverlay: React.FC = () => (
    <Modal
        open
        wall
        onClose={stayPut}
        size="confirm"
        title="Services unavailable"
        consequence="Temporarily offline"
        data-testid="client-services-unavailable"
    >
        <div className="space-y-4">
            <p className="text-ink-2 text-sm leading-relaxed">
                Services for this organisation are presently unavailable. Please check back later.
            </p>
            <div className="bg-panel-2 border border-line-2 rounded-lg p-4 text-center">
                <i aria-hidden="true" className="fa-solid fa-clock-rotate-left text-mute text-2xl mb-2"></i>
                <p className="text-mute text-xs">
                    If you have an urgent matter, please contact the organisation through their official channels.
                </p>
            </div>
        </div>
    </Modal>
);

export default ClientServicesUnavailableOverlay;
