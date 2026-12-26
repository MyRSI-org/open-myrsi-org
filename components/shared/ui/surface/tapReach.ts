/**
 * The touch floor for a control drawn smaller than 44px (a filter pill, a text link, a Try again in a line): on a touch
 * screen it keeps its look and takes a 44px tap. A transparent :before, as wide as the control and 44px tall, centred on it;
 * never sideways, so two neighbours in a row never take each other's taps. Nothing changes under a mouse.
 */
export const TAP_REACH = "relative pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:top-1/2 pointer-coarse:before:h-11 pointer-coarse:before:-translate-y-1/2 pointer-coarse:before:content-['']";
