import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { expect, vi, type Mock } from 'vitest';
import React from 'react';
import type { ReactNode } from 'react';

// The discard sweep's behaviour driver: a dialog rendered real against the caller's mocked contexts. Untouched, Esc
// closes at once; typed or picked, Esc asks the dashboard's question (never the browser box) and Keep leaves the dialog
// open with the input in it; the backdrop asks again and Discard runs onClose.

/** What a drive leaves behind: a check that the typed or picked input is still there. */
export type Drive = (dialog: HTMLElement) => Promise<() => void> | (() => void);
/** `x`: a persistent dialog (the backdrop holds), so the second close is the X. */
export type DiscardCase = [name: string, title: string | RegExp, draw: (close: () => void) => ReactNode, drive?: Drive, second?: 'backdrop' | 'x'];

/** The first field a person types into, inside the dialog (a search box is not one: it filters). */
export const firstField = (dialog: HTMLElement): HTMLInputElement | HTMLTextAreaElement => {
    const el = dialog.querySelector<HTMLInputElement | HTMLTextAreaElement>('textarea, input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=search])');
    if (!el) throw new Error('no field in the dialog');
    return el;
};

export const typeFirst: Drive = (dialog) => {
    const el = firstField(dialog);
    const typed = el.type === 'number' ? '7' : `${el.value}7`;
    fireEvent.change(el, { target: { value: typed } });
    return () => expect(el).toHaveValue(el.type === 'number' ? Number(typed) : typed);
};

/** Sets the field found by `pick` (a date, a time, a named box) to `value`. */
export const setField = (pick: (d: HTMLElement) => HTMLElement, value: string): Drive => (dialog) => {
    const el = pick(dialog) as HTMLInputElement;
    fireEvent.change(el, { target: { value } });
    return () => expect(el).toHaveValue(value);
};

export const typeInto = (name: RegExp, words = 'Something typed'): Drive => (dialog) => {
    const el = within(dialog).getByRole('textbox', { name });
    fireEvent.change(el, { target: { value: words } });
    return () => expect(el).toHaveValue(words);
};

const isChecked = (el: HTMLElement) => (el instanceof HTMLInputElement ? el.checked : el.getAttribute('aria-checked') === 'true');

/** Picks the first radio (a choice card, a segment, a member row) not already chosen. */
export const pickAnother: Drive = (dialog) => {
    const radio = within(dialog).getAllByRole('radio').find((r) => !isChecked(r));
    if (!radio) throw new Error('no other choice in the dialog');
    fireEvent.click(radio);
    return () => expect(isChecked(radio)).toBe(true);
};

/** Picks the `index`th select's first option other than the one it opened on. */
export const pickSelect = (index = 0): Drive => (dialog) => {
    const select = within(dialog).getAllByRole('combobox')[index] as HTMLSelectElement;
    const next = [...select.options].find((o) => o.value !== select.value && !o.disabled);
    if (!next) throw new Error('no other option');
    fireEvent.change(select, { target: { value: next.value } });
    return () => expect(select).toHaveValue(next.value);
};

/** Ticks the first box in the dialog. */
export const tickFirst: Drive = (dialog) => {
    const box = within(dialog).getAllByRole('checkbox')[0] as HTMLInputElement;
    fireEvent.click(box);
    return () => expect(box.checked).toBe(true);
};

export const backdropClick = (dialog: HTMLElement) => { fireEvent.pointerDown(dialog); fireEvent.click(dialog); };
export const esc = async (dialog: HTMLElement) => { await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); }); };

/** The whole behaviour for one dialog; `confirm` is the mocked NotificationContext question. */
export async function expectDiscardQuestion(confirm: Mock, title: string | RegExp, draw: DiscardCase[2], drive: Drive = typeFirst, second: 'backdrop' | 'x' = 'backdrop') {
    const browser = vi.spyOn(window, 'confirm');
    try {
        const untouched = vi.fn();
        const first = render(<>{draw(untouched)}</>);
        const quiet = await screen.findByRole('dialog', { name: title });
        await esc(quiet);
        expect(untouched).toHaveBeenCalledTimes(1);
        expect(confirm).not.toHaveBeenCalled();
        first.unmount();

        const onClose = vi.fn();
        render(<>{draw(onClose)}</>);
        const dialog = await screen.findByRole('dialog', { name: title });
        const stillThere = await drive(dialog);

        confirm.mockImplementationOnce(async () => false);
        await esc(dialog);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(confirm.mock.calls[0][0]).toMatchObject({ title: 'Discard your changes?', confirmText: 'Discard' });
        expect(onClose).not.toHaveBeenCalled();
        expect(dialog).toBeInTheDocument();
        stillThere();

        await act(async () => {
            if (second === 'x') fireEvent.click(dialog.querySelector('button[aria-label="Close"]') as HTMLElement);
            else backdropClick(dialog);
        });
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(browser).not.toHaveBeenCalled();
    } finally {
        browser.mockRestore();
    }
}

/** Typed, then sent: the dialog's own send closes it, and nothing is asked. `submit` names the send button. */
export async function expectSendClosesQuietly(confirm: Mock, title: string | RegExp, draw: DiscardCase[2], drive: Drive, submit: RegExp) {
    const onClose = vi.fn();
    render(<>{draw(onClose)}</>);
    const dialog = await screen.findByRole('dialog', { name: title });
    await drive(dialog);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: submit })); });
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(confirm).not.toHaveBeenCalled();
}

/** A dialog that holds nothing to type or pick: Esc closes it at once, nothing asked. */
export async function expectClosesAtOnce(confirm: Mock, title: string | RegExp, draw: DiscardCase[2]) {
    const onClose = vi.fn();
    render(<>{draw(onClose)}</>);
    await esc(await screen.findByRole('dialog', { name: title }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
}
