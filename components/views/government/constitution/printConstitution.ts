/**
 * The constitution's printable view. The read-only document the page draws (the wiki editor's own rendering, sanitised
 * when it was saved) is set alone on a clean page: the government's name, "Constitution", the text in the serif, black on
 * white (the system's Canvas colours, so print stays print), and printed from a frame that leaves nothing behind. No app
 * chrome, no buttons.
 */

const escapeHtml = (s: string): string => s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Script, inline handlers and frames never reach the print page, whatever the document held. */
export function stripActive(html: string): string {
    return html
        .replace(/<\s*(script|iframe|object|embed|style)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
        .replace(/<\s*(script|iframe|object|embed|link|meta|base)\b[^>]*>/gi, '')
        .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/\s(href|src)\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '');
}

/** The print page: a whole HTML document holding only the constitution. */
export function constitutionPrintHtml(governmentName: string, bodyHtml: string): string {
    // An org that never named its government: the document is headed by what it is.
    const name = escapeHtml(governmentName.trim());
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${name ? `${name} · ` : ''}Constitution</title>
<style>
  :root { color-scheme: light; }
  @page { margin: 22mm 20mm; }
  html, body { background: Canvas; color: CanvasText; }
  body { margin: 0 auto; max-width: 680px; padding: 24px; font-family: 'Newsreader', Georgia, 'Times New Roman', serif; font-size: 12pt; line-height: 1.6; }
  header { border-bottom: 1px solid GrayText; margin-bottom: 18pt; padding-bottom: 10pt; }
  header p { margin: 0; font-family: system-ui, sans-serif; font-size: 9pt; letter-spacing: 0.14em; text-transform: uppercase; color: GrayText; }
  header h1 { margin: 4pt 0 0; font-size: 22pt; font-weight: 600; line-height: 1.2; }
  h1, h2, h3 { break-after: avoid; }
  h2 { font-size: 15pt; margin: 16pt 0 6pt; }
  h3 { font-size: 13pt; margin: 12pt 0 4pt; }
  p, li { orphans: 3; widows: 3; }
  img { max-width: 100%; break-inside: avoid; }
  blockquote { margin: 10pt 0; padding-left: 12pt; border-left: 2px solid GrayText; }
  table { border-collapse: collapse; width: 100%; }
  td, th { border: 1px solid GrayText; padding: 4pt 6pt; }
  a { color: CanvasText; }
</style>
</head>
<body>
<header>${name ? `<p>Constitution</p><h1>${name}</h1>` : '<h1>Constitution</h1>'}</header>
<main>${stripActive(bodyHtml)}</main>
</body>
</html>`;
}

/**
 * Print the document from a hidden frame, then take the frame away. The frame is SANDBOXED: same origin (so this page can
 * call its print) and modals (print is one), never scripts, forms, popups or navigation, so nothing in the document can run
 * whatever the regex above missed.
 */
export const PRINT_FRAME_SANDBOX = 'allow-same-origin allow-modals';

export function printConstitution(governmentName: string, bodyHtml: string): void {
    if (typeof document === 'undefined') return;
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('tabindex', '-1');
    frame.title = 'Constitution, for printing';
    frame.setAttribute('sandbox', PRINT_FRAME_SANDBOX);
    frame.style.position = 'fixed';
    frame.style.right = '0';
    frame.style.bottom = '0';
    frame.style.width = '0';
    frame.style.height = '0';
    frame.style.border = '0';
    frame.onload = () => {
        const win = frame.contentWindow;
        try {
            win?.focus();
            win?.print();
        } finally {
            window.setTimeout(() => frame.remove(), 60_000);
        }
    };
    frame.srcdoc = constitutionPrintHtml(governmentName, bodyHtml);
    document.body.appendChild(frame);
}
