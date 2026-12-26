// The DOM half of tests/setup.ts, imported only where there is a DOM (a screen test file, or a .test.ts that names jsdom):
// the jest-dom matchers, and Testing Library's cleanup after each test case. A server test file runs in node, renders
// nothing, and never loads this.
import '@testing-library/jest-dom';
import { afterEach } from 'vitest';
import { cleanup, configure } from '@testing-library/react';
import { timeBudget } from './timeBudget';

// A waitFor or findBy gives up after 1 s of its own accord, coverage or not, and a busy worker pauses for longer than that
// (one red in 52,936, green on the same commit after). It is a hang guard like every other budget, so it is longer and scales
// with them. A file that needs more sets its own.
configure({ asyncUtilTimeout: timeBudget(3_000) });

// jsdom 31.1 added window.matchMedia (a 1024x768 screen that hovers with a fine pointer). The components read "no matchMedia"
// as narrow and without hover, the layout their tests assert (useMinWidth, canHover and the rest say so in their own
// comments), so the suite keeps that default: without this, every unstubbed screen test would render the wide layout and
// open hover peeks. A test that needs a screen size or hover stubs matchMedia itself, as it did before jsdom had one.
delete (window as { matchMedia?: unknown }).matchMedia;

afterEach(() => {
    cleanup();
});
