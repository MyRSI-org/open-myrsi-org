import React, { useId } from 'react';
import DOMPurify from 'dompurify';
import parse from 'html-react-parser';
import { useConfig } from '../../../contexts/ConfigContext';
import HelpFrame from './HelpFrame';
import PageBody from '../../shared/ui/surface/PageBody';
import { ReadFailed, SkeletonRows } from '../../shared/ui';
import { useTermsOfService } from './termsModel';

const DEFAULT_TOS_CONTENT = `
<h2>1. Introduction to Services</h2>
<p>These Terms of Service ("Terms") create an agreement between <strong>you (the "Client")</strong> and <strong>the Organisation</strong>.</p>
<p>By submitting a request through the Operations Portal, the Client acknowledges and accepts these Terms.</p>
<p>We provide the following service categories:</p>
<ul>
<li><strong>Security:</strong> escort, overwatch, deterrence, patrol, asset protection</li>
<li><strong>Rescue:</strong> personnel recovery, medical support, extraction from hazardous environments</li>
<li><strong>Logistics:</strong> cargo transport, delivery, supply chain assistance, lawful salvage recovery</li>
</ul>
<p>All operations are conducted <strong>in-game only</strong> within the <strong>LIVE</strong> PU environment.</p>

<h2>2. Availability and Response</h2>
<p>We operate on an <strong>on-duty personnel model</strong>. Response times may vary based on member availability.</p>
<p>We <strong>cannot guarantee</strong> immediate response or successful completion of any requested task.</p>

<h2>3. Limitations of Liability</h2>
<p>To the fullest extent permitted under UEE Civil Code, the Organisation is <strong>not liable</strong> for loss of ships, vehicles, equipment, or in-game currency.</p>
`;

/**
 * The org's terms for its clients: a page of Help (its tab). They are the org's own terms for the clients it serves, so the page says whose they are in its title and one line. The
 * org's own words (Admin, Terms) or the default ones, on one reading column; the page scrolls at the window's edge.
 */
const TermsOfServiceView: React.FC = () => {
    const { brandingConfig } = useConfig();
    const named = brandingConfig.name?.trim() || null;
    const title = named !== null ? `${named} terms for clients` : 'Terms for clients';
    const titleId = useId();
    // For a viewer whose settings left the text behind it is read as the page opens (subset=terms_of_service). Until it lands the
    // column is a skeleton; a failed read says so with Try again, never the default terms in the org's place. A Client's and a
    // branding editor's settings carry the text (termsRideWithSettings): drawn from there, nothing read.
    const bundled = typeof brandingConfig.termsOfService === 'string' ? brandingConfig.termsOfService : null;
    const read = useTermsOfService(bundled === null);
    const terms = bundled ?? (read.state.status === 'ok' ? read.state.data : null);
    // An org that wrote no terms shows MyRSI's default ones, and the line says so: never "Published by" the org.
    const own = terms !== null && terms.trim() !== '';
    const tosContent = own ? terms : DEFAULT_TOS_CONTENT;

    return (
        <HelpFrame tab="tos">
            <div className="min-h-0 flex-1 overflow-y-auto" data-page-scroll="">
                <PageBody width="read" className="py-4 sm:py-6 lg:py-8">
                    <article aria-labelledby={titleId} className="rounded-xl border border-line bg-panel p-5 sm:p-8 md:p-10">
                        <header className="mb-6 border-b border-line-2 pb-4">
                            <h2 id={titleId} className="m-0 text-[20px] font-semibold leading-tight tracking-[-0.01em] text-accent md:text-[24px]">{title}</h2>
                            {terms !== null && (
                                <p className="m-0 mt-2 text-[13.5px] leading-relaxed text-mute" data-tos-publisher="">
                                    {own
                                        ? `Published by ${named ?? 'this organisation'} for its clients.`
                                        : `${named ?? 'This organisation'} has not written its own terms, so these are MyRSI's default terms for clients.`}
                                </p>
                            )}
                        </header>
                        {terms !== null ? (
                            <div className="wiki-editor-content tos-content max-w-none">
                                {parse(DOMPurify.sanitize(tosContent))}
                            </div>
                        ) : read.state.status === 'unavailable' ? (
                            <ReadFailed what="the terms for clients" onRetry={read.reload} data-testid="tos-read-failed" />
                        ) : (
                            <SkeletonRows rows={6} ragged bar="h-3" label="Reading the terms for clients" data-testid="tos-reading" />
                        )}
                    </article>
                </PageBody>
            </div>
        </HelpFrame>
    );
};

export default TermsOfServiceView;
