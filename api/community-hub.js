// ============================================================================
// UNSC TAC-BALANCER V2 — VERCEL SERVERLESS FUNCTION (api/community-hub.js)
// Hub Comunitario Spartan:
//   - GET  : retorna en 1 sola llamada tonightLobby, seasonTop3,
//            allSeasonPlayers, rivalriesByPlayer, recentMatches y clips
//   - POST : lobby_toggle, lobby_reset, log_match, submit_clip, vote_clip
//   - Persiste SOLO en communityHubData/{tonightLobby, seasonStats, clips}
//   - JAMÁS toca rosterData/mainRoster
// ============================================================================

import crypto from 'node:crypto';
import {
    applyStrictCors,
    extractClientIp,
    checkRateLimit,
    verifyMasterAdminKey,
    readGoogleSessionFromReq
} from '../lib/security-utils.js';

const FIRESTORE_BASE = 'https://firestore.googleapis.com/v1/projects/halomatch-d9240/databases/(default)/documents/artifacts/halomatch-d9240/public/data';
const USER_PROFILES_DOC_URL = `${FIRESTORE_BASE}/communityHubData/userProfiles`;
const LOBBY_DOC_URL = `${FIRESTORE_BASE}/communityHubData/tonightLobby`;
const SEASON_DOC_URL = `${FIRESTORE_BASE}/communityHubData/seasonStats`;
const CLIPS_DOC_URL = `${FIRESTORE_BASE}/communityHubData/clips`;
const GENERATED_MATCHES_DOC_URL = `${FIRESTORE_BASE}/communityHubData/generatedMatches`;
const TOURNAMENT_MVPS_DOC_URL = `${FIRESTORE_BASE}/communityHubData/tournamentMvps`;
const TOURNAMENTS_COL_URL = `${FIRESTORE_BASE}/tournaments`;
const TOURNAMENT_WINNERS_COL_URL = `${FIRESTORE_BASE}/tournamentWinners`;

const MAX_LOBBY_SLOTS = 8;
const DEFAULT_LOBBY_TIME = '8:30 PM';
const MAX_MATCHES_PER_MONTH = 200;
const MAX_GENERATED_MATCHES = 100;
const MAX_CLIPS = 100;
const PUBLIC_GET_TTL_MS = 20000;
let publicGetCache = { at: 0, data: null };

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

function getColombiaDateKey(ms = Date.now()) {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Bogota',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(new Date(ms));
}

function getColombiaMonthKey(ms = Date.now()) {
    return getColombiaDateKey(ms).slice(0, 7); // YYYY-MM
}

function getColombiaDateLabel(ms = Date.now()) {
    return new Intl.DateTimeFormat('es-CO', {
        timeZone: 'America/Bogota',
        year: 'numeric',
        month: 'short',
        day: '2-digit'
    }).format(new Date(ms));
}

function normalizeGamertag(raw) {
    return String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 36);
}

function normalizeMatchCode(raw) {
    const cleaned = String(raw || '')
        .toUpperCase()
        .replace(/MATCH/g, '')
        .replace(/[#\s-]/g, '')
        .trim();
    return /^\d{4}$/.test(cleaned) ? cleaned : '';
}

function normalizeTournamentId(raw) {
    const cleaned = String(raw || '')
        .toUpperCase()
        .replace(/[#\s]/g, '')
        .trim();
    if (!cleaned) return '';
    if (/^\d{3,6}$/.test(cleaned)) return `TRN-${cleaned}`;
    const m = cleaned.match(/^TRN-?([A-Z0-9]{2,12})$/);
    if (m) return `TRN-${m[1]}`;
    return '';
}

function extractTournamentPlayers(trnDoc) {
    if (!trnDoc || typeof trnDoc !== 'object') return [];
    const seen = new Set();
    const out = [];
    const addName = (val) => {
        const gt = normalizeGamertag(typeof val === 'string' ? val : (val?.gamertag || val?.name || ''));
        const key = gt.toLowerCase();
        if (gt.length >= 2 && !seen.has(key)) {
            seen.add(key);
            out.push(gt);
        }
    };
    if (Array.isArray(trnDoc.teams)) {
        for (const team of trnDoc.teams) {
            if (team && Array.isArray(team.players)) {
                for (const p of team.players) addName(p);
            }
        }
    }
    if (Array.isArray(trnDoc.players)) {
        for (const p of trnDoc.players) addName(p);
    }
    return out;
}

export function computeTournamentMvpRanking(mentions) {
    const list = Array.isArray(mentions) ? mentions : [];
    const counts = new Map();
    for (const m of list) {
        if (!m || !m.mvpGamertag) continue;
        const gt = normalizeGamertag(m.mvpGamertag);
        const key = gt.toLowerCase();
        if (!key) continue;
        const ts = Number(m.createdAt || 0);
        const prev = counts.get(key);
        if (!prev) {
            counts.set(key, { gamertag: gt, count: 1, latestAt: ts });
        } else {
            prev.count += 1;
            if (ts > prev.latestAt) {
                prev.latestAt = ts;
                prev.gamertag = gt;
            }
        }
    }
    const mvpRanking = Array.from(counts.values())
        .sort((a, b) => {
            if (b.count !== a.count) return b.count - a.count;
            return b.latestAt - a.latestAt;
        })
        .map(({ gamertag, count }) => ({ gamertag, count }));

    return {
        mvpRanking,
        topMvp: mvpRanking.length > 0 ? mvpRanking[0] : null
    };
}

function cleanTeamList(arr) {
    if (!Array.isArray(arr)) return [];
    const seen = new Set();
    const out = [];
    for (const item of arr) {
        const gt = normalizeGamertag(item);
        const key = gt.toLowerCase();
        if (gt.length >= 2 && !seen.has(key)) {
            seen.add(key);
            out.push(gt);
        }
    }
    return out.slice(0, 4);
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

function hashVoterIp(ip) {
    const salt = process.env.COMMUNITY_VOTE_SALT || process.env.TRIBUNAL_IP_SALT || 'halo-community-vote-v1';
    return crypto.createHash('sha256').update(`${salt}:${String(ip || 'unknown')}`).digest('hex').slice(0, 32);
}

async function readDoc(url) {
    const res = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Firestore read failed (${res.status})`);
    const json = await res.json();
    return json && json.fields ? fromFirestoreValue({ mapValue: { fields: json.fields } }) : null;
}

async function writeDoc(url, data) {
    const res = await fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: toFirestoreValue(data).mapValue.fields })
    });
    if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Firestore write failed (${res.status}): ${errText}`);
    }
}

function createFreshLobby(todayCO, targetTime = DEFAULT_LOBBY_TIME) {
    return {
        dateKey: todayCO,
        targetTime: String(targetTime || DEFAULT_LOBBY_TIME).trim().slice(0, 20) || DEFAULT_LOBBY_TIME,
        maxSlots: MAX_LOBBY_SLOTS,
        players: [],
        fullNotified: false,
        updatedAt: Date.now()
    };
}

function normalizeLobby(raw, todayCO) {
    if (!raw || raw.dateKey !== todayCO) {
        return { lobby: createFreshLobby(todayCO, raw?.targetTime || DEFAULT_LOBBY_TIME), resetNeeded: Boolean(raw) };
    }
    return {
        lobby: {
            dateKey: todayCO,
            targetTime: String(raw.targetTime || DEFAULT_LOBBY_TIME).trim().slice(0, 20) || DEFAULT_LOBBY_TIME,
            maxSlots: MAX_LOBBY_SLOTS,
            players: Array.isArray(raw.players) ? raw.players.slice(0, MAX_LOBBY_SLOTS) : [],
            fullNotified: Boolean(raw.fullNotified),
            updatedAt: Number(raw.updatedAt || Date.now())
        },
        resetNeeded: false
    };
}

export function computeSeasonAnalytics(season) {
    const rawPlayers = season && season.players && typeof season.players === 'object' ? season.players : {};
    const matches = Array.isArray(season?.matches) ? season.matches : [];

    // Calcular Mejor Compañero (más victorias juntos) y Tu Némesis (más derrotas contra)
    const duoStats = {};     // duoStats[gtLower][partnerLower] = { partner, wins, losses, matches }
    const vsStats = {};      // vsStats[gtLower][oppLower] = { opponent, wins, losses, matches }
    const displayNames = {}; // gtLower -> Gamertag original

    for (const p of Object.values(rawPlayers)) {
        if (p && p.gamertag) {
            displayNames[normalizeGamertag(p.gamertag).toLowerCase()] = normalizeGamertag(p.gamertag);
        }
    }

    for (const m of matches) {
        if (!m) continue;
        const eagle = (Array.isArray(m.teamEagle) ? m.teamEagle : []).map(normalizeGamertag).filter(Boolean);
        const cobra = (Array.isArray(m.teamCobra) ? m.teamCobra : []).map(normalizeGamertag).filter(Boolean);
        const eagleWon = m.winner === 'eagle';

        for (const name of [...eagle, ...cobra]) {
            displayNames[name.toLowerCase()] = name;
        }

        const processTeam = (team, opponents, won) => {
            for (let i = 0; i < team.length; i++) {
                const aKey = team[i].toLowerCase();
                if (!duoStats[aKey]) duoStats[aKey] = {};
                if (!vsStats[aKey]) vsStats[aKey] = {};

                for (let j = 0; j < team.length; j++) {
                    if (i === j) continue;
                    const bName = team[j];
                    const bKey = bName.toLowerCase();
                    if (!duoStats[aKey][bKey]) duoStats[aKey][bKey] = { partner: bName, wins: 0, losses: 0, matches: 0 };
                    duoStats[aKey][bKey].matches += 1;
                    if (won) duoStats[aKey][bKey].wins += 1;
                    else duoStats[aKey][bKey].losses += 1;
                }

                for (const oppName of opponents) {
                    const oKey = oppName.toLowerCase();
                    if (!vsStats[aKey][oKey]) vsStats[aKey][oKey] = { opponent: oppName, wins: 0, losses: 0, matches: 0 };
                    vsStats[aKey][oKey].matches += 1;
                    if (won) vsStats[aKey][oKey].wins += 1;
                    else vsStats[aKey][oKey].losses += 1;
                }
            }
        };

        processTeam(eagle, cobra, eagleWon);
        processTeam(cobra, eagle, !eagleWon);
    }

    const rivalriesByPlayer = {};
    const allKeys = new Set([...Object.keys(rawPlayers), ...Object.keys(duoStats), ...Object.keys(vsStats)]);

    for (const key of allKeys) {
        const gt = displayNames[key] || rawPlayers[key]?.gamertag || key;
        const partners = Object.values(duoStats[key] || {}).filter((p) => p.wins >= 1);
        partners.sort((a, b) => {
            if (b.wins !== a.wins) return b.wins - a.wins;
            const wrA = a.matches > 0 ? a.wins / a.matches : 0;
            const wrB = b.matches > 0 ? b.wins / b.matches : 0;
            if (wrB !== wrA) return wrB - wrA;
            return b.matches - a.matches;
        });

        const bestDuo = partners.length > 0
            ? {
                partner: partners[0].partner,
                wins: partners[0].wins,
                losses: partners[0].losses,
                matches: partners[0].matches,
                winRate: Math.round((partners[0].wins / Math.max(1, partners[0].matches)) * 100)
            }
            : null;

        const opps = Object.values(vsStats[key] || {}).filter((o) => o.losses >= 1);
        opps.sort((a, b) => {
            if (b.losses !== a.losses) return b.losses - a.losses;
            const diffA = a.losses - a.wins;
            const diffB = b.losses - b.wins;
            if (diffB !== diffA) return diffB - diffA;
            return b.matches - a.matches;
        });

        const nemesis = opps.length > 0
            ? {
                opponent: opps[0].opponent,
                wins: opps[0].wins,
                losses: opps[0].losses,
                matches: opps[0].matches,
                record: `${opps[0].wins}-${opps[0].losses}`
            }
            : null;

        rivalriesByPlayer[gt] = { bestDuo, nemesis };
    }

    const allSeasonPlayers = Object.values(rawPlayers)
        .filter((p) => p && p.gamertag)
        .map((p) => {
            const wins = Number(p.wins || 0);
            const losses = Number(p.losses || 0);
            const total = wins + losses;
            const winRate = total > 0 ? Math.round((wins / total) * 100) : 0;
            const mvps = Number(p.mvps || 0);
            const riv = rivalriesByPlayer[p.gamertag] || { bestDuo: null, nemesis: null };
            return {
                gamertag: p.gamertag,
                wins,
                losses,
                matches: total,
                winRate,
                mvps,
                bestDuo: riv.bestDuo,
                nemesis: riv.nemesis
            };
        })
        .sort((a, b) => {
            if (b.wins !== a.wins) return b.wins - a.wins;
            if (b.winRate !== a.winRate) return b.winRate - a.winRate;
            if (b.mvps !== a.mvps) return b.mvps - a.mvps;
            return b.matches - a.matches;
        });

    const seasonTop3 = allSeasonPlayers.slice(0, 3);
    const recentMatches = matches.slice(0, 20);

    return {
        seasonTop3,
        allSeasonPlayers,
        rivalriesByPlayer,
        recentMatches
    };
}

export const computeSeasonAggregates = computeSeasonAnalytics;

function normalizeSeason(raw, currentMonthKey) {
    const archive = raw && raw.monthlyArchive && typeof raw.monthlyArchive === 'object'
        ? { ...raw.monthlyArchive }
        : {};

    if (!raw || !raw.monthKey) {
        return {
            season: {
                monthKey: currentMonthKey,
                players: {},
                matches: [],
                monthlyArchive: archive,
                updatedAt: Date.now()
            },
            rolledOver: false
        };
    }

    if (raw.monthKey !== currentMonthKey) {
        const prevAnalytics = computeSeasonAnalytics(raw);
        archive[raw.monthKey] = {
            monthKey: raw.monthKey,
            archivedAt: Date.now(),
            totalMatches: Array.isArray(raw.matches) ? raw.matches.length : 0,
            topPlayers: prevAnalytics.allSeasonPlayers.slice(0, 10)
        };
        return {
            season: {
                monthKey: currentMonthKey,
                players: {},
                matches: [],
                monthlyArchive: archive,
                updatedAt: Date.now()
            },
            rolledOver: true
        };
    }

    return {
        season: {
            monthKey: currentMonthKey,
            players: raw.players && typeof raw.players === 'object' ? raw.players : {},
            matches: Array.isArray(raw.matches) ? raw.matches.slice(0, MAX_MATCHES_PER_MONTH) : [],
            monthlyArchive: archive,
            updatedAt: Number(raw.updatedAt || Date.now())
        },
        rolledOver: false
    };
}

function sanitizeClipsForResponse(rawClips, requesterVoterKey) {
    const list = Array.isArray(rawClips) ? rawClips : [];
    return list
        .filter((c) => c && c.id && c.url)
        .map((c) => {
            const voters = Array.isArray(c.voterKeys) ? c.voterKeys : [];
            return {
                id: String(c.id),
                gamertag: String(c.gamertag || 'Spartan'),
                title: String(c.title || 'Clip Spartan'),
                url: String(c.url),
                platform: String(c.platform || 'youtube'),
                votes: Number(c.votes || 0),
                hasVoted: Boolean(requesterVoterKey && voters.includes(requesterVoterKey)),
                createdAt: Number(c.createdAt || 0),
                dateLabel: String(c.dateLabel || '')
            };
        })
        .sort((a, b) => {
            if (b.votes !== a.votes) return b.votes - a.votes;
            return b.createdAt - a.createdAt;
        });
}

function validateClipUrl(rawUrl) {
    let parsed;
    try {
        parsed = new URL(String(rawUrl || '').trim());
    } catch {
        return { valid: false, error: 'URL de clip inválida.' };
    }
    if (parsed.protocol !== 'https:') {
        return { valid: false, error: 'El enlace del clip debe usar HTTPS.' };
    }
    const host = parsed.hostname.toLowerCase();

    if (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com' || host === 'youtu.be') {
        return { valid: true, url: parsed.toString(), detectedPlatform: 'youtube' };
    }
    if (host === 'xbox.com' || host === 'www.xbox.com' || host === 'xboxclips.co' || host === 'www.xboxclips.co' || host === 'gamerdvr.com' || host === 'www.gamerdvr.com') {
        return { valid: true, url: parsed.toString(), detectedPlatform: 'xbox' };
    }
    if (host === 'medal.tv' || host === 'www.medal.tv') {
        return { valid: true, url: parsed.toString(), detectedPlatform: 'medal' };
    }
    if (host === 'tiktok.com' || host === 'www.tiktok.com' || host === 'vm.tiktok.com' || host === 'vt.tiktok.com') {
        return { valid: true, url: parsed.toString(), detectedPlatform: 'tiktok' };
    }

    return {
        valid: false,
        error: 'Solo se permiten enlaces HTTPS de YouTube/Shorts, Xbox, Medal o TikTok.'
    };
}

async function notifyDiscordLobbyFull(lobby) {
    const webhookUrl = String(process.env.DISCORD_WEBHOOK_URL || '').trim();
    if (!webhookUrl) return false;

    const names = (lobby.players || []).map((p, idx) => `${idx + 1}. **${p.gamertag}**`).join('\n');
    const payload = {
        username: 'UNSC Hub Comunitario',
        embeds: [
            {
                title: `🔥 LOBBY COMPLETO (8/8) — ${lobby.dateKey}`,
                description: `¡Escuadrón listo para partidas personalizadas hoy a las **${lobby.targetTime}** (hora Colombia)!\n\n${names}`,
                color: 0x38bdf8,
                footer: { text: 'Halo Balance V2 • Hub Comunitario' },
                timestamp: new Date().toISOString()
            }
        ]
    };

    try {
        const res = await fetch(webhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        return res.ok;
    } catch {
        return false;
    }
}

function getRequesterVoterKey(req, sessionUser) {
    if (sessionUser && sessionUser.uid) {
        return `uid:${sessionUser.uid}`;
    }
    const clientIp = extractClientIp(req);
    return `ip:${hashVoterIp(clientIp)}`;
}

async function fetchTelemetryUrl(url, timeoutMs = 11000, isJina = false) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Accept': 'text/plain, text/html, application/json;q=0.9, */*;q=0.8'
        };
        if (isJina) {
            headers['X-Timeout'] = '15';
        }
        const res = await fetch(url, {
            signal: ctrl.signal,
            headers
        });
        clearTimeout(timer);
        if (!res.ok) return '';
        return await res.text();
    } catch {
        clearTimeout(timer);
        return '';
    }
}

function isUsableTelemetryText(txt) {
    if (!txt || txt.length < 300) return false;
    if (/Just a moment\.\.\.|Attention Required! \| Cloudflare|Verify you are human|Performing security verification|Making sure you're not a bot|Proof of Work|Anubis/i.test(txt)) {
        return false;
    }
    return /(KDR|K\/D|Accuracy|Kills|CSR|Matches|Ranked|Onyx|Diamond|Platinum|Damage)/i.test(txt);
}

async function fetchTelemetrySourceServer(targetUrl, deepMode = false) {
    const jinaUrl = `https://r.jina.ai/${targetUrl}`;
    const txt1 = await fetchTelemetryUrl(jinaUrl, deepMode ? 13000 : 11000, true);
    if (isUsableTelemetryText(txt1)) return txt1.slice(0, 48000);

    await new Promise((r) => setTimeout(r, deepMode ? 1000 : 700));
    const txt2 = await fetchTelemetryUrl(jinaUrl, deepMode ? 12000 : 9500, true);
    if (isUsableTelemetryText(txt2)) return txt2.slice(0, 48000);

    const aoUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`;
    const txt3 = await fetchTelemetryUrl(aoUrl, deepMode ? 8500 : 7000, false);
    if (isUsableTelemetryText(txt3)) return txt3.slice(0, 48000);

    return '';
}

async function runServerTelemetryLookup(rawTag, missingCsv = '') {
    const cleanTag = String(rawTag || '').replace(/\s+/g, ' ').trim().slice(0, 32);
    if (cleanTag.length < 2) return null;
    const enc = encodeURIComponent(cleanTag);
    const requested = String(missingCsv || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    const allMode = requested.length === 0;
    const shouldFetch = (key) => allMode || requested.includes(key);
    const deepMode = !allMode;

    const [spartanRecord, haloTracker, dataHive, leafApp] = await Promise.all([
        shouldFetch('spartanRecord')
            ? fetchTelemetrySourceServer(`https://spartanrecord.com/service_record/${enc}`, deepMode)
            : Promise.resolve(''),
        shouldFetch('haloTracker')
            ? fetchTelemetrySourceServer(`https://halotracker.com/halo-infinite/profile/xbl/${enc}/overview`, deepMode)
            : Promise.resolve(''),
        shouldFetch('dataHive')
            ? fetchTelemetrySourceServer(`https://halodatahive.com/Player/Infinite/${enc}`, deepMode)
            : Promise.resolve(''),
        shouldFetch('leafApp')
            ? fetchTelemetrySourceServer(`https://leafapp.co/player/${enc}`, deepMode)
            : Promise.resolve('')
    ]);
    return {
        gamertag: cleanTag,
        sources: { spartanRecord, haloTracker, dataHive, leafApp }
    };
}

export default async function handler(req, res) {
    applyStrictCors(req, res, 'GET, POST, OPTIONS', 'x-admin-key');
    if (res.getHeader('Access-Control-Allow-Origin')) {
        res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

    if (req.method === 'OPTIONS') return res.status(200).end();

    const now = Date.now();
    const todayCO = getColombiaDateKey(now);
    const monthKey = getColombiaMonthKey(now);
    const sessionUser = readGoogleSessionFromReq(req);
    const voterKey = getRequesterVoterKey(req, sessionUser);

    try {
        if (req.method === 'GET') {
            const telemetryRaw = extractQueryParam(req, 'telemetryLookup');
            if (telemetryRaw !== '') {
                const clientIp = extractClientIp(req);
                const rl = checkRateLimit('telemetry-lookup', clientIp, 25, 10 * 60 * 1000);
                if (!rl.allowed) {
                    res.setHeader('Retry-After', String(rl.retryAfterSec));
                    return res.status(429).json({
                        ok: false,
                        error: `Demasiadas consultas de telemetría. Espera ${rl.retryAfterSec}s.`
                    });
                }
                const missingCsv = extractQueryParam(req, 'missing');
                const result = await runServerTelemetryLookup(telemetryRaw, missingCsv);
                if (!result) {
                    return res.status(400).json({ ok: false, error: 'Gamertag inválido (2 a 32 caracteres).' });
                }
                return res.status(200).json({
                    ok: true,
                    gamertag: result.gamertag,
                    sources: result.sources
                });
            }

            const lookupRaw = extractQueryParam(req, 'lookupMatch');
            if (lookupRaw !== '') {
                const matchCode = normalizeMatchCode(lookupRaw);
                if (!matchCode) {
                    return res.status(200).json({ ok: true, matchCode: '', match: null });
                }
                const genDoc = await readDoc(GENERATED_MATCHES_DOC_URL);
                const genList = Array.isArray(genDoc?.matches) ? genDoc.matches : [];
                const found = genList.find((m) => m && String(m.matchCode) === matchCode) || null;
                return res.status(200).json({
                    ok: true,
                    matchCode,
                    match: found
                });
            }

            const lookupTrnRaw = extractQueryParam(req, 'lookupTournament');
            if (lookupTrnRaw !== '') {
                const tournamentId = normalizeTournamentId(lookupTrnRaw);
                if (!tournamentId) {
                    return res.status(200).json({ ok: true, tournament: null });
                }
                const [trnDoc, winnerDoc, mvpsDoc] = await Promise.all([
                    readDoc(`${TOURNAMENTS_COL_URL}/${encodeURIComponent(tournamentId)}`).catch(() => null),
                    readDoc(`${TOURNAMENT_WINNERS_COL_URL}/${encodeURIComponent(tournamentId)}`).catch(() => null),
                    readDoc(TOURNAMENT_MVPS_DOC_URL).catch(() => null)
                ]);
                const sourceDoc = trnDoc || winnerDoc;
                if (!sourceDoc) {
                    return res.status(200).json({ ok: true, tournament: null });
                }
                const players = extractTournamentPlayers(trnDoc || winnerDoc);
                const trnEntry = mvpsDoc?.byTournament?.[tournamentId] || null;
                const mentions = Array.isArray(trnEntry?.mentions) ? trnEntry.mentions : [];
                const { mvpRanking, topMvp } = computeTournamentMvpRanking(mentions);

                return res.status(200).json({
                    ok: true,
                    tournament: {
                        id: tournamentId,
                        name: String(sourceDoc.name || sourceDoc.tournamentName || `Torneo ${tournamentId}`),
                        status: String(sourceDoc.status || (winnerDoc ? 'finished' : 'active')),
                        players,
                        mentions,
                        mvpRanking,
                        topMvp
                    }
                });
            }

            let cached = publicGetCache.data;
            const cacheFresh = cached && (now - publicGetCache.at < PUBLIC_GET_TTL_MS) && cached.todayCO === todayCO && cached.monthKey === monthKey;
            if (!cacheFresh) {
                const [rawLobby, rawSeason, rawClipsDoc] = await Promise.all([
                    readDoc(LOBBY_DOC_URL),
                    readDoc(SEASON_DOC_URL),
                    readDoc(CLIPS_DOC_URL)
                ]);

                const { lobby: tonightLobby, resetNeeded } = normalizeLobby(rawLobby, todayCO);
                const { season, rolledOver } = normalizeSeason(rawSeason, monthKey);

                // Persistir reinicios automáticos si cambió el día o el mes
                const persistOps = [];
                if (resetNeeded) persistOps.push(writeDoc(LOBBY_DOC_URL, tonightLobby));
                if (rolledOver) persistOps.push(writeDoc(SEASON_DOC_URL, season));
                if (persistOps.length > 0) {
                    await Promise.allSettled(persistOps);
                }

                const analytics = computeSeasonAnalytics(season);
                cached = {
                    todayCO,
                    monthKey,
                    tonightLobby,
                    analytics,
                    rawClips: rawClipsDoc?.clips || []
                };
                publicGetCache = { at: now, data: cached };
            }

            if (!sessionUser || !sessionUser.uid) {
                res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=120');
            }
            const clips = sanitizeClipsForResponse(cached.rawClips, voterKey);

            return res.status(200).json({
                ok: true,
                todayCO: cached.todayCO,
                monthKey: cached.monthKey,
                tonightLobby: cached.tonightLobby,
                seasonTop3: cached.analytics.seasonTop3,
                allSeasonPlayers: cached.analytics.allSeasonPlayers,
                rivalriesByPlayer: cached.analytics.rivalriesByPlayer,
                recentMatches: cached.analytics.recentMatches,
                clips
            });
        }

        if (req.method !== 'POST') {
            return res.status(405).json({ ok: false, error: 'Método no permitido.' });
        }

        publicGetCache.at = 0;

        const clientIp = extractClientIp(req);
        let body = {};
        try {
            body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
        } catch {
            return res.status(400).json({ ok: false, error: 'JSON inválido en la solicitud.' });
        }

        const action = String(body.action || '').trim();

        // --------------------------------------------------------------------
        // 1. LOBBY TOGGLE (exclusivo para usuarios con Google + Gamertag)
        // --------------------------------------------------------------------
        if (action === 'lobby_toggle') {
            const rl = checkRateLimit('community-lobby', clientIp, 25, 5 * 60 * 1000);
            if (!rl.allowed) {
                res.setHeader('Retry-After', String(rl.retryAfterSec));
                return res.status(429).json({ ok: false, error: `Demasiados cambios seguidos. Espera ${rl.retryAfterSec}s.` });
            }

            if (!sessionUser || !sessionUser.uid) {
                return res.status(401).json({
                    ok: false,
                    error: 'GOOGLE_AUTH_REQUIRED',
                    message: 'Inicia sesión con Google para apuntarte al lobby de hoy.'
                });
            }

            const profilesDoc = await readDoc(USER_PROFILES_DOC_URL);
            const userProfile = profilesDoc?.profiles?.[sessionUser.uid] || null;
            const gamertag = normalizeGamertag(userProfile?.gamertag || '');
            if (gamertag.length < 2) {
                return res.status(403).json({
                    ok: false,
                    error: 'GAMERTAG_REQUIRED',
                    message: 'Vincula tu Gamertag en tu Pase Spartan antes de apuntarte al lobby.'
                });
            }

            const rawLobby = await readDoc(LOBBY_DOC_URL);
            const { lobby } = normalizeLobby(rawLobby, todayCO);

            if (body.targetTime && String(body.targetTime).trim()) {
                lobby.targetTime = String(body.targetTime).trim().slice(0, 20);
            }

            const gtLower = gamertag.toLowerCase();
            const existingIdx = lobby.players.findIndex((p) => {
                if (!p) return false;
                if (p.uid && p.uid === sessionUser.uid) return true;
                return normalizeGamertag(p.gamertag).toLowerCase() === gtLower;
            });

            let joined = false;
            let discordNotified = false;

            if (existingIdx !== -1) {
                lobby.players.splice(existingIdx, 1);
                if (lobby.players.length < MAX_LOBBY_SLOTS) {
                    lobby.fullNotified = false;
                }
                joined = false;
            } else {
                if (lobby.players.length >= MAX_LOBBY_SLOTS) {
                    return res.status(409).json({
                        ok: false,
                        error: 'El lobby de hoy ya alcanzó el máximo de 8/8 Spartans.'
                    });
                }
                lobby.players.push({
                    id: `lob_${now}_${crypto.randomBytes(2).toString('hex')}`,
                    gamertag,
                    uid: sessionUser.uid,
                    picture: sessionUser.picture || '',
                    joinedAt: now
                });
                joined = true;

                if (lobby.players.length === MAX_LOBBY_SLOTS && !lobby.fullNotified) {
                    discordNotified = await notifyDiscordLobbyFull(lobby);
                    if (discordNotified) lobby.fullNotified = true;
                }
            }

            lobby.updatedAt = now;
            await writeDoc(LOBBY_DOC_URL, lobby);

            return res.status(200).json({
                ok: true,
                joined,
                discordNotified,
                tonightLobby: lobby
            });
        }

        // --------------------------------------------------------------------
        // 2. LOBBY RESET (admin o cambio automático de día Colombia)
        // --------------------------------------------------------------------
        if (action === 'lobby_reset') {
            const rawLobby = await readDoc(LOBBY_DOC_URL);
            const isAdmin = verifyMasterAdminKey(req, body.adminKey);
            const isDayChanged = !rawLobby || rawLobby.dateKey !== todayCO;

            if (!isAdmin && !isDayChanged) {
                return res.status(401).json({ ok: false, error: 'Se requiere clave de administrador para reiniciar el lobby hoy.' });
            }

            const fresh = createFreshLobby(todayCO, body.targetTime || rawLobby?.targetTime || DEFAULT_LOBBY_TIME);
            await writeDoc(LOBBY_DOC_URL, fresh);

            return res.status(200).json({
                ok: true,
                tonightLobby: fresh
            });
        }

        // --------------------------------------------------------------------
        // 3A. REGISTER GENERATED MATCH (guarda MATCH #XXXX del balanceador)
        // --------------------------------------------------------------------
        if (action === 'register_generated_match') {
            const rl = checkRateLimit('community-gen-match', clientIp, 30, 5 * 60 * 1000);
            if (!rl.allowed) {
                res.setHeader('Retry-After', String(rl.retryAfterSec));
                return res.status(429).json({ ok: false, error: `Demasiadas solicitudes. Espera ${rl.retryAfterSec}s.` });
            }

            const matchCode = normalizeMatchCode(body.matchCode || body.code);
            if (!matchCode) {
                return res.status(400).json({
                    ok: false,
                    error: 'MATCH_CODE_REQUIRED',
                    message: 'El ID de la partida debe tener 4 dígitos (ej: 4827).'
                });
            }

            const teamEagle = cleanTeamList(body.teamEagle);
            const teamCobra = cleanTeamList(body.teamCobra);
            if (teamEagle.length === 0 || teamCobra.length === 0) {
                return res.status(400).json({
                    ok: false,
                    error: 'TEAMS_REQUIRED',
                    message: 'Ambos equipos (Eagle y Cobra) deben tener al menos 1 jugador.'
                });
            }

            const mode = String(body.mode || '4v4').replace(/\s+/g, ' ').trim().slice(0, 32) || '4v4';
            const genDoc = await readDoc(GENERATED_MATCHES_DOC_URL);
            const genList = Array.isArray(genDoc?.matches) ? [...genDoc.matches] : [];

            const existingIdx = genList.findIndex((m) => m && String(m.matchCode) === matchCode);
            if (existingIdx !== -1) {
                return res.status(200).json({
                    ok: true,
                    alreadyExists: true,
                    match: genList[existingIdx]
                });
            }

            const entry = {
                matchCode,
                teamEagle,
                teamCobra,
                mode,
                createdAt: now,
                logged: false
            };

            genList.unshift(entry);
            await writeDoc(GENERATED_MATCHES_DOC_URL, {
                matches: genList.slice(0, MAX_GENERATED_MATCHES),
                updatedAt: now
            });

            return res.status(200).json({
                ok: true,
                match: entry
            });
        }

        // --------------------------------------------------------------------
        // 3B. LOG MATCH (exige Google + Gamertag + participación en MATCH #XXXX)
        // --------------------------------------------------------------------
        if (action === 'log_match') {
            const rl = checkRateLimit('community-match', clientIp, 15, 5 * 60 * 1000);
            if (!rl.allowed) {
                res.setHeader('Retry-After', String(rl.retryAfterSec));
                return res.status(429).json({ ok: false, error: `Espera ${rl.retryAfterSec}s antes de registrar otra partida.` });
            }

            if (!sessionUser || !sessionUser.uid) {
                return res.status(401).json({
                    ok: false,
                    error: 'GOOGLE_AUTH_REQUIRED',
                    message: 'Inicia sesión con Google para registrar el resultado de una partida.'
                });
            }

            const profilesDoc = await readDoc(USER_PROFILES_DOC_URL);
            const userProfile = profilesDoc?.profiles?.[sessionUser.uid] || null;
            const verifiedGamertag = normalizeGamertag(userProfile?.gamertag || '');
            if (verifiedGamertag.length < 2) {
                return res.status(403).json({
                    ok: false,
                    error: 'GAMERTAG_REQUIRED',
                    message: 'Vincula tu Gamertag en tu Pase Spartan antes de registrar una partida.'
                });
            }

            const matchCode = normalizeMatchCode(body.matchCode || body.code);
            if (!matchCode) {
                return res.status(400).json({
                    ok: false,
                    error: 'MATCH_CODE_REQUIRED',
                    message: 'Debes ingresar el ID de la partida de 4 dígitos (ej: 4827).'
                });
            }

            const genDoc = await readDoc(GENERATED_MATCHES_DOC_URL);
            const genList = Array.isArray(genDoc?.matches) ? [...genDoc.matches] : [];
            const genIdx = genList.findIndex((m) => m && String(m.matchCode) === matchCode);

            if (genIdx === -1) {
                return res.status(404).json({
                    ok: false,
                    error: 'MATCH_CODE_NOT_FOUND',
                    message: `Ese ID de partida (#${matchCode}) no existe. Genera primero las escuadras en el balanceador.`
                });
            }

            const genMatch = genList[genIdx];
            if (genMatch.logged === true) {
                return res.status(409).json({
                    ok: false,
                    error: 'MATCH_ALREADY_LOGGED',
                    message: `La partida #${matchCode} ya fue registrada.`
                });
            }

            // Usar EXCLUSIVAMENTE las escuadras oficiales generadas por el balanceador
            const teamEagle = cleanTeamList(genMatch.teamEagle);
            const teamCobra = cleanTeamList(genMatch.teamCobra);
            if (teamEagle.length === 0 || teamCobra.length === 0) {
                return res.status(400).json({ ok: false, error: 'Las escuadras oficiales del Match están incompletas.' });
            }

            // Regla de participación obligatoria (case-insensitive)
            const verifiedLower = verifiedGamertag.toLowerCase();
            const allMatchPlayers = [...teamEagle, ...teamCobra];
            const participated = allMatchPlayers.some((gt) => gt.toLowerCase() === verifiedLower);
            if (!participated) {
                return res.status(403).json({
                    ok: false,
                    error: 'NOT_IN_MATCH',
                    message: `Solo un jugador que participó en el Match #${matchCode} (Equipo Azul o Equipo Rojo) puede registrar su resultado.`
                });
            }

            const rawScoreEagle = Number(body.scoreEagle);
            const rawScoreCobra = Number(body.scoreCobra);
            if (!Number.isFinite(rawScoreEagle) || !Number.isFinite(rawScoreCobra) || rawScoreEagle < 0 || rawScoreCobra < 0) {
                return res.status(400).json({
                    ok: false,
                    error: 'INVALID_SCORE',
                    message: 'Ingresa marcadores numéricos válidos para Equipo Azul y Equipo Rojo.'
                });
            }

            const scoreEagle = Math.max(0, Math.min(999, Math.round(rawScoreEagle)));
            const scoreCobra = Math.max(0, Math.min(999, Math.round(rawScoreCobra)));
            if (scoreEagle === scoreCobra) {
                return res.status(400).json({
                    ok: false,
                    error: 'TIE_NOT_ALLOWED',
                    message: 'El marcador no puede quedar empatado. Ingresa el marcador ganador de Equipo Azul o Equipo Rojo.'
                });
            }

            const winner = scoreEagle > scoreCobra ? 'eagle' : 'cobra';
            const mapName = String(body.mapName || '').replace(/\s+/g, ' ').trim().slice(0, 48) || 'Partida Personalizada';

            const requestedMvp = normalizeGamertag(body.mvpGamertag || '');
            const matchedMvp = requestedMvp
                ? (allMatchPlayers.find((gt) => gt.toLowerCase() === requestedMvp.toLowerCase()) || '')
                : '';

            const rawSeason = await readDoc(SEASON_DOC_URL);
            const { season } = normalizeSeason(rawSeason, monthKey);

            const matchRecord = {
                id: `m_${now}_${crypto.randomBytes(2).toString('hex')}`,
                matchCode,
                teamEagle,
                teamCobra,
                scoreEagle,
                scoreCobra,
                winner,
                mapName,
                mvpGamertag: matchedMvp,
                createdAt: now,
                dateLabel: getColombiaDateLabel(now),
                loggedBy: verifiedGamertag,
                loggedByUid: sessionUser.uid
            };

            const ensurePlayer = (gt) => {
                const key = gt.toLowerCase();
                if (!season.players[key]) {
                    season.players[key] = {
                        gamertag: gt,
                        wins: 0,
                        losses: 0,
                        mvps: 0
                    };
                } else {
                    season.players[key].gamertag = gt;
                }
                return season.players[key];
            };

            const eagleWon = winner === 'eagle';
            for (const gt of teamEagle) {
                const p = ensurePlayer(gt);
                if (eagleWon) p.wins += 1;
                else p.losses += 1;
            }
            for (const gt of teamCobra) {
                const p = ensurePlayer(gt);
                if (!eagleWon) p.wins += 1;
                else p.losses += 1;
            }
            if (matchedMvp) {
                const mvpKey = matchedMvp.toLowerCase();
                if (season.players[mvpKey]) {
                    season.players[mvpKey].mvps = Number(season.players[mvpKey].mvps || 0) + 1;
                }
            }

            season.matches.unshift(matchRecord);
            season.matches = season.matches.slice(0, MAX_MATCHES_PER_MONTH);
            season.updatedAt = now;

            genList[genIdx] = {
                ...genMatch,
                logged: true,
                loggedAt: now,
                loggedBy: verifiedGamertag
            };

            await Promise.all([
                writeDoc(SEASON_DOC_URL, season),
                writeDoc(GENERATED_MATCHES_DOC_URL, {
                    matches: genList.slice(0, MAX_GENERATED_MATCHES),
                    updatedAt: now
                })
            ]);

            const analytics = computeSeasonAnalytics(season);
            return res.status(200).json({
                ok: true,
                monthKey,
                matchCode,
                match: matchRecord,
                seasonTop3: analytics.seasonTop3,
                allSeasonPlayers: analytics.allSeasonPlayers,
                rivalriesByPlayer: analytics.rivalriesByPlayer,
                recentMatches: analytics.recentMatches
            });
        }

        // --------------------------------------------------------------------
        // 3C. LOG TOURNAMENT MVP (registra MVP por partida en TRN-XXXX)
        // --------------------------------------------------------------------
        if (action === 'log_tournament_mvp') {
            const rl = checkRateLimit('community-trn-mvp', clientIp, 20, 5 * 60 * 1000);
            if (!rl.allowed) {
                res.setHeader('Retry-After', String(rl.retryAfterSec));
                return res.status(429).json({ ok: false, error: `Espera ${rl.retryAfterSec}s antes de registrar otro MVP.` });
            }

            if (!sessionUser || !sessionUser.uid) {
                return res.status(401).json({
                    ok: false,
                    error: 'GOOGLE_AUTH_REQUIRED',
                    message: 'Inicia sesión con Google o Discord para registrar el MVP del torneo.'
                });
            }

            const profilesDoc = await readDoc(USER_PROFILES_DOC_URL);
            const userProfile = profilesDoc?.profiles?.[sessionUser.uid] || null;
            const verifiedGamertag = normalizeGamertag(userProfile?.gamertag || '');
            if (verifiedGamertag.length < 2) {
                return res.status(403).json({
                    ok: false,
                    error: 'GAMERTAG_REQUIRED',
                    message: 'Vincula tu Gamertag en tu Pase Spartan antes de registrar un MVP.'
                });
            }

            const tournamentId = normalizeTournamentId(body.tournamentId || body.code);
            if (!tournamentId) {
                return res.status(400).json({
                    ok: false,
                    error: 'TOURNAMENT_ID_REQUIRED',
                    message: 'Escribe un ID de torneo válido (ej: TRN-4821).'
                });
            }

            const trnDoc = await readDoc(`${TOURNAMENTS_COL_URL}/${encodeURIComponent(tournamentId)}`).catch(() => null);
            if (!trnDoc) {
                return res.status(404).json({
                    ok: false,
                    error: 'TOURNAMENT_NOT_FOUND',
                    message: `No se encontró el torneo ${tournamentId}. Verifica el ID.`
                });
            }

            const requestedMvp = normalizeGamertag(body.mvpGamertag || '');
            if (requestedMvp.length < 2) {
                return res.status(400).json({
                    ok: false,
                    error: 'INVALID_MVP_PLAYER',
                    message: 'Selecciona el jugador MVP de la partida.'
                });
            }

            const trnPlayers = extractTournamentPlayers(trnDoc);
            let finalMvp = requestedMvp;
            if (trnPlayers.length > 0) {
                const matched = trnPlayers.find((gt) => gt.toLowerCase() === requestedMvp.toLowerCase());
                if (!matched) {
                    return res.status(400).json({
                        ok: false,
                        error: 'INVALID_MVP_PLAYER',
                        message: `El jugador "${requestedMvp}" no aparece inscrito en el torneo ${tournamentId}.`
                    });
                }
                finalMvp = matched;
            }

            const matchLabel = String(body.matchLabel || 'Partida').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Partida';
            const mention = {
                id: `tmvp_${now}_${crypto.randomBytes(2).toString('hex')}`,
                matchLabel,
                mvpGamertag: finalMvp,
                reportedBy: verifiedGamertag,
                createdAt: now,
                dateLabel: getColombiaDateLabel(now)
            };

            const mvpsDoc = await readDoc(TOURNAMENT_MVPS_DOC_URL).catch(() => null);
            const byTournament = mvpsDoc && mvpsDoc.byTournament && typeof mvpsDoc.byTournament === 'object'
                ? { ...mvpsDoc.byTournament }
                : {};
            const existingEntry = byTournament[tournamentId] && typeof byTournament[tournamentId] === 'object'
                ? byTournament[tournamentId]
                : {};
            const mentions = Array.isArray(existingEntry.mentions) ? [...existingEntry.mentions] : [];
            mentions.unshift(mention);
            const trimmedMentions = mentions.slice(0, 100);
            const { mvpRanking, topMvp } = computeTournamentMvpRanking(trimmedMentions);

            byTournament[tournamentId] = {
                tournamentId,
                mentions: trimmedMentions,
                topMvp,
                mvpRanking,
                updatedAt: now
            };

            await writeDoc(TOURNAMENT_MVPS_DOC_URL, {
                byTournament,
                updatedAt: now
            });

            return res.status(200).json({
                ok: true,
                tournamentId,
                mention,
                mvpRanking,
                topMvp
            });
        }

        // --------------------------------------------------------------------
        // 4. SUBMIT CLIP (YouTube/Shorts, Xbox, Medal o TikTok)
        // --------------------------------------------------------------------
        if (action === 'submit_clip') {
            const rl = checkRateLimit('community-clip-submit', clientIp, 6, 10 * 60 * 1000);
            if (!rl.allowed) {
                res.setHeader('Retry-After', String(rl.retryAfterSec));
                return res.status(429).json({
                    ok: false,
                    error: `Has enviado varios clips seguidos. Espera ${rl.retryAfterSec}s.`
                });
            }

            const gamertag = normalizeGamertag(body.gamertag || sessionUser?.name || '');
            if (gamertag.length < 2) {
                return res.status(400).json({ ok: false, error: 'Escribe tu Gamertag (mínimo 2 caracteres).' });
            }

            const title = String(body.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
            if (title.length < 3) {
                return res.status(400).json({ ok: false, error: 'Escribe un título para el clip (mínimo 3 caracteres).' });
            }

            const urlCheck = validateClipUrl(body.url);
            if (!urlCheck.valid) {
                return res.status(400).json({ ok: false, error: urlCheck.error });
            }

            const allowedPlatforms = new Set(['youtube', 'xbox', 'medal', 'tiktok']);
            const requestedPlatform = String(body.platform || '').trim().toLowerCase();
            const platform = allowedPlatforms.has(requestedPlatform) ? requestedPlatform : urlCheck.detectedPlatform;

            const rawClipsDoc = await readDoc(CLIPS_DOC_URL);
            const clipsArr = Array.isArray(rawClipsDoc?.clips) ? [...rawClipsDoc.clips] : [];

            const newClip = {
                id: `clip_${now}_${crypto.randomBytes(3).toString('hex')}`,
                gamertag,
                title,
                url: urlCheck.url,
                platform,
                votes: 0,
                voterKeys: [],
                authorUid: sessionUser?.uid || null,
                createdAt: now,
                dateLabel: getColombiaDateLabel(now)
            };

            clipsArr.unshift(newClip);
            const trimmed = clipsArr.slice(0, MAX_CLIPS);
            await writeDoc(CLIPS_DOC_URL, { clips: trimmed, updatedAt: now });

            const sanitized = sanitizeClipsForResponse(trimmed, voterKey);
            return res.status(200).json({
                ok: true,
                clip: sanitized.find((c) => c.id === newClip.id) || null,
                clips: sanitized
            });
        }

        // --------------------------------------------------------------------
        // 5. VOTE CLIP (1 voto por cuenta Google o por hash de IP)
        // --------------------------------------------------------------------
        if (action === 'vote_clip') {
            const rl = checkRateLimit('community-clip-vote', clientIp, 30, 5 * 60 * 1000);
            if (!rl.allowed) {
                res.setHeader('Retry-After', String(rl.retryAfterSec));
                return res.status(429).json({ ok: false, error: `Demasiados votos seguidos. Espera ${rl.retryAfterSec}s.` });
            }

            const clipId = String(body.clipId || '').trim();
            if (!clipId) {
                return res.status(400).json({ ok: false, error: 'Falta el clipId.' });
            }

            const rawClipsDoc = await readDoc(CLIPS_DOC_URL);
            const clipsArr = Array.isArray(rawClipsDoc?.clips) ? [...rawClipsDoc.clips] : [];
            const idx = clipsArr.findIndex((c) => c && c.id === clipId);
            if (idx === -1) {
                return res.status(404).json({ ok: false, error: 'Clip no encontrado.' });
            }

            const target = clipsArr[idx];
            const voterKeys = Array.isArray(target.voterKeys) ? [...target.voterKeys] : [];
            if (voterKeys.includes(voterKey)) {
                return res.status(409).json({
                    ok: false,
                    alreadyVoted: true,
                    error: 'Ya votaste por este clip.'
                });
            }

            voterKeys.push(voterKey);
            target.voterKeys = voterKeys;
            target.votes = Number(target.votes || 0) + 1;
            clipsArr[idx] = target;

            await writeDoc(CLIPS_DOC_URL, { clips: clipsArr, updatedAt: now });

            const sanitized = sanitizeClipsForResponse(clipsArr, voterKey);
            return res.status(200).json({
                ok: true,
                clipId,
                votes: target.votes,
                clips: sanitized
            });
        }

        return res.status(400).json({ ok: false, error: 'Acción no reconocida.' });
    } catch (err) {
        return res.status(500).json({
            ok: false,
            error: 'Error interno en el Hub Comunitario.',
            detail: process.env.HALO_LOCAL_PREVIEW === '1' ? String(err?.message || err) : undefined
        });
    }
}
