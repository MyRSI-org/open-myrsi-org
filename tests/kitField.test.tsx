import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React, { createRef } from 'react';
import Field, { TextInput, Select, TextArea, useFieldControl } from '../components/shared/ui/surface/Field';

/**
 * The Field primitive. Behaviour only: the association a screen reader and a label
 * click actually get, the announced error, the invalid/required flags on the control,
 * and native pass-through.
 */
describe('Field', () => {
    describe('label association', () => {
        it('the <label for> targets the control, so a click on the label reaches it', () => {
            const onClick = vi.fn();
            render(
                <Field label="Callsign">
                    <TextInput type="text" onClick={onClick} />
                </Field>,
            );
            const input = screen.getByLabelText('Callsign');
            expect(input.tagName).toBe('INPUT');
            const label = screen.getByText('Callsign').closest('label');
            expect(label).not.toBeNull();
            expect(label?.control).toBe(input);
            // jsdom runs the label's activation behaviour (the click is forwarded to the control)
            // but not the browser's focus step that follows it, so the forwarded click is the
            // observable half. A wrong `for` would forward nothing.
            fireEvent.click(label as HTMLLabelElement);
            expect(onClick).toHaveBeenCalledTimes(1);
        });

        it('Select and TextArea adopt the label the same way', () => {
            render(
                <>
                    <Field label="Rank">
                        <Select defaultValue="b">
                            <option value="a">Ensign</option>
                            <option value="b">Lieutenant</option>
                        </Select>
                    </Field>
                    <Field label="Notes">
                        <TextArea defaultValue="—" />
                    </Field>
                </>,
            );
            const select = screen.getByLabelText('Rank');
            expect(select.tagName).toBe('SELECT');
            expect((select as HTMLSelectElement).value).toBe('b');
            expect(screen.getByLabelText('Notes').tagName).toBe('TEXTAREA');
        });

        it('a pinned id lands on the control, not the wrapper', () => {
            const { container } = render(
                <Field label="Callsign" id="callsign">
                    <TextInput />
                </Field>,
            );
            expect(screen.getByLabelText('Callsign')).toHaveAttribute('id', 'callsign');
            expect(container.firstElementChild).not.toHaveAttribute('id');
        });

        it('control={false} renders no <label for> and names the wrapper as a group instead', () => {
            const { container } = render(
                <Field label="Body" control={false} hint="Markdown is fine">
                    <TextInput type="file" className="sr-only" />
                    <div>Rich text lives here</div>
                </Field>,
            );
            expect(container.querySelector('label')).toBeNull();
            expect(container.querySelector('[for]')).toBeNull();
            const group = screen.getByRole('group', { name: 'Body' });
            expect(group).toHaveAccessibleDescription('Markdown is fine');
            // No htmlFor means no id to hand out: the hidden input is not claimed as "the" control.
            expect(container.querySelector('input')).not.toHaveAttribute('id');
        });
    });

    describe('error and hint', () => {
        it('the error is announced and linked to the control by aria-describedby', () => {
            render(
                <Field label="Callsign" error="That callsign is taken">
                    <TextInput />
                </Field>,
            );
            const alert = screen.getByRole('alert');
            expect(alert).toHaveTextContent('That callsign is taken');
            const input = screen.getByLabelText('Callsign');
            expect(input).toHaveAttribute('aria-describedby', alert.id);
            expect(input).toHaveAccessibleDescription('That callsign is taken');
        });

        it('aria-invalid on the control and data-invalid on the wrapper flip with error', () => {
            const { rerender, container } = render(
                <Field label="Callsign">
                    <TextInput />
                </Field>,
            );
            const input = screen.getByLabelText('Callsign');
            expect(input).not.toHaveAttribute('aria-invalid');
            expect(input).toBeValid();
            expect(container.querySelector('[data-invalid]')).toBeNull();

            rerender(
                <Field label="Callsign" error="Taken">
                    <TextInput />
                </Field>,
            );
            expect(input).toHaveAttribute('aria-invalid', 'true');
            expect(input).toBeInvalid();
            expect(container.querySelector('[data-invalid]')).toBe(container.firstElementChild);

            rerender(
                <Field label="Callsign">
                    <TextInput />
                </Field>,
            );
            expect(input).not.toHaveAttribute('aria-invalid');
            expect(input).not.toHaveAttribute('aria-describedby');
            expect(screen.queryByRole('alert')).toBeNull();
            expect(container.querySelector('[data-invalid]')).toBeNull();
        });

        it('a hint describes the control until an error replaces it', () => {
            const { rerender } = render(
                <Field label="Callsign" hint="As it appears in-game">
                    <TextInput />
                </Field>,
            );
            const input = screen.getByLabelText('Callsign');
            expect(input).toHaveAccessibleDescription('As it appears in-game');
            expect(screen.queryByRole('alert')).toBeNull();

            rerender(
                <Field label="Callsign" hint="As it appears in-game" error="Taken">
                    <TextInput />
                </Field>,
            );
            expect(input).toHaveAccessibleDescription('Taken');
            expect(screen.queryByText('As it appears in-game')).toBeNull();
        });

        it("keeps a caller's own aria-describedby beside the Field's", () => {
            render(
                <>
                    <p id="extra">Letters and digits only</p>
                    <Field label="Callsign" hint="As it appears in-game">
                        <TextInput aria-describedby="extra" />
                    </Field>
                </>,
            );
            const input = screen.getByLabelText('Callsign');
            expect(input).toHaveAccessibleDescription('As it appears in-game Letters and digits only');
        });

        it('the error reaches a Select and a TextArea too', () => {
            render(
                <>
                    <Field label="Rank" error="Pick one">
                        <Select defaultValue="">
                            <option value="">—</option>
                            <option value="a">Ensign</option>
                        </Select>
                    </Field>
                    <Field label="Notes" error="Too long">
                        <TextArea />
                    </Field>
                </>,
            );
            expect(screen.getByLabelText('Rank')).toBeInvalid();
            expect(screen.getByLabelText('Rank')).toHaveAccessibleDescription('Pick one');
            expect(screen.getByLabelText('Notes')).toBeInvalid();
            expect(screen.getByLabelText('Notes')).toHaveAccessibleDescription('Too long');
        });
    });

    describe('required', () => {
        it('shows the marker and sets required + aria-required on the control', () => {
            render(
                <Field label="Callsign" required>
                    <TextInput />
                </Field>,
            );
            const input = screen.getByRole('textbox', { name: 'Callsign' });
            expect(input).toBeRequired();
            expect(input).toHaveAttribute('aria-required', 'true');
            // The marker is visible…
            expect(screen.getByText(/required/i)).toBeInTheDocument();
            // …but not part of the accessible name: aria-required already says it once.
            expect(input).toHaveAccessibleName('Callsign');
        });

        it('is off by default and shows no marker', () => {
            render(
                <Field label="Callsign">
                    <TextInput />
                </Field>,
            );
            const input = screen.getByLabelText('Callsign');
            expect(input).not.toBeRequired();
            expect(input).not.toHaveAttribute('aria-required');
            expect(screen.queryByText(/required/i)).toBeNull();
        });
    });

    describe('disabled', () => {
        it('a disabled control stays labelled, takes no click, and the label click no longer reaches it', () => {
            const onClick = vi.fn();
            render(
                <Field label="Callsign" hint="Set by your recruiter">
                    <TextInput disabled defaultValue="Ghost" onClick={onClick} />
                </Field>,
            );
            const input = screen.getByLabelText('Callsign');
            expect(input).toBeDisabled();
            expect(input).toHaveAccessibleDescription('Set by your recruiter');
            fireEvent.click(input);
            fireEvent.click(screen.getByText('Callsign'));
            expect(onClick).not.toHaveBeenCalled();
        });
    });

    describe('pass-through', () => {
        it('forwards type, inputMode, autoComplete, placeholder and a ref to the native input', () => {
            const ref = createRef<HTMLInputElement>();
            render(
                <Field label="Phone">
                    <TextInput ref={ref} type="tel" inputMode="tel" autoComplete="tel" placeholder="+44 …" />
                </Field>,
            );
            const input = screen.getByLabelText('Phone');
            expect(input).toHaveAttribute('type', 'tel');
            expect(input).toHaveAttribute('inputmode', 'tel');
            expect(input).toHaveAttribute('autocomplete', 'tel');
            expect(input).toHaveAttribute('placeholder', '+44 …');
            expect(ref.current).toBe(input);
        });

        it('defaults the input type to text and lets the change handler through', () => {
            const onChange = vi.fn();
            render(
                <Field label="Callsign">
                    <TextInput value="" onChange={onChange} />
                </Field>,
            );
            const input = screen.getByLabelText('Callsign');
            expect(input).toHaveAttribute('type', 'text');
            fireEvent.change(input, { target: { value: 'Ghost' } });
            expect(onChange).toHaveBeenCalledTimes(1);
        });

        it('a bare input draws no box of its own (its caller draws the frame) and still adopts the Field', () => {
            render(
                <Field label="Focus tags" control={false} error="Too long">
                    <TextInput bare aria-label="Add a tag" className="h-[30px]" />
                </Field>,
            );
            const input = screen.getByRole('textbox', { name: 'Add a tag' });
            expect(input.className).not.toContain('border-line');
            expect(input.className).not.toContain('bg-well');
            expect(input.className).toContain('bg-transparent');
            expect(input.className).toContain('h-[30px]');
            expect(input).toHaveAttribute('aria-invalid', 'true');
        });

        it('a control outside any Field renders plain, with no borrowed attributes', () => {
            render(<TextInput aria-label="Search" />);
            const input = screen.getByRole('textbox', { name: 'Search' });
            expect(input).not.toHaveAttribute('id');
            expect(input).not.toHaveAttribute('aria-describedby');
            expect(input).not.toHaveAttribute('aria-invalid');
            expect(input).not.toBeRequired();
        });
    });

    describe('useFieldControl', () => {
        function DateControl() {
            const { id, describedBy, invalid, required } = useFieldControl();
            return <input id={id} type="date" aria-describedby={describedBy} aria-invalid={invalid || undefined} required={required} />;
        }

        it('gives a custom control the same association as the built-in ones', () => {
            render(
                <Field label="Due" error="That date is in the past" required>
                    <DateControl />
                </Field>,
            );
            // getByLabelText matches the label's full text ("Due · required"), not the
            // accessible name — the `required` block above proves the name is the label alone.
            const input = screen.getByLabelText(/^Due\b/);
            expect(input).toHaveAttribute('type', 'date');
            expect(input).toBeRequired();
            expect(input).toBeInvalid();
            expect(input).toHaveAccessibleDescription('That date is in the past');
        });
    });
});
