// What the setup page looks like: the rings on one side, a ring for each step, and the card of the step on the other. No file of the app
// and no other site is needed: the letters come from this server's own build (lib/setup/door.ts) and the page reads well without them.

export const STYLE = `
@font-face{font-family:SG;font-weight:400;font-display:swap;src:url(/setup/font-400) format("woff2")}
@font-face{font-family:SG;font-weight:500;font-display:swap;src:url(/setup/font-500) format("woff2")}
@font-face{font-family:SG;font-weight:700;font-display:swap;src:url(/setup/font-700) format("woff2")}
:root{color-scheme:light dark;--bg:#eef2f7;--side:#e3eaf3;--card:#fff;--well:#f4f7fb;--ink:#0f1a2b;--soft:#4b5a74;--dim:#5a6983;--line:#d5deea;--acc:#0369a1;--fill:#0369a1;--on:#fff;--good:#15803d;--bad:#b3261e;--ring:rgba(20,70,120,.16);--wash:rgba(2,132,199,.16);--shade:rgba(30,60,100,.14)}
@media (prefers-color-scheme:dark){:root{--bg:#05080f;--side:#0a101d;--card:#0b1220;--well:#070c16;--ink:#e9eef8;--soft:#a0aec6;--dim:#7d8ba5;--line:#1f2c42;--acc:#38bdf8;--fill:#38bdf8;--on:#04121d;--good:#4ade80;--bad:#ff9a92;--ring:rgba(120,170,220,.16);--wash:rgba(14,165,233,.2);--shade:rgba(0,0,0,.4)}}
*{box-sizing:border-box}
html,body{height:100%}
html{scroll-padding-bottom:180px}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 SG,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-text-size-adjust:100%}
/* The rings have one size whatever the window or the step; the card's side takes the rest. */
main{min-height:100%;display:grid;grid-template-columns:460px minmax(0,1fr)}
.side{position:sticky;top:0;height:100vh;height:100dvh;overflow:hidden;background:radial-gradient(620px 700px at 0 0,var(--wash),transparent 70%),var(--side);border-right:1px solid var(--line)}
.side svg{position:absolute;left:0;top:calc(50% - 400px);width:460px;height:800px;overflow:visible}
.ring{fill:none;stroke:var(--ring);stroke-width:1.3;transition:stroke .6s}
.ring.far{opacity:.45}
.ring.done{stroke:var(--acc);stroke-opacity:.55}
.ring.now{stroke:var(--acc);stroke-width:2.2;stroke-dasharray:5 7;animation:turn 70s linear infinite}
.ring,.sweep{transform-origin:96px 400px}
.dot{fill:var(--side);stroke:var(--dim);stroke-width:1.5;transition:fill .6s}
.dot.done{fill:var(--good);stroke:none}.dot.now{fill:var(--acc);stroke:none}
.name{font-size:16px;font-weight:500;fill:var(--soft);paint-order:stroke;stroke:var(--side);stroke-width:7px;stroke-linejoin:round;transition:fill .6s}
.name.done,.name.now{fill:var(--ink)}.name.now{font-weight:700}
.sweep{opacity:0;transition:opacity .8s;animation:turn 5s linear infinite;animation-play-state:paused}
.busy .sweep{opacity:1;animation-play-state:running}
.gone{display:none}
@keyframes turn{to{transform:rotate(360deg)}}
.stage{display:flex;align-items:center;justify-content:center;padding:32px;min-width:0}
.card{width:100%;max-width:540px;background:var(--card);border:1px solid var(--line);border-color:color-mix(in srgb,var(--acc) 24%,var(--line));border-radius:16px;padding:28px;box-shadow:0 24px 80px var(--shade)}
.card.fresh>*{animation:rise .35s ease-out both}
@keyframes rise{from{opacity:0;transform:translateY(8px)}}
.step{font-size:12px;font-weight:500;line-height:1;letter-spacing:.14em;text-transform:uppercase;color:var(--acc);margin:0 0 12px}
h1{font-size:25px;font-weight:700;line-height:1.2;letter-spacing:-.015em;margin:0 0 10px;overflow-wrap:anywhere}
p{margin:0 0 14px;color:var(--soft);overflow-wrap:anywhere}
.soft{color:var(--dim);font-size:14px}
button{font:inherit;font-weight:500;min-height:46px;padding:10px 20px;border-radius:10px;border:1px solid var(--fill);background:var(--fill);color:var(--on);cursor:pointer;max-width:100%}
button:hover{filter:brightness(1.08)}button:disabled{opacity:.6;cursor:default}
button.quiet{background:transparent;border-color:var(--line);color:var(--ink)}
button.discord{background:#5865f2;border-color:#5865f2;color:#fff}
h1:focus{outline:none}
button:focus-visible,input:focus-visible,textarea:focus-visible,summary:focus-visible{outline:3px solid var(--acc);outline-offset:2px}
.row{display:flex;flex-wrap:wrap;gap:10px;margin:18px 0 0}.row+p{margin-top:16px}.card>p:last-child{margin-bottom:0}
/* On a long step the page scrolls and what to press stays in sight. */
.foot{position:sticky;bottom:0;margin:18px -28px -28px;padding:14px 28px 22px;background:var(--card);border-top:1px solid var(--line);border-radius:0 0 15px 15px}
.foot .tick{margin-top:0}.foot .bad{margin-top:12px}.foot .row{margin-top:14px}.foot>.row:first-child{margin-top:0}
.how{list-style:none;counter-reset:n;margin:0 0 14px;padding:0}
.how li{counter-increment:n;display:flex;gap:12px;padding:5px 0;overflow-wrap:anywhere}
.how li:before{content:counter(n);flex:none;width:24px;height:24px;border:1px solid var(--line);border-radius:50%;text-align:center;font-size:13px;font-weight:500;line-height:22px;color:var(--acc)}
textarea,.terms{width:100%;background:var(--well);border:1px solid var(--line);border-radius:10px;padding:14px}
textarea{display:block;height:150px;resize:vertical;color:var(--soft);font:13px/1.6 ui-monospace,Consolas,monospace}
.terms{font-size:14px;color:var(--soft)}
.terms p{margin:0 0 10px}.terms h2{font-size:15px;line-height:1.35;margin:18px 0 6px;color:var(--ink)}.terms h2:first-child{margin-top:0}.terms b{font-weight:700;color:var(--ink)}
.terms .quote{border-left:3px solid var(--line);padding-left:12px}
.fact{display:flex;gap:14px;padding:12px 0;border-bottom:1px solid var(--line)}
.fact svg{flex:none;width:21px;height:21px;margin-top:2px;fill:none;stroke:var(--acc);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.fact b{display:block;font-weight:500}.fact span{display:block;color:var(--soft);font-size:14px}
input[type=text]{font:500 19px/1.4 ui-monospace,Consolas,monospace;letter-spacing:.12em;text-align:center;width:100%;min-height:56px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--well);color:var(--ink);text-transform:uppercase}
input::placeholder{color:var(--dim);opacity:1}
label.tick{display:flex;gap:12px;align-items:flex-start;margin:16px 0 0;padding:12px 14px;border:1px solid var(--line);border-radius:10px;background:var(--well);cursor:pointer}
label.tick input{width:22px;height:22px;margin:1px 0 0;flex:none;accent-color:var(--fill)}
.bad,.good{border:1px solid;border-radius:10px;padding:12px 14px;margin:14px 0 0;background:var(--well);color:var(--ink);white-space:pre-line}
.bad+p{margin-top:14px}.bad{border-color:var(--bad)}.good{border-color:var(--good);margin:0 0 14px}
details{margin-top:18px;border-top:1px solid var(--line);padding-top:14px}summary{cursor:pointer;font-weight:500}details p{margin-top:10px}
.parts,.notes{list-style:none;margin:0;padding:0}
.parts li{display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-bottom:1px solid var(--line);font-size:15px}
.parts b{font-weight:500;font-size:13px;white-space:nowrap;color:var(--dim)}.parts .done{color:var(--good)}.parts .doing{color:var(--acc)}.parts .failed{color:var(--bad)}
.notes{border-top:1px solid var(--line)}
.notes+.how{margin-top:18px}
.notes li{padding:11px 0;border-bottom:1px solid var(--line);font-size:15px;color:var(--soft);overflow-wrap:anywhere}
.bar{height:5px;border-radius:9px;background:var(--line);overflow:hidden;margin:18px 0}
.bar i{display:block;height:100%;width:35%;border-radius:9px;background:var(--acc);animation:go 1.6s ease-in-out infinite}
@keyframes go{0%{transform:translateX(-100%)}100%{transform:translateX(290%)}}
@media (max-width:1000px){
main{display:block}
.side{position:relative;height:132px;border-right:0;border-bottom:1px solid var(--line)}
.side svg{left:calc(50% - 96px);top:-334px}
.dot,.name{display:none}
.stage{padding:20px 16px 48px}
.card{padding:20px}
.foot{margin:18px -20px -20px;padding:12px 20px 16px}
}
@media (max-height:480px){.foot{position:static}html{scroll-padding-bottom:0}}
@media (prefers-reduced-motion:reduce){*,.ring.now,.sweep{animation:none!important;transition:none!important}.bar i{width:100%}}
`;

const MOST_STEPS = 7;
const each = (draw: (i: number) => string): string => Array.from({ length: MOST_STEPS }, (_, i) => draw(i)).join('');

/** Drawn whole and empty: the page's script gives each ring its size, its place and its name. Only for the eye; the card says the step. */
export const RINGS = `<div class="side" id="side" aria-hidden="true"><svg viewBox="0 0 460 800">
<defs>
<linearGradient id="beam" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="var(--acc)" stop-opacity="0"/><stop offset="1" stop-color="var(--acc)" stop-opacity=".24"/></linearGradient>
<linearGradient id="face" x1=".33" y1=".03" x2=".67" y2=".97"><stop offset="0" stop-color="#2eb4ec"/><stop offset="1" stop-color="#1173ad"/></linearGradient>
</defs>
<path class="sweep" d="M96 400L96 110A290 290 0 0 1 301 195Z" fill="url(#beam)"/>
${[350, 420, 500, 590, 690].map((r) => `<circle class="ring far" cx="96" cy="400" r="${r}"/>`).join('')}
${each((i) => `<circle class="ring step-ring" cx="96" cy="400" r="${78 + (i * 212) / 6}"/>`)}
${each(() => '<text class="name gone"></text>')}
${each(() => '<circle class="dot gone" r="5"/>')}
<g transform="translate(66 370) scale(.6)"><rect width="100" height="100" rx="22" fill="url(#face)"/><g transform="translate(50 50) scale(.758) translate(-50 -49)" fill="none" stroke="#04121c" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"><polygon points="50,20 79,34 50,49 21,34" fill="#04121c"/><polyline points="21,49 50,64 79,49"/><polyline points="21,64 50,79 79,64"/></g></g>
</svg></div>`;

const icon = (name: string, d: string): string => `<svg id="icon-${name}" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
/** Copied into the card by the page's script, which writes no markup of its own. */
export const ICONS = `<div hidden>${icon('copy', 'M9 9h11v11H9zM5 15H4V4h11v1')}${icon('save', 'M12 3v12m0 0l-4-4m4 4l4-4M4 20h16')}${icon('code', 'M8 6l-5 6 5 6M17 6l5 6-5 6')}${icon('back', 'M9 7L4 12l5 5M4 12h11a4 4 0 010 8h-2')}</div>`;
