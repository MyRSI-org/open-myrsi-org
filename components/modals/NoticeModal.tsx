import React, { useMemo, useState } from 'react';
import { Announcement, AnnouncementType } from '../../types';
import { useAnnouncements } from '../../contexts/AnnouncementsContext';
import { useAuth, useFormatDate } from '../../contexts/AuthContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useMembers } from '../../contexts/MembersContext';
import { useNow } from '../../hooks/useNow';
import { refusalText } from '../../lib/voiceDock';
import { fromZonedDatetimeValue, getUserTimezoneLabel, toZonedDatetimeValue } from '../../lib/time';
import { roleGrantsOf } from '../../lib/officeGrants';
import {
    comesDownOf, expiryFor, noticeReachesReader, noticeReachesTier, peopleWords, reachSentence, untilWords,
    DAY_MS, NOTICE_AUDIENCES, NOTICE_BODY_MAX, NOTICE_BODY_SOFT, NOTICE_TITLE_MAX,
    type ComesDown, type NoticeAudience, type NoticeReach,
} from '../../lib/orgNotices';
import {
    ActionButton, CheckCards, Field, Modal, MonoLabel, OrgNotice, OrgPlate, Panel, Segmented, TextArea, TextInput,
    type ChoiceOption,
} from '../shared/ui';
import { cx } from '../shared/ui/surface/cx';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';

/**
 * The notice composer (Broadcasts, the org's quiet voice), on the kit Modal: Headline, Message, How it reads, Who sees
 * it, Comes down, and the card itself as members or the sign-in screen will read it. The same two actions and payloads
 * as before (`admin:add_announcement` with `{ title, body, type, audience, expiryDate }`, `admin:update_announcement`
 * with the notice and those fields), the server's caps (200 / 8,000) and the stored audience words; an audience word
 * this form does not offer (an old 'Dispatcher') rides along untouched on an edit.
 */
interface NoticeModalProps {
    isOpen: boolean;
    onClose: () => void;
    notice?: Announcement;
    /**
     * Post again (Broadcasts' Past notices): a NEW notice with `notice`'s headline, message, kind and audience, posted
     * through `admin:add_announcement`. It comes down Never until the poster picks otherwise (the old time has passed).
     */
    again?: boolean;
}

const KIND_OPTIONS = [
    { value: AnnouncementType.Information, label: 'Notice' },
    { value: AnnouncementType.Warning, label: 'Warning' },
    { value: AnnouncementType.Danger, label: 'Urgent' },
] as const;

const DOWN_OPTIONS = [
    { value: 'never', label: 'Never' },
    { value: 'day', label: 'In 24 hours' },
    { value: 'date', label: 'On a date' },
] as const;

const PREVIEW_OPTIONS = [
    { value: 'member', label: 'Member home' },
    { value: 'signin', label: 'Sign-in' },
] as const;

const WHERE: Record<NoticeAudience, { title: string; where: string }> = {
    // Members' notices reach Dispatchers and Admins too (lib/orgNotices noticeAudiencesOf), and the count includes them.
    Member: { title: 'Members', where: 'Members, Dispatchers and Admins, on their home' },
    Client: { title: 'Clients', where: 'On their dashboard' },
    Admin: { title: 'Admins', where: 'On their home' },
    'Login Screen': { title: 'Sign-in screen', where: 'Anyone with your link, no name shown' },
};

// The two choice bars run the form's width, one equal segment per choice.
const FULL_ROW = 'w-full *:flex-1';

const EYEBROW = 'font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-faint';

const isKnownAudience = (a: string): a is NoticeAudience => (NOTICE_AUDIENCES as readonly string[]).includes(a);

// A stored audience word the form does not offer, as the console list names it.
const OLD_WORDS: Record<string, string> = { Dispatcher: 'Dispatchers' };

// Where the preview opens: the member home when a signed-in member's home shows it, else the org-signed view (the
// sign-in screen and the client dashboard both sign as the org).
const previewFor = (audience: readonly string[]): 'member' | 'signin' =>
    audience.length > 0 && audience.every((a) => a === 'Client' || a === 'Login Screen') ? 'signin' : 'member';


const NoticeModal: React.FC<NoticeModalProps> = ({ isOpen, onClose, notice: source, again = false }) => {
    const discardQuestion = useDiscardQuestion();
    const { addAnnouncement, updateAnnouncement } = useAnnouncements();
    const { currentUser } = useAuth();
    const fmt = useFormatDate();
    const { brandingConfig } = useConfig();
    const { allUsers, usersMeta } = useMembers();
    const now = useNow(30_000).getTime();
    const orgName = brandingConfig?.name || 'your org';

    // The notice being edited. Post again edits nothing: its words prefill a new one.
    const notice = again ? undefined : source;
    const initial = useMemo(() => ({
        title: source?.title ?? '',
        body: source?.body ?? '',
        type: source?.type ?? AnnouncementType.Information,
        audience: source?.audience ?? [],
        // Posted again, it stays up until taken down: the time it came down before has passed.
        down: again ? 'never' as ComesDown : comesDownOf(source?.expiryDate),
        // The picker reads and writes the reader's own zone, the one the preview and every home print in.
        picked: !again && source?.expiryDate ? toZonedDatetimeValue(source.expiryDate, fmt.prefs) : '',
    }), [source, again, fmt.prefs]);

    const [title, setTitle] = useState(initial.title);
    const [body, setBody] = useState(initial.body);
    const [type, setType] = useState<AnnouncementType>(initial.type);
    const [audience, setAudience] = useState<string[]>(initial.audience);
    const [down, setDown] = useState<ComesDown>(initial.down);
    const [picked, setPicked] = useState(initial.picked);
    // Null follows the places picked; a click on the switch holds the reader's choice.
    const [previewPick, setPreviewPick] = useState<'member' | 'signin' | null>(null);
    const [saving, setSaving] = useState(false);
    const [tried, setTried] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    // Re-sync when the edited notice switches while the dialog stays mounted (tracked by id, so a same-row realtime
    // update never clobbers unsaved words).
    const sourceKey = source ? `${again ? 'again' : 'edit'}:${source.id}` : undefined;
    const [prevNoticeId, setPrevNoticeId] = useState(sourceKey);
    if (sourceKey !== prevNoticeId) {
        setPrevNoticeId(sourceKey);
        setTitle(initial.title);
        setBody(initial.body);
        setType(initial.type);
        setAudience(initial.audience);
        setDown(initial.down);
        setPicked(initial.picked);
        setPreviewPick(null);
        setSaving(false);
        setTried(false);
        setRefusal(null);
    }

    const isEditing = !!notice;
    const dirty = title !== initial.title || body !== initial.body || type !== initial.type || down !== initial.down
        || picked !== initial.picked || audience.join('|') !== initial.audience.join('|');

    // Head counts only where the roster was read in full (never a partial window read as the org's size). The roster
    // carries each member's server-derived tier, not their permissions: the same audience table either way.
    const rosterWhole = Boolean(usersMeta) && !usersMeta?.saturated && allUsers.length > 0;
    const headCount = (aud: readonly string[]): number | null =>
        rosterWhole ? allUsers.filter((u) => noticeReachesTier(aud, u.role)).length : null;

    const options: ChoiceOption<NoticeAudience>[] = NOTICE_AUDIENCES.map((a) => {
        // With Members picked, Admins already read it: ticking Admins adds nobody, and the card says so.
        if (a === 'Admin' && audience.includes('Member')) return { value: a, title: WHERE[a].title, sentence: 'Already reached through Members' };
        const n = a === 'Login Screen' ? null : headCount([a]);
        return { value: a, title: WHERE[a].title, sentence: n === null ? WHERE[a].where : `${WHERE[a].where}, ${peopleWords(n)}` };
    });
    const reach: NoticeReach = {
        people: headCount(audience),
        signIn: audience.includes('Login Screen'),
        // The audience words come from ROLE grants, as the homes and the server read them: an office never moves them.
        notYours: Boolean(currentUser) && !noticeReachesReader(audience, roleGrantsOf(currentUser)),
    };
    const oldWords = audience.filter((a) => !isKnownAudience(a));
    const preview = previewPick ?? previewFor(audience);

    const pickedIso = fromZonedDatetimeValue(picked, fmt.prefs);
    const zoneLabel = getUserTimezoneLabel(fmt.prefs);
    const titleError = tried && !title.trim() ? 'Write a headline.' : null;
    const bodyError = tried && !body.trim() ? 'Write the message.' : null;
    const audienceError = tried && audience.length === 0 ? 'Pick at least one place it shows.' : null;
    const dateError = tried && down === 'date' && !pickedIso ? 'Pick when it comes down.' : null;

    const toggleAudience = (a: NoticeAudience) =>
        setAudience((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));

    // Cancel asks the same question as Esc, the X and the backdrop when there is something to lose.
    const cancel = async () => {
        if (dirty && !saving && !(await discardQuestion())) return;
        onClose();
    };

    const submit = async () => {
        setTried(true);
        setRefusal(null);
        if (!title.trim() || !body.trim() || audience.length === 0 || (down === 'date' && !pickedIso)) return;
        const noticeData = {
            title: title.trim(),
            body: body.trim(),
            type,
            audience,
            // Read at the moment of the save (In 24 hours is a day from now, not from when the dialog opened).
            expiryDate: expiryFor(down, pickedIso),
        };
        setSaving(true);
        try {
            if (isEditing && notice) await updateAnnouncement({ ...notice, ...noticeData });
            else await addAnnouncement(noticeData);
            onClose();
        } catch (e) {
            setRefusal(`The notice was not ${isEditing ? 'saved' : 'posted'}. ${refusalText(e, 'Try again in a moment.')}`);
            setSaving(false);
        }
    };

    const bodyCount = Array.from(body).length;
    const dayFromNow = new Date(now + DAY_MS).toISOString();
    const draftExpiry = down === 'never' ? undefined : down === 'day' ? dayFromNow : (pickedIso ?? undefined);
    const draft = {
        id: notice?.id ?? 'draft',
        title: title.trim() || 'Your headline',
        body: body.trim() || 'What you write shows here, three lines at a time.',
        type,
        expiryDate: draftExpiry,
        author: notice?.author || currentUser?.name || orgName,
        publishDate: notice?.publishDate,
    };
    const downHint = down === 'never'
        ? 'Stays up until you take it down.'
        : down === 'day'
            ? `Comes down ${untilWords(dayFromNow, now, fmt.prefs)}.`
            : pickedIso && Date.parse(pickedIso) <= now
                ? 'That time has passed: it comes down as soon as you save.'
                : null;

    const titleNode = (
        <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span aria-hidden="true" className="inline-flex size-[22px] items-center justify-center rounded-md bg-accent text-on-accent">
                <i className="fa-solid fa-bullhorn text-[10px]" />
            </span>
            <span>{isEditing ? 'Edit notice' : 'New notice'}</span>
            <MonoLabel size="xs" tone="faint">{`From ${orgName}`}</MonoLabel>
        </span>
    );

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            title={titleNode}
            size="split"
            onSubmit={() => { void submit(); }}
            dirty={dirty && !saving}
            confirmDiscard={discardQuestion}
            data-testid="notice-composer"
            footer={(
                // One wrapping row: the reach line beside the buttons, above them on a phone.
                <div className="flex w-full flex-wrap items-center justify-end gap-x-[9px] gap-y-3">
                    <p className="flex min-w-0 basis-full items-start gap-2 text-[12.5px] leading-[1.45] text-ink-2 sm:mr-auto sm:basis-0 sm:flex-1" data-testid="notice-reach" aria-live="polite">
                        <i className="fa-regular fa-eye mt-[3px] text-[12px] text-accent" aria-hidden="true" />
                        <span>{reachSentence(reach, audience.length > 0)}</span>
                    </p>
                    <ActionButton variant="ghost" onClick={() => { void cancel(); }} disabled={saving} className="max-md:min-h-11">Cancel</ActionButton>
                    <ActionButton type="submit" loading={saving} className="max-md:min-h-11">{isEditing ? 'Save changes' : 'Post notice'}</ActionButton>
                </div>
            )}
        >
            <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
                <div className="flex min-w-0 flex-col gap-5">
                    <Field label="Headline" required error={titleError}>
                        <TextInput value={title} onChange={(e) => setTitle(e.target.value)} maxLength={NOTICE_TITLE_MAX} autoComplete="off" disabled={saving} />
                    </Field>
                    <Field
                        label="Message"
                        required
                        error={bodyError}
                        aside={(
                            <span className={cx('font-mono tabular-nums', bodyCount > NOTICE_BODY_SOFT && 'text-warn')} data-testid="notice-count">
                                {`${bodyCount.toLocaleString('en-GB')} / ${NOTICE_BODY_SOFT.toLocaleString('en-GB')}`}
                            </span>
                        )}
                        hint={bodyCount > NOTICE_BODY_SOFT
                            ? <span className="text-warn" data-testid="notice-long">Long for a home card: members see three lines, then Read all.</span>
                            : undefined}
                    >
                        <TextArea value={body} onChange={(e) => setBody(e.target.value)} rows={5} maxLength={NOTICE_BODY_MAX} disabled={saving} />
                    </Field>
                    <div className="flex flex-col gap-1.5">
                        <span className={EYEBROW} aria-hidden="true">How it reads</span>
                        <Segmented label="How it reads" options={KIND_OPTIONS} value={type} onChange={(v) => setType(v as AnnouncementType)} className={FULL_ROW} />
                    </div>
                    <CheckCards
                        name="notice-audience"
                        legend="Who sees it"
                        legendStyle="label"
                        options={options}
                        value={audience.filter(isKnownAudience)}
                        onToggle={toggleAudience}
                        error={audienceError}
                    />
                    {oldWords.map((w) => (
                        <div key={w} className="-mt-2 flex items-center justify-between gap-3 rounded-lg border border-line-2 px-3 py-2 text-[12.5px] text-ink-2" data-testid="notice-old-audience">
                            <span>{`Also shows to ${OLD_WORDS[w] ?? w}`}</span>
                            <ActionButton variant="ghost" size="sm" onClick={() => setAudience((prev) => prev.filter((x) => x !== w))} disabled={saving} className="max-md:min-h-11" aria-label={`Stop showing it to ${OLD_WORDS[w] ?? w}`}>
                                Remove
                            </ActionButton>
                        </div>
                    ))}
                    <div className="flex flex-col gap-1.5">
                        <span className={EYEBROW} aria-hidden="true">Comes down</span>
                        <div className="flex flex-col gap-2.5">
                            <Segmented label="Comes down" options={DOWN_OPTIONS} value={down} onChange={(v) => setDown(v as ComesDown)} className={FULL_ROW} />
                            {down === 'date' && (
                                <div className="flex items-center gap-2.5">
                                    <TextInput
                                        type="datetime-local"
                                        aria-label="Comes down on"
                                        value={picked}
                                        onChange={(e) => setPicked(e.target.value)}
                                        aria-invalid={dateError ? true : undefined}
                                        disabled={saving}
                                    />
                                    {zoneLabel && <span className="shrink-0 font-mono text-[11px] tracking-[0.04em] text-dim" data-testid="notice-zone">{zoneLabel}</span>}
                                </div>
                            )}
                        </div>
                        {dateError
                            ? <p role="alert" className="flex items-start gap-1.5 text-[12px] text-risk"><i className="fa-solid fa-circle-exclamation mt-[2px] text-[11px]" aria-hidden="true" />{dateError}</p>
                            : downHint && <p className="text-[12px] text-mute">{downHint}</p>}
                    </div>
                    {refusal && <p role="alert" className="text-[12.5px] text-risk">{refusal}</p>}
                </div>

                <aside aria-label="Preview" className="flex min-w-0 flex-col gap-3 border-line-2 max-lg:border-t max-lg:pt-5 lg:border-l lg:pl-6">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <span className={EYEBROW} aria-hidden="true">Preview</span>
                        <Segmented label="Preview as" size="sm" options={PREVIEW_OPTIONS} value={preview} onChange={(v) => setPreviewPick(v as 'member' | 'signin')} />
                    </div>
                    <Panel padding="none" data-testid="notice-preview" data-preview={preview}>
                        <div className="flex items-center gap-2.5 border-b border-line-2 px-[18px] py-3">
                            <OrgPlate iconUrl={brandingConfig?.iconUrl || undefined} />
                            <MonoLabel size="sm" tone="accent" weight="bold" className="truncate">{`From ${orgName}`}</MonoLabel>
                        </div>
                        <OrgNotice
                            notice={draft}
                            signedBy={preview === 'signin' ? 'org' : 'author'}
                            orgName={orgName}
                            prefs={fmt.prefs}
                            now={now}
                        />
                    </Panel>
                    <p className="text-[12px] leading-[1.5] text-mute">Clients and the sign-in screen see the org&apos;s name, not the poster&apos;s.</p>
                </aside>
            </div>
        </Modal>
    );
};

export default NoticeModal;
