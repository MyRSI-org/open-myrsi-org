import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';
import { useData } from '../../contexts/DataContext';
import { useMembers } from '../../contexts/MembersContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useAuth } from '../../contexts/AuthContext';
import { useNotification } from '../../contexts/NotificationContext';
import { ActionButton, Modal, SkeletonRows, TabStrip, refusalWords } from '../shared/ui';
import { SKELETON_DELAY_MS } from '../shared/ui/surface/useShownAfter';

export type AchievementKind = 'specializations' | 'certifications' | 'commendations';

interface AchievementImportExportModalProps {
    isOpen: boolean;
    onClose: () => void;
    kind: AchievementKind;
}

interface PreviewResult {
    newCount: number;
    updateCount: number;
    skipCount: number;
    conflicts: Array<{ name: string; changes: Record<string, { from: any; to: any }> }>;
    invalid: Array<{ index: number; name?: string; reason: string }>;
    total: number;
}

interface ImportProgress {
    processed: number;
    total: number;
    inserted: number;
    updated: number;
    errors: Array<{ index: number; name?: string; reason: string }>;
}

const KIND_META: Record<AchievementKind, { title: string; icon: string; previewAction: string; importAction: string; pluralLabel: string }> = {
    specializations: {
        title: 'Specialisations',
        icon: 'fa-solid fa-tags',
        previewAction: 'admin:preview_specializations_import',
        importAction: 'admin:bulk_import_specializations',
        pluralLabel: 'specializations',
    },
    certifications: {
        title: 'Certifications',
        icon: 'fa-solid fa-certificate',
        previewAction: 'admin:preview_certifications_import',
        importAction: 'admin:bulk_import_certifications',
        pluralLabel: 'certifications',
    },
    commendations: {
        title: 'Commendations',
        icon: 'fa-solid fa-medal',
        previewAction: 'admin:preview_commendations_import',
        importAction: 'admin:bulk_import_commendations',
        pluralLabel: 'commendations',
    },
};

// Client-side batch size. Server clamps to 100 regardless. 50 keeps progress
// updates frequent without flooding the RPC dispatcher.
const CLIENT_BATCH_SIZE = 50;

const AchievementImportExportModal: React.FC<AchievementImportExportModalProps> = ({ isOpen, onClose, kind }) => {
    const meta = KIND_META[kind];
    const { rpcAction, refreshMainState } = useData();
    const { specializationTags, certifications, commendations } = useMembers();
    const { brandingConfig } = useConfig();
    const { currentUser } = useAuth();
    const { addToast } = useNotification();

    const [tab, setTab] = useState<'export' | 'import'>('export');
    const fileInputRef = useRef<HTMLInputElement>(null);

    // ---- Export ---------------------------------------------------------------
    // Serializes items already in client state — no RPC required. The export
    // shape strips server-managed fields so the file is portable across orgs.
    const exportableItems = useMemo(() => {
        const source = kind === 'specializations' ? specializationTags
            : kind === 'certifications' ? certifications
            : (commendations || []).filter((c) => c.catalogued !== false);
        return (source || []).map(it => ({
            name: it.name,
            description: it.description || null,
            icon: (it as any).icon || null,
            imageUrl: (it as any).imageUrl || null,
        }));
    }, [kind, specializationTags, certifications, commendations]);

    const handleExport = () => {
        const envelope = {
            schemaVersion: 1,
            exportedAt: new Date().toISOString(),
            exportedFromOrg: brandingConfig?.name || 'Organisation',
            type: kind,
            items: exportableItems,
        };
        const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const safeOrg = (brandingConfig?.name || 'org').replace(/[^a-z0-9_-]+/gi, '-').toLowerCase();
        a.download = `${safeOrg}-${kind}-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    };

    // ---- Import ---------------------------------------------------------------
    const [items, setItems] = useState<any[] | null>(null);
    const [fileName, setFileName] = useState<string | null>(null);
    const [preview, setPreview] = useState<PreviewResult | null>(null);
    const [loadingPreview, setLoadingPreview] = useState(false);
    const [progress, setProgress] = useState<ImportProgress | null>(null);
    const [importing, setImporting] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const discardQuestion = useDiscardQuestion();
    const cancelRef = useRef(false);

    // Reset transient state every time the modal opens/closes or kind changes.
    // Done as a during-render previous-value sync (behaviour-equivalent to the
    // prior reset effect) so it doesn't fire react-hooks/set-state-in-effect.
    const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
    const [prevKind, setPrevKind] = useState(kind);
    if (isOpen && (isOpen !== prevIsOpen || kind !== prevKind)) {
        setPrevIsOpen(isOpen);
        setPrevKind(kind);
        setTab('export');
        setItems(null);
        setPreview(null);
        setProgress(null);
        setImporting(false);
        setLoadingPreview(false);
        setFileName(null);
        setRefusal(null);
    } else if (isOpen !== prevIsOpen || kind !== prevKind) {
        // Keep the trackers current even when closed so a later open is detected.
        setPrevIsOpen(isOpen);
        setPrevKind(kind);
    }

    const orgId = currentUser?.organizationId;
    const loadPreview = useCallback(async (parsedItems: any[]) => {
        setLoadingPreview(true);
        try {
            const result = await rpcAction(meta.previewAction, { items: parsedItems, organizationId: orgId });
            setPreview(result as PreviewResult);
        } catch (err: any) {
            setRefusal(refusalWords(err, 'Could not preview the import.'));
            setPreview(null);
        } finally {
            setLoadingPreview(false);
        }
    }, [rpcAction, meta.previewAction, orgId]);

    const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setFileName(file.name);
        setRefusal(null);
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const text = String(reader.result || '');
                const parsed = JSON.parse(text);
                if (!parsed || typeof parsed !== 'object') throw new Error('File is not a JSON object.');
                if (parsed.schemaVersion !== 1) throw new Error(`Unsupported schemaVersion: ${parsed.schemaVersion}. Expected 1.`);
                if (parsed.type && parsed.type !== kind) throw new Error(`File is for "${parsed.type}", but this dialog is importing "${kind}".`);
                if (!Array.isArray(parsed.items)) throw new Error('File is missing an "items" array.');
                setItems(parsed.items);
                setProgress(null);
                loadPreview(parsed.items);
            } catch (err: any) {
                // A parse failure is said in our words, never the engine's ("Unexpected token ... is not valid JSON").
                setRefusal(err instanceof SyntaxError ? 'Could not read the file as JSON.' : refusalWords(err, 'Could not read the file as JSON.'));
                setItems(null);
                setPreview(null);
            }
        };
        reader.readAsText(file);
        e.target.value = '';
    };

    const handleStartImport = async () => {
        if (!items || items.length === 0 || !currentUser?.organizationId) return;
        setImporting(true);
        setRefusal(null);
        cancelRef.current = false;
        let offset = 0;
        let totalInserted = 0;
        let totalUpdated = 0;
        const totalErrors: ImportProgress['errors'] = [];
        try {
            // Loop until the server reports no nextOffset or the user cancels.
            while (true) {
                if (cancelRef.current) break;
                const r: any = await rpcAction(meta.importAction, {
                    items,
                    organizationId: currentUser.organizationId,
                    offset,
                    limit: CLIENT_BATCH_SIZE,
                });
                totalInserted += r?.inserted || 0;
                totalUpdated += r?.updated || 0;
                if (Array.isArray(r?.errors)) totalErrors.push(...r.errors);
                const next = r?.nextOffset;
                const processedSoFar = next ?? items.length;
                setProgress({
                    processed: processedSoFar,
                    total: items.length,
                    inserted: totalInserted,
                    updated: totalUpdated,
                    errors: totalErrors,
                });
                if (next == null) break;
                offset = next;
            }
            await refreshMainState();
            addToast(
                cancelRef.current ? 'Import Cancelled' : 'Import Complete',
                <i className={`fa-solid ${cancelRef.current ? 'fa-ban' : 'fa-check'}`}></i>,
                cancelRef.current
                    ? 'bg-warn/10 text-warn border-warn/50'
                    : 'bg-ok/10 text-ok border-ok/30',
                { description: `${totalInserted} added, ${totalUpdated} updated${totalErrors.length ? `, ${totalErrors.length} errors` : ''}.` },
            );
        } catch (err: any) {
            setRefusal(refusalWords(err, 'The import stopped. Try again.'));
        } finally {
            setImporting(false);
        }
    };

    const handleCancelImport = () => { cancelRef.current = true; };

    const canStartImport = !!items && !!preview && !importing && (preview.newCount + preview.updateCount > 0);

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            busy={loadingPreview || importing}
            dirty={items !== null && progress === null}
            confirmDiscard={discardQuestion}
            refusal={refusal}
            size="wide"
            eyebrow={meta.title}
            title="Import and export"
            consequence="The catalogue only. Awards held by members are not included."
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Close</ActionButton>
                    {tab === 'export' ? (
                        <ActionButton
                            onClick={handleExport}
                            data-testid="achievement-export"
                            disabled={exportableItems.length === 0}
                            icon={<i className="fa-solid fa-download" aria-hidden="true" />}
                        >
                            Download JSON
                        </ActionButton>
                    ) : importing ? (
                        <ActionButton variant="danger" onClick={handleCancelImport} icon={<i className="fa-solid fa-ban" aria-hidden="true" />}>
                            Stop import
                        </ActionButton>
                    ) : (
                        <ActionButton onClick={() => { void handleStartImport(); }} disabled={!canStartImport} icon={<i className="fa-solid fa-play" aria-hidden="true" />}>
                            Start import
                        </ActionButton>
                    )}
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <TabStrip
                    items={[{ key: 'export', label: 'Export' }, { key: 'import', label: 'Import' }]}
                    value={tab}
                    onChange={(k) => setTab(k as 'export' | 'import')}
                    idPrefix="achievement-io"
                />

                {/* Export tab */}
                {tab === 'export' && (
                    <div className="flex flex-col gap-4">
                        <p className="text-[13px] leading-[1.55] text-ink-2">
                            Downloads a JSON file containing every {meta.pluralLabel.slice(0, -1)} definition in this organisation
                            ({exportableItems.length} item{exportableItems.length === 1 ? '' : 's'}).
                            Server-managed fields like IDs and timestamps are stripped so the file imports cleanly into another org.
                        </p>
                        <div className="rounded-lg border border-line bg-well/40 p-4">
                            <p className={HEAD}>File contents</p>
                            <ul className="list-inside list-disc space-y-1 font-mono text-[12px] text-ink-2">
                                <li>name, description, icon, imageUrl</li>
                                <li>schemaVersion, exportedAt, exportedFromOrg</li>
                            </ul>
                        </div>
                    </div>
                )}

                {/* Import tab */}
                {tab === 'import' && (
                    <div className="flex flex-col gap-4">
                        <p className="text-[13px] leading-[1.55] text-ink-2">
                            Upload a {meta.pluralLabel} JSON file (exported from this or another myRSI org). Existing entries are matched by <strong className="text-ink">name</strong>: descriptions, icons, and images update; missing names are added. Nothing is deleted.
                        </p>

                        <div className="flex items-center gap-3">
                            <input ref={fileInputRef} type="file" accept=".json,application/json" onChange={handleFilePick} className="hidden" aria-hidden="true" tabIndex={-1} />
                            <ActionButton
                                variant="ghost"
                                size="sm"
                                onClick={() => fileInputRef.current?.click()}
                                disabled={importing}
                                icon={<i className="fa-solid fa-folder-open" aria-hidden="true" />}
                            >
                                Pick JSON file
                            </ActionButton>
                            {fileName && <span className="truncate text-[12px] text-mute">{fileName}</span>}
                        </div>

                        {loadingPreview && (
                            <SkeletonRows rows={2} bar="h-12" label="Working out the changes" delay={SKELETON_DELAY_MS} className="rounded-lg border border-line bg-well/40 p-4" />
                        )}

                        {preview && !loadingPreview && (
                            <div className="flex flex-col gap-3 rounded-lg border border-line bg-well/40 p-4">
                                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                                    <Stat label="Total" value={preview.total} color="text-ink" />
                                    <Stat label="New" value={preview.newCount} color="text-ok" />
                                    <Stat label="Update" value={preview.updateCount} color="text-warn" />
                                    <Stat label="Skip" value={preview.skipCount} color="text-mute" />
                                </div>
                                {preview.invalid.length > 0 && (
                                    <details className="text-[12px]">
                                        <summary className="cursor-pointer text-warn">{preview.invalid.length} invalid row{preview.invalid.length === 1 ? '' : 's'} (will be skipped)</summary>
                                        <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto text-ink-2">
                                            {preview.invalid.map((bad) => (
                                                <li key={bad.index}>Row {bad.index + 1}{bad.name ? ` · ${bad.name}` : ''}: {bad.reason}</li>
                                            ))}
                                        </ul>
                                    </details>
                                )}
                                {preview.conflicts.length > 0 && (
                                    <details className="text-[12px]">
                                        <summary className="cursor-pointer text-warn">{preview.conflicts.length} change{preview.conflicts.length === 1 ? '' : 's'} to existing entries</summary>
                                        <ul className="mt-2 max-h-60 space-y-2 overflow-y-auto">
                                            {preview.conflicts.map((c) => (
                                                <li key={c.name} className="rounded-md border border-line bg-well p-2">
                                                    <p className="mb-1 font-semibold text-ink">{c.name}</p>
                                                    {Object.entries(c.changes).map(([field, change]) => (
                                                        <div key={field} className="text-[11.5px] text-ink-2">
                                                            <span className="font-mono text-mute">{field}:</span>{' '}
                                                            <span className="text-risk line-through">{String(change.from ?? '∅').slice(0, 80)}</span>{' '}
                                                            → <span className="text-ok">{String(change.to ?? '∅').slice(0, 80)}</span>
                                                        </div>
                                                    ))}
                                                </li>
                                            ))}
                                        </ul>
                                    </details>
                                )}
                            </div>
                        )}

                        {progress && (
                            <div className="flex flex-col gap-2 rounded-lg border border-line bg-well/40 p-4">
                                <div className="flex justify-between font-mono text-[10.5px] font-medium uppercase tracking-[0.14em]">
                                    <span className="text-accent">Progress</span>
                                    <span className="tabular-nums text-mute">{progress.processed} / {progress.total}</span>
                                </div>
                                <div
                                    className="h-2 overflow-hidden rounded-full bg-well"
                                    role="progressbar"
                                    aria-label="Import progress"
                                    aria-valuemin={0}
                                    aria-valuemax={progress.total}
                                    aria-valuenow={progress.processed}
                                >
                                    <div
                                        className="h-full bg-accent transition-[width] duration-300"
                                        style={{ width: `${Math.min(100, Math.round((progress.processed / Math.max(1, progress.total)) * 100))}%` }}
                                    />
                                </div>
                                <p className="text-[12px] text-ink-2">
                                    {progress.inserted} added, {progress.updated} updated{progress.errors.length ? `, ${progress.errors.length} error${progress.errors.length === 1 ? '' : 's'}` : ''}.
                                </p>
                                {progress.errors.length > 0 && (
                                    <details className="text-[12px]">
                                        <summary className="cursor-pointer text-warn">View errors</summary>
                                        <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto text-ink-2">
                                            {progress.errors.map((bad) => (
                                                <li key={bad.index}>Row {bad.index + 1}{bad.name ? ` · ${bad.name}` : ''}: {bad.reason}</li>
                                            ))}
                                        </ul>
                                    </details>
                                )}
                            </div>
                        )}
                    </div>
                )}
            </div>
        </Modal>
    );
};

const HEAD = 'mb-2 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-accent';

const Stat: React.FC<{ label: string; value: number; color: string }> = ({ label, value, color }) => (
    <div className="rounded-md border border-line bg-well p-2">
        <p className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-mute">{label}</p>
        <p className={`font-mono text-[17px] font-semibold tabular-nums ${color}`}>{value}</p>
    </div>
);

export default AchievementImportExportModal;
