import React, { useMemo, useState } from 'react';
import { useSession } from '../../../../contexts/SessionContext';
import { ActionButton, Field, Select } from '../../../shared/ui';
import AutoField from '../../../shared/ui/surface/AutoField';
import SaveLine from '../../../shared/ui/surface/SaveLine';
import { useFieldSave } from '../../../shared/ui/surface/useFieldSave';
import {
    detectBrowserTimezone,
    getAllTimezones,
    getCommonTimezones,
    getDateFormatPresets,
    type DateFormatPreset,
} from '../../../../lib/time';
import SettingsCard from './SettingsCard';
import { DEFAULT_DATE_FORMAT, dateFormatToSave, displayNameToSave, formatPreview, serverSentence, timezoneToSave, type SavedDetails } from './settingsModel';

/** The server's display-name bound (lib/db/users.ts updateUserDisplayName). */
const DISPLAY_NAME_MAX = 32;

/** A refused save in the server's own sentence (the field's line reads an Error's message). */
const inSentence = async (write: Promise<void>): Promise<void> => {
    try {
        await write;
    } catch (e) {
        throw new Error(serverSentence(e, 'Check your connection and try again.'), { cause: e });
    }
};

/**
 * "Your details" — the three things that change how the app behaves for this member (pass [#1l]
 * "How the app behaves for me"): display name, app timezone, date format. Each saves itself
 * (the save model): the name as it is typed, on Enter or on leaving it; the zone and the format
 * as they are chosen. A save sends its own key and no other.
 */
export default function DetailsCard() {
    const { currentUser } = useSession();
    return currentUser ? <DetailsFields key={currentUser.id} memberId={currentUser.id} /> : null;
}

function DetailsFields({ memberId }: { memberId: number }) {
    const { currentUser, updateDisplayName, updateUserPreferences } = useSession();
    const browserTz = useMemo(() => detectBrowserTimezone(), []);
    const commonZones = useMemo(() => getCommonTimezones(), []);
    const allZones = useMemo(() => getAllTimezones(), []);
    const presets = useMemo(() => getDateFormatPresets(), []);

    const saved: SavedDetails = {
        displayName: currentUser?.displayName,
        timezone: currentUser?.timezone,
        dateFormat: currentUser?.dateFormat,
    };
    const readTz = saved.timezone || browserTz;
    const readFormat = saved.dateFormat || DEFAULT_DATE_FORMAT;

    const tzSave = useFieldSave<string>((zone) => inSentence(updateUserPreferences({ timezone: timezoneToSave(saved, zone, browserTz) })), { record: memberId });
    const formatSave = useFieldSave<DateFormatPreset>((format) => inSentence(updateUserPreferences({ dateFormat: dateFormatToSave(saved, format) })), { record: memberId });
    const [tz, setTz] = useState(readTz);
    const [format, setFormat] = useState<DateFormatPreset>(readFormat);

    // Each pick follows ITS OWN saved value (a during-render sync, not an effect), never while what was chosen is unsaved.
    const [seenTz, setSeenTz] = useState(readTz);
    if (readTz !== seenTz) {
        setSeenTz(readTz);
        if (!tzSave.held) setTz(readTz);
    }
    const [seenFormat, setSeenFormat] = useState<DateFormatPreset>(readFormat);
    if (readFormat !== seenFormat) {
        setSeenFormat(readFormat);
        if (!formatSave.held) setFormat(readFormat);
    }
    const pickTz = (zone: string) => { setTz(zone); tzSave.commit(zone); };
    const pickFormat = (next: DateFormatPreset) => { setFormat(next); formatSave.commit(next); };

    // The format options read as the format itself, now, in the zone being chosen (pass [#1l]).
    const nowIso = useMemo(() => new Date().toISOString(), []);
    // A zone outside both lists (an old saved value, a browser zone this runtime cannot list) still
    // gets an option of its own, so the select never silently shows a different zone than it holds.
    const knownZone = commonZones.some((z) => z.value === tz) || allZones.includes(tz);

    if (!currentUser) return null;

    return (
        <SettingsCard title="Your details" data-testid="settings-details">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-5 gap-y-4">
                <AutoField
                    label="Display name"
                    record={memberId}
                    hint="Shown instead of your Discord name."
                    className="md:col-span-2"
                    value={saved.displayName ?? ''}
                    maxLength={DISPLAY_NAME_MAX}
                    placeholder={currentUser.discordName || currentUser.name}
                    autoComplete="nickname"
                    send={(text) => inSentence(updateDisplayName(displayNameToSave(text)))}
                />

                <div className="flex flex-col gap-1.5 min-w-0">
                    <Field label="App timezone" hint="Every time in the app uses this.">
                        <Select value={tz} onChange={(e) => pickTz(e.target.value)}>
                            {!knownZone && <option value={tz}>{tz}</option>}
                            <optgroup label="Common">
                                {commonZones.map((z) => (
                                    <option key={`common-${z.value}`} value={z.value}>{z.label}</option>
                                ))}
                            </optgroup>
                            <optgroup label="All zones">
                                {allZones.map((z) => (
                                    <option key={`all-${z}`} value={z}>{z}</option>
                                ))}
                            </optgroup>
                        </Select>
                        <SaveLine state={tzSave.state} onRetry={tzSave.retry} />
                    </Field>
                    {tz !== browserTz && (
                        <ActionButton variant="link" onClick={() => pickTz(browserTz)} className="self-start">
                            Use this browser’s zone
                        </ActionButton>
                    )}
                </div>

                <Field label="Date format">
                    <Select value={format} onChange={(e) => pickFormat(e.target.value as DateFormatPreset)}>
                        {presets.map((p) => (
                            <option key={p.key} value={p.key}>
                                {formatPreview(nowIso, tz, p.key)}
                            </option>
                        ))}
                    </Select>
                    <SaveLine state={formatSave.state} onRetry={formatSave.retry} />
                </Field>
            </div>
        </SettingsCard>
    );
}
