import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import PageBar from '../components/shared/ui/surface/PageBar';

// Three places the report's picture was handed words it must not carry. A crumb naming a client (the client's record, a
// request opened from it) is a name (rule 2); the rail tip's count is a shape, never chrome words; a classified operation on
// Home's Tonight ribbon and its Next up line is a block (rule 1).

afterEach(cleanup);
const src = (rel: string) => readFileSync(path.resolve(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n');

describe('the picture marks on the shell', () => {
    it('a crumb that names a person is drawn as a name; a plain crumb carries no mark', () => {
        render(<PageBar crumbs={[{ label: 'Vex Grady', member: 42, onClick: () => undefined }, { label: 'Rescue · Hurston' }]} />);
        const name = screen.getByText('Vex Grady');
        expect(name.closest('[data-capture="name"]')).toHaveAttribute('data-capture-member', '42');
        expect(screen.getByText('Rescue · Hurston').closest('[data-capture]')).toBeNull();
    });

    it("the client's record names them in its crumb, and a request opened from it carries the mark through", () => {
        expect(src('components/views/admin/console/people/ClientsPage.tsx')).toContain('name={client.name} nameMemberId={client.id}');
        expect(src('components/views/admin/console/people/ClientsPage.tsx')).toContain('requestOrigin={{ label: client.name, memberId: client.id }}');
        expect(src('components/views/admin/console/shell/ConsoleRecord.tsx')).toContain('{ label: name, member: nameMemberId }');
        expect(src('contexts/NavigationContext.tsx')).toContain('requestBackMemberId: liveRequestOrigin?.memberId ?? null,');
        expect(src('DashboardApp.tsx')).toContain('backMemberId={requestBackMemberId}');
        expect(src('components/views/operations/ServiceRequestDetailView.tsx')).toContain('...(backLabel !== null && backMemberId !== null ? { member: backMemberId } : {})');
    });

    it("the rail tip's count is a shape inside its kept words", () => {
        expect(src('components/layout/Sidebar.tsx')).toContain('<span className="tabular-nums" {...SHAPES_MARK}>{count}</span>');
    });

    it("a classified operation on Tonight is a block, and Home itself names no operation (Next up went with the empty Action required)", () => {
        expect(src('components/views/home/TonightRibbon.tsx')).toMatch(/data-testid="tonight-op"\n[^\n]*\n\s*\{\.\.\.\(isClassifiedOperation\(op\) \? CLASSIFIED_MARK : \{\}\)\}/);
        expect(src('components/views/home/MemberHome.tsx')).not.toMatch(/useOperations|nextUpOperation|needs-you-next/);
    });
});
