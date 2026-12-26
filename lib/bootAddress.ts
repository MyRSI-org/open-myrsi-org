import { ENTITY_VIEWS, MARKETPLACE_VIEW, OPERATION_SETTLE_VIEW, memberAddressTarget, type Address } from './addressable.js';
import { RADIO_LINK } from './commsVoice.js';
import { heldOnMarketplace } from './marketplaceLiveWork.js';
import { canOpenGovernmentAddress, canOpenPeopleOpsAddress } from './navManifest.js';
import { preloadBootCode } from './screenPreload.js';
import { canOpenView, type ViewGateContext } from './viewGates.js';

/** Home, as a view key: what the app draws until an address has been followed. */
export const HOME_VIEW = 'dashboard';

/**
 * How long Home is held back while the boot address is followed. Past it Home is drawn and the address still lands when its
 * answer does: a read that hangs never leaves the member on an empty page.
 */
export const ADDRESS_HOLD_MS = 5_000;

/**
 * The view a boot address opens, or null when it names none of its own: Home itself, or the radio link (the dock opens over the
 * page the member is on). `selfId`: a member address naming yourself is your own surface.
 */
export function bootAddressView(address: Address, selfId: number | null): string | null {
    if (!address.entity) return address.view && address.view !== HOME_VIEW && address.view !== RADIO_LINK ? address.view : null;
    const { kind, id } = address.entity;
    if (kind === 'member') {
        const target = memberAddressTarget(id, selfId);
        if (!target) return null;
        return target.kind === 'self' ? 'me' : ENTITY_VIEWS.member;
    }
    if (kind === 'operation' && address.opSettle) return OPERATION_SETTLE_VIEW;
    return ENTITY_VIEWS[kind];
}

/**
 * Whether the viewer may open it, by the gates AddressableRecords follows an address through. One they may not is Home's from the
 * start, as is an emergency message for a member it is shown to over the page they are on (their gate refuses Broadcasts).
 */
export function mayFollowAddress(view: string, address: Address, gate: ViewGateContext): boolean {
    if (view === 'government') return canOpenGovernmentAddress(address.govRecord, gate);
    // A case's address: the case-only frame for any member who is not a Client (its read decides).
    if (address.entity?.kind === 'case' && canOpenPeopleOpsAddress(address.entity.id, gate)) return true;
    return canOpenView(view, gate) || (view === MARKETPLACE_VIEW && heldOnMarketplace(gate.marketplace));
}

/**
 * The code of the page a boot address names, started beside the boot read. Code only: the page's gates are asked later, as ever.
 * An emergency message names none (its reader decides, and nearly every member is shown it over the page they are on).
 */
export function preloadBootAddress(address: Address): void {
    if (address.entity?.kind === 'eam') return;
    const view = bootAddressView(address, null);
    if (view !== null) preloadBootCode(view, address.page);
}
