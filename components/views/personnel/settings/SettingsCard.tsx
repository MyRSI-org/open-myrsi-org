import React, { ReactNode, useId } from 'react';
import { MonoLabel, Panel } from '../../../shared/ui';

export interface SettingsCardProps {
    /** The card's one concern, as a noun: "Your details". Names the region. */
    title: string;
    children: ReactNode;
    /** The card's own actions (its Save). A multi-field card saves per card, never page-wide. */
    footer?: ReactNode;
    tone?: 'default' | 'danger';
    className?: string;
    'data-testid'?: string;
}

/** One Settings card (UI Baseline E "one card = one concern"): a named region, a mono title, its body, its footer. */
export default function SettingsCard({ title, children, footer, tone = 'default', className, 'data-testid': testId }: SettingsCardProps) {
    const headingId = useId();
    return (
        <Panel
            as="section"
            padding="sm"
            tone={tone}
            footer={footer}
            aria-labelledby={headingId}
            className={className}
            data-testid={testId}
        >
            <MonoLabel as="h2" id={headingId} size="md" tone={tone === 'danger' ? 'risk' : 'accent'} weight="semibold" className="mb-4">
                {title}
            </MonoLabel>
            {children}
        </Panel>
    );
}
