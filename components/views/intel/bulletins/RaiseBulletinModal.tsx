import React, { useEffect, useId, useMemo, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import apiService from '../../../../services/apiService';
import { moduleOn } from '../../../../lib/modules';
import { landAlliancePartners, partnersTakingBulletin, type AlliancePartner } from '../../../../lib/alliancePartners';
import type { IntelSubjectRef } from '../../../../lib/intelReads';
import { INTEL_BULLETIN_BODY_MAX, INTEL_BULLETIN_TITLE_MAX } from '../../../../lib/intelVocab';
import { ActionButton, Field, Modal, Select, Switch, TextArea, TextInput } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import ChoiceCard, { CheckCards } from '../../../shared/ui/surface/ChoiceCard';
import WindowRail from '../../../shared/ui/surface/WindowRail';
import { railWhen } from '../../../shared/ui/surface/intelMeasure';
import { BULLETIN_SEVERITIES, BULLETIN_WINDOWS, allyLine, clampLevel, classificationOf, levelChoices, markerChoices, windowLabel } from '../flowsModel';
import { intelAct, useIntelReader, wordsOf } from '../intelClient';
import { raiseOwnBulletin } from '../../../../lib/intelRealtime';
import SubjectPicker from '../file/SubjectPicker';
import { NO_SUBJECT, pickOfSubject, subjectPayload, type SubjectPick } from '../file/subjectPick';

/** The classification a raise opens at (an acceptance's level and caveats). */
export interface RaisedAt { level: number; markerIds: readonly number[] }

interface Props {
    open: boolean;
    onClose: () => void;
    /** Raised from an acceptance ("Accept and raise a bulletin"): the subject is filled in. */
    subject?: IntelSubjectRef | null;
    /** ... and the classification the record was accepted at, so the bulletin opens no lower. */
    at?: RaisedAt;
    onRaised?: () => void;
}

const DEFAULT_WINDOW = 720;

/** `keyCeiling`: the level partners with a plain feed key read up to, null when there is no such key. */
type PartnersRead = { status: 'loading' } | { status: 'ready'; partners: AlliancePartner[]; keyCeiling: number | null } | { status: 'error' };

const UNCHECKED_LINE = "Couldn't load allies. Shared with the org only.";

/**
 * Who has a bulletin of ours, read while the form is open: the partners it goes to (`alliance_partners?for=bulletins`: an
 * agreement from us, live, sending bulletins, each with the level it takes; with Alliances on), and whether a partner reads by
 * a plain feed key (`intel_bulletin_key`; no alliance is needed). Either read failing is `error`, never "no allies".
 */
function useBulletinPartners(open: boolean, alliancesOn: boolean): PartnersRead {
    const [read, setRead] = useState<PartnersRead>({ status: 'loading' });
    useEffect(() => {
        if (!open) return undefined;
        let live = true;
        Promise.all([
            alliancesOn ? apiService.getStateSubset('alliance_partners&for=bulletins') : null,
            apiService.getStateSubset('intel_bulletin_key'),
        ])
            .then(([partnersRaw, keyRaw]: [unknown, unknown]) => {
                const partners = alliancesOn ? landAlliancePartners(partnersRaw, 'bulletins')?.partners : [];
                const keyCeiling = landBulletinKey(keyRaw);
                if (live) setRead(partners && keyCeiling !== undefined ? { status: 'ready', partners, keyCeiling } : { status: 'error' });
            })
            .catch(() => { if (live) setRead({ status: 'error' }); });
        return () => { live = false; };
    }, [open, alliancesOn]);
    return read;
}

/** `intel_bulletin_key` as it lands; undefined when the answer is not that read. */
function landBulletinKey(raw: unknown): number | null | undefined {
    const ceiling = (raw as { intelBulletinKey?: { ceiling?: unknown } | null } | null)?.intelBulletinKey?.ceiling;
    return ceiling === null || (typeof ceiling === 'number' && Number.isSafeInteger(ceiling) && ceiling >= 0) ? ceiling : undefined;
}

/**
 * Raise a bulletin (Intelligence 1h): what is happening, a window it is true for, its severity on the threat scale's top
 * three, who may read it (a level at most the raiser's, the caveats they hold), an optional subject (when it has one, it
 * files on that subject's file when it ends), and the ally line, said BEFORE it is raised: a caveated bulletin is never
 * shared, and the count is the partners whose agreement takes a bulletin at the level chosen, a partner with a plain feed
 * key said beside them.
 */
export default function RaiseBulletinModal({ open, onClose, subject = null, at, onRaised }: Props) {
    const { addToast } = useNotification();
    const { orgMeta } = useData();
    const { reader, ladder, markers, can } = useIntelReader();
    const baseId = useId();
    const levels = useMemo(() => levelChoices(ladder, reader), [ladder, reader]);
    const held = useMemo(() => markerChoices(markers, reader), [markers, reader]);
    const partnersRead = useBulletinPartners(open, moduleOn(orgMeta?.features, 'alliances'));

    const discardQuestion = useDiscardQuestion();
    const [title, setTitle] = useState('');
    const [body, setBody] = useState('');
    const [location, setLocation] = useState('');
    const [minutes, setMinutes] = useState<number>(DEFAULT_WINDOW);
    const [severity, setSeverity] = useState<'hostile' | 'caution' | 'watch'>('hostile');
    const [level, setLevel] = useState(at?.level ?? 0);
    const [caveats, setCaveats] = useState<number[]>(() => [...(at?.markerIds ?? [])]);
    const [openedAbout] = useState<SubjectPick>(() => (subject ? pickOfSubject(subject) : NO_SUBJECT));
    const [about, setAbout] = useState<SubjectPick>(openedAbout);
    const [share, setShare] = useState(false);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const [now] = useState(() => Date.now());
    const dirty = title !== '' || body !== '' || location !== '' || minutes !== DEFAULT_WINDOW || severity !== 'hostile' || level !== (at?.level ?? 0)
        || caveats.join() !== (at?.markerIds ?? []).join() || about !== openedAbout || share;

    const caveated = caveats.length > 0;
    const goesDark = now + minutes * 60_000;
    const ready = title.trim() !== '' && body.trim() !== '';
    // Who takes a copy at this level (the caveat line is allyLine's own, so the count leaves caveats out).
    const allies = partnersRead.status === 'ready' ? partnersTakingBulletin(partnersRead.partners, clampLevel(level, levels), false) : 0;
    const byKey = partnersRead.status === 'ready' && partnersRead.keyCeiling !== null && clampLevel(level, levels) <= partnersRead.keyCeiling;
    const offered = !caveated && (allies > 0 || byKey);
    const line = partnersRead.status === 'error' ? UNCHECKED_LINE : allyLine(allies, caveated, share && !caveated, byKey);

    const submit = async () => {
        if (!ready || busy) return;
        setBusy(true);
        setProblem(null);
        try {
            // The author's own bulletin: the new-bulletin toast skips the tab that raised it (lib/intelRealtime).
            await raiseOwnBulletin(() => intelAct('intel:create_bulletin', {
                title: title.trim(), body: body.trim(), severity, durationMinutes: minutes,
                ...(location.trim() ? { location: location.trim() } : {}),
                classificationLevel: clampLevel(level, levels), markerIds: caveats,
                sharedWithAllies: share && offered,
                ...subjectPayload(about),
            }));
            addToast('Bulletin posted', <i className="fa-solid fa-tower-broadcast" />, '', { variant: 'success', description: `Live for ${windowLabel(minutes)}.` });
            onRaised?.();
            onClose();
        } catch (err) {
            setProblem(wordsOf(err, 'Bulletin not posted. Try again.'));
            setBusy(false);
        }
    };

    return (
        <Modal
            open={open}
            onClose={onClose}
            title="New bulletin"
            dirty={dirty}
            confirmDiscard={discardQuestion}
            consequence="Shown to the org until it ends."
            size="standard"
            onSubmit={() => { void submit(); }}
            data-testid="intel-raise-modal"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy} disabled={!ready} icon={<i className="fa-solid fa-tower-broadcast text-[11px]" aria-hidden="true" />} data-testid="intel-raise-submit">
                        {`Broadcast for ${windowLabel(minutes)}`}
                    </ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-5">
                <Field label="Headline">
                    <TextInput value={title} onChange={(e) => setTitle(e.target.value)} maxLength={INTEL_BULLETIN_TITLE_MAX} data-testid="intel-raise-title" />
                </Field>
                <Field label="Details">
                    <TextArea value={body} onChange={(e) => setBody(e.target.value)} rows={2} maxLength={INTEL_BULLETIN_BODY_MAX} data-testid="intel-raise-body" />
                </Field>
                <Field label="Location (optional)">
                    <TextInput value={location} onChange={(e) => setLocation(e.target.value)} maxLength={200} data-testid="intel-raise-location" />
                </Field>
                <ChoiceCard
                    name={`${baseId}-window`}
                    legend="Duration"
                    legendStyle="label"
                    variant="chip"
                    required
                    options={BULLETIN_WINDOWS.map((w) => ({ value: String(w.minutes), title: w.label }))}
                    value={String(minutes)}
                    onChange={(v) => setMinutes(Number(v))}
                />
                <p className="-mt-3 text-[12px] text-mute">Up to 7 days. For longer, issue an advisory.</p>
                <ChoiceCard
                    name={`${baseId}-severity`}
                    legend="Severity"
                    legendStyle="label"
                    variant="chip"
                    options={BULLETIN_SEVERITIES.map((s) => ({ value: s.value, title: s.label }))}
                    value={severity}
                    onChange={(v) => setSeverity(v as typeof severity)}
                />
                <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Visibility">
                        <Select value={String(clampLevel(level, levels))} onChange={(e) => setLevel(Number(e.target.value))} data-testid="intel-raise-level">
                            {levels.map((l) => <option key={l.level} value={l.level}>{l.name}</option>)}
                        </Select>
                    </Field>
                    <div className="flex flex-col justify-end">
                        <p className="font-mono text-[12px] font-bold text-ink" data-testid="intel-raise-reads-as">{classificationOf(clampLevel(level, levels), caveats, ladder, markers)}</p>
                    </div>
                </div>
                {held.length > 0 && (
                    <CheckCards
                        name={`${baseId}-caveats`}
                        legend="Caveats"
                        legendStyle="label"
                        columns={2}
                        options={held.map((m) => ({ value: String(m.id), title: m.code || m.name, sentence: m.code ? m.name : undefined }))}
                        value={caveats.map(String)}
                        onToggle={(v) => setCaveats((c) => (c.includes(Number(v)) ? c.filter((x) => x !== Number(v)) : [...c, Number(v)]))}
                    />
                )}
                <div className="flex flex-col gap-1.5">
                    <SubjectPicker value={about} onChange={setAbout} readsIndex={can('intel:view')} label="Subject (optional)" showFileLine={false} testId="intel-raise-subject" />
                    <p className="text-[12px] text-mute">Filed on the subject when it ends.</p>
                </div>
                {offered && (
                    <Switch checked={share} onChange={setShare} label="Share with allies" />
                )}
                {line && <p className="text-[12.5px] text-mute" data-testid="intel-raise-ally">{line}</p>}
                <div className="rounded-xl border border-warn/40 bg-warn/5 p-3.5">
                    <WindowRail
                        startsAt={new Date(now).toISOString()}
                        segments={[{ key: 'window', label: 'Live', endsAt: new Date(goesDark).toISOString(), tone: severity === 'hostile' ? 'risk' : severity === 'caution' ? 'caution' : 'warn' }]}
                        now={now}
                        caption={`Ends at ${railWhen(goesDark, now)}`}
                        label={`Ends in ${windowLabel(minutes)}, at ${railWhen(goesDark, now)}`}
                    />
                    <p className="mt-2 text-[12px] leading-[1.5] text-mute">The author or an officer can renew it. After two renewals without a new sighting, only an officer can.</p>
                </div>
                {problem && <p role="alert" className="text-[12.5px] text-risk" data-testid="intel-raise-problem">{problem}</p>}
            </div>
        </Modal>
    );
}
