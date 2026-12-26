import React from 'react';

// =============================================================================
// The query restated: "WHAT THIS IS ASKING", then the sentence. Drawn only while the query holds a token; a query of plain
// words says what it says.
// =============================================================================

export default function QueryRestated({ sentence }: { sentence: string | null }) {
    if (!sentence) return null;
    return (
        <div className="flex flex-col gap-[6px] border-l-2 border-accent bg-accent-soft px-[14px] py-3" data-testid="search-restated">
            <span className="font-mono text-[8.5px] font-medium uppercase leading-none tracking-[0.14em] text-accent">What this is asking</span>
            <p className="text-[12px] leading-[1.55] text-ink">{sentence}</p>
        </div>
    );
}
