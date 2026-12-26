/**
 * The dock's purposeful motion: a reorder slides through a View Transition (lib/motion.ts withViewTransition) where
 * the browser has one and motion is wanted. Without either the order just changes: the "Key n" labels and the order
 * itself carry the meaning, never the movement.
 */
/** A row's view-transition name: one per room, a valid CSS identifier. */
export const rowTransitionName = (room: string): string => `radio-net-${room.replace(/[^A-Za-z0-9_-]/g, '_')}`;
