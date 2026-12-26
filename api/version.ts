import { Request, Response } from 'express';
import { DEPLOY_ID } from '../lib/deployId.js';

// GET /api/version — lightweight, public, no-DB build-version probe.
//
// The client polls this and compares the returned buildId against the
// window.__BUILD_ID__ injected into the HTML it loaded (api/index.ts). On drift it
// surfaces a dismissible "a new version is available — reload" banner, so a
// redeploy is announced gracefully instead of first appearing as a stale
// lazy-chunk 404 → red ErrorBoundary. No auth, no DB, no PII — just the id.
export default function handler(_req: Request, res: Response) {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('CDN-Cache-Control', 'no-store');
    return res.json({ buildId: DEPLOY_ID });
}
