import React from 'react';
import SearchRow, { type SearchRowProps } from './SearchRow';
import { STORE_ICON } from '../../../../lib/navManifest';

/** A blueprint (27k): its item name, its category, "Offered" when its owner offers to craft it; the Blueprints glyph. */
export default function BlueprintRow(props: SearchRowProps) {
    const offered = props.hit.status === 'offered';
    return <SearchRow {...props} body={{ icon: STORE_ICON.blueprints, iconTone: 'text-info', tag: offered ? { word: 'Offered' } : { word: 'Blueprint' } }} />;
}
