import React from 'react';

/** A section of a member's own People Ops tab, its heading in the accent over the kit table. */
export default function HrSection({ id, icon, title, children }: { id: string; icon: string; title: string; children: React.ReactNode }) {
    return (
        <section aria-labelledby={id} className="flex flex-col gap-2.5">
            <h3 id={id} className="m-0 flex items-center gap-2.5 text-[13.5px] font-semibold text-accent">
                <i className={`fa-solid ${icon} text-[12px]`} aria-hidden="true" />
                {title}
            </h3>
            {children}
        </section>
    );
}
