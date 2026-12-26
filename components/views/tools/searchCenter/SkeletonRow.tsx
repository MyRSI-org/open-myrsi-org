import React from 'react';
import { SEARCH_ROW_HEIGHT } from './SearchResultCard';

const SkeletonRow: React.FC = () => (
    <div
        className="relative flex items-center gap-3 overflow-hidden border-b border-line-2 py-3 pl-4 pr-3"
        style={{ height: SEARCH_ROW_HEIGHT }}
    >
        <div className="absolute inset-y-0 left-0 w-1 animate-pulse bg-accent-line" aria-hidden />
        <div className="h-10 w-10 shrink-0 animate-pulse rounded-lg bg-well" />
        <div className="flex-1 space-y-2">
            <div className="h-3 w-2/3 animate-pulse rounded-sm bg-well" />
            <div className="h-2.5 w-1/2 animate-pulse rounded-sm bg-well/60" />
        </div>
    </div>
);

export default SkeletonRow;
