import type { BarFacet } from '../../shared/ui';
import { withViewTransition } from '../../../lib/motion';

/**
 * The one platform toggle both catalogues wear (Quartermaster › Catalogue and Warehouse › Catalogue), in the same words.
 * A facet in the kit FilterBar beside the search: unset, the search reads the org's own lines; set, the platform's too.
 * Clear all takes it with the rest.
 */
export function platformFacet(on: boolean, set: (on: boolean) => void): BarFacet {
    return {
        key: 'platform', name: 'Game catalogue', icon: 'fa-globe', anyLabel: 'Not searched', value: on ? 'on' : null,
        options: [{ value: 'on', label: 'Searched too' }],
        onChange: (v: string | number | null) => withViewTransition(() => set(v !== null)),
    };
}
