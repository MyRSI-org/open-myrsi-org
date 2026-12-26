/**
 * The shell header's ONE control (v16 dashboard shell): a pill. Every control in the header row — the menu
 * button, duty, Issue EAM, the radio, Alerts, the client's crew count — is drawn with these classes, and the
 * avatar with PILL_AVATAR, so the row has one height, one icon size and one label voice. The rules live in
 * styles/surfaces.css (`.shell-pill` …), where the labels fold to icon-only pills by the bar's own width.
 *
 * Tone is a `data-tone` attribute on the pill: `ok`, `warn` or `risk` tint it; `solid-risk` fills it, and only
 * Issue EAM may use it (tests/headerShell.test.tsx holds that).
 */
export const PILL = 'shell-pill';
export const PILL_ICON = 'shell-pill-icon';
export const PILL_LABEL = 'shell-pill-label';
/** A second, quieter part of the label (a shift's time left); folds with the label. */
export const PILL_SUB = 'shell-pill-sub';
/** A count at the pill's top-right edge. */
export const PILL_BADGE = 'shell-pill-badge';
/** A status dot used in the icon's place; the label carries the state in words. */
export const PILL_DOT = 'shell-pill-dot';
export const PILL_AVATAR = 'shell-avatar';
/** A state word (Lapsed, Expiring) that never folds: a pill's colour never carries the state alone. */
export const PILL_STATE = 'shell-pill-state';
/**
 * The duty pill: its words fold later than the rest. On a laptop bar (a 1024 screen with the sidebar open) the
 * other pills are icons and the duty pill still says what and how long; only on a phone-width bar does it fold.
 */
export const PILL_KEEP = 'shell-pill-keep';

export type PillTone = 'ok' | 'warn' | 'risk' | 'solid-risk';
