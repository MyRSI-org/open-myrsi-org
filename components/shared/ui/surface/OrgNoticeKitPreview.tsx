import React, { useState } from 'react';
import { AnnouncementType } from '../../../../types';
import MonoLabel from './MonoLabel';
import { OrgNoticeGroup, type OrgNoticeData } from './OrgNotice';
import Segmented from './Segmented';

// One clock for the page, read once (react-hooks/purity: never Date.now() in render).
const KIT_NOW = Date.parse('2026-10-05T12:00:00Z');
const HOUR = 3_600_000;

const EXAMPLES: OrgNoticeData[] = [
    {
        id: 'kit-n1', type: AnnouncementType.Warning, author: 'Kael Drexler', publishDate: '2026-10-03T09:00:00Z',
        expiryDate: new Date(KIT_NOW + 4 * 24 * HOUR + 6 * HOUR).toISOString(),
        title: 'Stanton storm season: pair every medevac south of Orison',
        body: 'Expect slower response times near Crusader until Friday. Dispatch is sending an escort with every medevac until the weather clears, so if you take a call south of Orison, wait for your wing before you launch. Check the board for who is flying escort tonight.',
    },
    {
        id: 'kit-n2', type: AnnouncementType.Information, author: 'Mira Sovik', publishDate: '2026-10-02T09:00:00Z',
        title: 'New medical kits in stock at Port Olisar',
        body: 'Two per pilot until the next restock. The quartermaster logs each one against your name.',
    },
    {
        id: 'kit-n3', type: AnnouncementType.Danger, author: 'Jim Halloran', publishDate: '2026-10-01T09:00:00Z',
        expiryDate: new Date(KIT_NOW + 6 * HOUR).toISOString(),
        title: 'Pad 4 at Lorville is closed',
        body: 'Land on pads 1 to 3 until the crane is moved.',
    },
    {
        id: 'kit-n4', type: AnnouncementType.Information, author: 'Jim Halloran', publishDate: '2026-09-30T09:00:00Z',
        title: 'Sunday fleet review moves to 20:00 UTC',
        body: 'Same place, the hangar at Lorville.',
    },
];

/** v16 (Broadcasts): the org's notice group, signed by the poster (member home) or by the org (the door, the client home). */
export default function OrgNoticeKitPreview() {
    const [signed, setSigned] = useState<'author' | 'org'>('author');
    return (
        <div className="px-6 py-10 flex flex-col gap-4 max-w-[760px]" data-testid="kit-org-notice">
            <MonoLabel size="md" tone="accent">Broadcasts · the org&apos;s notice</MonoLabel>
            <Segmented
                label="Signed by"
                options={[{ value: 'author', label: 'Member home' }, { value: 'org', label: 'Sign-in' }]}
                value={signed}
                onChange={(v) => setSigned(v as 'author' | 'org')}
                className="self-start"
            />
            <OrgNoticeGroup notices={EXAMPLES} orgName="Example org" signedBy={signed} now={KIT_NOW} />
        </div>
    );
}
