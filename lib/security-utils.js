// ============================================================================
// UNSC TAC-BALANCER V2 — SHARED SECURITY UTILITIES (lib/security-utils.js)
// CORS estricto, validación segura de clave admin (timingSafeEqual),
// extracción de IP y Rate Limiting en memoria a $0.
// ============================================================================

import crypto from 'node:crypto';

export const ALLOWED_ORIGINS = [
    'https://halomatch.vercel.app',
    'http://localhost:3005',
    'http://localhost:3000',
    'http://127.0.0.1:3005',
    'http://127.0.0.1:3000'
];

function isAllowedOrigin(origin) {
    if (!origin || typeof origin !== 'string') return false;
    const trimmed = origin.trim();
    if (ALLOWED_ORIGINS.includes(trimmed)) return true;
    // Permitir previews oficiales de Vercel del proyecto Halo Match
    return /^https:\/\/halo[-a-z0-9]*\.vercel\.app$/i.test(trimmed);
}

export function applyStrictCors(req, res, methods = 'GET, POST, OPTIONS', extraHeaders = '') {
    const origin = req?.headers?.origin;
    res.setHeader('Vary', 'Origin');
    if (isAllowedOrigin(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin.trim());
    }
    res.setHeader('Access-Control-Allow-Methods', methods);
    const headersList = extraHeaders
        ? `Content-Type, ${extraHeaders}`
        : 'Content-Type';
    res.setHeader('Access-Control-Allow-Headers', headersList);
}

export function extractClientIp(req) {
    if (process.env.HALO_LOCAL_PREVIEW === '1' && req?.headers?.['x-mock-ip']) {
        return String(req.headers['x-mock-ip']).trim();
    }
    const xff = req?.headers?.['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
        return xff.split(',')[0].trim();
    }
    const realIp = req?.headers?.['x-real-ip'];
    if (typeof realIp === 'string' && realIp.trim()) {
        return realIp.trim();
    }
    return String(req?.socket?.remoteAddress || 'unknown').trim();
}

const rateBuckets = new Map();
let lastCleanupAt = 0;

export function checkRateLimit(bucketName, ip, maxRequests = 15, windowMs = 60000) {
    const now = Date.now();
    if (now - lastCleanupAt > 60000) {
        lastCleanupAt = now;
        for (const [key, entry] of rateBuckets.entries()) {
            if (!entry || entry.resetAt <= now) {
                rateBuckets.delete(key);
            }
        }
    }

    const key = `${bucketName}:${String(ip || 'unknown')}`;
    const existing = rateBuckets.get(key);
    if (!existing || existing.resetAt <= now) {
        rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
        return { allowed: true, retryAfterSec: 0 };
    }

    existing.count += 1;
    if (existing.count > maxRequests) {
        const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
        return { allowed: false, retryAfterSec };
    }

    return { allowed: true, retryAfterSec: 0 };
}

export function safeEquals(aStr, bStr) {
    const a = Buffer.from(String(aStr || ''), 'utf8');
    const b = Buffer.from(String(bStr || ''), 'utf8');
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function verifyMasterAdminKey(req, candidateOverride) {
    const adminKey = String(process.env.TOURNAMENT_ADMIN_KEY || '').trim();
    if (!adminKey) return false;
    const headerKey = req?.headers?.['x-admin-key'];
    const candidate = String(
        candidateOverride !== undefined ? candidateOverride : (headerKey || '')
    ).trim();
    if (!candidate) return false;
    return safeEquals(candidate, adminKey);
}
