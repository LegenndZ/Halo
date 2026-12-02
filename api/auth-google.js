// ============================================================================
// UNSC TAC-BALANCER V2 — VERCEL SERVERLESS FUNCTION (api/auth-google.js)
// Identidad Spartan con Google Identity Services (100% opcional):
//   - GET  : estado de configuración Google, sesión HttpOnly y perfil Spartan
//   - POST : google_signin, claim_gamertag (Ley 1581 + medallas),
//            save_coach_history (máx 10), logout
//   - Persiste SOLO en communityHubData/userProfiles (nunca toca mainRoster)
// ============================================================================

import crypto from 'node:crypto';
import {
    applyStrictCors,
    extractClientIp,
    checkRateLimit,
    safeEquals,
    GOOGLE_SESSION_COOKIE_NAME,
    signGoogleSessionPayload,
    verifyGoogleSessionToken,
    parseCookies,
    readGoogleSessionFromReq
} from '../lib/security-utils.js';

const FIRESTORE_BASE = 'https://firestore.googleapis.com/v1/projects/halomatch-d9240/databases/(default)/documents/artifacts/halomatch-d9240/public/data';
const USER_PROFILES_DOC_URL = `${FIRESTORE_BASE}/communityHubData/userProfiles`;
const SEASON_STATS_DOC_URL = `${FIRESTORE_BASE}/communityHubData/seasonStats`;
const HOF_DOC_URL = `${FIRESTORE_BASE}/hallOfFameData/mainBoard`;
const WINNERS_COL_URL = `${FIRESTORE_BASE}/tournamentWinners`;

export const SESSION_COOKIE_NAME = GOOGLE_SESSION_COOKIE_NAME;
const DISCORD_STATE_COOKIE_NAME = 'halo_discord_state';
const SESSION_MAX_AGE_SEC = 2592000; // 30 días
const DISCORD_STATE_MAX_AGE_SEC = 600; // 10 minutos
const MAX_COACH_HISTORY = 10;

function toFirestoreValue(val) {
    if (val === null || val === undefined) return { nullValue: null };
    if (typeof val === 'boolean') return { booleanValue: val };
    if (typeof val === 'number') {
        if (Number.isInteger(val)) return { integerValue: String(val) };
        return { doubleValue: val };
    }
    if (typeof val === 'string') return { stringValue: val };
    if (Array.isArray(val)) return { arrayValue: { values: val.map(toFirestoreValue) } };
    if (typeof val === 'object') {
        const fields = {};
        for (const [k, v] of Object.entries(val)) {
            if (v !== undefined) fields[k] = toFirestoreValue(v);
        }
        return { mapValue: { fields } };
    }
    return { stringValue: String(val) };
}

function fromFirestoreValue(v) {
    if (!v || typeof v !== 'object') return null;
    if ('nullValue' in v) return null;
    if ('booleanValue' in v) return v.booleanValue;
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('stringValue' in v) return v.stringValue;
    if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFirestoreValue);
    if ('mapValue' in v) {
        const out = {};
        for (const [k, val] of Object.entries(v.mapValue.fields || {})) {
            out[k] = fromFirestoreValue(val);
        }
        return out;
    }
    return null;
}

export const verifySessionToken = verifyGoogleSessionToken;
export { parseCookies };
export function getSessionUserFromReq(req) {
    return readGoogleSessionFromReq(req);
}

function isSecureCookieEnv(req) {
    if (process.env.VERCEL === '1' || process.env.NODE_ENV === 'production') return true;
    const proto = String(req?.headers?.['x-forwarded-proto'] || '').toLowerCase();
    return proto === 'https';
}

function buildCookie(name, value, req, maxAgeSec, expired = false) {
    const parts = [
        `${name}=${encodeURIComponent(value)}`,
        'HttpOnly',
        'Path=/',
        'SameSite=Lax',
        `Max-Age=${expired ? 0 : maxAgeSec}`
    ];
    if (expired) parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    if (isSecureCookieEnv(req)) parts.push('Secure');
    return parts.join('; ');
}

function appendSetCookie(res, cookieStr) {
    const prev = res.getHeader('Set-Cookie');
    if (!prev) {
        res.setHeader('Set-Cookie', cookieStr);
    } else if (Array.isArray(prev)) {
        res.setHeader('Set-Cookie', [...prev, cookieStr]);
    } else {
        res.setHeader('Set-Cookie', [prev, cookieStr]);
    }
}

function setSessionCookie(req, res, token) {
    appendSetCookie(res, buildCookie(SESSION_COOKIE_NAME, token, req, SESSION_MAX_AGE_SEC, false));
}

function clearSessionCookie(req, res) {
    appendSetCookie(res, buildCookie(SESSION_COOKIE_NAME, '', req, 0, true));
}

function extractQueryParam(req, name) {
    if (req?.query && req.query[name] !== undefined) {
        return String(req.query[name]);
    }
    try {
        const rawUrl = String(req?.url || '');
        const idx = rawUrl.indexOf('?');
        if (idx === -1) return '';
        const params = new URLSearchParams(rawUrl.slice(idx + 1));
        return params.get(name) || '';
    } catch {
        return '';
    }
}

function resolveTrustedOrigin(req) {
    const hostRaw = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').trim().toLowerCase();
    if (hostRaw === 'localhost:3005' || hostRaw === '127.0.0.1:3005' || hostRaw === 'localhost:3000' || hostRaw === '127.0.0.1:3000') {
        return `http://${hostRaw}`;
    }
    if (hostRaw === 'halomatch.vercel.app' || /^halo[-a-z0-9]*\.vercel\.app$/i.test(hostRaw)) {
        return `https://${hostRaw}`;
    }
    return 'https://halomatch.vercel.app';
}

function redirect302(res, location) {
    res.setHeader('Location', location);
    return res.status(302).end();
}

function normalizeGamertag(raw) {
    return String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 36);
}

function getColombiaDateLabel(ms = Date.now()) {
    return new Intl.DateTimeFormat('es-CO', {
        timeZone: 'America/Bogota',
        year: 'numeric',
        month: 'short',
        day: '2-digit'
    }).format(new Date(ms));
}

async function readUserProfilesStore() {
    const res = await fetch(`${USER_PROFILES_DOC_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (res.status === 404) {
        return { profiles: {}, gamertagIndex: {} };
    }
    if (!res.ok) {
        throw new Error(`Firestore read userProfiles failed (${res.status})`);
    }
    const json = await res.json();
    const parsed = json && json.fields ? fromFirestoreValue({ mapValue: { fields: json.fields } }) : null;
    return {
        profiles: parsed && parsed.profiles && typeof parsed.profiles === 'object' ? parsed.profiles : {},
        gamertagIndex: parsed && parsed.gamertagIndex && typeof parsed.gamertagIndex === 'object' ? parsed.gamertagIndex : {}
    };
}

async function writeUserProfilesStore(store) {
    const payload = {
        profiles: store.profiles || {},
        gamertagIndex: store.gamertagIndex || {},
        updatedAt: Date.now()
    };
    const res = await fetch(USER_PROFILES_DOC_URL, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: toFirestoreValue(payload).mapValue.fields })
    });
    if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Firestore write userProfiles failed (${res.status}): ${errText}`);
    }
}

function collectStringsDeep(obj, out = []) {
    if (!obj) return out;
    if (typeof obj === 'string') {
        out.push(obj.trim().toLowerCase());
        return out;
    }
    if (Array.isArray(obj)) {
        for (const item of obj) collectStringsDeep(item, out);
        return out;
    }
    if (typeof obj === 'object') {
        for (const val of Object.values(obj)) collectStringsDeep(val, out);
    }
    return out;
}

async function computeAutomaticBadges(gamertag) {
    const gtLower = normalizeGamertag(gamertag).toLowerCase();
    if (!gtLower) return [];

    const badges = [];

    const [hofRes, winnersRes, seasonRes] = await Promise.allSettled([
        fetch(`${HOF_DOC_URL}?t=${Date.now()}`, { cache: 'no-store' }),
        fetch(`${WINNERS_COL_URL}?pageSize=100&t=${Date.now()}`, { cache: 'no-store' }),
        fetch(`${SEASON_STATS_DOC_URL}?t=${Date.now()}`, { cache: 'no-store' })
    ]);

    // 1. Salón de la Fama
    if (hofRes.status === 'fulfilled' && hofRes.value.ok) {
        try {
            const json = await hofRes.value.json();
            const parsed = json && json.fields ? fromFirestoreValue({ mapValue: { fields: json.fields } }) : null;
            const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
            const inHof = entries.some((e) =>
                e &&
                e.status === 'approved' &&
                normalizeGamertag(e.gamertag).toLowerCase() === gtLower
            );
            if (inHof) {
                badges.push({ id: 'hall_of_fame', label: 'Salón de la Fama', icon: '👑' });
            }
        } catch {
            // ignorar error de lectura secundaria
        }
    }

    // 2. Campeón HCS (tournamentWinners)
    if (winnersRes.status === 'fulfilled' && winnersRes.value.ok) {
        try {
            const json = await winnersRes.value.json();
            const docs = Array.isArray(json?.documents) ? json.documents : [];
            let isChampion = false;
            for (const doc of docs) {
                const parsed = doc && doc.fields ? fromFirestoreValue({ mapValue: { fields: doc.fields } }) : null;
                if (!parsed) continue;
                const strings = collectStringsDeep(parsed);
                if (strings.includes(gtLower)) {
                    isChampion = true;
                    break;
                }
            }
            if (isChampion) {
                badges.push({ id: 'hcs_champion', label: 'Campeón HCS', icon: '🏆' });
            }
        } catch {
            // ignorar error de lectura secundaria
        }
    }

    // 3. MVP (communityHubData/seasonStats)
    if (seasonRes.status === 'fulfilled' && seasonRes.value.ok) {
        try {
            const json = await seasonRes.value.json();
            const parsed = json && json.fields ? fromFirestoreValue({ mapValue: { fields: json.fields } }) : null;
            let hasMvp = false;

            const currentPlayers = parsed && parsed.players && typeof parsed.players === 'object' ? Object.values(parsed.players) : [];
            if (currentPlayers.some((p) => p && normalizeGamertag(p.gamertag).toLowerCase() === gtLower && Number(p.mvps || 0) > 0)) {
                hasMvp = true;
            }

            if (!hasMvp && parsed && parsed.monthlyArchive && typeof parsed.monthlyArchive === 'object') {
                for (const arch of Object.values(parsed.monthlyArchive)) {
                    const archPlayers = Array.isArray(arch?.topPlayers) ? arch.topPlayers : [];
                    if (archPlayers.some((p) => p && normalizeGamertag(p.gamertag).toLowerCase() === gtLower && Number(p.mvps || 0) > 0)) {
                        hasMvp = true;
                        break;
                    }
                }
            }

            if (hasMvp) {
                badges.push({ id: 'mvp', label: 'MVP', icon: '⭐' });
            }
        } catch {
            // ignorar error de lectura secundaria
        }
    }

    return badges;
}

function sanitizeProfile(profile) {
    if (!profile) return null;
    const badges = Array.isArray(profile.badges) ? profile.badges : [];
    return {
        uid: String(profile.uid || ''),
        name: String(profile.name || ''),
        picture: String(profile.picture || ''),
        gamertag: String(profile.gamertag || ''),
        claimedAt: Number(profile.claimedAt || 0),
        consentAccepted: Boolean(profile.consentAccepted),
        policyVersion: String(profile.policyVersion || ''),
        acceptedAtUtc: String(profile.acceptedAtUtc || ''),
        badges,
        badgeLabels: badges.map((b) => (typeof b === 'string' ? b : String(b.label || ''))).filter(Boolean),
        coachHistory: Array.isArray(profile.coachHistory) ? profile.coachHistory.slice(0, MAX_COACH_HISTORY) : [],
        updatedAt: Number(profile.updatedAt || 0)
    };
}

export default async function handler(req, res) {
    applyStrictCors(req, res, 'GET, POST, OPTIONS');
    if (res.getHeader('Access-Control-Allow-Origin')) {
        res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

    if (req.method === 'OPTIONS') return res.status(200).end();

    const googleClientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
    const googleConfigured = Boolean(googleClientId);
    const discordClientId = String(process.env.DISCORD_CLIENT_ID || '').trim();
    const discordClientSecret = String(process.env.DISCORD_CLIENT_SECRET || '').trim();
    const discordConfigured = Boolean(discordClientId && discordClientSecret);

    try {
        if (req.method === 'GET') {
            const providerParam = extractQueryParam(req, 'provider').trim().toLowerCase();
            const stepParam = extractQueryParam(req, 'step').trim().toLowerCase();

            // ----------------------------------------------------------------
            // DISCORD OAUTH2 FLOW (scope=identify, minimización Ley 1581)
            // ----------------------------------------------------------------
            if (providerParam === 'discord') {
                const origin = resolveTrustedOrigin(req);
                const redirectUri = `${origin}/api/auth-google?provider=discord&step=callback`;

                if (stepParam === 'start') {
                    if (!discordConfigured) {
                        return res.status(503).json({
                            ok: false,
                            error: 'DISCORD_OAUTH_NOT_CONFIGURED',
                            message: 'El inicio de sesión con Discord aún no está configurado en este servidor.'
                        });
                    }
                    const state = crypto.randomBytes(16).toString('hex');
                    appendSetCookie(res, buildCookie(DISCORD_STATE_COOKIE_NAME, state, req, DISCORD_STATE_MAX_AGE_SEC, false));
                    const authUrl = `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(discordClientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=identify&state=${encodeURIComponent(state)}`;
                    return redirect302(res, authUrl);
                }

                if (stepParam === 'callback') {
                    appendSetCookie(res, buildCookie(DISCORD_STATE_COOKIE_NAME, '', req, 0, true));

                    if (!discordConfigured) {
                        return redirect302(res, '/?auth=discord_cancelled');
                    }

                    const oauthError = extractQueryParam(req, 'error').trim();
                    const code = extractQueryParam(req, 'code').trim();
                    const state = extractQueryParam(req, 'state').trim();
                    const cookieState = String(parseCookies(req)[DISCORD_STATE_COOKIE_NAME] || '').trim();

                    if (oauthError || !code || !state || !cookieState || !safeEquals(state, cookieState)) {
                        return redirect302(res, '/?auth=discord_cancelled');
                    }

                    const tokenBody = new URLSearchParams({
                        client_id: discordClientId,
                        client_secret: discordClientSecret,
                        grant_type: 'authorization_code',
                        code,
                        redirect_uri: redirectUri
                    });

                    const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                        body: tokenBody.toString()
                    });
                    if (!tokenRes.ok) {
                        return redirect302(res, '/?auth=discord_cancelled');
                    }
                    const tokenJson = await tokenRes.json().catch(() => null);
                    const accessToken = String(tokenJson?.access_token || '').trim();
                    if (!accessToken) {
                        return redirect302(res, '/?auth=discord_cancelled');
                    }

                    const meRes = await fetch('https://discord.com/api/users/@me', {
                        headers: { Authorization: `Bearer ${accessToken}` },
                        cache: 'no-store'
                    });
                    if (!meRes.ok) {
                        return redirect302(res, '/?auth=discord_cancelled');
                    }
                    const me = await meRes.json().catch(() => null);
                    if (!me || !me.id) {
                        return redirect302(res, '/?auth=discord_cancelled');
                    }

                    const now = Date.now();
                    const discordId = String(me.id);
                    const user = {
                        uid: `discord:${discordId}`,
                        provider: 'discord',
                        email: '',
                        name: String(me.global_name || me.username || 'Spartan').slice(0, 64),
                        picture: me.avatar
                            ? `https://cdn.discordapp.com/avatars/${encodeURIComponent(discordId)}/${encodeURIComponent(String(me.avatar))}.png?size=128`
                            : ''
                    };

                    const sessionToken = signGoogleSessionPayload({
                        ...user,
                        iat: now,
                        exp: now + SESSION_MAX_AGE_SEC * 1000
                    });
                    setSessionCookie(req, res, sessionToken);

                    // Actualizar nombre/avatar/medallas si ya tenía perfil reclamado
                    try {
                        const store = await readUserProfilesStore();
                        const existing = store.profiles[user.uid];
                        if (existing) {
                            existing.name = user.name;
                            existing.picture = user.picture;
                            existing.lastLoginAt = now;
                            if (existing.gamertag) {
                                existing.badges = await computeAutomaticBadges(existing.gamertag);
                            }
                            existing.updatedAt = now;
                            store.profiles[user.uid] = existing;
                            await writeUserProfilesStore(store);
                        }
                    } catch {
                        // no bloquear login si falla refresh secundario
                    }

                    return redirect302(res, '/?auth=discord_ok');
                }

                return res.status(400).json({ ok: false, error: 'Paso de autenticación Discord no válido.' });
            }

            const rawUser = getSessionUserFromReq(req);
            const user = rawUser
                ? {
                    ...rawUser,
                    provider: rawUser.provider || (String(rawUser.uid).startsWith('discord:') ? 'discord' : 'google')
                }
                : null;
            let profile = null;
            if (user) {
                try {
                    const store = await readUserProfilesStore();
                    const rawProfile = store.profiles[user.uid] || null;
                    if (rawProfile) {
                        if (rawProfile.gamertag && extractQueryParam(req, 'refreshBadges') === '1') {
                            rawProfile.badges = await computeAutomaticBadges(rawProfile.gamertag);
                            rawProfile.updatedAt = Date.now();
                            store.profiles[user.uid] = rawProfile;
                            await writeUserProfilesStore(store);
                        }
                        profile = sanitizeProfile(rawProfile);
                    }
                } catch {
                    profile = null;
                }
            }

            return res.status(200).json({
                ok: true,
                googleConfigured,
                googleClientId,
                discordConfigured,
                user,
                profile
            });
        }

        if (req.method !== 'POST') {
            return res.status(405).json({ ok: false, error: 'Método no permitido.' });
        }

        const clientIp = extractClientIp(req);
        const rl = checkRateLimit('auth-google', clientIp, 25, 5 * 60 * 1000);
        if (!rl.allowed) {
            res.setHeader('Retry-After', String(rl.retryAfterSec));
            return res.status(429).json({
                ok: false,
                error: `Demasiadas solicitudes. Espera ${rl.retryAfterSec}s.`
            });
        }

        let body = {};
        try {
            body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
        } catch {
            return res.status(400).json({ ok: false, error: 'JSON inválido en la solicitud.' });
        }

        const action = String(body.action || '').trim();
        const now = Date.now();

        if (action === 'logout') {
            clearSessionCookie(req, res);
            return res.status(200).json({ ok: true, loggedOut: true });
        }

        if (action === 'google_signin') {
            if (!googleConfigured) {
                return res.status(503).json({
                    ok: false,
                    error: 'El inicio de sesión con Google aún no está configurado en este servidor.'
                });
            }

            const idToken = String(body.idToken || body.credential || '').trim();
            if (!idToken) {
                return res.status(400).json({ ok: false, error: 'Falta el token de Google (idToken).' });
            }

            const verifyRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`, {
                cache: 'no-store'
            });
            if (!verifyRes.ok) {
                return res.status(401).json({ ok: false, error: 'Token de Google inválido o expirado.' });
            }

            const tokenInfo = await verifyRes.json();
            if (
                !tokenInfo ||
                String(tokenInfo.aud || '').trim() !== googleClientId ||
                String(tokenInfo.email_verified || '') !== 'true' ||
                !tokenInfo.sub
            ) {
                return res.status(401).json({ ok: false, error: 'Credencial de Google no verificada para esta aplicación.' });
            }

            const user = {
                uid: String(tokenInfo.sub),
                provider: 'google',
                email: String(tokenInfo.email || ''),
                name: String(tokenInfo.name || tokenInfo.given_name || 'Spartan').slice(0, 64),
                picture: String(tokenInfo.picture || '').slice(0, 500)
            };

            const sessionToken = signGoogleSessionPayload({
                ...user,
                iat: now,
                exp: now + SESSION_MAX_AGE_SEC * 1000
            });
            setSessionCookie(req, res, sessionToken);

            const store = await readUserProfilesStore();
            const existing = store.profiles[user.uid] || null;
            let profile = null;

            if (existing) {
                existing.name = user.name;
                existing.picture = user.picture;
                existing.lastLoginAt = now;
                if (existing.gamertag) {
                    existing.badges = await computeAutomaticBadges(existing.gamertag);
                }
                existing.updatedAt = now;
                store.profiles[user.uid] = existing;
                await writeUserProfilesStore(store);
                profile = sanitizeProfile(existing);
            }

            return res.status(200).json({
                ok: true,
                user,
                profile
            });
        }

        if (action === 'claim_gamertag') {
            const user = getSessionUserFromReq(req);
            if (!user) {
                return res.status(401).json({ ok: false, error: 'Debes iniciar sesión con Google para vincular tu Gamertag.' });
            }

            if (body.consentAccepted !== true) {
                return res.status(400).json({
                    ok: false,
                    error: 'Debes aceptar la Política de Privacidad (Ley 1581) para vincular tu Gamertag.'
                });
            }

            const gamertag = normalizeGamertag(body.gamertag);
            if (gamertag.length < 2) {
                return res.status(400).json({ ok: false, error: 'Escribe un Gamertag válido (mínimo 2 caracteres).' });
            }

            const gtLower = gamertag.toLowerCase();
            const store = await readUserProfilesStore();

            // Verificar unicidad del gamertag entre cuentas
            const ownerUid = store.gamertagIndex[gtLower];
            if (ownerUid && ownerUid !== user.uid) {
                return res.status(409).json({
                    ok: false,
                    error: 'Ese Gamertag ya está vinculado a otra cuenta Spartan.'
                });
            }

            // También verificar barrido defensivo en profiles
            const conflict = Object.values(store.profiles).find(
                (p) => p && p.uid !== user.uid && normalizeGamertag(p.gamertag).toLowerCase() === gtLower
            );
            if (conflict) {
                return res.status(409).json({
                    ok: false,
                    error: 'Ese Gamertag ya está vinculado a otra cuenta Spartan.'
                });
            }

            const existing = store.profiles[user.uid] || {};
            const oldGtLower = normalizeGamertag(existing.gamertag).toLowerCase();
            if (oldGtLower && oldGtLower !== gtLower && store.gamertagIndex[oldGtLower] === user.uid) {
                delete store.gamertagIndex[oldGtLower];
            }

            const badges = await computeAutomaticBadges(gamertag);
            const policyVersion = String(body.policyVersion || 'privacidad-v1.0').trim().slice(0, 32) || 'privacidad-v1.0';
            const acceptedAtUtc = new Date(now).toISOString();

            const updatedProfile = {
                uid: user.uid,
                name: user.name,
                picture: user.picture,
                gamertag,
                gamertagLower: gtLower,
                consentAccepted: true,
                policyVersion,
                acceptedAtUtc,
                claimedAt: existing.claimedAt || now,
                badges,
                coachHistory: Array.isArray(existing.coachHistory) ? existing.coachHistory.slice(0, MAX_COACH_HISTORY) : [],
                lastLoginAt: now,
                updatedAt: now
            };

            store.profiles[user.uid] = updatedProfile;
            store.gamertagIndex[gtLower] = user.uid;
            await writeUserProfilesStore(store);

            return res.status(200).json({
                ok: true,
                user,
                profile: sanitizeProfile(updatedProfile)
            });
        }

        if (action === 'save_coach_history') {
            const user = getSessionUserFromReq(req);
            if (!user) {
                return res.status(401).json({ ok: false, error: 'Inicia sesión con Google para guardar tu historial del Coach IA.' });
            }

            const store = await readUserProfilesStore();
            const existing = store.profiles[user.uid] || {
                uid: user.uid,
                name: user.name,
                picture: user.picture,
                gamertag: '',
                consentAccepted: false,
                policyVersion: '',
                acceptedAtUtc: '',
                badges: [],
                coachHistory: [],
                createdAt: now
            };

            const entry = {
                dateLabel: String(body.dateLabel || getColombiaDateLabel(now)).trim().slice(0, 40),
                createdAt: Number(body.createdAt || now) || now,
                kd: String(body.kd ?? '').trim().slice(0, 16),
                accuracy: String(body.accuracy ?? '').trim().slice(0, 16),
                damage: String(body.damage ?? '').trim().slice(0, 24),
                rank: String(body.rank ?? '').trim().slice(0, 24),
                gamertag: normalizeGamertag(body.gamertag || existing.gamertag || user.name)
            };

            const history = Array.isArray(existing.coachHistory) ? [...existing.coachHistory] : [];
            history.unshift(entry);
            existing.coachHistory = history.slice(0, MAX_COACH_HISTORY);
            existing.name = user.name;
            existing.picture = user.picture;
            existing.updatedAt = now;

            store.profiles[user.uid] = existing;
            await writeUserProfilesStore(store);

            return res.status(200).json({
                ok: true,
                profile: sanitizeProfile(existing),
                coachHistory: existing.coachHistory
            });
        }

        return res.status(400).json({ ok: false, error: 'Acción no reconocida.' });
    } catch (err) {
        return res.status(500).json({
            ok: false,
            error: 'Error interno en el servicio de identidad Spartan.',
            detail: process.env.HALO_LOCAL_PREVIEW === '1' ? String(err?.message || err) : undefined
        });
    }
}
