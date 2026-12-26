import type { WarehouseCatalogCategory } from '../../../../types';

/** A commodity's categories as the catalogue's fields offer them (Add a commodity, and a commodity edited in its row). */
export const CATALOGUE_CATEGORIES: { key: WarehouseCatalogCategory; label: string }[] = [
    { key: 'ore', label: 'Ore' },
    { key: 'refined', label: 'Refined Material' },
    { key: 'fuel', label: 'Fuel' },
    { key: 'rmc', label: 'RMC' },
    { key: 'munition', label: 'Munition' },
    { key: 'consumable', label: 'Consumable' },
    { key: 'misc', label: 'Misc' },
];
