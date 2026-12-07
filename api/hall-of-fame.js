// ============================================================================
// UNSC TAC-BALANCER V2 — VERCEL SERVERLESS FUNCTION (api/hall-of-fame.js)
// Salón de la Fama Comunitario (Wompi + Llave @3105643224):
//   - Guarda registros en hallOfFameData/mainBoard (separado de rosterData/mainRoster)
//   - Registra intención con Gamertag/Nombre como 'pending'
//   - El Administrador Principal aprueba en 1 clic o agrega manualmente
//   - Nunca expone montos ni datos sensibles
// ============================================================================

import crypto from 'node:crypto';
import { applyStrictCors, extractClientIp, checkRateLimit, verifyMasterAdminKey } from '../lib/security-utils.js';

const FIRESTORE_BASE = 'https://firestore.googleapis.com/v1/projects/halomatch-d9240/databases/(default)/documents/artifacts/halomatch-d9240/public/data';
const HOF_DOC_URL = `${FIRESTORE_BASE}/hallOfFameData/mainBoard`;
const TOURNAMENT_WINNERS_COL_URL = `${FIRESTORE_BASE}/tournamentWinners`;
const TOURNAMENT_MVPS_DOC_URL = `${FIRESTORE_BASE}/communityHubData/tournamentMvps`;
const MAX_ENTRIES = 250;
const DEDUP_WINDOW_MS = 10 * 60 * 1000;
const HOF_GET_TTL_MS = 30000;
let hofPublicCache = { at: 0, payload: null };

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

function normalizeMessage(raw) {
    return String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 100);
}

function normalizeChannel(raw) {
    return String(raw || '').toLowerCase() === 'llave' ? 'llave' : 'wompi';
}

async function readHofBoard() {
    try {
        const res = await fetch(`${HOF_DOC_URL}?t=${Date.now()}`, { cache: 'no-store' });
        if (res.status === 404) {
            return { exists: false, entries: [] };
        }
        if (!res.ok) {
            throw new Error(`Firestore read failed (${res.status})`);
        }
        const json = await res.json();
        const parsed = json && json.fields ? fromFirestoreValue({ mapValue: { fields: json.fields } }) : null;
        const entries = parsed && Array.isArray(parsed.entries) ? parsed.entries : [];
        return { exists: true, entries };
    } catch (err) {
        throw err;
    }
}

async function writeHofBoard(entries) {
    const trimmed = entries.slice(0, MAX_ENTRIES);
    const docPayload = {
        entries: trimmed,
        updatedAt: Date.now()
    };
    const res = await fetch(HOF_DOC_URL, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: toFirestoreValue(docPayload).mapValue.fields })
    });
    if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Firestore write failed (${res.status}): ${errText}`);
    }
    return trimmed;
}

export function buildTournamentHall(winnerDocs, mvpsByTournament = {}) {
    const winners = Array.isArray(winnerDocs) ? winnerDocs : [];
    const mvpsMap = mvpsByTournament && typeof mvpsByTournament === 'object' ? mvpsByTournament : {};

    const rankMentions = (mentions) => {
        const counts = new Map();
        for (const m of (Array.isArray(mentions) ? mentions : [])) {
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
        return Array.from(counts.values())
            .sort((a, b) => (b.count !== a.count ? b.count - a.count : b.latestAt - a.latestAt))
            .map(({ gamertag, count }) => ({ gamertag, count }));
    };

    return winners
        .filter((w) => w && (w.tournamentId || w.teamName || w.winnerTeamName))
        .map((w) => {
            const tournamentId = String(w.tournamentId || '').trim().toUpperCase();
            const mvpEntry = mvpsMap[tournamentId] || null;
            const mvpRanking = Array.isArray(mvpEntry?.mentions)
                ? rankMentions(mvpEntry.mentions)
                : (Array.isArray(mvpEntry?.mvpRanking) ? mvpEntry.mvpRanking : []);
            const topMvp = mvpRanking.length > 0 ? mvpRanking[0] : (mvpEntry?.topMvp || null);

            const parsedDateMs = w.finishedAt
                ? Number(w.finishedAt)
                : (w.date ? Date.parse(`${String(w.date)}T12:00:00Z`) : 0);
            const finishedAt = Number.isFinite(parsedDateMs) && parsedDateMs > 0 ? parsedDateMs : 0;

            const rawPlayers = Array.isArray(w.winnerPlayers)
                ? w.winnerPlayers
                : (Array.isArray(w.players) ? w.players : []);
            const winnerPlayers = rawPlayers
                .map((p) => normalizeGamertag(typeof p === 'string' ? p : (p?.gamertag || p?.name || '')))
                .filter(Boolean);

            return {
                tournamentId,
                tournamentName: String(w.tournamentName || `Torneo ${tournamentId || 'HCS'}`),
                winnerTeamName: String(w.winnerTeamName || w.teamName || 'Equipo Campeón'),
                winnerPlayers,
                format: String(w.format || ''),
                finishedAt,
                dateLabel: w.dateLabel || (finishedAt ? getColombiaDateLabel(finishedAt) : String(w.date || '')),
                topMvp,
                mvpRanking
            };
        })
        .sort((a, b) => Number(b.finishedAt || 0) - Number(a.finishedAt || 0));
}

async function readTournamentHallData() {
    try {
        const [winnersRes, mvpsRes] = await Promise.allSettled([
            fetch(`${TOURNAMENT_WINNERS_COL_URL}?pageSize=100&t=${Date.now()}`, { cache: 'no-store' }),
            fetch(`${TOURNAMENT_MVPS_DOC_URL}?t=${Date.now()}`, { cache: 'no-store' })
        ]);

        const winnerDocs = [];
        if (winnersRes.status === 'fulfilled' && winnersRes.value.ok) {
            const json = await winnersRes.value.json().catch(() => null);
            const docs = Array.isArray(json?.documents) ? json.documents : [];
            for (const doc of docs) {
                if (doc && doc.fields) {
                    const parsed = fromFirestoreValue({ mapValue: { fields: doc.fields } });
                    if (parsed) winnerDocs.push(parsed);
                }
            }
        }

        let mvpsByTournament = {};
        if (mvpsRes.status === 'fulfilled' && mvpsRes.value.ok) {
            const json = await mvpsRes.value.json().catch(() => null);
            const parsed = json && json.fields ? fromFirestoreValue({ mapValue: { fields: json.fields } }) : null;
            if (parsed && parsed.byTournament && typeof parsed.byTournament === 'object') {
                mvpsByTournament = parsed.byTournament;
            }
        }

        return buildTournamentHall(winnerDocs, mvpsByTournament);
    } catch {
        return [];
    }
}

function formatResponse(entries, includePending, tournamentHall = undefined) {
    const approved = entries
        .filter((e) => e && e.status === 'approved')
        .sort((a, b) => Number(b.approvedAt || b.createdAt || 0) - Number(a.approvedAt || a.createdAt || 0));

    const pending = includePending
        ? entries
            .filter((e) => e && e.status === 'pending')
            .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
        : [];

    const out = {
        ok: true,
        approved,
        pending,
        totalApproved: approved.length
    };
    if (Array.isArray(tournamentHall)) {
        out.tournamentHall = tournamentHall;
    }
    return out;
}

export default async function handler(req, res) {
    applyStrictCors(req, res, 'GET, POST, OPTIONS', 'x-admin-key');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

    if (req.method === 'OPTIONS') return res.status(200).end();

    try {
        if (req.method === 'GET') {
            const wantsPending = req.query?.includePending === '1';
            if (wantsPending && !verifyMasterAdminKey(req)) {
                return res.status(401).json({ ok: false, error: 'Acceso de administrador no autorizado.' });
            }
            const nowMs = Date.now();
            if (!wantsPending && hofPublicCache.payload && (nowMs - hofPublicCache.at < HOF_GET_TTL_MS)) {
                res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=120');
                return res.status(200).json(hofPublicCache.payload);
            }
            const [board, tournamentHall] = await Promise.all([
                readHofBoard(),
                readTournamentHallData()
            ]);
            const payload = formatResponse(board.entries, wantsPending, tournamentHall);
            if (!wantsPending) {
                hofPublicCache = { at: nowMs, payload };
                res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=120');
            }
            return res.status(200).json(payload);
        }

        if (req.method !== 'POST') {
            return res.status(405).json({ ok: false, error: 'Método no permitido' });
        }

        hofPublicCache.at = 0;

        const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
        const action = String(body.action || '').trim();
        const now = Date.now();

        if (action === 'approve' || action === 'add_approved' || action === 'delete') {
            if (!verifyMasterAdminKey(req, body.adminKey)) {
                return res.status(401).json({ ok: false, error: 'Acceso de administrador no autorizado.' });
            }
        } else if (action === 'register') {
            const clientIp = extractClientIp(req);
            const rl = checkRateLimit('hof-register', clientIp, 15, 10 * 60 * 1000);
            if (!rl.allowed) {
                res.setHeader('Retry-After', String(rl.retryAfterSec));
                return res.status(429).json({
                    ok: false,
                    error: `Demasiados registros seguidos. Espera ${rl.retryAfterSec}s.`
                });
            }
        }

        const board = await readHofBoard();
        let entries = Array.isArray(board.entries) ? [...board.entries] : [];

        if (action === 'register') {
            const gamertag = normalizeGamertag(body.gamertag);
            if (gamertag.length < 2) {
                return res.status(400).json({ ok: false, error: 'Escribe tu Gamertag o Nombre (mínimo 2 caracteres).' });
            }
            if (body.consentAccepted !== true) {
                return res.status(400).json({
                    ok: false,
                    error: 'Debes autorizar la Política de Tratamiento de Datos antes de continuar.'
                });
            }
            const channel = normalizeChannel(body.channel);
            const message = normalizeMessage(body.message);
            const policyVersion = String(body.policyVersion || 'privacidad-v1.0').trim().slice(0, 32) || 'privacidad-v1.0';
            const acceptedAtUtc = new Date(now).toISOString();
            const consentSource = channel === 'llave' ? 'donate-llave' : 'donate-wompi';
            const keyLower = gamertag.toLowerCase();

            const existingPending = entries.find((e) =>
                e &&
                e.status === 'pending' &&
                String(e.gamertag || '').trim().toLowerCase() === keyLower &&
                (now - Number(e.createdAt || 0)) < DEDUP_WINDOW_MS
            );

            if (existingPending) {
                existingPending.channel = channel;
                if (message) existingPending.message = message;
                existingPending.createdAt = now;
                existingPending.dateLabel = getColombiaDateLabel(now);
                existingPending.policyVersion = policyVersion;
                existingPending.acceptedAtUtc = acceptedAtUtc;
                existingPending.consentSource = consentSource;
            } else {
                entries.unshift({
                    id: `hof_${now}_${crypto.randomBytes(3).toString('hex')}`,
                    gamertag,
                    message,
                    channel,
                    status: 'pending',
                    createdAt: now,
                    approvedAt: 0,
                    dateLabel: getColombiaDateLabel(now),
                    policyVersion,
                    acceptedAtUtc,
                    consentSource
                });
            }

            entries = await writeHofBoard(entries);
            return res.status(200).json({
                ...formatResponse(entries, false),
                registered: true,
                gamertag,
                channel
            });
        }

        if (action === 'approve') {
            const id = String(body.id || '').trim();
            if (!id) {
                return res.status(400).json({ ok: false, error: 'Falta el id del registro.' });
            }
            const idx = entries.findIndex((e) => e && e.id === id);
            if (idx === -1) {
                return res.status(404).json({ ok: false, error: 'Registro no encontrado.' });
            }
            entries[idx] = {
                ...entries[idx],
                status: 'approved',
                approvedAt: now,
                dateLabel: entries[idx].dateLabel || getColombiaDateLabel(now)
            };
            entries = await writeHofBoard(entries);
            return res.status(200).json(formatResponse(entries, true));
        }

        if (action === 'add_approved') {
            const gamertag = normalizeGamertag(body.gamertag);
            if (gamertag.length < 2) {
                return res.status(400).json({ ok: false, error: 'Escribe el Gamertag o Nombre (mínimo 2 caracteres).' });
            }
            const channel = normalizeChannel(body.channel);
            const message = normalizeMessage(body.message);
            entries.unshift({
                id: `hof_${now}_${crypto.randomBytes(3).toString('hex')}`,
                gamertag,
                message,
                channel,
                status: 'approved',
                createdAt: now,
                approvedAt: now,
                dateLabel: getColombiaDateLabel(now)
            });
            entries = await writeHofBoard(entries);
            return res.status(200).json(formatResponse(entries, true));
        }

        if (action === 'delete') {
            const id = String(body.id || '').trim();
            if (!id) {
                return res.status(400).json({ ok: false, error: 'Falta el id del registro.' });
            }
            entries = entries.filter((e) => e && e.id !== id);
            entries = await writeHofBoard(entries);
            return res.status(200).json(formatResponse(entries, true));
        }

        return res.status(400).json({ ok: false, error: 'Acción inválida.' });
    } catch (err) {
        console.error('[hall-of-fame] error:', err?.message || err);
        return res.status(500).json({ ok: false, error: 'Error interno al procesar la solicitud.' });
    }
}
