/**
 * Which pages sit on <main>'s own padding and scroll. Every routed page owns its frame: <main> gives it the full height
 * and no padding, and the page draws its header across the top, scrolls in its own body and picks its width with the kit
 * PageBody (the 1480 cap, full bleed for the boards, the reading width). Home is the one page on <main>'s padding (its
 * body is its own), and a Client's Home and My account with it. A view key no page answers draws Home, so it takes
 * Home's frame. This replaced the list of full-screen view keys in DashboardApp.
 */
export const MAIN_PADDED_VIEWS: readonly string[] = Object.freeze(['dashboard']);
export const CLIENT_MAIN_PADDED_VIEWS: readonly string[] = Object.freeze(['dashboard', 'account']);

/** True when the view's page owns its frame; `routed` is the app's view-code map (DashboardApp's VIEW_CODE or CLIENT_VIEW_CODE). */
export function pageOwnsFrame(view: string, isClient: boolean, routed: Readonly<Record<string, unknown>>): boolean {
    const padded = isClient ? CLIENT_MAIN_PADDED_VIEWS : MAIN_PADDED_VIEWS;
    return Object.prototype.hasOwnProperty.call(routed, view) && !padded.includes(view);
}

/**
 * A Client's routed map for the frame. Their own four screens answer first; a key they may open besides (Marketplace,
 * Blueprints, the settings page, Help, the legal pages) falls through to the member switch, so the member page it draws
 * owns its frame as it does for a member. A key a Client may not open draws their Home, so nothing is routed: Home's frame.
 */
export function clientFrameRoutes<T>(mayOpen: boolean, member: Readonly<Record<string, T>>, client: Readonly<Record<string, T>>): Readonly<Record<string, T>> {
    return mayOpen ? { ...member, ...client } : {};
}

/**
 * A member's routed map for the frame, the Client's rule for the other tier. A key the member may not open (the shell's
 * redirect sends them Home after this render) draws Home for that render, so nothing is routed: Home's frame, never a page's.
 */
export function memberFrameRoutes<T>(mayOpen: boolean, member: Readonly<Record<string, T>>): Readonly<Record<string, T>> {
    return mayOpen ? member : {};
}
