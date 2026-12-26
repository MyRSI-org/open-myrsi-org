import React from 'react';

/** What the Manage tab draws while its tools' code or the record is on its way (the panel's own loading shape). */
export default function ManageLoading() {
    return (
        <div className="grid grid-cols-1 @2xl/record:grid-cols-2 @5xl/record:grid-cols-3 gap-[14px] items-start" aria-busy="true" aria-label="Loading" data-manage="">
            <div className="h-56 rounded-[13px] border border-line bg-well animate-pulse" />
            <div className="h-32 rounded-[13px] border border-line bg-well animate-pulse" />
            <div className="h-40 rounded-[13px] border border-line bg-well animate-pulse" />
        </div>
    );
}
