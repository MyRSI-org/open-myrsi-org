import React, { useState } from 'react';

/**
 * A web address for an image, a YouTube video or an embed, asked in place (the old toolbar's browser prompt). The
 * host's own check answers in words, and the field stays open until the address is one it takes.
 */
interface Props {
    label: string;
    /** Insert it: an error's words when the editor would not take it, else null. */
    onSubmit: (address: string) => string | null;
    onCancel: () => void;
    /** The address it opens with (a link's own). */
    initial?: string;
    /** The submit's word. */
    action?: string;
    /** Take the address away (a link's own). */
    onRemove?: () => void;
}

const AddressPrompt: React.FC<Props> = ({ label, onSubmit, onCancel, initial = '', action = 'Insert', onRemove }) => {
    const [value, setValue] = useState(initial);
    const [error, setError] = useState<string | null>(null);
    return (
        <form
            className="flex flex-col gap-2 p-3"
            onSubmit={(e) => {
                e.preventDefault();
                const v = value.trim();
                if (!v) return;
                setError(onSubmit(v));
            }}
        >
            <label className="font-mono text-[10px] tracking-[0.12em] text-mute" htmlFor="wk-address">{label.toUpperCase()}</label>
            <input
                id="wk-address"
                autoFocus
                value={value}
                onChange={(e) => { setValue(e.target.value); setError(null); }}
                onKeyDown={(e) => {
                    if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
                    // The Enter that opened it, still held, does not send a link's own address back.
                    if (e.key === 'Enter' && e.repeat) e.preventDefault();
                }}
                placeholder="https://"
                aria-invalid={!!error}
                aria-describedby={error ? 'wk-address-error' : undefined}
                className={`w-full rounded-md border bg-well px-2.5 py-2 text-[13px] text-ink outline-hidden ${error ? 'border-risk' : 'border-line focus:border-accent-line'}`}
            />
            {error && <p id="wk-address-error" role="alert" className="text-[12px] text-risk">{error}</p>}
            <div className="flex justify-end gap-2">
                {onRemove && <button type="button" onClick={onRemove} className="mr-auto rounded-md px-3 py-1.5 text-[12px] text-risk hover:bg-risk/10">Remove link</button>}
                <button type="button" onClick={onCancel} className="rounded-md px-3 py-1.5 text-[12px] text-mute hover:text-ink">Cancel</button>
                <button type="submit" className="rounded-md bg-accent/15 px-3 py-1.5 text-[12px] font-semibold text-accent hover:bg-accent/[calc(15%+10%*var(--sf-wash-scale))]">{action}</button>
            </div>
        </form>
    );
};

export default AddressPrompt;
