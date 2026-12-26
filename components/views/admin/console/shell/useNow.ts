/**
 * The wall clock as state (a render must not read it): the console's greeting, its "6 days ago" and its ages
 * re-read it once a minute while a page is open. The shared clock, held while the tab is hidden.
 */
export { useNow } from '../../../../shared/ui/surface/useNow';
