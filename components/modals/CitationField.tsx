import React from 'react';
import { Field, TextArea } from '../shared/ui';
import { CITATION_HELP, CITATION_TOO_LONG, COMMENDATION_CITATION_MAX, citationLength } from '../../lib/commendations';

interface CitationFieldProps {
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
    placeholder?: string;
    /** The help line, when the caller's own says more than the default. */
    hint?: string;
}

/**
 * The award forms' citation: the words the member reads on their record, signed with the awarder's
 * name. Required, counted in characters the way the server counts them, against the server's cap
 * (lib/commendations.ts). Over the cap is said and never cut: the form keeps every character typed
 * and its Save waits (the caller asks citationProblem).
 */
export default function CitationField({ value, onChange, disabled = false, placeholder, hint = CITATION_HELP }: CitationFieldProps) {
    const count = citationLength(value);
    const over = count > COMMENDATION_CITATION_MAX;
    return (
        <div>
            <Field label="Citation" required hint={hint} error={over ? CITATION_TOO_LONG : undefined}>
                <TextArea value={value} onChange={(e) => onChange(e.target.value)} rows={3} disabled={disabled} placeholder={placeholder} />
            </Field>
            <p className={`mt-1 text-right font-mono text-[11px] ${over ? 'text-risk' : 'text-dim'}`} data-testid="citation-count">
                {count} / {COMMENDATION_CITATION_MAX}
            </p>
        </div>
    );
}
