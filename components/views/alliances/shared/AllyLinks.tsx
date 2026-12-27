import React from 'react';
import type { AllyLinks as Links } from '../../../../lib/myrsiAlly/types';
import { linkList } from './allyWords';

export default function AllyLinks({ links, className }: { links: Links; className?: string }) {
    const list = linkList(links);
    if (list.length === 0) return null;
    return (
        <span className={className ?? 'mt-2 flex flex-wrap gap-x-4 gap-y-1'}>
            {list.map((l) => <a key={l.label} href={l.href} target="_blank" rel="noopener noreferrer nofollow" className="text-[12.5px] text-accent underline-offset-2 hover:underline max-md:py-2.5">{l.label}</a>)}
        </span>
    );
}
