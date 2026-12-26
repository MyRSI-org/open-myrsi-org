import { cx } from '../../../shared/ui/surface/cx';

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
export const OP_FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/** The header's square buttons: back, More, the gear. */
export const ICON_BUTTON = cx('size-9 shrink-0 grid place-items-center rounded-[9px] border border-line bg-panel text-mute hover:text-ink hover:border-line-strong motion-safe:transition-colors duration-150', OP_FOCUS);
