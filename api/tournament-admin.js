// ============================================================================
// UNSC TAC-BALANCER V2 — VERCEL SERVERLESS FUNCTION (api/tournament-admin.js)
// Ecosistema Halomatch Arena Pass ($0 / Firebase Spark):
//   1. Autenticación Maestra (TOURNAMENT_ADMIN_KEY) -> role: 'master'
//   2. Autenticación Operador de Bracket (adminPin 6 dígitos, 48h, 1 torneo)
//      -> role: 'bracket_operator' (SOLO 5 clics del bracket de ESE torneo)
//   3. Generación, activación anti-reúso, listado y upgrade en vivo de Arena Pass
// ============================================================================

import crypto from 'node:crypto';
import {
    applyStrictCors,
    extractClientIp,
    checkRateLimit,
    safeEquals,
    verifyMasterAdminKey
} from '../lib/security-utils.js';
import TEnginePkg from '../tournament-engine.js';

const TEngine = TEnginePkg?.default || TEnginePkg;

const FIRESTORE_BASE = 'https://firestore.googleapis.com/v1/projects/halomatch-d9240/databases/(default)/documents/artifacts/halomatch-d9240/public/data';
const PINS_DOC_PATH = 'tournamentMeta/arenaPassPins';
const PIN_TTL_MS = 48 * 60 * 60 * 1000;

const ARENA_PLANS = (TEngine && TEngine.ARENA_PASS_PLANS) || {
    casual: { id: 'casual', name: 'Casual', priceCop: 0, maxPlayers: 16, requiresPin: false, allowBracketAdmin: false },
    express: { id: 'express', name: 'Pass Express', priceCop: 15000, maxPlayers: 20, requiresPin: true, allowBracketAdmin: false },
    pro: { id: 'pro', name: 'Pass Pro', priceCop: 50000, maxPlayers: 60, requiresPin: true, allowBracketAdmin: false },
    legends: { id: 'legends', name: 'Pass Legends', priceCop: 80000, maxPlayers: 100, requiresPin: true, allowBracketAdmin: true },
    deluxe: { id: 'deluxe', name: 'Pass Deluxe', priceCop: 100000, maxPlayers: 999, requiresPin: true, allowBracketAdmin: true }
};

const PLAN_RANK = { casual: 0, express: 1, pro: 2, legends: 3, deluxe: 4 };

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

function fromFirestoreDoc(doc) {
    if (!doc || !doc.fields) return null;
    return fromFirestoreValue({ mapValue: { fields: doc.fields } });
}

function normalizeTournamentObject(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.payloadJson === 'string') {
        try {
            const parsed = JSON.parse(raw.payloadJson);
            if (parsed && typeof parsed === 'object') return parsed;
        } catch {}
    }
    return raw;
}

async function firestoreGetDoc(relPath) {
    const res = await fetch(`${FIRESTORE_BASE}/${relPath}?t=${Date.now()}`, { cache: 'no-store' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Firestore GET ${relPath} -> ${res.status}`);
    return normalizeTournamentObject(fromFirestoreDoc(await res.json()));
}

async function firestorePatchDoc(relPath, obj) {
    const clean = JSON.parse(JSON.stringify(obj || {}));
    const fields = {};
    for (const [k, v] of Object.entries(clean)) {
        if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    const res = await fetch(`${FIRESTORE_BASE}/${relPath}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields })
    });
    if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`Firestore PATCH ${relPath} -> ${res.status}: ${txt.slice(0, 160)}`);
    }
    return true;
}

async function firestoreListCollection(colName) {
    const res = await fetch(`${FIRESTORE_BASE}/${colName}?pageSize=50&t=${Date.now()}`, { cache: 'no-store' });
    if (res.status === 404 || !res.ok) return [];
    const data = await res.json();
    return (data.documents || [])
        .map((d) => normalizeTournamentObject(fromFirestoreDoc(d)))
        .filter(Boolean);
}

async function getPinsStore() {
    const doc = await firestoreGetDoc(PINS_DOC_PATH);
    const pins = (doc && doc.pins && typeof doc.pins === 'object') ? doc.pins : {};
    return { pins, updatedAt: Number(doc?.updatedAt || 0) };
}

function trimPinsMap(pinsObj) {
    const entries = Object.entries(pinsObj || {});
    if (entries.length <= 450) return pinsObj || {};
    entries.sort((a, b) => Number(b[1]?.createdAt || 0) - Number(a[1]?.createdAt || 0));
    return Object.fromEntries(entries.slice(0, 450));
}

async function savePinsStore(pinsObj) {
    const trimmed = trimPinsMap(pinsObj);
    await firestorePatchDoc(PINS_DOC_PATH, {
        pins: trimmed,
        updatedAt: Date.now()
    });
    return trimmed;
}

function generateUniqueSixDigitPin(existingPins) {
    for (let i = 0; i < 40; i++) {
        const candidate = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
        if (!existingPins[candidate]) return candidate;
    }
    throw new Error('No se pudo generar un PIN único.');
}

function countUniqueTournamentPlayers(tournament) {
    const seen = new Set();
    const teams = Array.isArray(tournament?.teams) ? tournament.teams : [];
    for (const t of teams) {
        for (const p of (Array.isArray(t?.players) ? t.players : [])) {
            const key = String(p?.name || p?.gamertag || '').trim().toLowerCase();
            if (key) seen.add(key);
        }
    }
    const extra = Array.isArray(tournament?.registeredPlayers) ? tournament.registeredPlayers : [];
    for (const p of extra) {
        const key = String(typeof p === 'string' ? p : (p?.gamertag || p?.name || '')).trim().toLowerCase();
        if (key) seen.add(key);
    }
    return seen.size;
}

function buildWhatsappKeyMessage(pin, planCfg) {
    const capText = planCfg.maxPlayers >= 999
        ? 'más de 100 jugadores (cupo abierto)'
        : `hasta ${planCfg.maxPlayers} jugadores`;
    const featureLine = planCfg.allowBracketAdmin
        ? '⚙️ Desbloquea cupo ampliado y edición de llaves (5 clics ocultos) exclusivamente para tu torneo.'
        : `⚙️ Desbloquea cupo ampliado (${capText}) + Balanceo y Parcero Bot exclusivamente para tu torneo.`;
    return [
        `🎟️ *HALOMATCH — ${planCfg.name.toUpperCase()}*`,
        `🔑 Clave de 6 dígitos (un solo uso · 48h): *${pin}*`,
        `👥 Cupo habilitado: ${capText}`,
        featureLine,
        `👉 Ingresa esta clave en *Crear Torneo → ${planCfg.name}* en https://halomatch.vercel.app`
    ].join('\n');
}

export default async function handler(req, res) {
    applyStrictCors(req, res, 'POST, OPTIONS', 'X-Admin-Key');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }
    if (req.method !== 'POST') {
        return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
    }

    const clientIp = extractClientIp(req);
    const body = (typeof req.body === 'string') ? JSON.parse(req.body || '{}') : (req.body || {});
    const action = String(body.action || 'verify_auth').trim();

    // Limite de tasa diferenciado (más estricto para login, amplio para acciones admin autenticadas)
    const maxAttempts = action === 'verify_auth' ? 12 : 40;
    const rl = checkRateLimit(`trn-admin:${action}`, clientIp, maxAttempts, 5 * 60 * 1000);
    if (!rl.allowed) {
        res.setHeader('Retry-After', String(rl.retryAfterSec));
        return res.status(429).json({
            ok: false,
            error: 'RATE_LIMITED',
            message: `Demasiados intentos. Espera ${rl.retryAfterSec}s antes de reintentar.`
        });
    }

    const adminKey = String(process.env.TOURNAMENT_ADMIN_KEY || '').trim();

    // ========================================================================
    // ACCIÓN 1: VERIFICAR AUTENTICACIÓN (Clave Maestra O PIN de 6 dígitos de ESE torneo)
    // ========================================================================
    if (action === 'verify_auth') {
        const candidate = String(body.key || body.password || '').trim();
        const tournamentId = String(body.tournamentId || '').trim().toUpperCase();

        if (!candidate) {
            return res.status(401).json({ ok: false, error: 'INVALID_KEY', message: 'Ingresa una clave válida.' });
        }

        // 1. Clave maestra (control total)
        if (adminKey && safeEquals(candidate, adminKey)) {
            return res.status(200).json({
                ok: true,
                role: 'master',
                expiresAt: null
            });
        }

        // 2. Clave de 6 dígitos Arena Pass (exclusiva de ESE torneo por 48h, NUNCA da admin global)
        if (/^\d{6}$/.test(candidate)) {
            try {
                if (tournamentId) {
                    const trn = await firestoreGetDoc(`tournaments/${encodeURIComponent(tournamentId)}`);
                    if (trn && trn.adminPin && safeEquals(candidate, String(trn.adminPin))) {
                        const pType = String(trn.planType || 'casual').toLowerCase();
                        const planCfg = ARENA_PLANS[pType] || ARENA_PLANS.pro;
                        if (!planCfg.allowBracketAdmin) {
                            return res.status(403).json({
                                ok: false,
                                error: 'PLAN_NO_BRACKET_ADMIN',
                                message: `${planCfg.name} no incluye control manual del bracket (5 clics). Disponible desde Pass Legends.`
                            });
                        }
                        const expiresAt = Number(trn.pinExpiresAt || 0);
                        if (expiresAt > 0 && Date.now() >= expiresAt) {
                            return res.status(401).json({
                                ok: false,
                                error: 'PIN_EXPIRED',
                                message: 'Esta clave de 6 dígitos expiró (vigencia máxima de 48 horas).'
                            });
                        }
                        return res.status(200).json({
                            ok: true,
                            role: 'bracket_operator',
                            tournamentId: trn.id || tournamentId,
                            planType: pType,
                            maxPlayers: Number(trn.maxPlayers || planCfg.maxPlayers),
                            expiresAt: expiresAt || (Date.now() + PIN_TTL_MS)
                        });
                    }
                }

                // Verificar en el almacén si la clave pertenece a otro torneo (anti-reúso) o no está activada
                const store = await getPinsStore();
                const entry = store.pins[candidate];
                if (entry) {
                    if (entry.used && entry.tournamentId && String(entry.tournamentId).toUpperCase() !== tournamentId) {
                        return res.status(403).json({
                            ok: false,
                            error: 'PIN_USED_OTHER_TOURNAMENT',
                            message: 'Esta clave de 6 dígitos ya fue utilizada en otro torneo'
                        });
                    }
                    if (!entry.used) {
                        return res.status(401).json({
                            ok: false,
                            error: 'PIN_NOT_ACTIVATED',
                            message: 'Esta clave de 6 dígitos aún no se ha activado en un torneo.'
                        });
                    }
                    if (entry.expiresAt && Date.now() >= Number(entry.expiresAt)) {
                        return res.status(401).json({
                            ok: false,
                            error: 'PIN_EXPIRED',
                            message: 'Esta clave de 6 dígitos expiró (vigencia de 48 horas).'
                        });
                    }
                }
            } catch (e) {
                return res.status(500).json({ ok: false, error: 'PIN_VERIFY_ERROR', message: 'Error verificando la clave Arena Pass.' });
            }
        }

        return res.status(401).json({
            ok: false,
            error: 'INVALID_KEY',
            message: 'Clave incorrecta o no corresponde a este torneo.'
        });
    }

    // ========================================================================
    // ACCIÓN 1B: VALIDACIÓN PREVIA DE PIN (Solo lectura $0 antes de lanzar)
    // ========================================================================
    if (action === 'verify_pin_preview') {
        const pin = String(body.pin || '').trim();
        const planType = String(body.planType || 'deluxe').trim().toLowerCase();

        if (!/^\d{6}$/.test(pin)) {
            return res.status(400).json({ ok: false, error: 'INVALID_PIN_FORMAT', message: 'La clave debe ser numérica de 6 dígitos.' });
        }
        if (!['express', 'pro', 'legends', 'deluxe'].includes(planType)) {
            return res.status(400).json({ ok: false, error: 'INVALID_PLAN', message: 'Pase inválido.' });
        }

        try {
            const store = await getPinsStore();
            const entry = store.pins[pin];
            if (!entry) {
                return res.status(404).json({ ok: false, error: 'PIN_NOT_FOUND', message: 'Clave de 6 dígitos inválida o inexistente.' });
            }
            if (entry.used === true) {
                return res.status(409).json({
                    ok: false,
                    error: 'PIN_ALREADY_USED',
                    message: 'Esta clave de 6 dígitos ya fue utilizada en otro torneo'
                });
            }
            if (String(entry.planType || '').toLowerCase() !== planType) {
                const expectedCfg = ARENA_PLANS[entry.planType] || { name: entry.planType };
                return res.status(400).json({
                    ok: false,
                    error: 'PIN_PLAN_MISMATCH',
                    message: `Esta clave corresponde a ${expectedCfg.name}, no al pase seleccionado.`
                });
            }

            const planCfg = ARENA_PLANS[planType];
            return res.status(200).json({
                ok: true,
                valid: true,
                pin,
                planType: planCfg.id,
                planName: planCfg.name,
                maxPlayers: planCfg.maxPlayers
            });
        } catch (e) {
            return res.status(500).json({ ok: false, error: 'VERIFY_PREVIEW_ERROR', message: e.message || 'Error validando clave.' });
        }
    }

    // ========================================================================
    // ACCIÓN 2: ACTIVAR Y CONSUMIR PIN AL CREAR TORNEO (Uso único, 48h)
    // ========================================================================
    if (action === 'activate_pin') {
        const pin = String(body.pin || '').trim();
        const planType = String(body.planType || '').trim().toLowerCase();
        const tournamentId = String(body.tournamentId || '').trim().toUpperCase();
        const tournamentName = String(body.tournamentName || 'TORNEO HCS').trim().slice(0, 120);

        if (!/^\d{6}$/.test(pin)) {
            return res.status(400).json({ ok: false, error: 'INVALID_PIN_FORMAT', message: 'La clave debe ser numérica de 6 dígitos.' });
        }
        if (!['express', 'pro', 'legends', 'deluxe'].includes(planType)) {
            return res.status(400).json({ ok: false, error: 'INVALID_PLAN', message: 'Plan Arena Pass inválido.' });
        }
        if (!/^TRN-[A-Z0-9]{4,8}$/.test(tournamentId)) {
            return res.status(400).json({ ok: false, error: 'INVALID_TOURNAMENT_ID', message: 'ID de torneo inválido.' });
        }

        try {
            const store = await getPinsStore();
            const entry = store.pins[pin];
            if (!entry) {
                return res.status(404).json({ ok: false, error: 'PIN_NOT_FOUND', message: 'Clave de 6 dígitos inválida o inexistente.' });
            }
            if (entry.used === true) {
                return res.status(409).json({
                    ok: false,
                    error: 'PIN_ALREADY_USED',
                    message: 'Esta clave de 6 dígitos ya fue utilizada en otro torneo'
                });
            }
            if (String(entry.planType || '').toLowerCase() !== planType) {
                const expectedCfg = ARENA_PLANS[entry.planType] || { name: entry.planType };
                return res.status(400).json({
                    ok: false,
                    error: 'PIN_PLAN_MISMATCH',
                    message: `Esta clave corresponde a ${expectedCfg.name}, no al pase seleccionado.`
                });
            }

            const now = Date.now();
            const expiresAt = now + PIN_TTL_MS;
            const planCfg = ARENA_PLANS[planType];
            store.pins[pin] = {
                ...entry,
                used: true,
                tournamentId,
                tournamentName,
                usedAt: now,
                expiresAt
            };
            await savePinsStore(store.pins);

            return res.status(200).json({
                ok: true,
                pin,
                planType,
                planName: planCfg.name,
                maxPlayers: planCfg.maxPlayers,
                tournamentId,
                pinExpiresAt: expiresAt
            });
        } catch (e) {
            return res.status(500).json({ ok: false, error: 'ACTIVATE_PIN_ERROR', message: e.message || 'Error activando clave Arena Pass.' });
        }
    }

    // ========================================================================
    // ACCIONES EXCLUSIVAS DEL ADMINISTRADOR MAESTRO
    // ========================================================================
    const masterCandidate = String(body.adminKey || body.key || req.headers['x-admin-key'] || '').trim();
    if (!verifyMasterAdminKey(req, masterCandidate)) {
        return res.status(401).json({
            ok: false,
            error: 'MASTER_ADMIN_REQUIRED',
            message: 'Solo el Administrador Principal puede ejecutar esta acción.'
        });
    }

    // ACCIÓN 3: GENERAR PIN DE 6 DÍGITOS DE UN SOLO USO
    if (action === 'generate_pin') {
        const planType = String(body.planType || '').trim().toLowerCase();
        const planCfg = ARENA_PLANS[planType];
        if (!planCfg || !planCfg.requiresPin) {
            return res.status(400).json({ ok: false, error: 'INVALID_PLAN', message: 'Selecciona Pass Express, Pass Pro, Pass Legends o Pass Deluxe.' });
        }

        try {
            const store = await getPinsStore();
            const pin = generateUniqueSixDigitPin(store.pins);
            const now = Date.now();
            store.pins[pin] = {
                pin,
                planType: planCfg.id,
                planName: planCfg.name,
                maxPlayers: planCfg.maxPlayers,
                used: false,
                tournamentId: null,
                tournamentName: null,
                createdAt: now,
                usedAt: null,
                expiresAt: null
            };
            await savePinsStore(store.pins);

            return res.status(200).json({
                ok: true,
                pin,
                planType: planCfg.id,
                planName: planCfg.name,
                maxPlayers: planCfg.maxPlayers,
                priceCop: planCfg.priceCop,
                whatsappText: buildWhatsappKeyMessage(pin, planCfg)
            });
        } catch (e) {
            return res.status(500).json({ ok: false, error: 'GENERATE_PIN_ERROR', message: e.message || 'No se pudo generar el PIN.' });
        }
    }

    // ACCIÓN 4: LISTAR TORNEOS ACTIVOS + PINS DISPONIBLES
    if (action === 'list_active_tournaments') {
        try {
            const [allTournaments, store] = await Promise.all([
                firestoreListCollection('tournaments'),
                getPinsStore()
            ]);

            const active = allTournaments
                .filter((t) => t && t.id && t.status !== 'COMPLETED' && t.status !== 'CANCELLED' && !t.championTeamId)
                .map((t) => {
                    const pType = String(t.planType || 'casual').toLowerCase();
                    const planCfg = ARENA_PLANS[pType] || ARENA_PLANS.casual;
                    return {
                        id: String(t.id).toUpperCase(),
                        name: String(t.name || 'TORNEO HCS'),
                        format: String(t.format || '4v4'),
                        planType: pType,
                        planName: planCfg.name,
                        maxPlayers: Number(t.maxPlayers || planCfg.maxPlayers),
                        currentPlayers: countUniqueTournamentPlayers(t),
                        adminPin: t.adminPin || null,
                        pinExpiresAt: Number(t.pinExpiresAt || 0) || null,
                        createdAt: Number(t.createdAt || 0)
                    };
                })
                .sort((a, b) => b.createdAt - a.createdAt);

            const unusedPins = Object.values(store.pins || {})
                .filter((p) => p && p.used === false)
                .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
                .slice(0, 12);

            return res.status(200).json({
                ok: true,
                tournaments: active,
                unusedPins
            });
        } catch (e) {
            return res.status(500).json({ ok: false, error: 'LIST_ERROR', message: e.message || 'Error consultando torneos activos.' });
        }
    }

    // ACCIÓN 5: SUBIR PLAN EN VIVO SIN REINICIAR NI BORRAR PARTIDAS NI CAMBIAR PIN ACTIVO
    if (action === 'upgrade_plan') {
        const tournamentId = String(body.tournamentId || '').trim().toUpperCase();
        const targetPlan = String(body.targetPlan || '').trim().toLowerCase();
        const targetCfg = ARENA_PLANS[targetPlan];

        if (!tournamentId || !targetCfg || !targetCfg.requiresPin) {
            return res.status(400).json({ ok: false, error: 'INVALID_UPGRADE_PARAMS', message: 'Torneo o plan destino inválido.' });
        }

        try {
            const trn = await firestoreGetDoc(`tournaments/${encodeURIComponent(tournamentId)}`);
            if (!trn || !trn.id) {
                return res.status(404).json({ ok: false, error: 'TOURNAMENT_NOT_FOUND', message: `No existe el torneo ${tournamentId}.` });
            }

            const currentPlan = String(trn.planType || 'casual').toLowerCase();
            if ((PLAN_RANK[targetPlan] ?? 0) <= (PLAN_RANK[currentPlan] ?? 0)) {
                return res.status(400).json({
                    ok: false,
                    error: 'INVALID_UPGRADE_DIRECTION',
                    message: `El torneo ya está en ${currentPlan.toUpperCase()}. Solo se permiten mejoras superiores.`
                });
            }

            const now = Date.now();
            const store = await getPinsStore();
            let activePin = trn.adminPin ? String(trn.adminPin) : '';
            let pinExpiresAt = Number(trn.pinExpiresAt || 0);

            if (!activePin || !/^\d{6}$/.test(activePin)) {
                activePin = generateUniqueSixDigitPin(store.pins);
                pinExpiresAt = now + PIN_TTL_MS;
                store.pins[activePin] = {
                    pin: activePin,
                    planType: targetCfg.id,
                    planName: targetCfg.name,
                    maxPlayers: targetCfg.maxPlayers,
                    used: true,
                    tournamentId,
                    tournamentName: String(trn.name || 'TORNEO HCS').slice(0, 120),
                    createdAt: now,
                    usedAt: now,
                    expiresAt: pinExpiresAt
                };
            } else {
                // Conservar el MISMO PIN activo sin cambiarlo; actualizar solo el pase/cupo en la bitácora
                if (!pinExpiresAt || pinExpiresAt <= now) {
                    pinExpiresAt = now + PIN_TTL_MS;
                }
                const prevEntry = store.pins[activePin] || {};
                store.pins[activePin] = {
                    ...prevEntry,
                    pin: activePin,
                    planType: targetCfg.id,
                    planName: targetCfg.name,
                    maxPlayers: targetCfg.maxPlayers,
                    used: true,
                    tournamentId,
                    tournamentName: String(trn.name || prevEntry.tournamentName || 'TORNEO HCS').slice(0, 120),
                    expiresAt: pinExpiresAt
                };
            }

            await Promise.all([
                savePinsStore(store.pins),
                firestorePatchDoc(`tournaments/${encodeURIComponent(tournamentId)}`, {
                    ...trn,
                    planType: targetCfg.id,
                    maxPlayers: targetCfg.maxPlayers,
                    adminPin: activePin,
                    pinExpiresAt,
                    updatedAt: now
                })
            ]);

            return res.status(200).json({
                ok: true,
                tournamentId,
                planType: targetCfg.id,
                planName: targetCfg.name,
                maxPlayers: targetCfg.maxPlayers,
                adminPin: activePin,
                pinExpiresAt
            });
        } catch (e) {
            return res.status(500).json({ ok: false, error: 'UPGRADE_ERROR', message: e.message || 'No se pudo actualizar el pase.' });
        }
    }

    return res.status(400).json({ ok: false, error: 'UNKNOWN_ACTION', message: `Acción no soportada: ${action}` });
}
