// ============================================================================
// UNSC TAC-BALANCER V2 — VERCEL SERVERLESS FUNCTION (api/discord-launch.js)
// Envía el Embed limpio del torneo + hasta 5 banners PNG a DISCORD_WEBHOOK_URL
// y fija (Pin) el mensaje por 12 horas usando DISCORD_BOT_TOKEN.
// ============================================================================

import { applyStrictCors, readGoogleSessionFromReq } from '../lib/security-utils.js';

const FIRESTORE_BASE = 'https://firestore.googleapis.com/v1/projects/halomatch-d9240/databases/(default)/documents/artifacts/halomatch-d9240/public/data';
const USER_PROFILES_DOC_URL = `${FIRESTORE_BASE}/communityHubData/userProfiles`;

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

async function readUserProfileByUid(uid) {
    if (!uid) return null;
    try {
        const res = await fetch(`${USER_PROFILES_DOC_URL}?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return null;
        const json = await res.json();
        const parsed = json && json.fields ? fromFirestoreValue({ mapValue: { fields: json.fields } }) : null;
        return parsed?.profiles?.[uid] || null;
    } catch {
        return null;
    }
}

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

async function saveTournamentToFirestoreRest(tournamentObj) {
    const clean = JSON.parse(JSON.stringify({
        ...tournamentObj,
        id: String(tournamentObj.id || '').trim().toUpperCase(),
        phaseBannerImages: [],
        updatedAt: Date.now()
    }));
    const fields = toFirestoreValue(clean).mapValue.fields;
    const res = await fetch(`${FIRESTORE_BASE}/tournaments/${encodeURIComponent(clean.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields })
    });
    return res.ok;
}

function decodeDataUrlToBuffer(dataUrl) {
    const match = String(dataUrl || '').match(/^data:(image\/[a-z0-9+.-]+);base64,(.+)$/i);
    if (!match) return null;
    return {
        mimeType: match[1].toLowerCase(),
        buf: Buffer.from(match[2], 'base64')
    };
}

function normalizeBannerFileName(phaseKey, mimeType) {
    const ext = /jpe?g/i.test(mimeType || '') ? 'jpg' : 'png';
    const slug = String(phaseKey || 'fase')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
    return slug.startsWith('mapas-') ? `${slug}.${ext}` : `mapas-${slug}.${ext}`;
}

export default async function handler(req, res) {
    applyStrictCors(req, res, 'POST, OPTIONS');
    if (res.getHeader('Access-Control-Allow-Origin')) {
        res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }
    if (req.method !== 'POST') {
        return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
    }

    const googleUser = readGoogleSessionFromReq(req);
    if (!googleUser || !googleUser.uid) {
        return res.status(401).json({
            ok: false,
            error: 'GOOGLE_AUTH_REQUIRED',
            message: 'Solo jugadores registrados con Google o Discord pueden crear un Torneo HCS.'
        });
    }

    const userProfile = await readUserProfileByUid(googleUser.uid);
    const verifiedGamertag = String(userProfile?.gamertag || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (verifiedGamertag.length < 2) {
        return res.status(403).json({
            ok: false,
            error: 'GAMERTAG_REQUIRED',
            message: 'Vincula tu Gamertag antes de crear un Torneo HCS.'
        });
    }

    const webhookUrlRaw = process.env.DISCORD_WEBHOOK_URL || '';
    const botToken = process.env.DISCORD_BOT_TOKEN || '';
    const defaultChannelId = process.env.DISCORD_CHANNEL_ID || '';

    if (!webhookUrlRaw) {
        return res.status(200).json({ ok: false, reason: 'MISSING_WEBHOOK_URL' });
    }

    const body = (typeof req.body === 'string') ? JSON.parse(req.body || '{}') : (req.body || {});
    const tournament = body.tournament || body;
    if (!tournament || !tournament.id) {
        return res.status(400).json({ ok: false, error: 'MISSING_TOURNAMENT_ID' });
    }

    const trnId = String(tournament.id).toUpperCase();

    // Candado anti-sobrescritura: rechazar con 409 solo si el torneo ya fue publicado en Discord (createdBy/discordPin)
    try {
        const existsRes = await fetch(`${FIRESTORE_BASE}/tournaments/${encodeURIComponent(trnId)}?t=${Date.now()}`, { cache: 'no-store' });
        if (existsRes.ok) {
            const existingDoc = await existsRes.json().catch(() => null);
            const existing = existingDoc && existingDoc.fields
                ? fromFirestoreValue({ mapValue: { fields: existingDoc.fields } })
                : null;
            if (existing && (existing.discordPin?.messageId || existing.createdBy)) {
                return res.status(409).json({
                    ok: false,
                    error: 'TOURNAMENT_LOCKED',
                    message: `El torneo ${trnId} ya fue lanzado y está bloqueado.`
                });
            }
        }
    } catch {}

    const originHeader = req.headers.origin || (req.headers.host ? `https://${req.headers.host}` : '');
    const baseOrigin = body.publicOrigin || originHeader || 'https://halomatch.vercel.app';
    const publicUrl = `${String(baseOrigin).replace(/\/$/, '')}/?torneo=${encodeURIComponent(trnId)}`;

    const attachments = [];
    const bannersInput = body.phaseBannerImages || tournament.phaseBannerImages;
    if (Array.isArray(bannersInput)) {
        for (const item of bannersInput) {
            if (attachments.length >= 5) break;
            const decoded = decodeDataUrlToBuffer(item && (item.dataUrl || item.url || item));
            if (!decoded) continue;
            const fileName = item.fileName || normalizeBannerFileName(item.phase || item.name || `fase-${attachments.length + 1}`, decoded.mimeType);
            attachments.push({ buf: decoded.buf, mimeType: decoded.mimeType, fileName });
        }
    } else if (bannersInput && typeof bannersInput === 'object') {
        for (const [phaseKey, val] of Object.entries(bannersInput)) {
            if (attachments.length >= 5) break;
            const dataUrl = typeof val === 'string' ? val : (val && (val.dataUrl || val.url));
            const decoded = decodeDataUrlToBuffer(dataUrl);
            if (!decoded) continue;
            attachments.push({ buf: decoded.buf, mimeType: decoded.mimeType, fileName: normalizeBannerFileName(phaseKey, decoded.mimeType) });
        }
    }

    const planType = String(tournament.planType || 'pro').toLowerCase();
    const planLabelMap = {
        casual: 'Casual (Gratis · máx 16)',
        pro: 'Pass Pro (máx 60)',
        legends: 'Pass Legends (máx 100)',
        deluxe: 'Pass Deluxe (+100)'
    };
    const planLabel = planLabelMap[planType] || planLabelMap.pro;
    const maxPlayers = Number(tournament.maxPlayers || (planType === 'deluxe' ? 999 : planType === 'legends' ? 100 : planType === 'pro' ? 60 : 16));
    const capText = planType === 'deluxe' || maxPlayers >= 999 ? '+100 (Cupo Abierto)' : `${maxPlayers}`;
    const sponsorLine = tournament.sponsorText ? `🏅 **Presentado por:** ${String(tournament.sponsorText).slice(0, 80)}` : '';
    const rawStream = String(tournament.streamUrl || '').trim();
    const streamLine = /^https?:\/\//i.test(rawStream) ? `🔴 **Transmisión en Vivo:** ${rawStream}` : '';

    const embed = {
        title: `🏆 ${tournament.name || 'Torneo HCS'} • ${trnId}`,
        url: publicUrl,
        color: 0x06b6d4,
        description: [
            `🔗 **Consulta aquí el Bracket:** ${publicUrl}`,
            `⚔️ **Formato:** ${tournament.format || '4v4'} • **Serie:** Bo${tournament.bestOf || 3} • **Eliminación:** ${tournament.elimination === 'double' ? 'Doble' : 'Simple'}`,
            `🎟️ **Pase:** ${planLabel} • **Capacidad:** ${capText} jugadores`,
            sponsorLine,
            streamLine,
            '',
            `🤖 **Reportar resultado o inscribirte con Parcero:** usa los botones aquí abajo (o \`/vincular\`, \`/inscribirse\`, \`/reportar\`).`,
            '🎧 **Únete al Discord oficial:** https://discord.gg/3K4PCc3YU'
        ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== '')).join('\n'),
        footer: { text: `UNSC Tac-Balancer V2 • ${trnId}` },
        timestamp: new Date().toISOString()
    };

    const components = [
        {
            type: 1,
            components: [
                {
                    type: 2,
                    style: 2,
                    label: 'Vincular Gamertag',
                    emoji: { name: '🔗' },
                    custom_id: `parcero_link:${trnId}`
                },
                {
                    type: 2,
                    style: 3,
                    label: 'Inscribirme',
                    emoji: { name: '📝' },
                    custom_id: `parcero_join:${trnId}`
                },
                {
                    type: 2,
                    style: 1,
                    label: 'Reportar Resultado',
                    emoji: { name: '🎯' },
                    custom_id: `parcero_report:${trnId}`
                }
            ]
        }
    ];

    function buildForm(payloadObj) {
        const f = new FormData();
        f.append('payload_json', JSON.stringify(payloadObj));
        attachments.forEach((att, idx) => {
            const blob = new Blob([att.buf], { type: att.mimeType || 'image/png' });
            f.append(`files[${idx}]`, blob, att.fileName);
        });
        return f;
    }

    const waitUrl = webhookUrlRaw.includes('?') ? `${webhookUrlRaw}&wait=true` : `${webhookUrlRaw}?wait=true`;

    try {
        let msgData = null;

        if (botToken && defaultChannelId) {
            const botRes = await fetch(`https://discord.com/api/v10/channels/${defaultChannelId}/messages`, {
                method: 'POST',
                headers: { 'Authorization': `Bot ${botToken}` },
                body: buildForm({ embeds: [embed], components })
            });
            if (botRes.ok) {
                msgData = await botRes.json().catch(() => ({}));
            }
        }

        if (!msgData) {
            const whRes = await fetch(waitUrl, {
                method: 'POST',
                body: buildForm({ username: 'Parcero • UNSC Arbiter', embeds: [embed] })
            });
            if (!whRes.ok) {
                const errTxt = await whRes.text().catch(() => '');
                return res.status(502).json({ ok: false, status: whRes.status, error: errTxt.slice(0, 200) });
            }
            msgData = await whRes.json().catch(() => ({}));
        }

        const channelId = msgData.channel_id || defaultChannelId;
        const messageId = msgData.id || null;
        let discordPin = null;

        if (channelId && messageId && botToken) {
            const pinRes = await fetch(`https://discord.com/api/v10/channels/${channelId}/pins/${messageId}`, {
                method: 'PUT',
                headers: { 'Authorization': `Bot ${botToken}` }
            });
            if (pinRes.ok) {
                discordPin = {
                    channelId,
                    messageId,
                    unpinAt: Date.now() + 43200000
                };
            }
        }

        const firestoreSaved = await saveTournamentToFirestoreRest({
            ...tournament,
            id: trnId,
            createdBy: verifiedGamertag,
            discordPin: discordPin || tournament.discordPin || null
        }).catch(() => false);

        return res.status(200).json({
            ok: true,
            tournamentId: trnId,
            webhookSent: true,
            firestoreSaved,
            attachedMaps: attachments.length,
            pinned: Boolean(discordPin),
            discordPin
        });
    } catch (err) {
        console.error('[discord-launch] error:', err?.message || err);
        return res.status(500).json({ ok: false, error: 'INTERNAL_ERROR' });
    }
}
