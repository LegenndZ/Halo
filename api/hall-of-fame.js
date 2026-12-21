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
const ROSTER_DOC_URL = `${FIRESTORE_BASE}/rosterData/mainRoster`;
const USER_PROFILES_DOC_URL = `${FIRESTORE_BASE}/communityHubData/userProfiles`;
const SEASON_STATS_DOC_URL = `${FIRESTORE_BASE}/communityHubData/seasonStats`;
const ARENA_PINS_DOC_URL = `${FIRESTORE_BASE}/tournamentMeta/arenaPassPins`;
const MAX_ENTRIES = 250;
const DEDUP_WINDOW_MS = 10 * 60 * 1000;
const HOF_GET_TTL_MS = 30000;
const MONTHLY_GOAL_COP = 75000;
const VIP_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const PASS_PRICE_MAP = { express: 15000, pro: 50000, legends: 80000, deluxe: 100000 };
const ALLOWED_FUNNEL_EVENTS = new Set([
    'vip_modal_open',
    'vip_llave_click',
    'vip_wompi_click',
    'pass_modal_open',
    'pass_wa_click',
    'vision_scoreboard_ok'
]);
const TIER_CONFIG = {
    apoyo: { id: 'apoyo', label: 'Apoyo Táctico', defaultAmountCop: 5000, grantsVip: false },
    vip: { id: 'vip', label: 'Spartan VIP', defaultAmountCop: 10000, grantsVip: true },
    fundador: { id: 'fundador', label: 'Spartan Fundador', defaultAmountCop: 20000, grantsVip: true }
};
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

function getColombiaMonthKey(ms = Date.now()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Bogota',
        year: 'numeric',
        month: '2-digit'
    }).formatToParts(new Date(ms));
    const y = parts.find((p) => p.type === 'year')?.value || '2026';
    const m = parts.find((p) => p.type === 'month')?.value || '12';
    return `${y}-${m}`;
}

function getColombiaMonthLabel(ms = Date.now()) {
    const raw = new Intl.DateTimeFormat('es-CO', {
        timeZone: 'America/Bogota',
        month: 'long'
    }).format(new Date(ms));
    return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function normalizeTier(raw) {
    const t = String(raw || '').trim().toLowerCase();
    if (t === 'fundador' || t === 'vip' || t === 'apoyo') return t;
    return 'vip';
}

function normalizeAmountCop(rawAmount, tier) {
    const n = Math.round(Number(rawAmount));
    if (Number.isFinite(n) && n >= 1000 && n <= 5000000) return n;
    return (TIER_CONFIG[tier] || TIER_CONFIG.vip).defaultAmountCop;
}

function normalizeSpartanLookupKey(raw) {
    return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function normalizeChannel(raw) {
    return String(raw || '').toLowerCase() === 'llave' ? 'llave' : 'wompi';
}

async function readHofBoard() {
    try {
        const res = await fetch(`${HOF_DOC_URL}?t=${Date.now()}`, { cache: 'no-store' });
        if (res.status === 404) {
            return { exists: false, entries: [], funnel: {} };
        }
        if (!res.ok) {
            throw new Error(`Firestore read failed (${res.status})`);
        }
        const json = await res.json();
        const parsed = json && json.fields ? fromFirestoreValue({ mapValue: { fields: json.fields } }) : null;
        const entries = parsed && Array.isArray(parsed.entries) ? parsed.entries : [];
        const funnel = parsed && parsed.funnel && typeof parsed.funnel === 'object' ? parsed.funnel : {};
        return { exists: true, entries, funnel };
    } catch (err) {
        throw err;
    }
}

async function writeHofBoard(entries, funnel = undefined) {
    const trimmed = entries.slice(0, MAX_ENTRIES);
    const docPayload = {
        entries: trimmed,
        updatedAt: Date.now()
    };
    if (funnel && typeof funnel === 'object') {
        docPayload.funnel = funnel;
    }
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

async function readFsJsonDoc(url) {
    try {
        const r = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
        if (!r.ok) return null;
        const j = await r.json().catch(() => null);
        return j && j.fields ? fromFirestoreValue({ mapValue: { fields: j.fields } }) : null;
    } catch {
        return null;
    }
}

async function buildCommercialAnalytics(entries, funnelObj) {
    const now = Date.now();
    const monthKey = getColombiaMonthKey(now);
    const monthLabel = getColombiaMonthLabel(now);
    const [rosterDoc, profilesDoc, seasonDoc, pinsDoc] = await Promise.all([
        readFsJsonDoc(ROSTER_DOC_URL),
        readFsJsonDoc(USER_PROFILES_DOC_URL),
        readFsJsonDoc(SEASON_STATS_DOC_URL),
        readFsJsonDoc(ARENA_PINS_DOC_URL)
    ]);

    const rosterCount = Array.isArray(rosterDoc?.players) ? rosterDoc.players.length : 0;
    const profilesCount = profilesDoc?.profiles && typeof profilesDoc.profiles === 'object'
        ? Object.keys(profilesDoc.profiles).length
        : 0;
    const seasonMatchesCount = Array.isArray(seasonDoc?.matches) ? seasonDoc.matches.length : 0;

    // Aportes VIP / Fundador / Apoyo
    const approved = entries.filter((e) => e && e.status === 'approved');
    const pending = entries.filter((e) => e && e.status === 'pending');
    let vipMonthCop = 0;
    let vipTotalCop = 0;
    let vipActiveCount = 0;
    const vipMonthByTier = { apoyo: 0, vip: 0, fundador: 0 };

    for (const e of approved) {
        const tier = normalizeTier(e.tier || 'vip');
        const amt = normalizeAmountCop(e.amountCop, tier);
        const ts = Number(e.approvedAt || e.createdAt || 0);
        const mk = e.monthKey || (ts ? getColombiaMonthKey(ts) : '');
        vipTotalCop += amt;
        if (mk === monthKey) {
            vipMonthCop += amt;
            vipMonthByTier[tier] = (vipMonthByTier[tier] || 0) + 1;
        }
        const vipUntil = Number(e.vipUntil || (TIER_CONFIG[tier]?.grantsVip && ts ? ts + VIP_DURATION_MS : 0));
        if (TIER_CONFIG[tier]?.grantsVip && vipUntil > now) vipActiveCount += 1;
    }

    // Pases de Torneo (arenaPassPins)
    const pinsMap = pinsDoc?.pins && typeof pinsDoc.pins === 'object' ? pinsDoc.pins : {};
    const passMonthByType = { express: 0, pro: 0, legends: 0, deluxe: 0 };
    const passTotalByType = { express: 0, pro: 0, legends: 0, deluxe: 0 };
    let passMonthCop = 0;
    let passTotalCop = 0;
    let passGeneratedMonth = 0;
    let passActivatedMonth = 0;

    for (const p of Object.values(pinsMap)) {
        if (!p || typeof p !== 'object') continue;
        const pt = String(p.planType || '').toLowerCase();
        if (!PASS_PRICE_MAP[pt]) continue;
        const price = PASS_PRICE_MAP[pt];
        const createdMk = p.createdAt ? getColombiaMonthKey(Number(p.createdAt)) : '';
        const usedMk = p.usedAt ? getColombiaMonthKey(Number(p.usedAt)) : createdMk;
        if (createdMk === monthKey) passGeneratedMonth += 1;
        if (p.used === true) {
            passTotalCop += price;
            passTotalByType[pt] += 1;
            if (usedMk === monthKey) {
                passActivatedMonth += 1;
                passMonthCop += price;
                passMonthByType[pt] += 1;
            }
        }
    }

    const totalMonthCop = vipMonthCop + passMonthCop;
    const totalHistoricCop = vipTotalCop + passTotalCop;
    const goalPct = Math.min(100, Math.round((totalMonthCop / MONTHLY_GOAL_COP) * 100));

    // Embudo anónimo del mes actual
    const monthFunnel = (funnelObj && funnelObj[monthKey] && typeof funnelObj[monthKey] === 'object')
        ? funnelObj[monthKey]
        : {};
    const funnel = {
        vipModalOpen: Number(monthFunnel.vip_modal_open || 0),
        vipLlaveClick: Number(monthFunnel.vip_llave_click || 0),
        vipWompiClick: Number(monthFunnel.vip_wompi_click || 0),
        passModalOpen: Number(monthFunnel.pass_modal_open || 0),
        passWaClick: Number(monthFunnel.pass_wa_click || 0),
        visionScoreboardOk: Number(monthFunnel.vision_scoreboard_ok || 0)
    };

    const vipIntentsMonth = funnel.vipLlaveClick + funnel.vipWompiClick;
    const vipApprovedMonth = vipMonthByTier.apoyo + vipMonthByTier.vip + vipMonthByTier.fundador;
    const vipConversionPct = funnel.vipModalOpen > 0
        ? Number(((vipApprovedMonth / funnel.vipModalOpen) * 100).toFixed(1))
        : 0;
    const passConversionPct = funnel.passWaClick > 0
        ? Number(((passActivatedMonth / funnel.passWaClick) * 100).toFixed(1))
        : 0;

    // Semáforo comercial automático
    let semaforo = 'ROJO';
    let recommendation = 'Sin ingresos ni interacciones suficientes este mes. Lanza el Mensaje 1 de Spartan VIP en WhatsApp y Discord.';
    if (totalMonthCop > 0) {
        semaforo = totalMonthCop >= MONTHLY_GOAL_COP * 0.5 ? 'VERDE' : 'AMARILLO';
        recommendation = semaforo === 'VERDE'
            ? 'Buen ritmo comercial. Publica prueba social agradeciendo a los Spartans VIP activos para cerrar la meta.'
            : 'Ya hay primeros ingresos. Agradece públicamente en el grupo a los primeros VIP y recuerda Pass Express ($15k) para el fin de semana.';
    } else if (pending.length > 0 || vipIntentsMonth > 0 || funnel.passWaClick > 0) {
        semaforo = 'AMARILLO';
        recommendation = pending.length > 0
            ? `Tienes ${pending.length} aporte(s) pendiente(s) por verificar y aprobar en 1 clic.`
            : 'Hubo intención (clics en Llave/Wompi/WhatsApp) pero 0 cierres confirmados. Haz seguimiento corto en el grupo o revisa si llegó transferencia.';
    }

    return {
        monthKey,
        monthLabel,
        goalCop: MONTHLY_GOAL_COP,
        goalPct,
        semaforo,
        recommendation,
        revenue: {
            totalMonthCop,
            totalHistoricCop,
            vipMonthCop,
            vipTotalCop,
            passMonthCop,
            passTotalCop
        },
        vip: {
            activeCount: vipActiveCount,
            pendingCount: pending.length,
            approvedMonthCount: vipApprovedMonth,
            monthByTier: vipMonthByTier,
            conversionPct: vipConversionPct
        },
        passes: {
            generatedMonth: passGeneratedMonth,
            activatedMonth: passActivatedMonth,
            monthByType: passMonthByType,
            totalByType: passTotalByType,
            conversionPct: passConversionPct
        },
        community: {
            rosterCount,
            profilesCount,
            accountAdoptionPct: rosterCount > 0 ? Math.round((profilesCount / rosterCount) * 100) : 0,
            seasonMatchesCount
        },
        funnel,
        generatedAt: new Date(now).toISOString()
    };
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

function computeMonthPassStats(pinsDoc, targetMonthKey) {
    const pinsMap = pinsDoc?.pins && typeof pinsDoc.pins === 'object' ? pinsDoc.pins : {};
    let passMonthCop = 0;
    let passActivatedMonth = 0;
    for (const p of Object.values(pinsMap)) {
        if (!p || typeof p !== 'object' || p.used !== true) continue;
        const pt = String(p.planType || '').toLowerCase();
        const price = PASS_PRICE_MAP[pt];
        if (!price) continue;
        const createdMk = p.createdAt ? getColombiaMonthKey(Number(p.createdAt)) : '';
        const usedMk = p.usedAt ? getColombiaMonthKey(Number(p.usedAt)) : createdMk;
        if (usedMk === targetMonthKey) {
            passMonthCop += price;
            passActivatedMonth += 1;
        }
    }
    return { passMonthCop, passActivatedMonth };
}

function formatResponse(entries, includePending, tournamentHall = undefined, pinsDoc = null) {
    const now = Date.now();
    const currentMonthKey = getColombiaMonthKey(now);

    const approvedRaw = entries
        .filter((e) => e && e.status === 'approved')
        .sort((a, b) => Number(b.approvedAt || b.createdAt || 0) - Number(a.approvedAt || a.createdAt || 0));

    // Calcular Meta Mensual (VIP + Pases de Torneo) y VIPs activos sin exponer montos individuales
    let vipRaisedCop = 0;
    const monthSupporterKeys = new Set();
    const activeVips = {};

    for (const item of approvedRaw) {
        const tier = normalizeTier(item.tier || 'vip');
        const ts = Number(item.approvedAt || item.createdAt || 0);
        const itemMonth = item.monthKey || (ts ? getColombiaMonthKey(ts) : '');
        const keyNorm = normalizeSpartanLookupKey(item.gamertag);

        if (itemMonth === currentMonthKey) {
            vipRaisedCop += normalizeAmountCop(item.amountCop, tier);
            if (keyNorm) monthSupporterKeys.add(keyNorm);
        }

        const vipUntil = Number(item.vipUntil || (TIER_CONFIG[tier]?.grantsVip && ts ? ts + VIP_DURATION_MS : 0));
        if (keyNorm && TIER_CONFIG[tier]?.grantsVip && vipUntil > now) {
            const prev = activeVips[keyNorm];
            if (!prev || (tier === 'fundador' && prev.tier !== 'fundador') || vipUntil > prev.vipUntil) {
                activeVips[keyNorm] = {
                    gamertag: item.gamertag,
                    tier,
                    vipUntil
                };
            }
        }
    }

    const { passMonthCop, passActivatedMonth } = computeMonthPassStats(pinsDoc, currentMonthKey);
    const raisedCop = vipRaisedCop + passMonthCop;

    const approved = approvedRaw.map((item) => {
        const clean = { ...item };
        if (!includePending) {
            delete clean.amountCop;
        }
        return clean;
    });

    const pending = includePending
        ? entries
            .filter((e) => e && e.status === 'pending')
            .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
        : [];

    const out = {
        ok: true,
        approved,
        pending,
        totalApproved: approved.length,
        monthlyGoal: {
            monthKey: currentMonthKey,
            monthLabel: getColombiaMonthLabel(now),
            goalCop: MONTHLY_GOAL_COP,
            raisedCop,
            vipRaisedCop,
            passRaisedCop: passMonthCop,
            passesCount: passActivatedMonth,
            supportersCount: monthSupporterKeys.size,
            pct: Math.min(100, Math.round((raisedCop / MONTHLY_GOAL_COP) * 100))
        },
        activeVips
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
            const wantsAnalytics = req.query?.includeAnalytics === '1';
            if ((wantsPending || wantsAnalytics) && !verifyMasterAdminKey(req)) {
                return res.status(401).json({ ok: false, error: 'Acceso de administrador no autorizado.' });
            }
            const nowMs = Date.now();
            if (!wantsPending && !wantsAnalytics && hofPublicCache.payload && (nowMs - hofPublicCache.at < HOF_GET_TTL_MS)) {
                res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=120');
                return res.status(200).json(hofPublicCache.payload);
            }
            const [board, tournamentHall, pinsDoc] = await Promise.all([
                readHofBoard(),
                readTournamentHallData(),
                readFsJsonDoc(ARENA_PINS_DOC_URL)
            ]);
            const payload = formatResponse(board.entries, wantsPending, tournamentHall, pinsDoc);
            if (wantsAnalytics) {
                payload.analytics = await buildCommercialAnalytics(board.entries, board.funnel);
            }
            if (!wantsPending && !wantsAnalytics) {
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
        } else if (action === 'track_event') {
            const evName = String(body.event || '').trim();
            if (!ALLOWED_FUNNEL_EVENTS.has(evName)) {
                return res.status(400).json({ ok: false, error: 'Evento no permitido.' });
            }
            const clientIp = extractClientIp(req);
            const rl = checkRateLimit(`hof-ev:${evName}`, clientIp, 30, 10 * 60 * 1000);
            if (!rl.allowed) {
                return res.status(200).json({ ok: true, throttled: true });
            }
            const boardEv = await readHofBoard();
            const mk = getColombiaMonthKey(now);
            const nextFunnel = { ...(boardEv.funnel || {}) };
            const curMonth = { ...(nextFunnel[mk] || {}) };
            curMonth[evName] = Number(curMonth[evName] || 0) + 1;
            nextFunnel[mk] = curMonth;
            // Conservar solo los últimos 6 meses de embudo para mantener documento compacto
            const keysSorted = Object.keys(nextFunnel).sort().slice(-6);
            const trimmedFunnel = Object.fromEntries(keysSorted.map((k) => [k, nextFunnel[k]]));
            await writeHofBoard(boardEv.entries || [], trimmedFunnel);
            return res.status(200).json({ ok: true, event: evName, monthKey: mk });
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
            const tier = normalizeTier(body.tier);
            const amountCop = normalizeAmountCop(body.amountCop, tier);
            const monthKey = getColombiaMonthKey(now);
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
                existingPending.tier = tier;
                existingPending.amountCop = amountCop;
                existingPending.monthKey = monthKey;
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
                    tier,
                    amountCop,
                    monthKey,
                    vipUntil: 0,
                    status: 'pending',
                    createdAt: now,
                    approvedAt: 0,
                    dateLabel: getColombiaDateLabel(now),
                    policyVersion,
                    acceptedAtUtc,
                    consentSource
                });
            }

            entries = await writeHofBoard(entries, board.funnel);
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
            const tier = normalizeTier(body.tier || entries[idx].tier);
            const amountCop = normalizeAmountCop(body.amountCop ?? entries[idx].amountCop, tier);
            const vipUntil = TIER_CONFIG[tier]?.grantsVip ? (now + VIP_DURATION_MS) : 0;
            entries[idx] = {
                ...entries[idx],
                tier,
                amountCop,
                monthKey: entries[idx].monthKey || getColombiaMonthKey(now),
                vipUntil,
                status: 'approved',
                approvedAt: now,
                dateLabel: entries[idx].dateLabel || getColombiaDateLabel(now)
            };
            entries = await writeHofBoard(entries, board.funnel);
            return res.status(200).json(formatResponse(entries, true));
        }

        if (action === 'add_approved') {
            const gamertag = normalizeGamertag(body.gamertag);
            if (gamertag.length < 2) {
                return res.status(400).json({ ok: false, error: 'Escribe el Gamertag o Nombre (mínimo 2 caracteres).' });
            }
            const channel = normalizeChannel(body.channel);
            const message = normalizeMessage(body.message);
            const tier = normalizeTier(body.tier);
            const amountCop = normalizeAmountCop(body.amountCop, tier);
            const vipUntil = TIER_CONFIG[tier]?.grantsVip ? (now + VIP_DURATION_MS) : 0;
            entries.unshift({
                id: `hof_${now}_${crypto.randomBytes(3).toString('hex')}`,
                gamertag,
                message,
                channel,
                tier,
                amountCop,
                monthKey: getColombiaMonthKey(now),
                vipUntil,
                status: 'approved',
                createdAt: now,
                approvedAt: now,
                dateLabel: getColombiaDateLabel(now)
            });
            entries = await writeHofBoard(entries, board.funnel);
            return res.status(200).json(formatResponse(entries, true));
        }

        if (action === 'delete') {
            const id = String(body.id || '').trim();
            if (!id) {
                return res.status(400).json({ ok: false, error: 'Falta el id del registro.' });
            }
            entries = entries.filter((e) => e && e.id !== id);
            entries = await writeHofBoard(entries, board.funnel);
            return res.status(200).json(formatResponse(entries, true));
        }

        return res.status(400).json({ ok: false, error: 'Acción inválida.' });
    } catch (err) {
        console.error('[hall-of-fame] error:', err?.message || err);
        return res.status(500).json({ ok: false, error: 'Error interno al procesar la solicitud.' });
    }
}
