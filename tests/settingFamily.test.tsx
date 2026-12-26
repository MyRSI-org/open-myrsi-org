import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup } from '@testing-library/react';
import { Setting, SettingFamily } from '../components/shared/ui';
import { childConfirmNote, familyState, familySummary, namesList, parentConfirmNote, parentConsequence, parentExplainer, switchPatch, ownSwitchOn } from '../components/views/admin/console/modules/modulesModel';
import { moduleSpec, childModules } from '../lib/modules';

/** SettingFamily lays out a parent and its members; Setting's confirmNote is said in the confirm only. */
afterEach(cleanup);

const row = (name: string, checked = true) => (
    <Setting density="compact" name={name} explainer="What it does." now="" consequence={{ count: 0, who: 'nobody' }} lands={[]} checked={checked} onChange={() => undefined} />
);

describe('SettingFamily', () => {
    it('open: the parent, each member a nested row under one rule (no card of its own), and the note', () => {
        render(
            <SettingFamily
                label="Parent"
                open
                parent={row('Parent')}
                note="One line."
                members={[{ key: 'a', content: row('A') }, { key: 'b', content: row('B') }]}
            />,
        );
        const fam = screen.getByRole('group', { name: 'Parent' });
        expect(fam).toHaveAttribute('data-open', 'true');
        expect(within(fam).getAllByRole('listitem')).toHaveLength(2);
        // One nesting pattern: the members draw as nested compact rows (no padding, no box of their own), as a Setting's children do.
        for (const li of within(fam).getAllByRole('listitem')) {
            expect(li.className).not.toMatch(/rounded|border/);
            expect((li.querySelector('[data-setting-density]') as HTMLElement).className).not.toMatch(/px-/);
        }
        expect(fam).toHaveTextContent('One line.');
    });

    it('closed: only the parent, as a plain row; members and note are not drawn (hidden, never greyed)', () => {
        render(
            <SettingFamily label="Parent" open={false} parent={row('Parent', false)} note="One line." members={[{ key: 'a', content: row('A') }]} />,
        );
        expect(screen.getByRole('switch', { name: 'Parent' })).toBeInTheDocument();
        expect(screen.queryByRole('switch', { name: 'A' })).toBeNull();
        expect(screen.queryByRole('list')).toBeNull();
        expect(screen.getByRole('group', { name: 'Parent' }).className).not.toMatch(/px-/);
        expect(document.body).not.toHaveTextContent('One line.');
    });
});

describe('Setting confirmNote', () => {
    it('is said in the confirm, under the people, and nowhere on the row', () => {
        render(
            <Setting density="compact" name="Logistics" explainer="x" now="" consequence={{ count: 3, who: 'everyone holding a', what: 'it' }} lands={[]} checked onChange={() => undefined} confirmNote="A is hidden with it." />,
        );
        expect(document.body).not.toHaveTextContent('A is hidden with it.');
        fireEvent.click(screen.getByRole('switch', { name: 'Logistics' }));
        const dialog = document.querySelector('dialog') as HTMLDialogElement;
        expect(dialog.querySelector('[data-setting-confirm-note]')).toHaveTextContent('A is hidden with it.');
    });
});

describe('compact Setting · review', () => {
    const compact = (extra: Partial<React.ComponentProps<typeof Setting>> = {}) => render(
        <Setting density="compact" name="Warehouse" explainer="x" now="" consequence={{ count: 61, who: 'everyone holding warehouse:view', what: 'Warehouse' }} lands={[]} checked onChange={() => undefined} {...extra} />,
    );
    const line = () => document.querySelector('[data-setting-consequence]') as HTMLElement;

    it('says the people with no raw permission key and no dash, on the row and in the confirm', () => {
        compact();
        expect(line()).toHaveTextContent(/^61 people would lose Warehouse\.$/);
        fireEvent.click(screen.getByRole('switch', { name: 'Warehouse' }));
        expect((document.querySelector('dialog') as HTMLDialogElement).textContent).not.toMatch(/—|warehouse:view/);
    });

    it('a taking flip goes warn only while its own switch is pointed at or focused; at rest it is marked by its rule', () => {
        compact();
        expect(line()).toHaveAttribute('data-setting-consequence', 'warn');
        expect(line().className).not.toMatch(/text-warn/);
        const sw = screen.getByRole('switch', { name: 'Warehouse' });
        fireEvent.focus(sw);
        expect(line()).toHaveAttribute('data-hot', 'true');
        expect(line().className).toMatch(/text-warn-soft/);
        fireEvent.blur(sw);
        expect(line()).not.toHaveAttribute('data-hot');
    });

    it('aside sits on the title line after the state chip; head draws the title one step up', () => {
        compact({ aside: <span data-testid="aside">2 of 3 on</span>, head: true });
        const label = screen.getByRole('switch', { name: 'Warehouse' }).closest('label') as HTMLElement;
        expect(within(label).getByTestId('aside')).toHaveTextContent('2 of 3 on');
        expect(within(label).getByText('Warehouse').className).toMatch(/text-\[15px\]/);
    });
});

describe('the family model', () => {
    const logistics = moduleSpec('logistics')!;
    const kids = childModules('logistics');

    it('names lists as words', () => {
        expect(namesList([])).toBe('');
        expect(namesList(['A'])).toBe('A');
        expect(namesList(['A', 'B'])).toBe('A and B');
        expect(namesList(['A', 'B', 'C'])).toBe('A, B and C');
    });

    it('counts the features on now; a parent that is off makes every feature off', () => {
        expect(familySummary({ warehouse: { enabled: true } }, kids)).toBe('1 of 3 on');
        expect(familySummary({ logistics: { enabled: false }, warehouse: { enabled: true } }, kids)).toBe('0 of 3 on');
    });

    it("a feature's own switch survives its parent being off", () => {
        const wh = moduleSpec('warehouse')!;
        expect(ownSwitchOn({ logistics: { enabled: false }, warehouse: { enabled: true } }, wh)).toBe(true);
        expect(ownSwitchOn({ logistics: { enabled: true } }, wh)).toBe(false);
    });

    it("the parent's confirm line: singular and plural, and none when there is nothing to name", () => {
        expect(parentConfirmNote({ logistics: { enabled: true }, warehouse: { enabled: true } }, logistics, kids)).toBe('Warehouse goes with it.');
        expect(parentConfirmNote({ logistics: { enabled: true } }, logistics, kids)).toBeUndefined();
        expect(parentConfirmNote({ logistics: { enabled: false }, warehouse: { enabled: true }, quartermaster: { enabled: true } }, logistics, kids))
            .toBe('Quartermaster and Warehouse come back with it.');
        expect(parentConfirmNote({ logistics: { enabled: false } }, logistics, kids)).toBeUndefined();
    });

    it('the family chip: ok all on, info some on, warn none on under a parent that is on', () => {
        const all = { quartermaster: { enabled: true }, warehouse: { enabled: true }, blueprints: { enabled: true } };
        expect(familyState(all, kids)).toEqual({ label: '3 of 3 on', tone: 'ok', on: 3 });
        expect(familyState({ warehouse: { enabled: true } }, kids)).toMatchObject({ label: '1 of 3 on', tone: 'info' });
        expect(familyState({ logistics: { enabled: true } }, kids)).toMatchObject({ label: '0 of 3 on', tone: 'warn' });
    });

    it("the parent's line names its features only while it is off (their rows are hidden then)", () => {
        expect(parentExplainer(logistics, kids, true)).toBe(logistics.does);
        expect(parentExplainer(logistics, kids, false)).toBe(`${logistics.does} Holds Quartermaster, Warehouse and Blueprints.`);
    });

    it("the parent reaches nobody while none of its features' own switches is on; otherwise the server's figure", () => {
        const row = { key: 'logistics', on: true, viewPermission: 'org:places:view', holders: { state: 'ok' as const, data: 90 } };
        expect(parentConsequence({ logistics: { enabled: true } }, logistics, kids, row, 'ok')).toEqual({ count: 0, who: '' });
        expect(parentConsequence({ logistics: { enabled: false } }, logistics, kids, row, 'ok')).toEqual({ count: 0, who: '' });
        expect(parentConsequence({ warehouse: { enabled: true } }, logistics, kids, row, 'ok')).toMatchObject({ count: 90, what: 'Logistics' });
    });

    it("a feature's confirm says the parent goes when it is the last one on and the parent has no switch of its own", () => {
        const wh = moduleSpec('warehouse')!;
        expect(childConfirmNote({ warehouse: { enabled: true } }, wh, logistics, kids)).toBe('Logistics goes off with it.');
        expect(childConfirmNote({ warehouse: { enabled: true }, quartermaster: { enabled: true } }, wh, logistics, kids)).toBeUndefined();
        expect(childConfirmNote({ logistics: { enabled: true }, warehouse: { enabled: true } }, wh, logistics, kids)).toBeUndefined();
        expect(childConfirmNote({ logistics: { enabled: true } }, wh, logistics, kids)).toBeUndefined();
    });

    it('switchPatch: the flipped key alone, never the parent', () => {
        expect(switchPatch(moduleSpec('fleet')!, false)).toEqual({ fleet: { enabled: false } });
        expect(switchPatch(moduleSpec('warehouse')!, false)).toEqual({ warehouse: { enabled: false } });
        expect(switchPatch(moduleSpec('warehouse')!, true)).toEqual({ warehouse: { enabled: true } });
    });

    it('no on-screen string the family adds carries an em dash', () => {
        const lines = [
            familySummary({}, kids),
            parentConfirmNote({ logistics: { enabled: true }, warehouse: { enabled: true }, quartermaster: { enabled: true } }, logistics, kids) ?? '',
            parentConfirmNote({ logistics: { enabled: false }, warehouse: { enabled: true } }, logistics, kids) ?? '',
            parentExplainer(logistics, kids, false),
            childConfirmNote({ warehouse: { enabled: true } }, moduleSpec('warehouse')!, logistics, kids) ?? '',
        ];
        for (const l of lines) expect(l).not.toMatch(/—/);
    });
});
