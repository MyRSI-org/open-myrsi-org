import React, { useEffect, useRef, useState } from 'react';
import apiService from '../../services/apiService';
import Modal from './ui/surface/Modal';

interface OnlyCitizensFeedItem {
    id: string;
    image_url: string;
    caption: string | null;
    credit: string | null;
    display_order: number;
    is_active: boolean;
    created_at: string;
    updated_at: string;
}

interface Props {
    onClose: () => void;
}

// The parody site's own two pinks, and the ink it writes on them: drawn content (a site inside the app), not the app's chrome, so
// no org accent re-colours it and it looks the same on both grounds. The ink is the dark console's ground, which the pill wore as
// text-ground; on the light ground that token is near-white, 3.1:1 on the pinks.
// eslint-disable-next-line myrsi/no-colour-literals -- the parody site's own colours are data
const SITE_COLOURS = { '--oc-a': '#ec4899', '--oc-b': '#d946ef', '--oc-ink': '#060a12' } as React.CSSProperties;

const BOOT_LINES = [
    { text: '$ ssh citizen@onlycitizens.empire', delay: 150 },
    { text: '> Authenticating Empire credentials...', delay: 450 },
    { text: '> Bypassing ICC signal buoys..................OK', delay: 500 },
    { text: '> Decrypting encrypted relay @ Stanton Jump Point...', delay: 550 },
    { text: '> Handshake verified. Channel secured.', delay: 450 },
    { text: '> ACCESS GRANTED. Welcome back, citizen.', delay: 350 },
];

const OnlyCitizensOverlay: React.FC<Props> = ({ onClose }) => {
    const [items, setItems] = useState<OnlyCitizensFeedItem[]>([]);
    const [loading, setLoading] = useState(true);
    const [fetchFailed, setFetchFailed] = useState(false);
    const [visibleLines, setVisibleLines] = useState(0);
    const [unlocked, setUnlocked] = useState<Set<string>>(() => new Set());
    const scrollRef = useRef<HTMLDivElement>(null);

    // Prefetch the feed immediately on mount (runs in parallel with the faux loader).
    useEffect(() => {
        let cancelled = false;
        apiService.rpc('system:get_onlycitizens_feed', {})
            .then((res: any) => {
                if (cancelled) return;
                const data = res?.data ?? res ?? [];
                setItems(Array.isArray(data) ? data : []);
            })
            .catch(() => {
                if (cancelled) return;
                setFetchFailed(true);
            });
        return () => { cancelled = true; };
    }, []);

    // Reveal boot lines one at a time, then flip to the feed. Each step
    // schedules the next on a single rolling timer (only one is ever pending),
    // so the cumulative reveal cadence matches the per-line delays exactly and
    // the cleanup only has to clear the one outstanding timeout.
    useEffect(() => {
        let timer: number;
        const step = (idx: number) => {
            if (idx < BOOT_LINES.length) {
                timer = window.setTimeout(() => {
                    setVisibleLines(idx + 1);
                    step(idx + 1);
                }, BOOT_LINES[idx].delay);
            } else {
                timer = window.setTimeout(() => setLoading(false), 400);
            }
        };
        step(0);
        return () => clearTimeout(timer);
    }, []);

    const toggleUnlock = (id: string) => {
        setUnlocked(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    };

    return (
        // The kit Modal (a native <dialog>): its role and name, focus inside it and back to the opener, Esc and the X close it.
        <Modal open onClose={onClose} size="page" title="OnlyCitizens" bodyClassName="px-0! py-0!" style={SITE_COLOURS}>
            <style>{`
                @keyframes oc-scan {
                    0% { transform: translateY(-100%); }
                    100% { transform: translateY(100%); }
                }
                @keyframes oc-blink { 50% { opacity: 0; } }
                .oc-caret::after {
                    content: '_';
                    margin-left: 2px;
                    animation: oc-blink 1s steps(2, start) infinite;
                }
                .oc-scanline::before {
                    content: '';
                    position: absolute;
                    inset: 0;
                    background: linear-gradient(180deg, transparent 0%, var(--sf-accent-soft) 50%, transparent 100%);
                    pointer-events: none;
                    animation: oc-scan 4s linear infinite;
                }
            `}</style>

            {/* Fake browser window */}
            <div className="relative w-full h-[min(calc(100dvh-200px),820px)] max-md:h-full bg-ground-2 border-t border-(--oc-a)/30 flex flex-col overflow-hidden">
                {/* Title bar */}
                <div className="shrink-0 bg-chrome border-b border-line flex items-center px-4 py-2.5 gap-2 select-none">
                    <div className="flex items-center gap-2">
                        <button
                            onClick={onClose}
                            aria-label="Close OnlyCitizens"
                            className="group w-3.5 h-3.5 rounded-full bg-risk hover:bg-risk-soft transition-colors flex items-center justify-center"
                        >
                            <i className="fa-solid fa-xmark text-[8px] text-ground opacity-0 group-hover:opacity-100"></i>
                        </button>
                        <div className="w-3.5 h-3.5 rounded-full bg-warn/60"></div>
                        <div className="w-3.5 h-3.5 rounded-full bg-ok/60"></div>
                    </div>
                    <div className="flex-1 mx-4 flex items-center">
                        <div className="flex-1 flex items-center gap-2 bg-well border border-line-2 rounded-sm px-3 py-1 text-xs font-mono text-mute">
                            <i className="fa-solid fa-lock text-[10px] text-ok"></i>
                            <span className="truncate">https://onlycitizens.empire/feed</span>
                        </div>
                    </div>
                    <div className="hidden sm:flex items-center gap-3 text-dim text-xs">
                        <i className="fa-solid fa-rotate-right"></i>
                        <i className="fa-solid fa-ellipsis-vertical"></i>
                    </div>
                </div>

                {/* Tab row */}
                <div className="shrink-0 bg-ground-2 border-b border-line-2 flex items-center px-3">
                    <div className="flex items-center gap-2 px-3 py-1.5 border-t-2 border-(--oc-a) bg-panel rounded-t text-xs">
                        <i className="fa-solid fa-lock text-(--oc-a)"></i>
                        <span className="text-ink-2 font-medium">OnlyCitizens: Encrypted Empire Network</span>
                        <i className="fa-solid fa-xmark text-dim ml-2"></i>
                    </div>
                </div>

                {/* Content */}
                <div className="flex-1 relative overflow-hidden bg-ground-2">
                    <div ref={scrollRef} className="absolute inset-0 overflow-y-auto">
                    {loading ? (
                        <div className="min-h-full flex items-center justify-center px-6 py-10 font-mono text-sm md:text-base">
                            <div className="w-full max-w-2xl">
                                <div className="mb-4 text-ok text-xs opacity-[max(0.8,var(--sf-hush))] tracking-widest uppercase">
                                    EMPIRE SECURE CONNECTION
                                </div>
                                <div className="space-y-2">
                                    {BOOT_LINES.slice(0, visibleLines).map((line, i) => (
                                        <div
                                            key={line.text}
                                            className={`${i === visibleLines - 1 ? 'oc-caret' : ''} ${line.text.startsWith('>') ? 'text-ok' : 'text-mute'}`}
                                        >
                                            {line.text}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </div>
                    ) : (
                        <div className="min-h-full">
                            {/* Faux profile banner */}
                            <div className="relative h-36 md:h-48 bg-linear-to-br from-(--oc-a)/30 via-(--oc-b)/20 to-accent/30 border-b border-(--oc-a)/20">
                                <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,var(--oc-a),transparent_60%)] opacity-25"></div>
                            </div>
                            <div className="px-4 md:px-8 -mt-12 md:-mt-16 relative">
                                <div className="flex items-end gap-4">
                                    <div className="w-24 h-24 md:w-32 md:h-32 rounded-full bg-panel border-4 border-ground-2 flex items-center justify-center shadow-xl shadow-(color:--oc-a)/20">
                                        <i className="fa-solid fa-user-astronaut text-4xl md:text-5xl text-(--oc-a)"></i>
                                    </div>
                                    <div className="pb-2 md:pb-3">
                                        <div className="flex items-center gap-2">
                                            <h1 className="text-xl md:text-2xl font-bold text-ink tracking-tight">OnlyCitizens</h1>
                                            <i className="fa-solid fa-certificate text-accent text-sm" title="Verified Citizen"></i>
                                        </div>
                                        <p className="text-xs md:text-sm text-mute font-mono">@onlycitizens · Empire Verified</p>
                                    </div>
                                </div>
                                <div className="mt-3 text-sm text-ink-2 max-w-xl">
                                    Exclusive cuts from the 'Verse. Tips accepted in aUEC. 🔒 Subscribe-only content below, citizen.
                                </div>
                                <div className="mt-4 flex items-center gap-4 text-xs text-mute border-b border-line-2 pb-4">
                                    <span><b className="text-ink">{items.length}</b> Posts</span>
                                    <span><b className="text-ink">1.2M</b> Likes</span>
                                    <span><b className="text-ink">42</b> Subscribers</span>
                                    <span className="ml-auto flex items-center gap-1 text-ok">
                                        <i className="fa-solid fa-circle text-[6px]"></i> Online now
                                    </span>
                                </div>
                            </div>

                            {/* Feed */}
                            <div className="px-4 md:px-8 py-6">
                                {fetchFailed ? (
                                    <EmptyState title="Signal lost." subtitle="The relay dropped. Try again in a moment, citizen." />
                                ) : items.length === 0 ? (
                                    <EmptyState title="The feed is quiet tonight, citizen." subtitle="Check back after the next jump." />
                                ) : (
                                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                                        {items.map(item => (
                                            <FeedCard
                                                key={item.id}
                                                item={item}
                                                unlocked={unlocked.has(item.id)}
                                                onToggle={() => toggleUnlock(item.id)}
                                            />
                                        ))}
                                    </div>
                                )}
                            </div>

                            <div className="text-center text-[10px] text-dim pb-6 font-mono tracking-widest uppercase">
                                Curated by Command · For citizens only
                            </div>
                        </div>
                    )}
                    </div>
                    <div aria-hidden className="absolute inset-0 oc-scanline pointer-events-none"></div>
                </div>
            </div>
        </Modal>
    );
};

/** One post of the feed (exported for tests/lightShell.test.ts, which measures its pill's ink on both grounds). */
export const FeedCard: React.FC<{
    item: OnlyCitizensFeedItem;
    unlocked: boolean;
    onToggle: () => void;
}> = ({ item, unlocked, onToggle }) => {
    const [imgFailed, setImgFailed] = useState(false);
    const [likeCount] = useState(() => Math.floor(120 + Math.random() * 880));
    const [commentCount] = useState(() => Math.floor(3 + Math.random() * 40));
    return (
        <div className="group rounded-lg bg-panel border border-line overflow-hidden hover:border-(--oc-a)/40 transition-colors">
            <button
                type="button"
                onClick={onToggle}
                className="relative block w-full aspect-4/5 overflow-hidden focus:outline-hidden"
                aria-label={unlocked ? 'Blur image again' : 'Unlock image'}
            >
                {imgFailed ? (
                    <div className="absolute inset-0 flex items-center justify-center bg-panel text-dim text-xs font-mono">
                        <i className="fa-solid fa-image-slash mr-2"></i> image unavailable
                    </div>
                ) : (
                    <img
                        src={item.image_url}
                        alt={item.caption || 'OnlyCitizens post'}
                        loading="lazy"
                        onError={() => setImgFailed(true)}
                        className={`absolute inset-0 w-full h-full object-cover transition-all duration-500 ${unlocked ? 'blur-0 scale-100' : 'blur-xl scale-110'}`}
                    />
                )}
                {!unlocked && !imgFailed && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center bg-ground/40 group-hover:bg-ground/25 transition-colors">
                        <div className="px-4 py-2 rounded-full bg-linear-to-r from-(--oc-a) to-(--oc-b) text-(--oc-ink) text-xs font-bold tracking-wider shadow-lg shadow-(color:--oc-a)/30">
                            <i className="fa-solid fa-lock mr-2"></i>UNLOCK FOR 5 aUEC
                        </div>
                        <div className="mt-2 text-[10px] text-ink-2 font-mono">click to reveal</div>
                    </div>
                )}
            </button>
            <div className="p-3">
                {item.caption && (
                    <p className="text-sm text-ink-2 leading-snug line-clamp-3">{item.caption}</p>
                )}
                <div className="mt-2 flex items-center justify-between text-xs text-mute">
                    <div className="flex items-center gap-3">
                        <span className="flex items-center gap-1 group-hover:text-(--oc-a) transition-colors">
                            <i className="fa-solid fa-heart"></i> {likeCount}
                        </span>
                        <span className="flex items-center gap-1">
                            <i className="fa-solid fa-comment"></i> {commentCount}
                        </span>
                        <span className="flex items-center gap-1 text-ok">
                            <i className="fa-solid fa-sack-dollar"></i> tip
                        </span>
                    </div>
                    {item.credit && (
                        <span className="text-dim truncate max-w-[40%]" title={item.credit}>via {item.credit}</span>
                    )}
                </div>
            </div>
        </div>
    );
};

const EmptyState: React.FC<{ title: string; subtitle: string }> = ({ title, subtitle }) => (
    <div className="py-20 text-center">
        <i className="fa-solid fa-satellite-dish text-5xl text-trace mb-4"></i>
        <h3 className="text-lg font-bold text-ink-2">{title}</h3>
        <p className="text-sm text-mute mt-1">{subtitle}</p>
    </div>
);

export default OnlyCitizensOverlay;
