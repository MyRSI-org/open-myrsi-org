import { useEffect, useId, useMemo, useState } from 'react';
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import { WikiLinkChip } from './WikiLinkChip';
import { hiddenTableRows, tableText } from './wikiReaderModel';

/**
 * The reader's two node views (the link drawn as its chip, a reference table with its filter and Copy), mounted by
 * wikiReaderNodes.ts and by nothing else: they carry the editor's code, which the plain chip never needs.
 */

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

export function WikiLinkNodeView({ node }: NodeViewProps) {
    return (
        <NodeViewWrapper as="span" className="wk-link">
            <WikiLinkChip attrs={node.attrs as Record<string, unknown>} />
        </NodeViewWrapper>
    );
}

interface TableRowText { cells: string[]; header: boolean; text: string }

/**
 * A reference page's table: ProseMirror keeps drawing the rows as the body holds them; the filter hides the rows
 * that do not match by their place (a style the view owns, outside the document's DOM), and Copy writes the table as
 * tab-separated text. Read from the node, never from the screen.
 */
export function ReaderTableView({ node }: NodeViewProps) {
    const tableId = useId().replace(/[^A-Za-z0-9_-]/g, '');
    const [query, setQuery] = useState('');
    const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
    const rows = useMemo<TableRowText[]>(() => {
        const out: TableRowText[] = [];
        node.forEach((row) => {
            const cells: string[] = [];
            let header = row.childCount > 0;
            row.forEach((cell) => { cells.push(cell.textContent); if (cell.type.name !== 'tableHeader') header = false; });
            out.push({ cells, header, text: cells.join(' ') });
        });
        return out;
    }, [node]);
    const hidden = hiddenTableRows(rows, query);
    const bodyRows = rows.filter((r) => !r.header).length;
    const css = hidden.length > 0 ? `${hidden.map((n) => `[data-wk-table="${tableId}"] > tbody > tr:nth-child(${n})`).join(',')}{display:none}` : '';
    useEffect(() => {
        if (copied === null) return undefined;
        const t = window.setTimeout(() => setCopied(null), 2000);
        return () => window.clearTimeout(t);
    }, [copied]);
    const copy = () => {
        const text = tableText(rows.map((r) => r.cells));
        const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
        if (!clip) { setCopied('no'); return; }
        clip.writeText(text).then(() => setCopied('yes'), () => setCopied('no'));
    };
    return (
        <NodeViewWrapper className="wk-table">
            <div contentEditable={false} className="not-prose mb-2 flex flex-wrap items-center gap-2" data-wk-table-tools="">
                <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter rows"
                    aria-label="Filter this table"
                    className={`min-h-9 max-md:min-h-11 w-48 rounded-md border border-line bg-well px-2.5 text-[12.5px] text-ink placeholder:text-mute ${FOCUS}`}
                />
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-copy" aria-hidden="true" />} onClick={copy}>Copy</ActionButton>
                {hidden.length > 0 && <span className="text-[11.5px] text-mute">{bodyRows - hidden.length} of {bodyRows} rows</span>}
                {copied && <span role="status" className="text-[11.5px] text-mute">{copied === 'yes' ? 'Copied' : "Couldn't copy"}</span>}
            </div>
            {css && <style>{css}</style>}
            <NodeViewContent<'table'> as="table" data-wk-table={tableId} />
        </NodeViewWrapper>
    );
}
