(function () {
    'use strict';

    const LOCAL_BOT_BASE = 'http://localhost:3001';
    const IS_LOCAL_HOST = /^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname);
    const TOURNAMENTS_COL = 'artifacts/halomatch-d9240/public/data/tournaments';
    const WINNERS_COL = 'artifacts/halomatch-d9240/public/data/tournamentWinners';
    const WHATSAPP_NUMBER = '573105643224';

    const FALLBACK_ARENA_PLANS = {
        casual: { id: 'casual', name: 'Casual', priceCop: 0, maxPlayers: 16, requiresPin: false, allowBracketAdmin: false },
        express: { id: 'express', name: 'Pass Express', priceCop: 15000, maxPlayers: 20, requiresPin: true, allowBracketAdmin: false },
        pro: { id: 'pro', name: 'Pass Pro', priceCop: 50000, maxPlayers: 60, requiresPin: true, allowBracketAdmin: false },
        legends: { id: 'legends', name: 'Pass Legends', priceCop: 80000, maxPlayers: 100, requiresPin: true, allowBracketAdmin: true },
        deluxe: { id: 'deluxe', name: 'Pass Deluxe', priceCop: 100000, maxPlayers: 999, requiresPin: true, allowBracketAdmin: true }
    };

    function safeHttpUrl(raw) {
        const s = String(raw || '').trim();
        if (!s) return '';
        try {
            const u = new URL(s);
            return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : '';
        } catch (e) {
            return '';
        }
    }

    function getArenaPlans() {
        return window.HaloTournamentEngine?.ARENA_PASS_PLANS || FALLBACK_ARENA_PLANS;
    }

    function getArenaPlanConfig(planType) {
        const plans = getArenaPlans();
        const key = String(planType || 'pro').toLowerCase();
        return plans[key] || plans.pro;
    }

    function formatCop(amount) {
        return `$${Number(amount || 0).toLocaleString('es-CO')} COP`;
    }

    function buildArenaWhatsappMessage({ planCfg, trnName, trnId, isUpgrade = false }) {
        const base = Number(planCfg.priceCop || 50000);
        const wompiTotal = Math.round(base * 1.05);
        const capTxt = planCfg.id === 'deluxe' ? 'Más de 100 jugadores (+100)' : `Hasta ${planCfg.maxPlayers} jugadores`;
        const intro = isUpgrade
            ? `Hola, quiero ampliar el cupo de mi torneo "${trnName}" (ID: ${trnId}) a ${planCfg.name} (${capTxt}).`
            : `Hola, quiero solicitar la clave de 6 dígitos de ${planCfg.name} (${capTxt}) para mi torneo "${trnName}" (ID: ${trnId}).`;
        return [
            intro,
            `Valor del pase: ${formatCop(base)}.`,
            `Solicitud de pago a la Llave @3105643224.`,
            `Nota: Si se paga por Wompi aplica un 5% adicional de comisión por la plataforma (Total Wompi: ${formatCop(wompiTotal)}).`
        ].join(' ');
    }

    function generateNewTournamentId() {
        if (typeof window.HaloTournamentEngine?.generateTournamentId === 'function') {
            return window.HaloTournamentEngine.generateTournamentId();
        }
        const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
        let code = '';
        for (let i = 0; i < 6; i++) code += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
        return `TRN-${code}`;
    }

    function buildWhatsappUrl(message) {
        return `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(String(message || ''))}`;
    }

    function safeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    const state = {
        mounted: false,
        subView: 'create',
        cfg: { format: '4v4', bestOf: 3, elimination: 'double', planType: 'pro' },
        selectedRosterIds: new Set(),
        guests: [],
        balancedAlternatives: [],
        selectedAlternativeIdx: 0,
        activeTournament: null,
        mapsManifest: null,
        drawnPhaseMaps: null,
        winnersHistory: [],
        adminKey: '',
        adminRole: '',
        adminExpiresAt: null,
        adminExpiryTimer: null,
        adminNewTournamentUnlocked: false,
        shieldClicks: [],
        currentAdminMatchId: null,
        deluxePinVerified: false,
        deluxeVerifiedPin: '',
        deluxePtsOverrides: {},
        unsubTournament: null,
        unsubWinners: null,
        fsCtx: null,
        parceroSyncTimer: null,
        parceroSyncInFlight: false
    };

    function getTeamSize() {
        return state.cfg.format === '2v2' ? 2 : state.cfg.format === '3v3' ? 3 : 4;
    }

    function getTeamVisual(t) {
        return {
            hex: t?.hex || t?.color?.hex || '#64748b',
            textHex: t?.textHex || t?.color?.textHex || '#ffffff',
            svgPath: t?.svgPath || t?.color?.svgPath || ''
        };
    }

    function notify(msg, type) {
        if (typeof window.showToast === 'function') {
            window.showToast(msg, type || 'info');
        }
    }

    function getPlayerAdjustedPts(player) {
        const base = Math.max(1, Math.min(25, Number(player?.pts) || 12));
        if (String(state.cfg.planType || '').toLowerCase() === 'deluxe' && state.deluxePinVerified) {
            const ov = state.deluxePtsOverrides[player?.id];
            if (ov !== undefined && Number.isFinite(Number(ov))) {
                return Math.max(1, Math.min(25, Math.round(Number(ov))));
            }
        }
        return base;
    }

    function getPlayersPool() {
        const rosterList = Array.isArray(window.roster) ? window.roster : [];
        const pickedRoster = rosterList
            .filter(p => state.selectedRosterIds.has(p.id))
            .map(p => ({ id: p.id, name: p.name, pts: getPlayerAdjustedPts(p), basePts: Number(p.pts) || 12 }));
        const pickedGuests = state.guests.map(g => ({ ...g, pts: getPlayerAdjustedPts(g), basePts: Number(g.pts) || 12 }));
        return pickedRoster.concat(pickedGuests);
    }

    function getActiveTeamCount() {
        const altCount = state.balancedAlternatives[state.selectedAlternativeIdx]?.teams?.length;
        if (altCount) return altCount;
        if (state.activeTournament?.teams?.length) return state.activeTournament.teams.length;
        return Math.floor(getPlayersPool().length / getTeamSize());
    }

    function getPhasesForConfig(teamCountOverride) {
        const teamCount = typeof teamCountOverride === 'number' ? teamCountOverride : getActiveTeamCount();
        const phases = [];
        if (teamCount > 8) {
            phases.push({ key: 'Win 1', title: 'Mapas de Win 1', fileName: 'mapas-win-1.png' });
        }
        phases.push(
            { key: 'Quarterfinals', title: 'Mapas de Quarterfinals', fileName: 'mapas-quarterfinals.png' },
            { key: 'Semifinals', title: 'Mapas de Semifinals', fileName: 'mapas-semifinals.png' },
            { key: 'Final', title: 'Mapas de Final', fileName: 'mapas-final.png' }
        );
        if (state.cfg.elimination === 'double') {
            phases.push({ key: 'Grand Final', title: 'Mapas de Grand Final', fileName: 'mapas-grand-final.png' });
        }
        return phases;
    }

    async function fetchLiveMapsManifest() {
        const ts = Date.now();
        try {
            const r1 = await fetch(`/api/maps-manifest?t=${ts}`, { cache: 'no-store' });
            if (r1.ok) {
                state.mapsManifest = await r1.json();
                return state.mapsManifest;
            }
        } catch (e) {}
        try {
            const r2 = await fetch(`maps-manifest.json?t=${ts}`, { cache: 'no-store' });
            if (r2.ok) {
                state.mapsManifest = await r2.json();
                return state.mapsManifest;
            }
        } catch (e) {}
        return state.mapsManifest;
    }

    // =========================================================
    // FIRESTORE TIEMPO REAL (COLECCIONES DEDICADAS DE TORNEO)
    // =========================================================
    async function ensureFirestoreContext() {
        if (state.fsCtx) return state.fsCtx;
        try {
            const [appMod, fsMod] = await Promise.all([
                import('https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js'),
                import('https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js')
            ]);
            const apps = appMod.getApps();
            if (!apps.length) return null;
            const db = fsMod.getFirestore(apps[0]);
            state.fsCtx = { db, fsMod };
            return state.fsCtx;
        } catch (e) {
            return null;
        }
    }

    function toFirestoreValue(val) {
        if (val === null || val === undefined) return { nullValue: null };
        if (typeof val === 'boolean') return { booleanValue: val };
        if (typeof val === 'number') return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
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

    function fromFirestoreValue(val) {
        if (!val || typeof val !== 'object') return null;
        if ('nullValue' in val) return null;
        if ('booleanValue' in val) return Boolean(val.booleanValue);
        if ('integerValue' in val) return Number(val.integerValue);
        if ('doubleValue' in val) return Number(val.doubleValue);
        if ('stringValue' in val) return String(val.stringValue);
        if ('arrayValue' in val) return (val.arrayValue.values || []).map(fromFirestoreValue);
        if ('mapValue' in val) {
            const out = {};
            for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
                out[k] = fromFirestoreValue(v);
            }
            return out;
        }
        return null;
    }

    async function syncTournamentWinnersToFirestore(tournamentObj) {
        if (!tournamentObj || !Array.isArray(tournamentObj.winners) || !tournamentObj.winners.length) return;
        const ctx = await ensureFirestoreContext();
        const restBase = window.FIRESTORE_REST_BASE;

        for (const rawW of tournamentObj.winners) {
            if (!rawW || !rawW.teamName) continue;
            const docId = String(rawW.tournamentId || tournamentObj.id || '').trim().toUpperCase();
            if (!docId) continue;
            const wObj = JSON.parse(JSON.stringify({
                ...rawW,
                tournamentId: docId
            }));

            let wrote = false;
            if (ctx) {
                try {
                    const ref = ctx.fsMod.doc(ctx.db, ...`${WINNERS_COL}/${docId}`.split('/'));
                    await ctx.fsMod.setDoc(ref, wObj);
                    wrote = true;
                } catch (e) {}
            }
            if (!wrote && restBase) {
                try {
                    const res = await fetch(`${restBase}/${WINNERS_COL}/${encodeURIComponent(docId)}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ fields: toFirestoreValue(wObj).mapValue.fields })
                    });
                    wrote = res.ok;
                } catch (e) {}
            }

            const existingIdx = state.winnersHistory.findIndex(
                x => String(x.tournamentId || '').toUpperCase() === docId
            );
            if (existingIdx > -1) {
                state.winnersHistory[existingIdx] = wObj;
            } else {
                state.winnersHistory.unshift(wObj);
            }
        }
        if (state.subView === 'winners') renderWinnersView();
    }

    async function saveTournamentToFirestore(tournamentObj) {
        const cleanObj = JSON.parse(JSON.stringify({
            ...tournamentObj,
            phaseBannerImages: [], // No saturar documento Firestore con DataURLs pesados
            updatedAt: Date.now()
        }));

        if (cleanObj.status === 'COMPLETED' || cleanObj.championTeamId) {
            cleanObj.status = 'COMPLETED';
            if (tournamentObj && typeof tournamentObj === 'object') tournamentObj.status = 'COMPLETED';
        }

        const ctx = await ensureFirestoreContext();
        let savedOk = false;
        if (ctx) {
            try {
                const ref = ctx.fsMod.doc(ctx.db, ...`${TOURNAMENTS_COL}/${cleanObj.id}`.split('/'));
                await ctx.fsMod.setDoc(ref, cleanObj);
                savedOk = true;
            } catch (e) {}
        }

        const restBase = window.FIRESTORE_REST_BASE;
        if (!savedOk && restBase) {
            try {
                const res = await fetch(`${restBase}/${TOURNAMENTS_COL}/${encodeURIComponent(cleanObj.id)}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ fields: toFirestoreValue(cleanObj).mapValue.fields })
                });
                savedOk = res.ok;
            } catch (e) {}
        }

        if (Array.isArray(cleanObj.winners) && cleanObj.winners.length > 0) {
            await syncTournamentWinnersToFirestore(cleanObj);
        }
        return savedOk;
    }

    function reconcileTournamentBracketState(tournament, opts = {}) {
        if (!tournament || !window.HaloTournamentEngine) return [];
        if (typeof window.HaloTournamentEngine.syncBracketStructure === 'function') {
            window.HaloTournamentEngine.syncBracketStructure(tournament);
        }
        if (tournament.status === 'CANCELLED') return [];
        let autoSealed = [];
        if (typeof window.HaloTournamentEngine.resolveExpiredConfirmations === 'function') {
            autoSealed = window.HaloTournamentEngine.resolveExpiredConfirmations(tournament, Date.now()) || [];
        }
        if (typeof window.HaloTournamentEngine.syncBracketStructure === 'function') {
            window.HaloTournamentEngine.syncBracketStructure(tournament);
        }
        if (autoSealed.length > 0 && opts.persistIfAutoSealed !== false && !state.reconcilingSave) {
            state.reconcilingSave = true;
            Promise.resolve(saveTournamentToFirestore(tournament)).finally(() => {
                state.reconcilingSave = false;
            });
        }
        return autoSealed;
    }

    async function loadTournamentFromCloud(tournamentId) {
        const id = String(tournamentId || '').trim().toUpperCase();
        if (!id) return null;

        let loaded = null;
        const ctx = await ensureFirestoreContext();
        if (ctx) {
            try {
                const ref = ctx.fsMod.doc(ctx.db, ...`${TOURNAMENTS_COL}/${id}`.split('/'));
                const snap = await ctx.fsMod.getDoc(ref);
                if (snap.exists()) loaded = snap.data();
            } catch (e) {}
        }

        if (!loaded) {
            const restBase = window.FIRESTORE_REST_BASE;
            if (restBase) {
                try {
                    const res = await fetch(`${restBase}/${TOURNAMENTS_COL}/${encodeURIComponent(id)}?t=${Date.now()}`, { cache: 'no-store' });
                    if (res.ok) {
                        const docJson = await res.json();
                        if (docJson && docJson.fields) loaded = fromFirestoreValue({ mapValue: { fields: docJson.fields } });
                    }
                } catch (e) {}
            }
        }

        if (!loaded && IS_LOCAL_HOST) {
            try {
                const res = await fetch(`${LOCAL_BOT_BASE}/api/tournament/${encodeURIComponent(id)}?t=${Date.now()}`, { cache: 'no-store' });
                if (res.ok) {
                    const d = await res.json();
                    if (d?.tournament) loaded = d.tournament;
                }
            } catch (e) {}
        }

        if (loaded) reconcileTournamentBracketState(loaded);
        return loaded;
    }

    async function subscribeTournamentRealtime(tournamentId) {
        if (state.unsubTournament) {
            try { state.unsubTournament(); } catch (e) {}
            state.unsubTournament = null;
        }
        const ctx = await ensureFirestoreContext();
        if (!ctx || !tournamentId) return;
        const ref = ctx.fsMod.doc(ctx.db, ...`${TOURNAMENTS_COL}/${tournamentId}`.split('/'));
        state.unsubTournament = ctx.fsMod.onSnapshot(ref, (snap) => {
            if (!snap.exists()) return;
            const incoming = snap.data();
            reconcileTournamentBracketState(incoming);
            state.activeTournament = incoming;
            const badge = document.getElementById('trnTopBadge');
            if (badge) badge.textContent = `${state.activeTournament.id} • ${state.activeTournament.teams.length} Equipos`;
            const statusEl = document.getElementById('trnRealtimeBadge');
            if (statusEl) statusEl.textContent = `En vivo (${state.activeTournament.id})`;
            if (state.subView === 'bracket') renderBracketView();
        }, () => {});
    }

    const WINNERS_CACHE_TTL_MS = 5 * 60 * 1000;

    function mergeAndSortWinners(remoteList) {
        const byKey = new Map();
        const ingest = (entry) => {
            if (!entry || !entry.teamName) return;
            const k = String(entry.tournamentId || entry.teamName || '').trim().toUpperCase();
            if (!k) return;
            const prev = byKey.get(k);
            if (!prev) {
                byKey.set(k, entry);
                return;
            }
            const prevScore = (prev.bestClipUrl ? 1 : 0) + (prev.revelationGamertag ? 1 : 0) + (prev.mvpGamertag ? 1 : 0);
            const curScore = (entry.bestClipUrl ? 1 : 0) + (entry.revelationGamertag ? 1 : 0) + (entry.mvpGamertag ? 1 : 0);
            if (Number(entry.finishedAt || 0) > Number(prev.finishedAt || 0) || curScore >= prevScore) {
                byKey.set(k, entry);
            }
        };
        (Array.isArray(remoteList) ? remoteList : []).forEach(ingest);
        (Array.isArray(state.winnersHistory) ? state.winnersHistory : []).forEach(ingest);
        if (Array.isArray(state.activeTournament?.winners)) {
            state.activeTournament.winners.forEach(ingest);
        }
        return Array.from(byKey.values()).sort((a, b) => Number(b.finishedAt || 0) - Number(a.finishedAt || 0));
    }

    async function subscribeWinnersRealtime(force = false) {
        const now = Date.now();
        if (!force && state.winnersFetchedAt && (now - state.winnersFetchedAt < WINNERS_CACHE_TTL_MS) && state.winnersHistory.length > 0) {
            state.winnersHistory = mergeAndSortWinners(state.winnersHistory);
            if (state.subView === 'winners') renderWinnersView();
            return;
        }
        state.winnersFetchedAt = now;

        const ctx = await ensureFirestoreContext();
        if (ctx) {
            try {
                const colRef = ctx.fsMod.collection(ctx.db, ...WINNERS_COL.split('/'));
                const snap = await ctx.fsMod.getDocs(colRef);
                const list = [];
                snap.forEach(docSnap => {
                    const d = docSnap.data();
                    if (Array.isArray(d.entries)) list.push(...d.entries);
                    else if (d.teamName) list.push(d);
                });
                state.winnersHistory = mergeAndSortWinners(list);
                if (state.subView === 'winners') renderWinnersView();
                return;
            } catch (e) {}
        }
        const restBase = window.FIRESTORE_REST_BASE;
        if (restBase) {
            try {
                const res = await fetch(`${restBase}/${WINNERS_COL}?t=${Date.now()}`, { cache: 'no-store' });
                if (res.ok) {
                    const json = await res.json();
                    const list = [];
                    (json.documents || []).forEach(doc => {
                        const d = fromFirestoreValue({ mapValue: { fields: doc.fields || {} } });
                        if (d && Array.isArray(d.entries)) list.push(...d.entries);
                        else if (d && d.teamName) list.push(d);
                    });
                    state.winnersHistory = mergeAndSortWinners(list);
                    if (state.subView === 'winners') renderWinnersView();
                }
            } catch (e) {}
        }
    }

    // =========================================================
    // MONTAJE DEL OVERLAY HTML
    // =========================================================
    function ensureMounted() {
        if (state.mounted || document.getElementById('tournamentModuleOverlay')) {
            state.mounted = true;
            return;
        }
        const overlay = document.createElement('div');
        overlay.id = 'tournamentModuleOverlay';
        overlay.className = 'fixed inset-0 z-[90] hidden overflow-y-auto bg-[#0b0c0e] text-slate-100 pb-12';
        overlay.style.zIndex = '90';
        overlay.innerHTML = `
            <header class="sticky top-0 z-50 bg-[#0d0f13]/95 backdrop-blur-md border-b border-[#c9a255]/45 px-3 sm:px-6 py-2.5 shadow-xl">
                <div class="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2.5">
                    <div class="flex items-center gap-2.5">
                        <button id="trnBtnCloseOverlay" type="button" onclick="closeTournamentModule()" class="px-2.5 py-1.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/50 text-cyan-200 font-orbitron font-bold text-[11px] flex items-center gap-1.5 transition shrink-0">
                            <i class="fa-solid fa-arrow-left"></i>
                            <span>Salir</span><span class="hidden sm:inline"> a Halo Match</span>
                        </button>
                        <button id="trnBtnCancelBracket" type="button" class="hidden px-2.5 py-1.5 rounded bg-rose-500/20 hover:bg-rose-500/35 border border-rose-400/60 text-rose-200 font-orbitron font-bold text-[11px] flex items-center gap-1.5 transition shrink-0">
                            <span>✖</span>
                            <span>Cancelar</span>
                        </button>
                        <a id="trnBtnDiscordBracket" href="https://discord.gg/3K4PCc3YU" target="_blank" rel="noopener noreferrer" class="hidden px-2.5 py-1.5 rounded bg-[#5865F2]/25 hover:bg-[#5865F2]/40 border border-[#5865F2]/75 text-indigo-100 font-orbitron font-bold text-[11px] flex items-center gap-1.5 transition active:scale-[0.97] shrink-0" title="Ir al Discord oficial del torneo">
                            <i class="fa-brands fa-discord text-sm"></i>
                            <span>Discord</span>
                        </a>
                        <div class="hidden md:block">
                            <div class="font-hcs font-bold text-base tracking-wider text-white uppercase leading-none">🏆 TORNEO HCS</div>
                            <div class="text-[11px] text-slate-400"><span id="trnTopBadge" class="text-amber-300 font-semibold">Sin torneo activo</span> • <span id="trnRealtimeBadge" class="text-emerald-300">Firestore Ready</span></div>
                        </div>
                    </div>

                    <nav class="flex flex-wrap items-center gap-1.5">
                        <div class="relative mr-1">
                            <i class="fa-solid fa-magnifying-glass absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-[11px]"></i>
                            <input id="trnBracketSearchInput" type="text" placeholder="Buscar Gamertag..." class="pl-7 pr-2.5 py-1 rounded bg-[#0c0e11] border border-slate-600 text-xs text-white focus:border-[#c9a255] outline-none w-36 sm:w-48">
                        </div>
                        <button id="trnNav-create" type="button" class="px-2.5 sm:px-3 py-1.5 rounded text-xs font-semibold bg-[#c9a255] text-black font-orbitron">1. Crear</button>
                        <button id="trnNav-maps" type="button" class="px-2.5 sm:px-3 py-1.5 rounded text-xs font-semibold bg-slate-800/90 text-cyan-200 border border-cyan-500/40">🔀 Mapas</button>
                        <button id="trnNav-bracket" type="button" class="px-2.5 sm:px-3 py-1.5 rounded text-xs font-semibold bg-slate-800/90 text-slate-200 border border-slate-700">2. Bracket</button>
                        <button id="trnNav-winners" type="button" class="px-2.5 sm:px-3 py-1.5 rounded text-xs font-semibold bg-slate-800/90 text-slate-200 border border-slate-700">3. Winners</button>
                    </nav>
                </div>
            </header>

            <main class="max-w-7xl mx-auto px-3 sm:px-6 pt-5">
                <!-- VISTA 1: CREAR TORNEO -->
                <section id="trnView-create" class="space-y-5">
                    <div class="grid grid-cols-1 lg:grid-cols-12 gap-5">
                        <div class="lg:col-span-7 rounded-xl bg-[#13161b] border border-[#c9a255]/45 p-4 sm:p-5 space-y-4">
                            <div class="flex items-center justify-between border-b border-slate-700/80 pb-3">
                                <h2 class="font-hcs font-extrabold text-2xl tracking-wider text-white uppercase">CONFIGURAR TORNEO HCS (5 PASOS)</h2>
                                <span class="text-[11px] font-orbitron text-[#c9a255]">HCS ENGINE</span>
                            </div>

                            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                    <label class="block text-[11px] font-orbitron text-[#c9a255] mb-1">1. FORMATO</label>
                                    <div class="grid grid-cols-3 gap-1.5">
                                        <button type="button" id="trnCfgFmt-2v2" class="py-1.5 rounded text-xs font-orbitron font-bold bg-slate-800 text-slate-300 border border-slate-700">2v2</button>
                                        <button type="button" id="trnCfgFmt-3v3" class="py-1.5 rounded text-xs font-orbitron font-bold bg-slate-800 text-slate-300 border border-slate-700">3v3</button>
                                        <button type="button" id="trnCfgFmt-4v4" class="py-1.5 rounded text-xs font-orbitron font-bold bg-[#c9a255] text-black">4v4</button>
                                    </div>
                                </div>
                                <div>
                                    <label class="block text-[11px] font-orbitron text-[#c9a255] mb-1">2. SERIE POR FASE</label>
                                    <div class="grid grid-cols-2 gap-1.5">
                                        <button type="button" id="trnCfgBo-3" class="py-1.5 rounded text-xs font-orbitron font-bold bg-[#c9a255] text-black">Bo3 (3 mapas)</button>
                                        <button type="button" id="trnCfgBo-5" class="py-1.5 rounded text-xs font-orbitron font-bold bg-slate-800 text-slate-300 border border-slate-700">Bo5 (5 mapas)</button>
                                    </div>
                                </div>
                                <div>
                                    <label class="block text-[11px] font-orbitron text-[#c9a255] mb-1">3. ELIMINACIÓN</label>
                                    <div class="grid grid-cols-2 gap-1.5">
                                        <button type="button" id="trnCfgElim-simple" class="py-1.5 rounded text-xs font-orbitron font-bold bg-slate-800 text-slate-300 border border-slate-700">Simple</button>
                                        <button type="button" id="trnCfgElim-double" class="py-1.5 rounded text-xs font-orbitron font-bold bg-[#c9a255] text-black">Doble</button>
                                    </div>
                                </div>
                                <div class="sm:col-span-2 grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                                    <div class="sm:col-span-7">
                                        <label class="block text-[11px] font-orbitron text-[#c9a255] mb-1">4. NOMBRE</label>
                                        <input id="trnCfgName" type="text" value="MANSALVAS MAJOR OPEN" class="w-full px-3 py-1.5 rounded bg-[#0b0d10] border border-slate-700 text-xs text-white focus:border-[#c9a255] outline-none">
                                    </div>
                                    <div class="sm:col-span-5">
                                        <label class="block text-[11px] font-orbitron text-[#c9a255] mb-1">ID TORNEO</label>
                                        <input id="trnCfgId" type="text" value="${generateNewTournamentId()}" class="w-full px-3 py-1.5 rounded bg-[#0b0d10] border border-amber-400/50 text-sm font-mono font-bold tracking-wider text-amber-300 text-center outline-none focus:border-[#c9a255]">
                                    </div>
                                </div>
                            </div>

                            <!-- PLAN DEL TORNEO (BARRA COMPACTA + POP-UP COMPARADOR) -->
                            <div class="pt-3 border-t border-slate-800/90 space-y-2.5">
                                <div class="flex flex-wrap items-center justify-between gap-2">
                                    <label class="text-[11px] font-orbitron text-[#c9a255] tracking-wider">PASE DEL TORNEO</label>
                                    <span class="text-[10px] text-slate-400">Toca para comparar beneficios de cada nivel</span>
                                </div>

                                <!-- Barra compacta del pase activo (evita saturar 1. Crear) -->
                                <div id="trnSelectedPassBar" data-selected="true" class="ap-card ap-card-pro rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
                                    <div class="flex items-center gap-3 min-w-0">
                                        <span id="trnSelectedPassIcon" class="w-9 h-9 rounded-lg bg-cyan-500/15 border border-cyan-400/45 flex items-center justify-center text-cyan-300 shrink-0">
                                            <i class="fa-solid fa-bolt text-sm"></i>
                                        </span>
                                        <div class="min-w-0">
                                            <div class="flex items-center gap-2 flex-wrap">
                                                <span id="trnSelectedPassTitle" class="font-orbitron font-bold text-sm text-white">Pass Pro</span>
                                                <span id="trnSelectedPassCap" class="ap-cap-pill px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-400/45 text-cyan-200 font-orbitron font-bold text-[10px]">HASTA 60</span>
                                            </div>
                                            <p id="trnSelectedPassSummary" class="text-[11px] text-slate-300 truncate mt-0.5">Hasta 60 jugadores · Clave única 48h · Balanceo estricto + Parcero Bot</p>
                                        </div>
                                    </div>
                                    <button type="button" id="trnBtnOpenPassModal" class="ek-btn min-h-[42px] px-3.5 py-2 rounded-lg bg-slate-800/90 hover:bg-slate-700 border border-slate-600 text-xs font-orbitron font-bold text-amber-300 flex items-center gap-1.5 shrink-0">
                                        <i class="fa-solid fa-layer-group text-[11px]"></i>
                                        <span>Ver y elegir Pass →</span>
                                    </button>
                                </div>

                                <!-- Extras condicionales para Pass Legends (Sponsor) y Pass Deluxe (Sponsor + Stream) -->
                                <div id="trnPassExtrasBox" class="hidden grid grid-cols-1 sm:grid-cols-2 gap-2.5 rounded-xl bg-[#090d14] border border-slate-800 p-3">
                                    <div id="trnSponsorWrap">
                                        <label class="block text-[10px] font-orbitron text-amber-300 mb-1">🏅 PATROCINADOR / PRESENTADO POR (OPCIONAL)</label>
                                        <input id="trnSponsorInput" type="text" maxlength="80" placeholder="Ej: Clan Spartan Latam" class="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0d10] border border-slate-700 text-xs text-white focus:border-amber-400 outline-none">
                                    </div>
                                    <div id="trnStreamWrap" class="hidden">
                                        <label class="block text-[10px] font-orbitron text-fuchsia-300 mb-1">🔴 STREAM EN VIVO EN EL BRACKET (OPCIONAL)</label>
                                        <input id="trnStreamUrlInput" type="url" maxlength="300" placeholder="https://twitch.tv/... o kick.com/..." class="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0d10] border border-slate-700 text-xs text-white focus:border-fuchsia-400 outline-none">
                                    </div>
                                </div>

                                <div id="trnArenaPinBox" class="ap-pin-panel rounded-xl p-3.5 space-y-2.5">
                                    <div class="flex flex-wrap items-center justify-between gap-2.5">
                                        <div class="ap-morph-text" id="trnArenaPinMeta">
                                            <div class="text-xs font-orbitron font-bold text-white flex flex-wrap items-center gap-2">
                                                <span>🔑 Clave de 6 Dígitos · <span id="trnArenaPinPlanTitle" class="text-cyan-300">Pass Pro</span></span>
                                                <span id="trnArenaPinIdBadge" class="ap-cap-pill px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-400/45 font-mono text-[11px] text-amber-300">TRN-XXXXXX</span>
                                            </div>
                                            <div class="text-[11px] text-slate-400 mt-0.5">Un solo uso · Vigente 48h exclusivamente para este torneo.</div>
                                        </div>
                                        <a id="trnWhatsappPinBtn" href="#" target="_blank" rel="noopener noreferrer" class="ap-cta-wa px-3.5 py-2 rounded-lg text-black font-orbitron font-extrabold text-[11px] flex items-center gap-1.5 shrink-0">
                                            <i class="fa-brands fa-whatsapp text-sm"></i> Solicitar Clave por WhatsApp
                                        </a>
                                    </div>
                                    <div class="flex flex-wrap gap-2">
                                        <input id="trnArenaPinInput" type="text" maxlength="6" inputmode="numeric" placeholder="• • • • • •   Ingresa tu clave de 6 dígitos" class="flex-1 min-w-[180px] px-3.5 py-2.5 rounded-lg bg-[#070a10] border border-cyan-500/40 text-sm font-mono font-bold tracking-[0.28em] text-amber-300 text-center placeholder:tracking-normal placeholder:font-sans placeholder:text-xs placeholder-slate-500 focus:border-cyan-400 outline-none transition-[border-color] duration-150">
                                        <button type="button" id="trnBtnVerifyDeluxePin" class="hidden ek-btn px-3.5 py-2 rounded-lg bg-fuchsia-500/20 hover:bg-fuchsia-500/35 border border-fuchsia-400/60 text-fuchsia-100 font-orbitron font-bold text-[11px] shrink-0">
                                            🔓 Validar clave
                                        </button>
                                    </div>
                                    <div id="trnDeluxePinVerifiedBadge" class="hidden rounded-lg bg-emerald-950/60 border border-emerald-400/50 px-3 py-1.5 text-[11px] text-emerald-200 font-semibold">
                                        ✅ Clave Pass Deluxe verificada · Ya puedes ajustar los PTS del roster abajo solo antes de lanzar el torneo.
                                    </div>
                                    <div id="trnArenaPinError" class="hidden text-[11px] text-rose-300 font-semibold"></div>
                                </div>
                            </div>

                            <div class="pt-2 border-t border-slate-800 space-y-2.5">
                                <div class="flex flex-wrap items-center justify-between gap-2">
                                    <label class="text-[11px] font-orbitron text-[#c9a255]">5. ROSTER OFICIAL + INVITADOS (2–64 EQUIPOS SEGÚN PASE)</label>
                                    <div class="flex flex-wrap gap-1.5">
                                        <button type="button" id="trnBtnSelectAllRoster" class="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-white font-semibold">Todos Roster</button>
                                        <button type="button" id="trnBtnClearPool" class="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300">Limpiar</button>
                                    </div>
                                </div>

                                <div id="trnRosterChipsGrid" class="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto p-2 rounded bg-[#0b0d10] border border-slate-800"></div>

                                <!-- AJUSTE DE PUNTOS PRE-TORNEO (EXCLUSIVO PASS DELUXE ANTES DE LANZAR) -->
                                <div id="trnDeluxePtsEditorBox" class="hidden rounded-xl bg-[#130d1e]/95 border border-fuchsia-400/55 p-3 space-y-2.5">
                                    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-fuchsia-500/25 pb-2">
                                        <div>
                                            <div class="text-[11px] font-orbitron font-bold text-fuchsia-200">💎 AJUSTE DE PUNTOS PRE-TORNEO (PASS DELUXE)</div>
                                            <div class="text-[10px] text-slate-300">Al pulsar «Lanzar Torneo», estos puntos se actualizan también en el Roster Oficial y el editor queda bloqueado.</div>
                                        </div>
                                        <button type="button" id="trnBtnResetDeluxePts" class="ek-btn px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-[10px] font-semibold text-slate-200 shrink-0">
                                            Restaurar PTS
                                        </button>
                                    </div>
                                    <div id="trnDeluxePtsList" class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-44 overflow-y-auto pr-1"></div>
                                </div>

                                <div class="space-y-1.5">
                                    <div class="flex flex-wrap gap-2">
                                        <input id="trnRecruitNameInput" type="text" placeholder="Buscar o reclutar Gamertag (HaloTracker + SpartanRecord + DataHive)..." class="flex-1 min-w-[180px] px-3 py-1.5 rounded bg-[#0b0d10] border border-slate-700 text-xs text-white focus:border-cyan-400 outline-none">
                                        <button type="button" id="trnBtnRecruitSpartan" class="px-3.5 py-1.5 rounded bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/60 text-cyan-100 text-xs font-orbitron font-bold flex items-center gap-1.5">
                                            ⚡ Reclutar Spartan
                                        </button>
                                    </div>
                                    <div id="trnRecruitStatusBox" class="hidden text-[11px] px-2.5 py-1.5 rounded bg-[#071324] border border-cyan-500/30 text-cyan-200"></div>
                                </div>

                                <div class="text-xs text-slate-300 flex flex-wrap items-center justify-between gap-2 bg-[#0b0d10] px-3 py-2 rounded border border-slate-800">
                                    <span>Jugadores inscritos: <strong id="trnPoolCountLabel" class="text-white">0</strong> / <strong id="trnPoolCapLabel" class="text-cyan-300">60</strong> (<span id="trnExpectedTeamsLabel" class="text-amber-300">0</span> equipos)</span>
                                    <button type="button" id="trnBtnStrictBalance" class="px-3 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-black font-orbitron font-black text-[11px]">
                                        ⚡ Balancear Estricto (≤ 1 PT)
                                    </button>
                                </div>

                                <div id="trnCapLockBanner" class="hidden rounded-lg bg-amber-950/70 border border-amber-400/60 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-100">
                                    <span id="trnCapLockText">⚠️ Alcanzaste el tope del pase actual.</span>
                                    <a id="trnCapUpgradeWaBtn" href="#" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-black font-orbitron font-bold text-[10px] shrink-0">
                                        📲 Ampliar por WhatsApp
                                    </a>
                                </div>

                                <div id="trnBalanceResultPreview" class="space-y-2 max-h-[260px] overflow-y-auto pr-1"></div>
                            </div>

                            <div class="pt-2 flex flex-wrap gap-2 justify-end">
                                <button type="button" id="trnBtnOpenMaps" class="px-4 py-2.5 rounded btn-maps-cyan font-orbitron font-bold text-xs flex items-center gap-2">
                                    <i class="fa-solid fa-shuffle text-cyan-200"></i>
                                    <span>Mapas</span>
                                </button>
                                <button type="button" id="trnBtnLaunch" class="ek-btn min-h-[44px] px-5 py-2.5 rounded bg-[#c9a255] hover:bg-[#dfb868] text-black font-orbitron font-black text-xs shadow-lg flex items-center gap-2">
                                    <i class="fa-solid fa-rocket"></i> Lanzar Torneo
                                </button>
                            </div>
                        </div>

                        <div class="lg:col-span-5 rounded-xl bg-[#1e2124] border border-slate-700 p-4 space-y-3">
                            <div class="flex items-center justify-between border-b border-slate-700 pb-2">
                                <span class="text-xs font-semibold text-indigo-300 flex items-center gap-1.5">
                                    <i class="fa-brands fa-discord text-base"></i> Embed Discord Webhook
                                </span>
                                <span class="text-[10px] px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-200 font-orbitron">PARCERO BOT</span>
                            </div>
                            <div id="trnDiscordEmbedPreview" class="rounded-lg bg-[#2b2d31] border-l-4 border-[#c9a255] p-3.5 text-xs space-y-2.5 text-slate-200">
                                <p class="text-slate-400 italic">Balancea los equipos y pulsa «Lanzar Torneo» para enviar el Bracket y los banners de mapas a Discord.</p>
                            </div>
                        </div>
                    </div>
                </section>

                <!-- VISTA MAPAS POR FASE -->
                <section id="trnView-maps" class="hidden space-y-4">
                    <div class="rounded-xl bg-[#071324] border border-cyan-400/50 p-4 sm:p-5 space-y-4">
                        <div class="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/30 pb-3">
                            <div>
                                <h2 class="font-orbitron font-black text-base sm:text-lg text-white flex items-center gap-2">
                                    <i class="fa-solid fa-shuffle text-cyan-300"></i>
                                    <span>MAPAS OFICIALES POR FASE</span>
                                </h2>
                                <p id="trnMapsSubtitle" class="text-xs text-cyan-300/85 mt-0.5"></p>
                            </div>
                            <div class="flex flex-wrap gap-2">
                                <button type="button" id="trnBtnBackFromMaps" class="px-4 py-2 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 font-orbitron font-bold text-xs flex items-center gap-1.5">
                                    ⬅ Volver
                                </button>
                                <button type="button" id="trnBtnRedrawMaps" class="px-4 py-2 rounded btn-maps-cyan font-orbitron font-black text-xs flex items-center gap-1.5">
                                    🔀 Sortear Mapas
                                </button>
                            </div>
                        </div>
                        <div id="trnMapsGrid" class="grid grid-cols-1 lg:grid-cols-2 gap-4"></div>
                    </div>
                </section>

                <!-- VISTA 2: BRACKET PÚBLICO -->
                <section id="trnView-bracket" class="hidden space-y-0 pt-2">
                    <div class="hcs-header-bar px-3 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-3">
                        <div class="flex items-center gap-3 sm:gap-4">
                            <div id="trnShieldAdminTrigger" class="hcs-shield-badge" style="cursor: pointer;" aria-hidden="true">
                                <svg width="74" height="82" viewBox="0 0 100 112" fill="none" xmlns="http://www.w3.org/2000/svg">
                                    <path d="M50 6 L92 18 V54 C92 78 72 97 50 107 C28 97 8 78 8 54 V18 L50 6 Z" fill="#181a1e" stroke="#c9a255" stroke-width="3"/>
                                    <path d="M50 11 L87 21.5 V53 C87 74 69 91 50 100 C31 91 13 74 13 53 V21.5 L50 11 Z" fill="#181a1e" stroke="#c9a255" stroke-width="1.2"/>
                                    <path d="M18 68 C24 81 36 91 50 97 C64 91 76 81 82 68 L50 76 Z" fill="#7a2c24"/>
                                    <path d="M40 22 L45 14 H55 L60 22 L58 31 H42 Z" fill="#c9a255"/>
                                    <path d="M43 23 H57 L55 27 H45 Z" fill="#181a1e"/>
                                    <text x="50" y="47" text-anchor="middle" fill="#f8fafc" font-family="Orbitron, sans-serif" font-weight="900" font-size="13" letter-spacing="2">HALO</text>
                                    <rect x="14" y="51" width="72" height="14" fill="#c9a255"/>
                                    <text x="50" y="61" text-anchor="middle" fill="#111317" font-family="Barlow Condensed, sans-serif" font-weight="800" font-size="8.5" letter-spacing="0.6">WORLD CHAMPIONSHIP</text>
                                    <text x="50" y="88" text-anchor="middle" fill="#facc15" font-size="8" letter-spacing="3">★★★</text>
                                </svg>
                            </div>
                            <h2 class="font-hcs font-extrabold text-2xl sm:text-3xl tracking-[0.2em] text-white uppercase">CHAMPIONSHIP BRACKET</h2>
                        </div>
                        <div class="flex flex-wrap items-center gap-2.5">
                            <span id="trnBracketSponsorPill" class="hidden px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/50 font-orbitron font-bold text-[10px] text-amber-200 uppercase tracking-wider"></span>
                            <a id="trnBracketStreamBtn" href="#" target="_blank" rel="noopener noreferrer" class="hidden ek-btn px-2.5 py-1 rounded-full bg-rose-600/90 hover:bg-rose-500 text-white font-orbitron font-bold text-[10px] flex items-center gap-1.5">
                                <span class="w-2 h-2 rounded-full bg-white animate-pulse"></span> Ver Stream en Vivo
                            </a>
                            <span id="trnBracketHeaderName" class="font-hcs font-semibold text-sm sm:text-base tracking-[0.18em] text-[#c6cbd2] uppercase">HALO MATCH</span>
                        </div>
                    </div>

                    <div id="trnAdminBar" class="hidden bg-amber-950/90 border-b border-[#c9a255] px-4 py-2 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                        <span class="font-orbitron font-bold text-amber-200 flex items-center gap-2">
                            <i class="fa-solid fa-shield-halved text-[#facc15]"></i>
                            <span id="trnAdminRoleLabel">Modo Admin Activo — Clic en cualquier llave para editar o mover equipos</span>
                        </span>
                        <div class="flex flex-wrap items-center gap-2">
                            <button type="button" id="trnBtnDeluxeAwards" class="hidden ek-btn px-2.5 py-1 rounded bg-fuchsia-500/25 hover:bg-fuchsia-500/40 border border-fuchsia-400/60 text-fuchsia-100 font-orbitron font-bold text-[10px]">💎 Premios Deluxe (MVP · Revelación · Clip)</button>
                            <div id="trnAdminMasterControls" class="flex flex-wrap items-center gap-2">
                                <span id="trnPromoAdminStatus" class="px-2 py-1 rounded bg-black/40 border border-slate-600 text-[10px] font-orbitron text-slate-200">Tráiler: ...</span>
                                <button type="button" id="trnBtnTogglePromoTrailer" class="px-2.5 py-1 rounded bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/60 text-cyan-100 font-orbitron font-bold text-[10px]">🎬 Tráiler</button>
                                <button type="button" id="trnBtnPreviewTrailer" class="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 font-orbitron text-[10px]" title="Previsualizar tráiler">▶ Ver</button>
                                <button type="button" id="trnBtnAdminNewTournament" class="px-2.5 py-1 rounded bg-[#c9a255] hover:bg-[#dfb868] text-black font-orbitron font-bold text-[10px]">➕ Crear Nuevo Torneo</button>
                            </div>
                            <button type="button" id="trnBtnExitAdmin" class="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 font-orbitron text-[10px]">Salir Admin</button>
                        </div>
                    </div>

                    <div id="trnDiscordGuideBanner" class="bg-[#101424]/95 border-b border-[#5865F2]/40 px-3 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                        <div class="flex flex-wrap items-center gap-x-5 gap-y-1 text-slate-200">
                            <span class="flex items-center gap-1.5">
                                <i class="fa-brands fa-discord text-[#7289da] text-sm"></i>
                                <span>En el chat <strong class="text-cyan-300">#torneo</strong> el Bot <strong class="text-[#facc15]">Parcero</strong> se encarga de actualizar el bracket solo escribiendo <strong class="text-white">Hola</strong>.</span>
                            </span>
                            <span class="flex items-center gap-1.5">
                                <i class="fa-solid fa-headphones text-emerald-300 text-xs"></i>
                                <span>Únanse al <strong>canal de voz del color de su equipo</strong> para coordinar sus partidas.</span>
                            </span>
                        </div>
                        <a href="https://discord.gg/3K4PCc3YU" target="_blank" rel="noopener noreferrer" class="px-3 py-1 rounded bg-[#5865F2] hover:bg-[#4752C4] text-white font-orbitron font-bold text-[10px] tracking-wide flex items-center gap-1.5 transition active:scale-[0.97] shrink-0">
                            <i class="fa-brands fa-discord"></i>
                            <span>Ir a Discord →</span>
                        </a>
                    </div>

                    <div id="trnBracketCanvasWrap" class="forerunner-arena-bg overflow-x-auto p-4 sm:p-6 min-h-[460px]">
                        <div class="forerunner-arena-rings" aria-hidden="true">
                            <svg viewBox="0 0 1200 640" preserveAspectRatio="xMidYMid slice" class="w-full h-full">
                                <defs>
                                    <radialGradient id="trnArenaBeam" cx="55%" cy="46%" r="52%">
                                        <stop offset="0%" stop-color="#6b6150" stop-opacity="0.45"/>
                                        <stop offset="55%" stop-color="#2b2722" stop-opacity="0.22"/>
                                        <stop offset="100%" stop-color="#0d0d0c" stop-opacity="0"/>
                                    </radialGradient>
                                </defs>
                                <rect width="1200" height="640" fill="url(#trnArenaBeam)"/>
                                <g fill="none" stroke="#5b5346" stroke-width="2.2" transform="translate(660,330)">
                                    <circle r="54" stroke-opacity="0.55"/>
                                    <circle r="102" stroke-opacity="0.45"/>
                                    <circle r="154" stroke-opacity="0.38"/>
                                    <circle r="212" stroke-opacity="0.30"/>
                                    <circle r="275" stroke-opacity="0.22"/>
                                </g>
                            </svg>
                        </div>
                        <svg id="trnBracketConnectorsSvg" class="absolute inset-0 pointer-events-none" style="z-index: 1;"></svg>
                        <div id="trnBracketTreeContent" class="relative space-y-10" style="z-index: 2;"></div>
                    </div>
                </section>

                <!-- VISTA 3: GANADORES (FINAL RESULTS) -->
                <section id="trnView-winners" class="hidden space-y-3">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <span class="text-[11px] font-orbitron text-[#e8a938] tracking-widest uppercase">Historial Oficial de Campeones</span>
                        <div class="relative w-full sm:w-80">
                            <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-xs"></i>
                            <input id="trnWinnersFilterInput" type="text" placeholder="Filtrar por torneo, fecha, equipo o jugador..." class="pl-8 pr-3 py-1.5 rounded bg-[#111318] border border-[#e8a938]/45 text-xs text-white w-full outline-none focus:border-[#e8a938]">
                        </div>
                    </div>

                    <div class="hcs-winners-stage rounded-lg p-4 sm:p-8 relative">
                        <svg viewBox="0 0 1200 220" preserveAspectRatio="none" class="absolute bottom-0 left-0 w-full h-36 sm:h-44 pointer-events-none opacity-35" style="z-index: 0;" aria-hidden="true">
                            <path d="M0 220 V130 H55 V95 H105 V150 H145 V70 H210 V140 H260 V110 H310 V220 Z M340 220 V85 H395 V125 H440 V60 H505 V145 H560 V105 H620 V220 Z M680 220 V115 H740 V65 H805 V130 H860 V80 H920 V150 H980 V55 H1045 V120 H1100 V90 H1160 V140 H1200 V220 Z" fill="#080706"/>
                        </svg>
                        <div class="relative max-w-4xl mx-auto space-y-5" style="z-index: 2;">
                            <div class="flex flex-wrap items-center justify-center gap-5 sm:gap-7">
                                <div class="flex flex-col items-center">
                                    <span class="text-[9px] font-orbitron tracking-[0.22em] text-slate-200 uppercase mb-1">HALO CHAMPIONSHIP SERIES ★★★</span>
                                    <div class="hcs-major-emblem px-5 py-1.5 text-center">
                                        <span class="font-hcs font-extrabold text-3xl sm:text-4xl tracking-[0.08em] text-[#e8a938] leading-none uppercase">HALO MATCH</span>
                                    </div>
                                    <svg width="26" height="24" viewBox="0 0 24 24" class="mt-1 text-[#e8a938]" fill="currentColor" aria-hidden="true">
                                        <path d="M5 10l2-5h10l2 5v5l-3 4H8l-3-4v-5zm3 1v2h8v-2H8z"/>
                                    </svg>
                                </div>
                                <div class="font-hcs font-extrabold uppercase tracking-wide" style="line-height: 0.92;">
                                    <div class="text-3xl sm:text-4xl text-[#e8a938]">FINAL</div>
                                    <div class="text-3xl sm:text-4xl text-white">RESULTS</div>
                                </div>
                            </div>
                            <div id="trnWinnersTableContainer" class="hcs-winners-table"></div>
                        </div>
                    </div>
                </section>
            </main>

            <!-- POP-UP COMPARADOR DE PASES (EMIL KOWALSKI) -->
            <div id="trnPassPickerModal" class="ap-modal-backdrop fixed inset-0 bg-black/85 backdrop-blur-md z-[105] hidden items-start md:items-center justify-center p-3 sm:p-5 overflow-y-auto">
                <div class="ap-modal-panel my-auto max-w-5xl w-full rounded-2xl bg-[#0e131d] border border-slate-700/80 shadow-2xl overflow-hidden">
                    <div class="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3 bg-[#111826]">
                        <div>
                            <span class="text-[10px] font-orbitron text-[#c9a255] tracking-widest uppercase">PASES OFICIALES HALOMATCH</span>
                            <h3 class="font-orbitron font-extrabold text-base sm:text-lg text-white">Elige el Pass para tu Torneo</h3>
                        </div>
                        <button type="button" id="trnPassPickerCloseBtn" class="ek-btn w-8 h-8 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
                    </div>

                    <div class="p-4 sm:p-5 space-y-4">
                        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5" id="trnArenaPlansGrid">
                            <div id="trnPlanBtn-express" data-plan-type="express" data-selected="false" role="button" tabindex="0" class="ap-card rounded-2xl p-4 flex flex-col justify-between gap-4 cursor-pointer border border-emerald-400/45 bg-emerald-950/20">
                                <div class="space-y-3">
                                    <div class="flex items-center justify-between gap-2">
                                        <span class="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-400/45 flex items-center justify-center text-emerald-300"><i class="fa-solid fa-fire text-sm"></i></span>
                                        <div class="flex items-center gap-1.5">
                                            <span class="ap-cap-pill px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/45 text-emerald-200 font-orbitron font-bold text-[10px]">HASTA 20</span>
                                            <span class="ap-check-dot"><i class="fa-solid fa-check text-[9px]"></i></span>
                                        </div>
                                    </div>
                                    <div>
                                        <div class="font-orbitron font-extrabold text-base text-white">Pass Express</div>
                                        <div class="text-[11px] text-emerald-200/90 mt-0.5">Copas relámpago y torneos cortos</div>
                                    </div>
                                    <ul class="space-y-1.5 text-[11px] text-slate-200 border-t border-slate-800/80 pt-3">
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-check text-emerald-400 text-[10px] mt-1"></i><span>Hasta <strong>20 jugadores</strong> inscritos</span></li>
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-check text-emerald-400 text-[10px] mt-1"></i><span>Clave única de 6 dígitos (48h)</span></li>
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-check text-emerald-400 text-[10px] mt-1"></i><span>Balanceo estricto + Mapas + Parcero Bot</span></li>
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-check text-emerald-400 text-[10px] mt-1"></i><span>Historial oficial de Campeones</span></li>
                                    </ul>
                                </div>
                                <button type="button" data-pick-pass="express" class="ek-btn w-full py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-400/60 text-emerald-100 font-orbitron font-bold text-xs">Elegir Pass Express</button>
                            </div>

                            <div id="trnPlanBtn-pro" data-plan-type="pro" data-selected="true" role="button" tabindex="0" class="ap-card ap-card-pro rounded-2xl p-4 flex flex-col justify-between gap-4 cursor-pointer">
                                <div class="space-y-3">
                                    <div class="flex items-center justify-between gap-2">
                                        <span class="w-9 h-9 rounded-xl bg-cyan-500/15 border border-cyan-400/45 flex items-center justify-center text-cyan-300"><i class="fa-solid fa-bolt text-sm"></i></span>
                                        <div class="flex items-center gap-1.5">
                                            <span class="ap-cap-pill px-2.5 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-400/45 text-cyan-200 font-orbitron font-bold text-[10px]">HASTA 60</span>
                                            <span class="ap-check-dot"><i class="fa-solid fa-check text-[9px]"></i></span>
                                        </div>
                                    </div>
                                    <div>
                                        <div class="font-orbitron font-extrabold text-base text-white">Pass Pro</div>
                                        <div class="text-[11px] text-cyan-200/90 mt-0.5">Ideal para ligas y copas rápidas</div>
                                    </div>
                                    <ul class="space-y-1.5 text-[11px] text-slate-200 border-t border-slate-800/80 pt-3">
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-check text-cyan-400 text-[10px] mt-1"></i><span>Hasta <strong>60 jugadores</strong> inscritos</span></li>
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-check text-cyan-400 text-[10px] mt-1"></i><span>Clave única de 6 dígitos (48h)</span></li>
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-check text-cyan-400 text-[10px] mt-1"></i><span>Balanceo estricto + Mapas + Parcero Bot</span></li>
                                    </ul>
                                </div>
                                <button type="button" data-pick-pass="pro" class="ek-btn w-full py-2 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/60 text-cyan-100 font-orbitron font-bold text-xs">Elegir Pass Pro</button>
                            </div>

                            <div id="trnPlanBtn-legends" data-plan-type="legends" data-selected="false" role="button" tabindex="0" class="ap-card ap-card-legends rounded-2xl p-4 flex flex-col justify-between gap-4 cursor-pointer">
                                <div class="space-y-3">
                                    <div class="flex items-center justify-between gap-2">
                                        <span class="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-400/45 flex items-center justify-center text-amber-300"><i class="fa-solid fa-crown text-sm"></i></span>
                                        <div class="flex items-center gap-1.5">
                                            <span class="ap-cap-pill px-2.5 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/50 text-amber-200 font-orbitron font-bold text-[10px]">MÁS POPULAR · 100</span>
                                            <span class="ap-check-dot"><i class="fa-solid fa-check text-[9px]"></i></span>
                                        </div>
                                    </div>
                                    <div>
                                        <div class="font-orbitron font-extrabold text-base text-white">Pass Legends</div>
                                        <div class="text-[11px] text-amber-200/90 mt-0.5">Para torneos grandes con marca propia</div>
                                    </div>
                                    <ul class="space-y-1.5 text-[11px] text-slate-200 border-t border-slate-800/80 pt-3">
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-check text-amber-400 text-[10px] mt-1"></i><span>Hasta <strong>100 Spartans</strong> inscritos</span></li>
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-check text-amber-400 text-[10px] mt-1"></i><span>Todo lo incluido en Pass Pro (48h)</span></li>
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-star text-amber-400 text-[10px] mt-1"></i><span><strong>Control del bracket</strong> (5 clics ocultos)</span></li>
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-star text-amber-400 text-[10px] mt-1"></i><span>Texto <strong>Patrocinador / Clan</strong> en el Bracket</span></li>
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-star text-amber-400 text-[10px] mt-1"></i><span><strong>Tarjeta Oficial del Campeón</strong> (PNG redes)</span></li>
                                    </ul>
                                </div>
                                <button type="button" data-pick-pass="legends" class="ek-btn w-full py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/35 border border-amber-400/60 text-amber-100 font-orbitron font-bold text-xs">Elegir Pass Legends</button>
                            </div>

                            <div id="trnPlanBtn-deluxe" data-plan-type="deluxe" data-selected="false" role="button" tabindex="0" class="ap-card ap-card-deluxe rounded-2xl p-4 flex flex-col justify-between gap-4 cursor-pointer">
                                <div class="space-y-3">
                                    <div class="flex items-center justify-between gap-2">
                                        <span class="w-9 h-9 rounded-xl bg-fuchsia-500/15 border border-fuchsia-400/45 flex items-center justify-center text-fuchsia-300"><i class="fa-solid fa-gem text-sm"></i></span>
                                        <div class="flex items-center gap-1.5">
                                            <span class="ap-cap-pill px-2.5 py-0.5 rounded-full bg-fuchsia-500/25 border border-fuchsia-400/60 text-fuchsia-200 font-orbitron font-bold text-[10px]">MAJOR · +100</span>
                                            <span class="ap-check-dot"><i class="fa-solid fa-check text-[9px]"></i></span>
                                        </div>
                                    </div>
                                    <div>
                                        <div class="font-orbitron font-extrabold text-base text-white">Pass Deluxe</div>
                                        <div class="text-[11px] text-fuchsia-200/90 mt-0.5">Experiencia Major completa sin límites</div>
                                    </div>
                                    <ul class="space-y-1.5 text-[11px] text-slate-200 border-t border-slate-800/80 pt-3">
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-check text-fuchsia-400 text-[10px] mt-1"></i><span><strong>Más de 100 jugadores</strong> (hasta 64 equipos)</span></li>
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-check text-fuchsia-400 text-[10px] mt-1"></i><span>Todo lo de Legends (5 clics + Patrocinador + PNG)</span></li>
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-gem text-fuchsia-400 text-[10px] mt-1"></i><span>Elegir <strong>⭐ MVP, 🚀 Revelación y 🎬 Mejor Clip</strong></span></li>
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-gem text-fuchsia-400 text-[10px] mt-1"></i><span>Ajustar <strong>PTS del Roster</strong> antes de lanzar torneo</span></li>
                                        <li class="flex items-start gap-2"><i class="fa-solid fa-gem text-fuchsia-400 text-[10px] mt-1"></i><span>Botón <strong>🔴 Ver Stream en Vivo</strong> en el Bracket</span></li>
                                    </ul>
                                </div>
                                <button type="button" data-pick-pass="deluxe" class="ek-btn w-full py-2 rounded-xl bg-fuchsia-500/25 hover:bg-fuchsia-500/40 border border-fuchsia-400/70 text-fuchsia-100 font-orbitron font-bold text-xs">Elegir Pass Deluxe</button>
                            </div>
                        </div>

                        <div class="ap-pin-panel rounded-xl p-3 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                            <span class="text-slate-300">Al solicitar tu clave por WhatsApp recibirás el valor del pase, tu <strong class="text-amber-300 font-mono" id="trnModalIdLabel">TRN-XXXXXX</strong> y los datos de pago.</span>
                            <a id="trnModalWaBtn" href="#" target="_blank" rel="noopener noreferrer" class="ap-cta-wa px-3.5 py-2 rounded-lg text-black font-orbitron font-extrabold text-[11px] flex items-center gap-1.5 shrink-0">
                                <i class="fa-brands fa-whatsapp text-sm"></i> Solicitar Clave por WhatsApp
                            </a>
                        </div>
                    </div>
                </div>
            </div>

            <!-- MODAL PREMIOS PASS DELUXE (MVP, JUGADOR REVELACIÓN Y MEJOR CLIP) -->
            <div id="trnDeluxeAwardsModal" class="fixed inset-0 bg-black/85 backdrop-blur-sm z-[105] hidden items-center justify-center p-4">
                <div class="max-w-md w-full rounded-2xl bg-[#13161b] border-2 border-fuchsia-400/75 p-5 shadow-2xl space-y-3.5">
                    <div class="flex items-center justify-between border-b border-slate-700 pb-2.5">
                        <div>
                            <span class="text-[10px] font-orbitron text-fuchsia-300 uppercase tracking-wider">EXCLUSIVO PASS DELUXE</span>
                            <h3 class="font-orbitron font-bold text-sm text-white">💎 Premios Oficiales del Torneo</h3>
                        </div>
                        <button type="button" id="trnDeluxeAwardsCloseBtn" class="ek-btn w-8 h-8 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
                    </div>
                    <div class="space-y-3 text-xs">
                        <div>
                            <label class="block text-[10px] font-orbitron text-amber-300 mb-1">⭐ MVP DEL TORNEO</label>
                            <select id="trnDeluxeMvpSelect" class="w-full px-3 py-2 rounded-lg bg-[#0b0d10] border border-slate-700 text-xs text-white outline-none focus:border-fuchsia-400"></select>
                        </div>
                        <div>
                            <label class="block text-[10px] font-orbitron text-cyan-300 mb-1">🚀 JUGADOR REVELACIÓN</label>
                            <select id="trnDeluxeRevSelect" class="w-full px-3 py-2 rounded-lg bg-[#0b0d10] border border-slate-700 text-xs text-white outline-none focus:border-fuchsia-400"></select>
                        </div>
                        <div>
                            <label class="block text-[10px] font-orbitron text-fuchsia-300 mb-1">🎬 ENLACE DEL MEJOR CLIP DEL TORNEO</label>
                            <input id="trnDeluxeClipUrl" type="url" maxlength="300" placeholder="https://xboxclips.co/... o twitch.tv/..." class="w-full px-3 py-2 rounded-lg bg-[#0b0d10] border border-slate-700 text-xs text-white outline-none focus:border-fuchsia-400">
                        </div>
                        <div>
                            <label class="block text-[10px] font-orbitron text-slate-400 mb-1">TÍTULO DEL CLIP (OPCIONAL)</label>
                            <input id="trnDeluxeClipTitle" type="text" maxlength="100" placeholder="Ej: Overkill en Grand Final" class="w-full px-3 py-2 rounded-lg bg-[#0b0d10] border border-slate-700 text-xs text-white outline-none focus:border-fuchsia-400">
                        </div>
                    </div>
                    <div class="flex justify-end gap-2 pt-2 border-t border-slate-700">
                        <button type="button" id="trnDeluxeAwardsCancelBtn" class="ek-btn px-3.5 py-2 rounded-lg bg-slate-800 text-xs text-slate-300">Cancelar</button>
                        <button type="button" id="trnDeluxeAwardsSaveBtn" class="ek-btn px-4 py-2 rounded-lg bg-fuchsia-500 hover:bg-fuchsia-400 text-black font-orbitron font-black text-xs">Guardar Premios</button>
                    </div>
                </div>
            </div>

            <!-- MODAL TÁCTICO DE EQUIPO -->
            <div id="trnTacticalModal" class="fixed inset-0 bg-black/85 backdrop-blur-sm z-[100] hidden items-center justify-center p-4">
                <div class="max-w-lg w-full rounded-xl bg-[#13161b] border-2 border-[#c9a255] p-5 shadow-2xl space-y-3">
                    <div class="flex items-center justify-between border-b border-slate-700 pb-2.5">
                        <div class="flex items-center gap-2.5">
                            <div id="trnTacBadge" class="w-9 h-9 rounded flex items-center justify-center"></div>
                            <div>
                                <h3 id="trnTacTitle" class="font-hcs font-extrabold text-2xl text-white uppercase leading-none">EQUIPO</h3>
                                <p id="trnTacVoice" class="text-xs text-indigo-300 mt-0.5"></p>
                            </div>
                        </div>
                        <button type="button" id="trnTacCloseBtn" class="w-8 h-8 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
                    </div>
                    <div id="trnTacBody" class="space-y-3 text-xs"></div>
                </div>
            </div>

            <!-- MODAL ADMIN AUTH (5 CLICS EN ESCUDO) -->
            <div id="trnAdminAuthModal" class="fixed inset-0 bg-black/85 backdrop-blur-sm z-[100] hidden items-center justify-center p-4">
                <div class="max-w-sm w-full rounded-xl bg-[#13161b] border border-[#c9a255] p-5 shadow-2xl space-y-3">
                    <div class="flex items-center justify-between border-b border-slate-700 pb-2">
                        <h3 class="font-orbitron font-bold text-sm text-[#facc15]">CONTROL DEL BRACKET</h3>
                        <button type="button" id="trnAdminAuthCloseBtn" class="w-7 h-7 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
                    </div>
                    <input id="trnAdminPassInput" type="password" placeholder="Clave de 6 dígitos o clave maestra..." class="w-full px-3 py-2 rounded bg-[#0b0d10] border border-slate-700 text-xs text-white focus:border-[#c9a255] outline-none">
                    <div id="trnAdminAuthError" class="hidden text-xs text-rose-300"></div>
                    <div class="flex justify-end gap-2">
                        <button type="button" id="trnAdminAuthCancelBtn" class="px-3 py-1.5 rounded bg-slate-800 text-xs text-slate-300">Cancelar</button>
                        <button type="button" id="trnAdminAuthVerifyBtn" class="px-4 py-1.5 rounded bg-[#c9a255] hover:bg-[#dfb868] text-black font-orbitron font-bold text-xs">Verificar</button>
                    </div>
                </div>
            </div>

            <!-- MODAL ADMIN EDICIÓN DE LLAVE -->
            <div id="trnAdminMatchModal" class="fixed inset-0 bg-black/85 backdrop-blur-sm z-[100] hidden items-center justify-center p-4">
                <div class="max-w-md w-full rounded-xl bg-[#13161b] border-2 border-[#c9a255] p-5 shadow-2xl space-y-3">
                    <div class="flex items-center justify-between border-b border-slate-700 pb-2">
                        <div>
                            <h3 class="font-orbitron font-bold text-sm text-[#facc15]">EDITAR LLAVE (ADMIN)</h3>
                            <p id="trnAdminRoundLabel" class="text-[11px] text-slate-400"></p>
                        </div>
                        <button type="button" id="trnAdminMatchCloseBtn" class="w-7 h-7 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                        <div>
                            <label class="block text-[10px] font-orbitron text-slate-300 mb-1">EQUIPO A</label>
                            <select id="trnAdminSlotASel" class="w-full px-2.5 py-1.5 rounded bg-[#0b0d10] border border-slate-700 text-xs text-white"></select>
                        </div>
                        <div>
                            <label class="block text-[10px] font-orbitron text-slate-300 mb-1">MARCADOR A</label>
                            <input id="trnAdminScoreAInp" type="number" min="0" max="9" class="w-full px-2.5 py-1.5 rounded bg-[#0b0d10] border border-slate-700 text-xs text-white">
                        </div>
                        <div>
                            <label class="block text-[10px] font-orbitron text-slate-300 mb-1">EQUIPO B</label>
                            <select id="trnAdminSlotBSel" class="w-full px-2.5 py-1.5 rounded bg-[#0b0d10] border border-slate-700 text-xs text-white"></select>
                        </div>
                        <div>
                            <label class="block text-[10px] font-orbitron text-slate-300 mb-1">MARCADOR B</label>
                            <input id="trnAdminScoreBInp" type="number" min="0" max="9" class="w-full px-2.5 py-1.5 rounded bg-[#0b0d10] border border-slate-700 text-xs text-white">
                        </div>
                    </div>
                    <div class="text-xs">
                        <label class="block text-[10px] font-orbitron text-[#c9a255] mb-1">GANADOR OFICIAL</label>
                        <select id="trnAdminWinnerSel" class="w-full px-2.5 py-1.5 rounded bg-[#0b0d10] border border-slate-700 text-xs text-white"></select>
                    </div>
                    <div id="trnAdminMatchStatus" class="hidden text-xs text-rose-300"></div>
                    <div class="flex justify-between gap-2 pt-2 border-t border-slate-700">
                        <button type="button" id="trnAdminReopenBtn" class="px-3 py-1.5 rounded bg-rose-500/20 hover:bg-rose-500/35 border border-rose-400/50 text-rose-200 font-orbitron font-bold text-[11px]">Reabrir Llave</button>
                        <button type="button" id="trnAdminSaveBtn" class="px-4 py-1.5 rounded bg-[#c9a255] hover:bg-[#dfb868] text-black font-orbitron font-black text-xs">Guardar Cambios</button>
                    </div>
                </div>
            </div>

            <!-- MODAL CONFIRMAR CANCELACIÓN DE BRACKET -->
            <div id="trnCancelBracketModal" class="fixed inset-0 bg-black/85 backdrop-blur-sm z-[100] hidden items-center justify-center p-4">
                <div class="max-w-md w-full rounded-xl bg-[#13161b] border-2 border-rose-500/70 p-5 shadow-2xl space-y-3">
                    <div class="flex items-center justify-between border-b border-slate-700 pb-2">
                        <h3 class="font-orbitron font-bold text-sm text-rose-300 flex items-center gap-2">
                            <i class="fa-solid fa-triangle-exclamation"></i>
                            <span>CANCELAR TORNEO Y ELIMINAR BRACKET</span>
                        </h3>
                        <button type="button" id="trnCancelCloseBtn" class="w-7 h-7 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
                    </div>
                    <p class="text-xs text-slate-200 leading-relaxed">
                        ¿Estás seguro? <strong class="text-rose-300">Se cancelará el bracket, se eliminará</strong> y <strong>Parcero Bot dejará de aceptar reportes para este torneo</strong> (también se desfijará el anuncio en Discord).
                    </p>
                    <div class="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-700">
                        <button type="button" id="trnCancelBackBtn" class="px-3.5 py-2 rounded bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200">No, volver</button>
                        <button type="button" id="trnConfirmCancelBtn" class="px-4 py-2 rounded bg-rose-600 hover:bg-rose-500 text-white font-orbitron font-bold text-xs">Sí, cancelar y eliminar Bracket</button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);
        bindEvents();
        state.mounted = true;
    }

    function bindEvents() {
        document.getElementById('trnNav-create').onclick = () => setSubView('create');
        document.getElementById('trnNav-maps').onclick = () => setSubView('maps');
        document.getElementById('trnNav-bracket').onclick = () => setSubView('bracket');
        document.getElementById('trnNav-winners').onclick = () => setSubView('winners');

        const overlay = document.getElementById('tournamentModuleOverlay');
        if (overlay && !overlay.dataset.cfgDelegated) {
            overlay.dataset.cfgDelegated = '1';
            overlay.addEventListener('click', (e) => {
                const targetBtn = e.target?.closest?.('[id^="trnCfgFmt-"], [id^="trnCfgBo-"], [id^="trnCfgElim-"]');
                if (!targetBtn) return;
                const bid = targetBtn.id || '';
                if (bid.startsWith('trnCfgFmt-')) {
                    setCfg('format', bid.replace('trnCfgFmt-', ''));
                } else if (bid.startsWith('trnCfgBo-')) {
                    setCfg('bestOf', Number(bid.replace('trnCfgBo-', '')) || 3);
                } else if (bid.startsWith('trnCfgElim-')) {
                    setCfg('elimination', bid.replace('trnCfgElim-', ''));
                }
            });
        }

        ['2v2', '3v3', '4v4'].forEach(f => {
            const btn = document.getElementById(`trnCfgFmt-${f}`);
            if (btn) btn.onclick = () => setCfg('format', f);
        });
        [3, 5].forEach(b => {
            const btn = document.getElementById(`trnCfgBo-${b}`);
            if (btn) btn.onclick = () => setCfg('bestOf', b);
        });
        ['simple', 'double'].forEach(e => {
            const btn = document.getElementById(`trnCfgElim-${e}`);
            if (btn) btn.onclick = () => setCfg('elimination', e);
        });

        document.getElementById('trnBtnSelectAllRoster').onclick = () => {
            const planCfg = getArenaPlanConfig(state.cfg.planType);
            const maxPlayers = Number(planCfg.maxPlayers || 16);
            const rosterList = Array.isArray(window.roster) ? window.roster : [];
            let added = 0;
            for (const p of rosterList) {
                if (getPlayersPool().length >= maxPlayers) break;
                if (!state.selectedRosterIds.has(p.id)) {
                    state.selectedRosterIds.add(p.id);
                    added++;
                }
            }
            if (getPlayersPool().length >= maxPlayers && rosterList.length + state.guests.length > maxPlayers) {
                notify(`Tope de ${planCfg.name} (${maxPlayers === 999 ? '+100' : maxPlayers} jugadores) alcanzado. Amplía tu pase para sumar más.`, 'warning');
            } else if (added > 0) {
                notify(`${added} jugadores seleccionados.`, 'info');
            }
            renderRosterChips();
        };

        document.getElementById('trnBtnOpenPassModal')?.addEventListener('click', openPassPickerModal);
        document.getElementById('trnPassPickerCloseBtn')?.addEventListener('click', closePassPickerModal);
        document.getElementById('trnPassPickerModal')?.addEventListener('click', (e) => {
            if (e.target && e.target.id === 'trnPassPickerModal') closePassPickerModal();
        });
        document.querySelectorAll('[data-pick-pass]').forEach(btn => {
            btn.onclick = (e) => {
                e.stopPropagation();
                setCfg('planType', btn.getAttribute('data-pick-pass'));
                closePassPickerModal();
            };
        });
        document.querySelectorAll('[data-plan-type]').forEach(btn => {
            btn.onclick = () => setCfg('planType', btn.getAttribute('data-plan-type'));
        });

        document.getElementById('trnBtnDeluxeAwards')?.addEventListener('click', openDeluxeAwardsModal);
        document.getElementById('trnDeluxeAwardsCloseBtn')?.addEventListener('click', () => toggleModal('trnDeluxeAwardsModal', false));
        document.getElementById('trnDeluxeAwardsCancelBtn')?.addEventListener('click', () => toggleModal('trnDeluxeAwardsModal', false));
        document.getElementById('trnDeluxeAwardsSaveBtn')?.addEventListener('click', saveDeluxeAwards);
        const nameInp = document.getElementById('trnCfgName');
        if (nameInp) nameInp.addEventListener('input', () => { refreshArenaPassUI(); updatePoolCounters(); });
        const idInputEl = document.getElementById('trnCfgId');
        if (idInputEl) idInputEl.addEventListener('input', () => { refreshArenaPassUI(); updatePoolCounters(); });
        const pinInp = document.getElementById('trnArenaPinInput');
        if (pinInp) {
            pinInp.addEventListener('input', () => {
                pinInp.value = pinInp.value.replace(/\D/g, '').slice(0, 6);
                document.getElementById('trnArenaPinError')?.classList.add('hidden');
                if (state.deluxeVerifiedPin && pinInp.value !== state.deluxeVerifiedPin) {
                    state.deluxePinVerified = false;
                    state.deluxeVerifiedPin = '';
                    refreshArenaPassUI();
                    renderRosterChips();
                }
                if (String(state.cfg.planType || '').toLowerCase() === 'deluxe' && /^\d{6}$/.test(pinInp.value)) {
                    verifyDeluxePinPreview();
                }
            });
        }
        document.getElementById('trnBtnVerifyDeluxePin')?.addEventListener('click', verifyDeluxePinPreview);
        document.getElementById('trnBtnResetDeluxePts')?.addEventListener('click', () => {
            state.deluxePtsOverrides = {};
            state.balancedAlternatives = [];
            document.getElementById('trnBalanceResultPreview').innerHTML = '';
            renderRosterChips();
            notify('Puntos restaurados al valor oficial del Roster.', 'info');
        });
        document.getElementById('trnBtnClearPool').onclick = () => {
            state.selectedRosterIds.clear();
            state.guests = [];
            state.balancedAlternatives = [];
            document.getElementById('trnBalanceResultPreview').innerHTML = '';
            renderRosterChips();
        };
        document.getElementById('trnBtnRecruitSpartan').onclick = recruitSpartanForTournament;
        document.getElementById('trnRecruitNameInput').onkeydown = (e) => { if (e.key === 'Enter') recruitSpartanForTournament(); };
        document.getElementById('trnBtnStrictBalance').onclick = runStrictBalance;
        document.getElementById('trnBtnOpenMaps').onclick = () => setSubView('maps');
        document.getElementById('trnBtnLaunch').onclick = launchTournament;
        document.getElementById('trnBtnRedrawMaps').onclick = () => drawTournamentPhaseMaps(true);
        document.getElementById('trnBtnBackFromMaps').onclick = () => setSubView('create');

        document.getElementById('trnBracketSearchInput').oninput = renderBracketView;
        document.getElementById('trnWinnersFilterInput').oninput = renderWinnersView;

        const bannerHeader = document.querySelector('#trnView-bracket .hcs-header-bar');
        if (bannerHeader) {
            bannerHeader.style.cursor = 'pointer';
            bannerHeader.onclick = handleShieldAdminClick;
        } else {
            document.getElementById('trnShieldAdminTrigger').onclick = handleShieldAdminClick;
        }
        document.getElementById('trnBtnExitAdmin').onclick = exitTournamentAdmin;

        document.getElementById('trnTacCloseBtn').onclick = () => toggleModal('trnTacticalModal', false);
        document.getElementById('trnAdminAuthCloseBtn').onclick = () => toggleModal('trnAdminAuthModal', false);
        document.getElementById('trnAdminAuthCancelBtn').onclick = () => toggleModal('trnAdminAuthModal', false);
        document.getElementById('trnAdminAuthVerifyBtn').onclick = verifyAdminKey;
        document.getElementById('trnAdminPassInput').onkeydown = (e) => { if (e.key === 'Enter') verifyAdminKey(); };

        document.getElementById('trnAdminMatchCloseBtn').onclick = () => toggleModal('trnAdminMatchModal', false);
        document.getElementById('trnAdminReopenBtn').onclick = () => saveAdminMatchEdit(true);
        document.getElementById('trnAdminSaveBtn').onclick = () => saveAdminMatchEdit(false);

        document.getElementById('trnBtnCancelBracket').onclick = () => toggleModal('trnCancelBracketModal', true);
        document.getElementById('trnCancelCloseBtn').onclick = () => toggleModal('trnCancelBracketModal', false);
        document.getElementById('trnCancelBackBtn').onclick = () => toggleModal('trnCancelBracketModal', false);
        document.getElementById('trnConfirmCancelBtn').onclick = confirmCancelTournament;
        const toggleTrailerBtn = document.getElementById('trnBtnTogglePromoTrailer');
        if (toggleTrailerBtn) {
            toggleTrailerBtn.onclick = handleAdminTogglePromoTrailer;
        }
        const previewTrailerBtn = document.getElementById('trnBtnPreviewTrailer');
        if (previewTrailerBtn) {
            previewTrailerBtn.onclick = () => {
                if (state.adminRole !== 'master') return;
                window.HaloTorneoPromo?.open?.();
            };
        }
        const newTrnBtn = document.getElementById('trnBtnAdminNewTournament');
        if (newTrnBtn) {
            newTrnBtn.onclick = () => {
                if (!state.adminKey || state.adminRole !== 'master') return;
                state.adminNewTournamentUnlocked = true;
                const idInp = document.getElementById('trnCfgId');
                if (idInp) idInp.value = generateNewTournamentId();
                syncTournamentNavVisibility();
                setSubView('create');
            };
        }
    }

    let backLockBound = false;
    function lockBrowserBackNavigation() {
        if (backLockBound) return;
        backLockBound = true;
        try {
            window.history.pushState({ trnLocked: true }, '', window.location.href);
            window.addEventListener('popstate', () => {
                const overlay = document.getElementById('tournamentModuleOverlay');
                const isOpen = Boolean(overlay && !overlay.classList.contains('hidden'));
                if (isOpen && isTournamentLocked()) {
                    window.history.pushState({ trnLocked: true }, '', window.location.href);
                    setSubView('bracket');
                }
            });
        } catch (e) {}
    }

    function isTournamentLocked() {
        if (state.adminKey && state.adminRole === 'master' && state.adminNewTournamentUnlocked) return false;
        const params = new URLSearchParams(window.location.search);
        if (params.has('torneo') && params.get('torneo')) return true;
        if (state.activeTournament && state.activeTournament.id) {
            if (state.activeTournament.status === 'COMPLETED' || state.activeTournament.championTeamId) return false;
            return true;
        }
        try {
            if (window.localStorage && window.localStorage.getItem('unsc_locked_tournament_id')) return true;
        } catch (e) {}
        return false;
    }

    function syncTournamentNavVisibility() {
        const locked = isTournamentLocked();
        const createBtn = document.getElementById('trnNav-create');
        const mapsBtn = document.getElementById('trnNav-maps');
        const closeBtn = document.getElementById('trnBtnCloseOverlay');
        const bracketBtn = document.getElementById('trnNav-bracket');
        const winnersBtn = document.getElementById('trnNav-winners');

        [createBtn, mapsBtn].forEach(el => {
            if (!el) return;
            if (locked) {
                el.classList.add('hidden');
                el.style.setProperty('display', 'none', 'important');
            } else {
                el.classList.remove('hidden');
                el.style.removeProperty('display');
            }
        });

        if (closeBtn) {
            closeBtn.classList.remove('hidden');
            closeBtn.style.removeProperty('display');
        }

        const cancelBtn = document.getElementById('trnBtnCancelBracket');
        if (cancelBtn) {
            const activeId = state.activeTournament?.id || '';
            let createdId = '';
            let lockedId = '';
            try {
                createdId = window.localStorage?.getItem('unsc_created_tournament_id') || '';
                lockedId = window.localStorage?.getItem('unsc_locked_tournament_id') || '';
            } catch (e) {}
            const urlHasTorneoParam = Boolean(new URLSearchParams(window.location.search).get('torneo'));
            const canCancel = Boolean(activeId) && (createdId === activeId || (Boolean(state.adminKey) && state.adminRole === 'master') || (!urlHasTorneoParam && lockedId === activeId));
            if (canCancel) {
                cancelBtn.classList.remove('hidden');
                cancelBtn.style.removeProperty('display');
            } else {
                cancelBtn.classList.add('hidden');
                cancelBtn.style.setProperty('display', 'none', 'important');
            }
        }

        const discordBtn = document.getElementById('trnBtnDiscordBracket');
        if (discordBtn) {
            if (state.activeTournament?.id) {
                discordBtn.classList.remove('hidden');
                discordBtn.style.removeProperty('display');
            } else {
                discordBtn.classList.add('hidden');
                discordBtn.style.setProperty('display', 'none', 'important');
            }
        }

        const guideBanner = document.getElementById('trnDiscordGuideBanner');
        if (guideBanner) {
            if (state.activeTournament?.id) {
                guideBanner.classList.remove('hidden');
                guideBanner.style.removeProperty('display');
            } else {
                guideBanner.classList.add('hidden');
                guideBanner.style.setProperty('display', 'none', 'important');
            }
        }

        if (bracketBtn) bracketBtn.textContent = locked ? 'Bracket' : '2. Bracket';
        if (winnersBtn) winnersBtn.textContent = locked ? 'Winners' : '3. Winners';
    }

    function toggleModal(id, show) {
        const el = document.getElementById(id);
        if (!el) return;
        el.classList.toggle('hidden', !show);
        el.classList.toggle('flex', show);
    }

    function setSubView(v) {
        if (isTournamentLocked() && (v === 'create' || v === 'maps')) {
            v = 'bracket';
        }
        state.subView = v;
        syncTournamentNavVisibility();
        const map = {
            create: 'trnView-create',
            maps: 'trnView-maps',
            bracket: 'trnView-bracket',
            winners: 'trnView-winners'
        };
        Object.entries(map).forEach(([k, id]) => {
            document.getElementById(id)?.classList.toggle('hidden', k !== v);
            const btn = document.getElementById(`trnNav-${k}`);
            if (btn) {
                btn.className = k === v
                    ? 'px-2.5 sm:px-3 py-1.5 rounded text-xs font-semibold bg-[#c9a255] text-black font-orbitron'
                    : 'px-2.5 sm:px-3 py-1.5 rounded text-xs font-semibold bg-slate-800/90 text-slate-200 border border-slate-700';
            }
        });
        if (v === 'create') renderRosterChips();
        if (v === 'maps') drawTournamentPhaseMaps(false);
        if (v === 'bracket') renderBracketView();
        if (v === 'winners') {
            subscribeWinnersRealtime();
            renderWinnersView();
        }
        syncTournamentNavVisibility();
    }

    function setCfg(key, val) {
        state.cfg[key] = val;
        if (key === 'format') {
            ['2v2', '3v3', '4v4'].forEach(f => {
                document.getElementById(`trnCfgFmt-${f}`).className = f === val
                    ? 'py-1.5 rounded text-xs font-orbitron font-bold bg-[#c9a255] text-black'
                    : 'py-1.5 rounded text-xs font-orbitron font-bold bg-slate-800 text-slate-300 border border-slate-700';
            });
        }
        if (key === 'bestOf') {
            [3, 5].forEach(b => {
                document.getElementById(`trnCfgBo-${b}`).className = b === val
                    ? 'py-1.5 rounded text-xs font-orbitron font-bold bg-[#c9a255] text-black'
                    : 'py-1.5 rounded text-xs font-orbitron font-bold bg-slate-800 text-slate-300 border border-slate-700';
            });
        }
        if (key === 'elimination') {
            ['simple', 'double'].forEach(e => {
                document.getElementById(`trnCfgElim-${e}`).className = e === val
                    ? 'py-1.5 rounded text-xs font-orbitron font-bold bg-[#c9a255] text-black'
                    : 'py-1.5 rounded text-xs font-orbitron font-bold bg-slate-800 text-slate-300 border border-slate-700';
            });
        }
        if (key === 'planType') {
            refreshArenaPassUI();
        }
        updatePoolCounters();
    }

    function openPassPickerModal() {
        const modal = document.getElementById('trnPassPickerModal');
        if (!modal) return;
        if (typeof window.trackCommercialEvent === 'function') window.trackCommercialEvent('pass_modal_open');
        refreshArenaPassUI();
        modal.classList.remove('hidden');
        modal.classList.add('flex');
        requestAnimationFrame(() => { modal.dataset.open = 'true'; });
    }

    function closePassPickerModal() {
        const modal = document.getElementById('trnPassPickerModal');
        if (!modal) return;
        modal.dataset.open = 'false';
        setTimeout(() => {
            if (modal.dataset.open !== 'true') {
                modal.classList.add('hidden');
                modal.classList.remove('flex');
            }
        }, 160);
    }

    function refreshArenaPassUI() {
        const planType = String(state.cfg.planType || 'pro').toLowerCase();
        const planCfg = getArenaPlanConfig(planType);
        ['pro', 'legends', 'deluxe'].forEach(p => {
            const btn = document.getElementById(`trnPlanBtn-${p}`);
            if (!btn) return;
            const active = p === planType;
            btn.dataset.selected = active ? 'true' : 'false';
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });

        // Actualizar barra compacta de 1. Crear
        const bar = document.getElementById('trnSelectedPassBar');
        const iconEl = document.getElementById('trnSelectedPassIcon');
        const titleEl = document.getElementById('trnSelectedPassTitle');
        const capEl = document.getElementById('trnSelectedPassCap');
        const sumEl = document.getElementById('trnSelectedPassSummary');
        const metaByTier = {
            express: {
                cardCls: 'ap-card rounded-xl p-3 flex flex-wrap items-center justify-between gap-3 border border-emerald-400/55 bg-emerald-950/25',
                iconWrapCls: 'w-9 h-9 rounded-lg bg-emerald-500/15 border border-emerald-400/45 flex items-center justify-center text-emerald-300 shrink-0',
                iconHtml: '<i class="fa-solid fa-fire text-sm"></i>',
                capCls: 'ap-cap-pill px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/45 text-emerald-200 font-orbitron font-bold text-[10px]',
                capTxt: 'HASTA 20',
                summary: 'Hasta 20 jugadores · Copas relámpago · Balanceo estricto + Parcero Bot'
            },
            pro: {
                cardCls: 'ap-card ap-card-pro rounded-xl p-3 flex flex-wrap items-center justify-between gap-3',
                iconWrapCls: 'w-9 h-9 rounded-lg bg-cyan-500/15 border border-cyan-400/45 flex items-center justify-center text-cyan-300 shrink-0',
                iconHtml: '<i class="fa-solid fa-bolt text-sm"></i>',
                capCls: 'ap-cap-pill px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-400/45 text-cyan-200 font-orbitron font-bold text-[10px]',
                capTxt: 'HASTA 60',
                summary: 'Hasta 60 jugadores · Clave única 48h · Balanceo estricto + Parcero Bot'
            },
            legends: {
                cardCls: 'ap-card ap-card-legends rounded-xl p-3 flex flex-wrap items-center justify-between gap-3',
                iconWrapCls: 'w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-400/45 flex items-center justify-center text-amber-300 shrink-0',
                iconHtml: '<i class="fa-solid fa-crown text-sm"></i>',
                capCls: 'ap-cap-pill px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/50 text-amber-200 font-orbitron font-bold text-[10px]',
                capTxt: 'HASTA 100',
                summary: 'Hasta 100 jugadores · Control del bracket (5 clics) · Patrocinador + PNG'
            },
            deluxe: {
                cardCls: 'ap-card ap-card-deluxe rounded-xl p-3 flex flex-wrap items-center justify-between gap-3',
                iconWrapCls: 'w-9 h-9 rounded-lg bg-fuchsia-500/15 border border-fuchsia-400/45 flex items-center justify-center text-fuchsia-300 shrink-0',
                iconHtml: '<i class="fa-solid fa-gem text-sm"></i>',
                capCls: 'ap-cap-pill px-2 py-0.5 rounded-full bg-fuchsia-500/25 border border-fuchsia-400/60 text-fuchsia-200 font-orbitron font-bold text-[10px]',
                capTxt: '+100 ABIERTO',
                summary: 'Más de 100 jugadores · Ajuste PTS pre-torneo · MVP, Revelación, Clip y Stream'
            }
        };
        if (planType !== 'deluxe') {
            state.deluxePinVerified = false;
            state.deluxeVerifiedPin = '';
        }
        const m = metaByTier[planType] || metaByTier.pro;
        if (bar) bar.className = m.cardCls;
        if (iconEl) { iconEl.className = m.iconWrapCls; iconEl.innerHTML = m.iconHtml; }
        if (titleEl) titleEl.textContent = planCfg.name;
        if (capEl) { capEl.className = m.capCls; capEl.textContent = m.capTxt; }
        if (sumEl) sumEl.textContent = m.summary;

        // Mostrar campos opcionales de Legends / Deluxe
        const extrasBox = document.getElementById('trnPassExtrasBox');
        const streamWrap = document.getElementById('trnStreamWrap');
        if (extrasBox) extrasBox.classList.toggle('hidden', planType === 'pro' || planType === 'express');
        if (streamWrap) streamWrap.classList.toggle('hidden', planType !== 'deluxe');

        const pinBox = document.getElementById('trnArenaPinBox');
        const pinMeta = document.getElementById('trnArenaPinMeta');
        const pinPlanTitle = document.getElementById('trnArenaPinPlanTitle');
        const waPinBtn = document.getElementById('trnWhatsappPinBtn');
        const modalWaBtn = document.getElementById('trnModalWaBtn');
        if (waPinBtn && !waPinBtn.dataset.trackBound) {
            waPinBtn.dataset.trackBound = '1';
            waPinBtn.addEventListener('click', () => window.trackCommercialEvent?.('pass_wa_click'));
        }
        if (modalWaBtn && !modalWaBtn.dataset.trackBound) {
            modalWaBtn.dataset.trackBound = '1';
            modalWaBtn.addEventListener('click', () => window.trackCommercialEvent?.('pass_wa_click'));
        }
        const modalIdEl = document.getElementById('trnModalIdLabel');
        const trnName = (document.getElementById('trnCfgName')?.value || '').trim() || 'MI TORNEO HALO';
        const trnId = (document.getElementById('trnCfgId')?.value || '').trim().toUpperCase() || 'TRN-XXXXXX';

        const waHref = buildWhatsappUrl(buildArenaWhatsappMessage({ planCfg, trnName, trnId, isUpgrade: false }));
        if (modalWaBtn) modalWaBtn.href = waHref;
        if (modalIdEl) modalIdEl.textContent = trnId;

        if (pinBox) {
            pinBox.classList.remove('hidden');
            const idBadge = document.getElementById('trnArenaPinIdBadge');
            if (idBadge) idBadge.textContent = trnId;
            if (pinPlanTitle) {
                const colorCls = planType === 'deluxe'
                    ? 'text-fuchsia-300'
                    : (planType === 'legends' ? 'text-amber-300' : 'text-cyan-300');
                if (pinMeta && pinPlanTitle.textContent !== planCfg.name) {
                    pinMeta.classList.add('ap-morphing');
                    setTimeout(() => pinMeta.classList.remove('ap-morphing'), 140);
                }
                pinPlanTitle.className = colorCls;
                pinPlanTitle.textContent = planCfg.name;
            }
            if (waPinBtn) waPinBtn.href = waHref;
            const verifyBtn = document.getElementById('trnBtnVerifyDeluxePin');
            const verifiedBadge = document.getElementById('trnDeluxePinVerifiedBadge');
            if (verifyBtn) verifyBtn.classList.toggle('hidden', planType !== 'deluxe');
            if (verifiedBadge) verifiedBadge.classList.toggle('hidden', !(planType === 'deluxe' && state.deluxePinVerified));
        }
    }

    async function verifyDeluxePinPreview() {
        const planType = String(state.cfg.planType || '').toLowerCase();
        if (planType !== 'deluxe') return;
        const pin = String(document.getElementById('trnArenaPinInput')?.value || '').trim();
        const errEl = document.getElementById('trnArenaPinError');
        if (errEl) errEl.classList.add('hidden');
        if (!/^\d{6}$/.test(pin)) {
            if (errEl) {
                errEl.textContent = '⚠️ Ingresa los 6 dígitos de tu clave Pass Deluxe para habilitar el ajuste de puntos.';
                errEl.classList.remove('hidden');
            }
            return;
        }
        try {
            const res = await fetch('/api/tournament-admin', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'verify_pin_preview', pin, planType: 'deluxe' })
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.ok && data.valid) {
                state.deluxePinVerified = true;
                state.deluxeVerifiedPin = pin;
                refreshArenaPassUI();
                renderRosterChips();
                notify('💎 Clave Pass Deluxe verificada. Puedes ajustar PTS antes de lanzar.', 'success');
            } else {
                state.deluxePinVerified = false;
                state.deluxeVerifiedPin = '';
                refreshArenaPassUI();
                renderDeluxePtsEditor();
                if (errEl) {
                    errEl.textContent = `⛔ ${data?.message || 'Clave Pass Deluxe inválida o ya utilizada.'}`;
                    errEl.classList.remove('hidden');
                }
            }
        } catch (e) {
            if (errEl) {
                errEl.textContent = 'No se pudo validar la clave en este momento.';
                errEl.classList.remove('hidden');
            }
        }
    }

    function renderDeluxePtsEditor() {
        const box = document.getElementById('trnDeluxePtsEditorBox');
        const listEl = document.getElementById('trnDeluxePtsList');
        if (!box || !listEl) return;
        const pool = getPlayersPool();
        const allowed = String(state.cfg.planType || '').toLowerCase() === 'deluxe' && state.deluxePinVerified && pool.length > 0;
        box.classList.toggle('hidden', !allowed);
        if (!allowed) {
            listEl.innerHTML = '';
            return;
        }
        listEl.innerHTML = pool.map(p => {
            const changed = p.pts !== p.basePts;
            return `
            <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#0b0d10] border ${changed ? 'border-fuchsia-400/65' : 'border-slate-800'} text-xs">
                <div class="min-w-0 truncate font-semibold text-white">${safeHtml(p.name)}${changed ? `<span class="ml-1 text-[10px] text-slate-500">(base ${p.basePts})</span>` : ''}</div>
                <div class="flex items-center gap-1.5 shrink-0">
                    <button type="button" data-dlx-pts-dec="${safeHtml(p.id)}" class="ek-btn w-6 h-6 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 font-bold leading-none">−</button>
                    <span class="w-7 text-center font-mono font-bold ${changed ? 'text-fuchsia-300' : 'text-amber-300'}">${p.pts}</span>
                    <button type="button" data-dlx-pts-inc="${safeHtml(p.id)}" class="ek-btn w-6 h-6 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 font-bold leading-none">+</button>
                </div>
            </div>`;
        }).join('');

        const adjust = (pid, delta) => {
            const player = getPlayersPool().find(x => String(x.id) === String(pid));
            if (!player) return;
            const next = Math.max(1, Math.min(25, player.pts + delta));
            if (next === player.basePts) delete state.deluxePtsOverrides[pid];
            else state.deluxePtsOverrides[pid] = next;
            state.balancedAlternatives = [];
            document.getElementById('trnBalanceResultPreview').innerHTML = '';
            renderRosterChips();
        };
        listEl.querySelectorAll('[data-dlx-pts-dec]').forEach(b => {
            b.onclick = () => adjust(b.getAttribute('data-dlx-pts-dec'), -1);
        });
        listEl.querySelectorAll('[data-dlx-pts-inc]').forEach(b => {
            b.onclick = () => adjust(b.getAttribute('data-dlx-pts-inc'), 1);
        });
    }

    function updatePoolCounters() {
        const pool = getPlayersPool();
        const size = getTeamSize();
        const planCfg = getArenaPlanConfig(state.cfg.planType);
        const maxPlayers = Number(planCfg.maxPlayers || 60);
        const isDeluxe = planCfg.id === 'deluxe' || maxPlayers >= 999;

        const cEl = document.getElementById('trnPoolCountLabel');
        const capEl = document.getElementById('trnPoolCapLabel');
        const tEl = document.getElementById('trnExpectedTeamsLabel');
        const lockBanner = document.getElementById('trnCapLockBanner');
        const lockText = document.getElementById('trnCapLockText');
        const waBtn = document.getElementById('trnCapUpgradeWaBtn');

        if (cEl) cEl.textContent = String(pool.length);
        if (capEl) capEl.textContent = isDeluxe ? '+100 (Pass Deluxe)' : String(maxPlayers);
        if (tEl) tEl.textContent = String(Math.floor(pool.length / size));

        if (lockBanner) {
            if (!isDeluxe && pool.length >= maxPlayers) {
                const trnName = (document.getElementById('trnCfgName')?.value || '').trim() || 'MI TORNEO HALO';
                const trnId = (document.getElementById('trnCfgId')?.value || '').trim().toUpperCase() || 'TRN-XXXXXX';
                const nextCfg = planCfg.id === 'pro' ? getArenaPlanConfig('legends') : getArenaPlanConfig('deluxe');
                if (lockText) {
                    lockText.innerHTML = `🔒 Cupo lleno (<strong>${pool.length}/${maxPlayers}</strong> en ${safeHtml(planCfg.name)}). Amplía a <strong>${safeHtml(nextCfg.name)}</strong>.`;
                }
                if (waBtn) {
                    waBtn.href = buildWhatsappUrl(buildArenaWhatsappMessage({ planCfg: nextCfg, trnName, trnId, isUpgrade: true }));
                }
                lockBanner.classList.remove('hidden');
            } else {
                lockBanner.classList.add('hidden');
            }
        }
    }

    function renderRosterChips() {
        const grid = document.getElementById('trnRosterChipsGrid');
        if (!grid) return;
        const rosterList = Array.isArray(window.roster) ? window.roster : [];
        const rosterChips = rosterList.map(p => {
            const active = state.selectedRosterIds.has(p.id);
            const shownPts = getPlayerAdjustedPts(p);
            const isOverridden = active && shownPts !== (Number(p.pts) || 12);
            return `<button type="button" data-roster-id="${p.id}" class="px-2 py-1 rounded text-[11px] font-semibold border transition ${active ? (isOverridden ? 'bg-fuchsia-500/20 border-fuchsia-400 text-fuchsia-100' : 'bg-amber-500/25 border-[#c9a255] text-amber-100') : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'}">${p.name} <span class="${isOverridden ? 'text-fuchsia-300' : 'text-amber-300'}">(${shownPts})</span></button>`;
        }).join('');
        const guestChips = state.guests.map((g, idx) =>
            `<button type="button" data-guest-idx="${idx}" class="px-2 py-1 rounded text-[11px] font-semibold border bg-cyan-500/20 border-cyan-400/60 text-cyan-100">${g.name} (${getPlayerAdjustedPts(g)}) ✕</button>`
        ).join('');
        grid.innerHTML = rosterChips + guestChips || '<span class="text-xs text-slate-400">Sin jugadores en Roster aún.</span>';

        grid.querySelectorAll('[data-roster-id]').forEach(btn => {
            btn.onclick = () => {
                const id = btn.getAttribute('data-roster-id');
                if (state.selectedRosterIds.has(id)) {
                    state.selectedRosterIds.delete(id);
                } else {
                    const planCfg = getArenaPlanConfig(state.cfg.planType);
                    const maxPlayers = Number(planCfg.maxPlayers || 16);
                    if (getPlayersPool().length >= maxPlayers) {
                        notify(`🔒 Límite de ${planCfg.name} (${maxPlayers} jugadores) alcanzado. Solicita ampliación por WhatsApp.`, 'warning');
                        updatePoolCounters();
                        return;
                    }
                    state.selectedRosterIds.add(id);
                }
                renderRosterChips();
            };
        });
        grid.querySelectorAll('[data-guest-idx]').forEach(btn => {
            btn.onclick = () => {
                const idx = Number(btn.getAttribute('data-guest-idx'));
                state.guests.splice(idx, 1);
                renderRosterChips();
            };
        });
        refreshArenaPassUI();
        renderDeluxePtsEditor();
        updatePoolCounters();
    }

    async function recruitSpartanForTournament() {
        const inp = document.getElementById('trnRecruitNameInput');
        const btn = document.getElementById('trnBtnRecruitSpartan');
        const statusBox = document.getElementById('trnRecruitStatusBox');
        const rawTag = (inp?.value || '').trim();
        if (!rawTag) {
            notify('Escribe el Gamertag del Spartan a reclutar.', 'info');
            return;
        }

        const planCfg = getArenaPlanConfig(state.cfg.planType);
        const maxPlayers = Number(planCfg.maxPlayers || 16);
        if (getPlayersPool().length >= maxPlayers) {
            notify(`🔒 Cupo lleno (${getPlayersPool().length}/${maxPlayers}) en ${planCfg.name}. Amplía tu pase por WhatsApp.`, 'warning');
            updatePoolCounters();
            return;
        }

        // Si ya existe en el Roster Oficial, seleccionarlo sin duplicar
        const norm = rawTag.toLowerCase();
        const existingRoster = (Array.isArray(window.roster) ? window.roster : []).find(p => String(p.name || '').toLowerCase() === norm);
        if (existingRoster) {
            if (!state.selectedRosterIds.has(existingRoster.id) && getPlayersPool().length >= maxPlayers) {
                notify(`🔒 Cupo lleno (${maxPlayers}) en ${planCfg.name}.`, 'warning');
                return;
            }
            state.selectedRosterIds.add(existingRoster.id);
            inp.value = '';
            if (statusBox) {
                statusBox.textContent = `✅ ${existingRoster.name} seleccionado del Roster Oficial (${existingRoster.pts} PTS).`;
                statusBox.classList.remove('hidden');
            }
            renderRosterChips();
            return;
        }

        if (state.guests.some(g => String(g.name || '').toLowerCase() === norm)) {
            notify(`${rawTag} ya está agregado al torneo.`, 'info');
            return;
        }

        if (typeof window.fetchDualTelemetryForGamertag !== 'function') {
            notify('Servicio de análisis triple no disponible.', 'error');
            return;
        }

        if (btn) btn.disabled = true;
        if (statusBox) {
            statusBox.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1"></i> Analizando a <strong>${rawTag}</strong> en HaloTracker, SpartanRecord y HaloDataHive...`;
            statusBox.classList.remove('hidden');
        }

        try {
            const stats = await window.fetchDualTelemetryForGamertag(rawTag, { allowRosterFallback: false });
            if (!stats || stats.notFound) {
                if (statusBox) {
                    statusBox.innerHTML = `
                        <div class="flex flex-wrap items-center justify-between gap-2 text-rose-200">
                            <span>⚠️ No se halló perfil público para <strong>${rawTag}</strong>. Puedes asignarle PTS manuales (1–25) solo para este torneo:</span>
                            <div class="flex items-center gap-1.5">
                                <input id="trnFallbackPtsInp" type="number" min="1" max="25" value="12" class="w-16 px-2 py-0.5 rounded bg-[#0b0d10] border border-slate-600 text-amber-300 font-orbitron">
                                <button type="button" id="trnFallbackAddBtn" class="px-2.5 py-0.5 rounded bg-amber-500 text-black font-bold">Agregar</button>
                            </div>
                        </div>`;
                    document.getElementById('trnFallbackAddBtn').onclick = () => {
                        if (getPlayersPool().length >= Number(getArenaPlanConfig(state.cfg.planType).maxPlayers || 16)) {
                            notify('🔒 Cupo lleno para este pase. Solicita ampliación por WhatsApp.', 'warning');
                            return;
                        }
                        const pts = Math.max(1, Math.min(25, Number(document.getElementById('trnFallbackPtsInp')?.value) || 12));
                        state.guests.push({ id: `recruit_${Date.now()}`, name: rawTag, pts, rank: 'MANUAL' });
                        inp.value = '';
                        statusBox.textContent = `✅ ${rawTag} agregado manualmente (${pts} PTS) solo para este torneo.`;
                        renderRosterChips();
                    };
                }
                return;
            }

            if (getPlayersPool().length >= Number(getArenaPlanConfig(state.cfg.planType).maxPlayers || 16)) {
                notify('🔒 Cupo lleno para este pase. Amplía por WhatsApp para agregar más.', 'warning');
                return;
            }
            const pts = Math.max(1, Math.min(25, Math.round(Number(stats.pts) || 12)));
            const rank = stats.rank || 'B';
            const finalName = stats.gamertag || rawTag;
            state.guests.push({ id: `recruit_${Date.now()}`, name: finalName, pts, rank });
            inp.value = '';
            if (statusBox) {
                statusBox.innerHTML = `⚡ <strong>${finalName}</strong> reclutado para este torneo • Rango <strong class="text-amber-300">${rank}</strong> (${pts} PTS).`;
            }
            notify(`⚡ ${finalName}: ${rank} (${pts} PTS)`, 'success');
            renderRosterChips();
        } catch (err) {
            if (statusBox) statusBox.textContent = `Error analizando ${rawTag}: ${err.message || err}`;
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    function runStrictBalance() {
        const box = document.getElementById('trnBalanceResultPreview');
        if (!window.HaloTournamentEngine) return;
        const pool = getPlayersPool();
        const planCfg = getArenaPlanConfig(state.cfg.planType);
        if (planCfg.id !== 'deluxe' && pool.length > planCfg.maxPlayers) {
            state.balancedAlternatives = [];
            box.innerHTML = `<div class="p-3 rounded bg-rose-950/70 border border-rose-400/50 text-xs text-rose-200">🔒 Tu selección (${pool.length} jugadores) supera el límite de ${safeHtml(planCfg.name)} (${planCfg.maxPlayers} máx). Reduce jugadores o cambia a un Pass superior.</div>`;
            return;
        }
        try {
            const res = window.HaloTournamentEngine.balanceTournamentTeams(pool, state.cfg.format);
            state.balancedAlternatives = Array.isArray(res) ? res : (res?.alternatives || []);
            state.selectedAlternativeIdx = 0;
            if (!state.balancedAlternatives.length) {
                box.innerHTML = '<div class="p-3 rounded bg-amber-950/70 border border-amber-400/50 text-xs text-amber-200">Selecciona al menos 2 equipos completos para balancear.</div>';
                return;
            }
            renderBalanceAlternatives();
        } catch (err) {
            state.balancedAlternatives = [];
            box.innerHTML = `<div class="p-3 rounded bg-rose-950/70 border border-rose-400/50 text-xs text-rose-200">${err.message}</div>`;
        }
    }

    function renderBalanceAlternatives() {
        const box = document.getElementById('trnBalanceResultPreview');
        const alt = state.balancedAlternatives[state.selectedAlternativeIdx];
        if (!alt) return;
        const tabs = state.balancedAlternatives.map((a, idx) => {
            const spread = a.spread ?? a.maxDiff ?? 0;
            const isThird = Boolean(a.isLessFavorable || idx === 2);
            const label = isThird
                ? `Opción ${idx + 1} (Menos favorable • Brecha: ${spread} PTS)`
                : `Opción ${idx + 1} (Brecha: ${spread} PT)`;
            const activeCls = isThird ? 'bg-amber-400 text-black' : 'bg-emerald-500 text-black';
            return `<button type="button" data-alt-idx="${idx}" class="px-2.5 py-1 rounded text-[11px] font-orbitron font-bold ${idx === state.selectedAlternativeIdx ? activeCls : 'bg-slate-800 text-slate-300'}">${label}</button>`;
        }).join('');
        const teamsHtml = alt.teams.map(t => {
            const vis = getTeamVisual(t);
            return `
            <div class="p-2 rounded bg-[#0b0d10] border border-slate-700/80 flex items-center justify-between gap-2 text-xs">
                <div class="flex items-center gap-2 min-w-0">
                    <span class="w-6 h-6 rounded flex items-center justify-center shrink-0" style="background:${vis.hex}; color:${vis.textHex}">
                        <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><path d="${vis.svgPath}"/></svg>
                    </span>
                    <div class="min-w-0">
                        <div class="font-bold text-white truncate">${t.name} <span class="text-amber-300 font-orbitron">(${t.totalPts} PTS)</span></div>
                        <div class="text-[10px] text-slate-400 truncate">${t.players.map(p => `${p.name} (${p.pts})`).join(' • ')}</div>
                    </div>
                </div>
                <span class="text-[10px] text-indigo-300 shrink-0 hidden sm:inline">${t.voiceChannel}</span>
            </div>`;
        }).join('');
        box.innerHTML = `<div class="flex flex-wrap gap-1.5 mb-2">${tabs}</div><div class="space-y-1.5">${teamsHtml}</div>`;
        box.querySelectorAll('[data-alt-idx]').forEach(btn => {
            btn.onclick = () => {
                state.selectedAlternativeIdx = Number(btn.getAttribute('data-alt-idx'));
                renderBalanceAlternatives();
            };
        });
    }

    async function drawTournamentPhaseMaps(force) {
        const teamCount = getActiveTeamCount();
        const sig = `${state.cfg.format}|${state.cfg.bestOf}|${state.cfg.elimination}|${teamCount}`;
        if (!force && state.drawnPhaseMaps && state.drawnPhaseMaps.sig === sig) {
            renderTournamentMapsGrid();
            return state.drawnPhaseMaps.phases;
        }
        await fetchLiveMapsManifest();
        if (!state.mapsManifest || !window.HaloMapEngine) {
            renderTournamentMapsGrid();
            return null;
        }
        const phaseDefs = getPhasesForConfig(teamCount);
        const count = Number(state.cfg.bestOf) === 5 ? 5 : 3;
        let phasesOut = null;
        if (typeof window.HaloTournamentEngine?.generatePhaseMaps === 'function') {
            try {
                const generated = window.HaloTournamentEngine.generatePhaseMaps(
                    state.mapsManifest,
                    state.cfg.format,
                    state.cfg.bestOf,
                    { elimination: state.cfg.elimination, teamCount },
                    window.HaloMapEngine
                );
                if (generated && phaseDefs.every(p => Array.isArray(generated[p.key]))) {
                    phasesOut = generated;
                }
            } catch (e) {}
        }
        if (!phasesOut) {
            phasesOut = {};
            for (const p of phaseDefs) {
                phasesOut[p.key] = window.HaloMapEngine.drawMaps(state.mapsManifest, state.cfg.format).maps.slice(0, count);
            }
        }
        state.drawnPhaseMaps = { sig, phases: phasesOut };
        renderTournamentMapsGrid();
        return phasesOut;
    }

    function renderTournamentMapsGrid() {
        const grid = document.getElementById('trnMapsGrid');
        const sub = document.getElementById('trnMapsSubtitle');
        if (!grid) return;
        const teamCount = getActiveTeamCount();
        const phaseDefs = getPhasesForConfig(teamCount);
        if (sub) {
            sub.textContent = `Modalidad ${state.cfg.format.toUpperCase()} • ${teamCount} Equipos • Bo${state.cfg.bestOf} • ${phaseDefs.length} fases`;
        }
        if (!state.drawnPhaseMaps?.phases) {
            grid.innerHTML = '<div class="col-span-full p-6 text-center text-xs text-amber-300">Cargando catálogo de mapas...</div>';
            return;
        }
        grid.innerHTML = phaseDefs.map(p => {
            const list = state.drawnPhaseMaps.phases[p.key] || [];
            const cards = list.map((m, idx) => {
                const num = String(idx + 1).padStart(2, '0');
                const src = encodeURI(m.desktopPath || m.path);
                return `
                <div class="flex items-stretch bg-[#040b16] border border-cyan-400/45 overflow-hidden">
                    <div class="w-11 sm:w-14 shrink-0 bg-[#091526] border-r border-cyan-400/45 flex flex-col items-center justify-center">
                        <span class="font-orbitron font-bold text-xs text-white">${num}</span>
                        <span class="mt-1 w-4 h-[2px] bg-cyan-400"></span>
                    </div>
                    <div class="flex-1 min-w-0"><img src="${src}" alt="${m.mapName}" class="w-full h-auto block"></div>
                </div>`;
            }).join('');
            return `
            <div class="rounded-lg bg-[#050f1e] border border-cyan-500/45 p-3.5 space-y-2.5">
                <div class="flex items-center justify-between border-b border-cyan-500/25 pb-2">
                    <span class="font-orbitron font-bold text-xs text-cyan-300 uppercase">${p.title}</span>
                    <span class="text-[10px] font-orbitron px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-200 border border-cyan-400/40">Bo${state.cfg.bestOf}</span>
                </div>
                <div class="space-y-2">${cards}</div>
            </div>`;
        }).join('');
    }

    function loadImgForCanvas(src) {
        return new Promise((resolve) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => resolve(img);
            img.onerror = () => resolve(null);
            img.src = src;
        });
    }

    async function renderPhaseBannerPngDataUrl(phaseTitle, maps, format, tournamentId) {
        const imgs = await Promise.all(maps.map(m => loadImgForCanvas(encodeURI(m.desktopPath || m.path))));
        const width = 1280;
        const padX = 36;
        const headerH = 96;
        const footerH = 54;
        const gap = 16;
        const cardW = width - padX * 2;
        const numColW = 96;
        const imgSlotW = cardW - numColW - 14;
        const slotHeights = imgs.map(img => (img && img.naturalWidth > 0) ? Math.round(imgSlotW * (img.naturalHeight / img.naturalWidth)) : 240);
        const height = headerH + slotHeights.reduce((a, b) => a + b, 0) + Math.max(0, imgs.length - 1) * gap + footerH;

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        const bg = ctx.createLinearGradient(0, 0, 0, height);
        bg.addColorStop(0, '#040c1a');
        bg.addColorStop(1, '#07172c');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, width, height);

        ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
        ctx.lineWidth = 3;
        ctx.strokeRect(14, 14, width - 28, height - 28);

        ctx.textAlign = 'left';
        ctx.fillStyle = '#38bdf8';
        ctx.font = 'bold 28px Orbitron, sans-serif';
        ctx.fillText(phaseTitle.toUpperCase(), padX, 58);

        ctx.textAlign = 'right';
        ctx.fillStyle = '#e2e8f0';
        ctx.font = 'bold 22px Orbitron, sans-serif';
        ctx.fillText(`${tournamentId} • ${String(format).toUpperCase()} • Bo${maps.length}`, width - padX, 58);
        ctx.textAlign = 'left';

        let cy = headerH;
        imgs.forEach((img, idx) => {
            const sh = slotHeights[idx];
            const m = maps[idx] || {};
            ctx.fillStyle = '#091526';
            ctx.fillRect(padX, cy, numColW, sh);
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
            ctx.lineWidth = 2;
            ctx.strokeRect(padX, cy, cardW, sh);

            ctx.textAlign = 'center';
            ctx.fillStyle = '#f8fafc';
            ctx.font = 'bold 30px Orbitron, sans-serif';
            ctx.fillText(String(idx + 1).padStart(2, '0'), padX + numColW / 2, cy + sh / 2 + 8);
            ctx.fillStyle = '#22d3ee';
            ctx.fillRect(padX + numColW / 2 - 18, cy + sh / 2 + 18, 36, 4);
            ctx.textAlign = 'left';

            if (img && img.naturalWidth > 0) {
                ctx.drawImage(img, padX + numColW + 8, cy, imgSlotW, sh);
            } else {
                ctx.fillStyle = '#040b16';
                ctx.fillRect(padX + numColW + 8, cy, imgSlotW, sh);
                ctx.fillStyle = '#ffffff';
                ctx.font = 'bold 34px Orbitron, sans-serif';
                ctx.fillText(`${String(m.mapName || 'MAPA').toUpperCase()} • ${String(m.mode || '').toUpperCase()}`, padX + numColW + 36, cy + sh / 2 + 10);
            }
            cy += sh + gap;
        });

        ctx.textAlign = 'center';
        ctx.fillStyle = '#94a3b8';
        ctx.font = 'bold 18px Orbitron, sans-serif';
        ctx.fillText(`HALO MATCH • ${tournamentId}`, width / 2, height - 22);
        return canvas.toDataURL('image/jpeg', 0.88);
    }

    async function checkTournamentIdExists(trnId) {
        const cleanId = String(trnId || '').trim().toUpperCase();
        if (!cleanId) return false;
        const ctx = await ensureFirestoreContext();
        if (ctx) {
            try {
                const ref = ctx.fsMod.doc(ctx.db, ...`${TOURNAMENTS_COL}/${cleanId}`.split('/'));
                const snap = await ctx.fsMod.getDoc(ref);
                if (snap.exists()) return true;
            } catch (e) {}
        }
        const restBase = window.FIRESTORE_REST_BASE;
        if (restBase) {
            try {
                const r = await fetch(`${restBase}/${TOURNAMENTS_COL}/${encodeURIComponent(cleanId)}?t=${Date.now()}`, { cache: 'no-store' });
                if (r.ok) return true;
            } catch (e) {}
        }
        return false;
    }

    async function ensureUniqueTournamentId(preferredId) {
        let candidate = String(preferredId || '').trim().toUpperCase();
        if (!/^TRN-[A-Z0-9]{4,8}$/.test(candidate)) {
            candidate = generateNewTournamentId();
        }
        for (let i = 0; i < 6; i++) {
            const exists = await checkTournamentIdExists(candidate);
            if (!exists) return candidate;
            candidate = generateNewTournamentId();
        }
        return candidate;
    }

    async function syncDeluxeOfficialRosterPts() {
        const overrides = state.deluxePtsOverrides || {};
        const entries = Object.entries(overrides);
        if (!entries.length || !Array.isArray(window.roster)) return 0;
        let updatedCount = 0;
        for (const [pid, rawPts] of entries) {
            const player = window.roster.find(p => String(p.id) === String(pid));
            if (!player) continue;
            const nextPts = Math.max(1, Math.min(25, Math.round(Number(rawPts))));
            if (nextPts === Number(player.pts)) continue;
            player.pts = nextPts;
            if (typeof window.calculateRankFromPts === 'function') {
                player.rank = window.calculateRankFromPts(nextPts);
            }
            updatedCount++;
            if (typeof window.saveRosterToCloud === 'function' && typeof window.normalizeSpartanKey === 'function') {
                try {
                    await window.saveRosterToCloud(null, window.normalizeSpartanKey(player.name), player);
                } catch (e) {}
            }
        }
        if (updatedCount > 0) {
            try { window.renderRoster?.(); } catch (e) {}
            try { window.updateBalancedTeamsUI?.(); } catch (e) {}
        }
        return updatedCount;
    }

    async function launchTournament() {
        const pool = getPlayersPool();
        const planType = String(state.cfg.planType || 'casual').toLowerCase();
        const planCfg = getArenaPlanConfig(planType);

        if (planCfg.id !== 'deluxe' && pool.length > planCfg.maxPlayers) {
            notify(`🔒 Superas el límite de ${planCfg.name} (${pool.length}/${planCfg.maxPlayers}). Amplía tu pase primero.`, 'error');
            return;
        }

        if (!state.balancedAlternatives.length) {
            runStrictBalance();
            if (!state.balancedAlternatives.length) return;
        }

        const alt = state.balancedAlternatives[state.selectedAlternativeIdx];
        const name = (document.getElementById('trnCfgName')?.value || '').trim() || 'MANSALVAS MAJOR OPEN';
        const pinErrEl = document.getElementById('trnArenaPinError');
        if (pinErrEl) pinErrEl.classList.add('hidden');

        let adminPin = null;
        let pinExpiresAt = null;
        if (planCfg.requiresPin) {
            const rawPin = String(document.getElementById('trnArenaPinInput')?.value || '').trim();
            if (!/^\d{6}$/.test(rawPin)) {
                if (pinErrEl) {
                    pinErrEl.textContent = '⚠️ Ingresa tu clave numérica de 6 dígitos para activar este Pass.';
                    pinErrEl.classList.remove('hidden');
                }
                notify('Ingresa la clave numérica de 6 dígitos para este Pass.', 'warning');
                return;
            }
            adminPin = rawPin;
        }

        const launchBtn = document.getElementById('trnBtnLaunch');
        if (launchBtn) launchBtn.disabled = true;

        try {
            const rawId = (document.getElementById('trnCfgId')?.value || '').trim().toUpperCase();
            const id = await ensureUniqueTournamentId(rawId);
            const idInp = document.getElementById('trnCfgId');
            if (idInp) idInp.value = id;

            if (planCfg.requiresPin && adminPin) {
                const actRes = await fetch('/api/tournament-admin', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        action: 'activate_pin',
                        pin: adminPin,
                        planType: planCfg.id,
                        tournamentId: id,
                        tournamentName: name
                    })
                });
                const actData = await actRes.json().catch(() => ({}));
                if (!actRes.ok || !actData.ok) {
                    const errMsg = actData?.message || 'Clave de 6 dígitos inválida o ya utilizada en otro torneo.';
                    if (pinErrEl) {
                        pinErrEl.textContent = `⛔ ${errMsg}`;
                        pinErrEl.classList.remove('hidden');
                    }
                    notify(errMsg, 'error');
                    return;
                }
                pinExpiresAt = actData.pinExpiresAt || (Date.now() + 48 * 3600 * 1000);
            }

            if (planCfg.id === 'deluxe' && state.deluxePinVerified) {
                const syncedCnt = await syncDeluxeOfficialRosterPts();
                if (syncedCnt > 0) {
                    notify(`💎 ${syncedCnt} ${syncedCnt === 1 ? 'jugador actualizado' : 'jugadores actualizados'} en el Roster Oficial.`, 'success');
                }
            }

            const bracket = window.HaloTournamentEngine.generateBracket(alt.teams, {
                elimination: state.cfg.elimination,
                bestOf: state.cfg.bestOf
            });

            const phaseMaps = await drawTournamentPhaseMaps(false);

            const sponsorText = (planCfg.id === 'legends' || planCfg.id === 'deluxe')
                ? String(document.getElementById('trnSponsorInput')?.value || '').trim().slice(0, 80)
                : '';
            const streamUrl = planCfg.id === 'deluxe'
                ? safeHttpUrl(document.getElementById('trnStreamUrlInput')?.value || '')
                : '';

            state.activeTournament = {
                id,
                name,
                format: state.cfg.format,
                bestOf: state.cfg.bestOf,
                elimination: state.cfg.elimination,
                planType: planCfg.id,
                maxPlayers: planCfg.maxPlayers,
                adminPin,
                pinExpiresAt,
                sponsorText: sponsorText || null,
                streamUrl: streamUrl || null,
                deluxeAwards: null,
                registeredPlayers: pool.map(p => String(p.name || p.gamertag || '')).filter(Boolean),
                teams: alt.teams,
                bracket,
                matches: bracket.matches,
                winners: [],
                phaseMaps,
                sessions: {},
                createdAt: Date.now()
            };

            document.getElementById('trnTopBadge').textContent = `${id} • ${alt.teams.length} Equipos`;
            try {
                const url = new URL(window.location.href);
                url.searchParams.set('torneo', id);
                url.searchParams.delete('view');
                window.history.replaceState(null, '', url.toString());
            } catch (e) {}

            state.adminNewTournamentUnlocked = false;
            // Bloqueo definitivo tras lanzar torneo: ya no se pueden editar puntos del roster
            state.deluxePinVerified = false;
            state.deluxeVerifiedPin = '';
            state.deluxePtsOverrides = {};
            document.getElementById('trnDeluxePtsEditorBox')?.classList.add('hidden');
            try {
                if (window.localStorage) {
                    window.localStorage.setItem('unsc_locked_tournament_id', id);
                    window.localStorage.setItem('unsc_created_tournament_id', id);
                }
            } catch (e) {}
            try {
                window.history.replaceState({}, '', `?torneo=${encodeURIComponent(id)}`);
            } catch (e) {}
            lockBrowserBackNavigation();
            try {
                await saveTournamentToFirestore(state.activeTournament);
            } catch (e) {}
            subscribeTournamentRealtime(id);
            syncTournamentNavVisibility();
            setSubView('bracket');
            dispatchTournamentToDiscord();
        } finally {
            if (launchBtn) launchBtn.disabled = false;
        }
    }

    async function dispatchTournamentToDiscord() {
        const t = state.activeTournament;
        if (!t) return;
        const tournamentUrl = `${window.location.origin}/?torneo=${encodeURIComponent(t.id)}`;
        const defs = getPhasesForConfig(t.teams.length);
        const phaseBannerImages = [];
        if (t.phaseMaps) {
            for (const def of defs) {
                const list = t.phaseMaps[def.key];
                if (!Array.isArray(list) || !list.length) continue;
                try {
                    const dataUrl = await renderPhaseBannerPngDataUrl(def.title, list, t.format, t.id);
                    const fileName = def.fileName.replace(/\.png$/i, '.jpg');
                    phaseBannerImages.push({ key: def.key, title: def.title, fileName, dataUrl });
                } catch (e) {}
            }
        }

        const embedBox = document.getElementById('trnDiscordEmbedPreview');
        if (embedBox) {
            embedBox.innerHTML = `
                <div class="font-bold text-sm text-[#facc15]">🏆 ${t.name} (${t.id})</div>
                <div class="p-2.5 rounded bg-[#1e1f22] space-y-1">
                    <div class="text-xs font-bold text-white">🔗 Consulta aquí el Bracket:</div>
                    <div class="text-[11px] text-cyan-400 underline break-all">${tournamentUrl}</div>
                </div>
                <div class="space-y-2">${phaseBannerImages.map(b => `<img src="${b.dataUrl}" alt="${b.title}" class="w-full h-auto rounded border border-cyan-500/40">`).join('')}</div>
                <div class="text-[11px] text-emerald-300">
                    🤖 Reporta tu resultado a <strong>Parcero</strong> mencionando <code>${t.id}</code>.<br>
                    💬 Discord oficial: <span class="underline text-cyan-300">https://discord.gg/3K4PCc3YU</span>
                </div>
            `;
        }

        const cleanTournament = { ...t, phaseBannerImages: [] };
        let bodyJson = JSON.stringify({ tournament: cleanTournament, tournamentUrl, phaseBannerImages });
        if (bodyJson.length > 3800000) {
            bodyJson = JSON.stringify({ tournament: cleanTournament, tournamentUrl, phaseBannerImages: phaseBannerImages.slice(0, 3) });
        }

        let sent = false;
        let lastErr = '';
        const discordEndpoints = IS_LOCAL_HOST
            ? ['/api/discord-launch', `${LOCAL_BOT_BASE}/api/discord/launch-tournament`]
            : ['/api/discord-launch'];
        for (const endpoint of discordEndpoints) {
            try {
                const res = await fetch(endpoint, {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json' },
                    body: bodyJson
                });
                const data = await res.json().catch(() => ({}));
                if (res.status === 401 || data.error === 'GOOGLE_AUTH_REQUIRED') {
                    const msg = data.message || 'Solo jugadores registrados con Google pueden crear un Torneo HCS.';
                    notify(msg, 'error');
                    if (typeof window.openGoogleWelcomeModal === 'function') {
                        window.openGoogleWelcomeModal(msg);
                    }
                    return;
                }
                if (res.status === 403 || data.error === 'GAMERTAG_REQUIRED') {
                    const msg = data.message || 'Vincula tu Gamertag antes de crear un Torneo HCS.';
                    notify(msg, 'error');
                    if (typeof window.openSpartanClaimModal === 'function') {
                        window.openSpartanClaimModal();
                    }
                    return;
                }
                if (res.ok && data.ok !== false) {
                    if (data.discordPin) {
                        t.discordPin = data.discordPin;
                        try { await saveTournamentToFirestore(t); } catch (e) {}
                    }
                    sent = true;
                    break;
                }
                lastErr = data.message || data.error || `HTTP ${res.status}`;
            } catch (e) {
                lastErr = e.message || 'Error de red';
            }
        }
        if (sent) notify(`Torneo ${t.id} publicado y fijado en Discord.`, 'success');
        else notify(`Torneo creado en Bracket, pero Discord devolvió: ${lastErr}`, 'error');
    }

    // =========================================================
    // BRACKET PÚBLICO + CONECTORES + MODAL TÁCTICO + ADMIN
    // =========================================================
    function getTeamById(id) {
        return state.activeTournament?.teams.find(t => t.id === id) || null;
    }

    function renderBracketView() {
        const treeEl = document.getElementById('trnBracketTreeContent');
        const svgEl = document.getElementById('trnBracketConnectorsSvg');
        const t = state.activeTournament;
        if (!t) {
            treeEl.innerHTML = '<p class="text-sm text-slate-400">Lanza un torneo o abre un enlace ?torneo=TRN-XXXX para visualizar el Bracket.</p>';
            svgEl.innerHTML = '';
            return;
        }
        reconcileTournamentBracketState(t);
        document.getElementById('trnBracketHeaderName').textContent = `${t.name} • ${t.id}`;
        const sponsorEl = document.getElementById('trnBracketSponsorPill');
        if (sponsorEl) {
            if (t.sponsorText && (t.planType === 'legends' || t.planType === 'deluxe')) {
                sponsorEl.textContent = `PRESENTADO POR ${String(t.sponsorText).toUpperCase()}`;
                sponsorEl.classList.remove('hidden');
            } else {
                sponsorEl.classList.add('hidden');
            }
        }
        const streamBtn = document.getElementById('trnBracketStreamBtn');
        if (streamBtn) {
            const validStream = t.planType === 'deluxe' ? safeHttpUrl(t.streamUrl) : '';
            if (validStream) {
                streamBtn.href = validStream;
                streamBtn.classList.remove('hidden');
            } else {
                streamBtn.classList.add('hidden');
            }
        }
        refreshAdminPanelUI();
        const query = (document.getElementById('trnBracketSearchInput')?.value || '').trim().toLowerCase();

        const matchCardHtml = (m) => {
            const tA = getTeamById(m.teamAId);
            const tB = getTeamById(m.teamBId);
            const matchesQuery = query.length > 0 && [tA, tB].some(x => x && x.players.some(p => p.name.toLowerCase().includes(query)));

            const rowHtml = (team, score, isLoser) => {
                const clickAttr = state.adminKey
                    ? `data-admin-match="${m.id}"`
                    : (team ? `data-tac-team="${team.id}" data-tac-match="${m.id}"` : '');
                if (!team) {
                    const label = m.isBye ? 'BYE' : 'POR DEFINIR';
                    return `<div ${clickAttr} class="hcs-team-row px-2.5 justify-between text-[11px] text-slate-400 italic"><span>${label}</span><span>-</span></div>`;
                }
                const vis = getTeamVisual(team);
                return `
                <div ${clickAttr} class="hcs-team-row pr-2 justify-between ${isLoser ? 'opacity-55' : ''}">
                    <div class="flex items-center gap-2 min-w-0 h-full">
                        <div class="hcs-color-box" style="background:${vis.hex}; color:${vis.textHex}">
                            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><path d="${vis.svgPath}"/></svg>
                        </div>
                        <span class="font-hcs font-bold text-sm tracking-wide truncate">${team.name.replace('Equipo ', '').toUpperCase()}</span>
                    </div>
                    <span class="font-orbitron font-bold text-xs text-slate-700">${m.isBye ? 'BYE' : (score ?? (m.status === 'CONFIRMING' ? '⏳' : ''))}</span>
                </div>`;
            };

            const loserA = m.status === 'COMPLETED' && m.winnerId && tA && m.winnerId !== tA.id;
            const loserB = m.status === 'COMPLETED' && m.winnerId && tB && m.winnerId !== tB.id;

            return `
            <div data-match-id="${m.id}" data-next-id="${m.nextMatchId || ''}" data-round-name="${m.roundName || ''}" data-bracket="${m.bracket || ''}" class="hcs-match-card ${matchesQuery ? 'highlighted-gold' : ''}">
                ${rowHtml(tA, m.scoreA, loserA)}
                ${rowHtml(tB, m.scoreB, loserB)}
            </div>`;
        };

        const buildSection = (title, rounds) => {
            if (!rounds.length) return '';
            const cols = rounds.map(r => {
                const rMatches = r.matchIds.map(id => t.bracket.matches.find(x => x.id === id)).filter(Boolean);
                return `
                <div class="flex flex-col justify-around gap-4 shrink-0">
                    <div class="font-hcs font-bold text-xs tracking-wider text-slate-300 uppercase mb-1">${r.roundName}</div>
                    <div class="flex flex-col justify-around gap-4 flex-1">${rMatches.map(matchCardHtml).join('')}</div>
                </div>`;
            }).join('');
            return `
            <div class="space-y-3">
                <div data-section-pill="${title}" class="hcs-section-pill">${title}</div>
                <div class="flex items-stretch gap-10 pb-2">${cols}</div>
            </div>`;
        };

        const winnersRounds = t.bracket.rounds.filter(r => r.bracket === 'WINNERS' || r.bracket === 'GRAND_FINAL');
        const elimRounds = t.bracket.rounds.filter(r => r.bracket === 'ELIMINATION');
        const isFinished = t.status === 'COMPLETED' || Boolean(t.championTeamId);
        const champTeam = t.championTeamId ? getTeamById(t.championTeamId) : null;
        if (isFinished) {
            try { window.localStorage?.removeItem('unsc_locked_tournament_id'); } catch (e) {}
            syncTournamentNavVisibility();
        }
        const da = (t.planType === 'deluxe' && t.deluxeAwards && typeof t.deluxeAwards === 'object') ? t.deluxeAwards : null;
        const daClip = da ? safeHttpUrl(da.bestClipUrl) : '';
        const deluxeBar = (da && (da.mvpGamertag || da.revelationGamertag || daClip)) ? `
            <div class="mb-4 p-3 rounded-xl bg-[#130d1e]/95 border border-fuchsia-400/50 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                <div class="flex flex-wrap items-center gap-2">
                    <span class="font-orbitron font-bold text-[10px] text-fuchsia-300 uppercase tracking-wider">💎 Premios Pass Deluxe:</span>
                    ${da.mvpGamertag ? `<span class="px-2.5 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/50 text-amber-200 font-orbitron font-bold text-[10px]">⭐ MVP: ${safeHtml(da.mvpGamertag)}</span>` : ''}
                    ${da.revelationGamertag ? `<span class="px-2.5 py-0.5 rounded-full bg-cyan-500/20 border border-cyan-400/50 text-cyan-200 font-orbitron font-bold text-[10px]">🚀 Revelación: ${safeHtml(da.revelationGamertag)}</span>` : ''}
                </div>
                ${daClip ? `<a href="${safeHtml(daClip)}" target="_blank" rel="noopener noreferrer" class="ek-btn px-3 py-1 rounded-lg bg-fuchsia-500/25 hover:bg-fuchsia-500/40 border border-fuchsia-400/60 text-fuchsia-100 font-orbitron font-bold text-[10px]">🎬 ${safeHtml(da.bestClipTitle || 'Ver Mejor Clip del Torneo')} →</a>` : ''}
            </div>` : '';

        const canChampionCard = (t.planType === 'legends' || t.planType === 'deluxe');
        const champBanner = (isFinished && champTeam) ? `
            <div class="mb-4 p-3 rounded-xl bg-gradient-to-r from-[#c9a255]/20 via-[#e8a938]/15 to-[#c9a255]/20 border border-[#e8a938]/70 flex flex-wrap items-center justify-between gap-3">
                <div class="flex items-center gap-2.5">
                    <span class="text-xl">🏆</span>
                    <div>
                        <div class="font-orbitron font-bold text-xs text-[#facc15] uppercase tracking-wider">TORNEO FINALIZADO • ${safeHtml(t.name)}</div>
                        <div class="text-xs text-white font-semibold">Campeón Oficial: <span class="text-[#facc15]">${safeHtml(champTeam.name)}</span> (${(champTeam.players || []).map(p => safeHtml(p.name || p.gamertag)).join(', ')})</div>
                    </div>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                    ${canChampionCard ? `<button type="button" data-download-champ-card="1" class="ek-btn px-3 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/60 text-cyan-100 font-orbitron font-bold text-xs">📸 Descargar Tarjeta Campeón</button>` : ''}
                    <button type="button" data-open-winners-btn="1" class="px-3 py-1.5 rounded-lg bg-[#e8a938] hover:bg-[#facc15] text-black font-orbitron font-bold text-xs shadow transition">
                        Ver en Winners →
                    </button>
                </div>
            </div>` : '';
        treeEl.innerHTML = champBanner + deluxeBar + buildSection('WINNERS', winnersRounds) + buildSection('ELIMINATION', elimRounds);

        treeEl.querySelectorAll('[data-download-champ-card]').forEach(btn => {
            btn.onclick = () => downloadChampionCardPng(t, champTeam);
        });
        treeEl.querySelectorAll('[data-open-winners-btn]').forEach(btn => {
            btn.onclick = () => setSubView('winners');
        });

        treeEl.querySelectorAll('[data-tac-team]').forEach(el => {
            el.onclick = () => openTacticalModal(el.getAttribute('data-tac-team'), el.getAttribute('data-tac-match'));
        });
        treeEl.querySelectorAll('[data-admin-match]').forEach(el => {
            el.onclick = () => openAdminMatchModal(el.getAttribute('data-admin-match'));
        });

        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(drawBracketConnectors);
        else drawBracketConnectors();
    }

    function drawBracketConnectors() {
        const wrap = document.getElementById('trnBracketCanvasWrap');
        const svg = document.getElementById('trnBracketConnectorsSvg');
        if (!wrap || !svg) return;
        const wrapRect = wrap.getBoundingClientRect();
        svg.setAttribute('width', wrap.scrollWidth);
        svg.setAttribute('height', wrap.scrollHeight);

        const cards = Array.from(wrap.querySelectorAll('[data-match-id]'));
        const byId = new Map(cards.map(el => [el.dataset.matchId, el]));
        let paths = '';

        for (const card of cards) {
            const nextId = card.dataset.nextId;
            if (!nextId || !byId.has(nextId)) continue;
            const target = byId.get(nextId);
            const r1 = card.getBoundingClientRect();
            const r2 = target.getBoundingClientRect();
            const x1 = r1.right - wrapRect.left + wrap.scrollLeft;
            const y1 = r1.top + r1.height / 2 - wrapRect.top + wrap.scrollTop;
            const x2 = r2.left - wrapRect.left + wrap.scrollLeft;
            const y2 = r2.top + r2.height / 2 - wrapRect.top + wrap.scrollTop;
            const midX = x1 + (x2 - x1) / 2;
            paths += `<path d="M ${x1} ${y1} H ${midX} V ${y2} H ${x2}" fill="none" stroke="rgba(220,224,230,0.55)" stroke-width="1.5"/>`;
        }

        const wfCard = wrap.querySelector('[data-round-name="WINNERS FINAL"]');
        const gfCard = wrap.querySelector('[data-bracket="GRAND_FINAL"]');
        const elimPill = wrap.querySelector('[data-section-pill="ELIMINATION"]');
        if (wfCard && gfCard && elimPill) {
            const rWF = wfCard.getBoundingClientRect();
            const rGF = gfCard.getBoundingClientRect();
            const rEL = elimPill.getBoundingClientRect();
            const dropX = ((rWF.right + rGF.left) / 2) - wrapRect.left + wrap.scrollLeft;
            const startY = (rWF.top + rWF.height / 2) - wrapRect.top + wrap.scrollTop;
            const endY = rEL.top - wrapRect.top + wrap.scrollTop;
            if (endY > startY) {
                paths += `<path d="M ${dropX} ${startY} V ${endY}" fill="none" stroke="rgba(220,224,230,0.55)" stroke-width="1.5"/>`;
            }
        }
        svg.innerHTML = paths;
    }

    function openTacticalModal(teamId, matchId) {
        const team = getTeamById(teamId);
        if (!team) return;
        const vis = getTeamVisual(team);
        const badge = document.getElementById('trnTacBadge');
        badge.style.background = vis.hex;
        badge.style.color = vis.textHex;
        badge.innerHTML = `<svg class="w-5 h-5" viewBox="0 0 24 24" fill="currentColor"><path d="${vis.svgPath}"/></svg>`;
        document.getElementById('trnTacTitle').textContent = `${team.name} (${team.totalPts} PTS)`;
        document.getElementById('trnTacVoice').textContent = team.voiceChannel;

        const m = state.activeTournament?.bracket.matches.find(x => x.id === matchId);
        document.getElementById('trnTacBody').innerHTML = `
            <div class="text-[11px] text-slate-400">Enfrentamiento: <strong class="text-white">${m ? m.roundName : ''}</strong></div>
            <div class="space-y-1.5">
                ${team.players.map(p => `<div class="flex justify-between px-3 py-1.5 rounded bg-[#0b0d10] border border-slate-700"><span class="font-semibold text-white">${p.name}</span><span class="font-orbitron text-amber-300">${p.pts} PTS</span></div>`).join('')}
            </div>
        `;
        toggleModal('trnTacticalModal', true);
    }

    function handleShieldAdminClick() {
        const now = Date.now();
        state.shieldClicks = state.shieldClicks.filter(t => now - t < 2500);
        state.shieldClicks.push(now);
        if (state.shieldClicks.length >= 5) {
            state.shieldClicks = [];
            if (state.adminKey) {
                document.getElementById('trnAdminBar')?.classList.remove('hidden');
                return;
            }
            const allowPin = Boolean(getArenaPlanConfig(state.activeTournament?.planType).allowBracketAdmin);
            const notice = document.getElementById('trnAdminCausalNotice');
            if (notice) notice.classList.toggle('hidden', allowPin);
            document.getElementById('trnAdminAuthError')?.classList.add('hidden');
            const inp = document.getElementById('trnAdminPassInput');
            if (inp) inp.value = '';
            toggleModal('trnAdminAuthModal', true);
            setTimeout(() => inp && inp.focus(), 50);
        }
    }

    function formatRemainingHoursMinutes(expiresAt) {
        const diff = Math.max(0, Number(expiresAt || 0) - Date.now());
        const totalMin = Math.ceil(diff / 60000);
        const h = Math.floor(totalMin / 60);
        const m = totalMin % 60;
        return h > 0 ? `${h}h ${m}m` : `${m}m`;
    }

    async function refreshPromoAdminStatus() {
        const badge = document.getElementById('trnPromoAdminStatus');
        const btn = document.getElementById('trnBtnTogglePromoTrailer');
        if (!badge || !btn || !window.HaloTorneoPromo) return;
        const cfg = await window.HaloTorneoPromo.getPromoConfig();
        const active = window.HaloTorneoPromo.isPromoActive(cfg);
        btn.dataset.promoActive = active ? '1' : '0';
        if (active) {
            const endsAt = Number(cfg.startAt || 0) + Number(cfg.durationDays || 3) * 86400000;
            const rem = cfg.mode === 'force_on' ? 'Siempre ON' : `Quedan ${formatRemainingHoursMinutes(endsAt)}`;
            badge.textContent = `Tráiler: ACTIVO (${rem})`;
            badge.className = 'px-2 py-1 rounded bg-emerald-950/70 border border-emerald-400/50 text-[10px] font-orbitron text-emerald-200';
            btn.textContent = '🚫 Quitar Tráiler';
            btn.className = 'px-2.5 py-1 rounded bg-rose-500/20 hover:bg-rose-500/35 border border-rose-400/60 text-rose-100 font-orbitron font-bold text-[10px]';
        } else {
            badge.textContent = 'Tráiler: OCULTO';
            badge.className = 'px-2 py-1 rounded bg-slate-900 border border-slate-600 text-[10px] font-orbitron text-slate-300';
            btn.textContent = '📺 Mostrar Tráiler (3d)';
            btn.className = 'px-2.5 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-400/60 text-emerald-100 font-orbitron font-bold text-[10px]';
        }
    }

    async function handleAdminTogglePromoTrailer() {
        if (state.adminRole !== 'master' || !window.HaloTorneoPromo) return;
        const btn = document.getElementById('trnBtnTogglePromoTrailer');
        const currentlyActive = btn?.dataset?.promoActive === '1';
        const nextMode = currentlyActive ? 'force_off' : 'auto';
        if (btn) btn.disabled = true;
        try {
            const res = await window.HaloTorneoPromo.setPromoMode(nextMode, state.adminKey);
            if (res.ok) {
                notify(currentlyActive ? 'Tráiler promocional ocultado globalmente.' : 'Tráiler promocional activado por 3 días.', 'success');
            } else {
                notify('No se pudo actualizar el estado del tráiler.', 'error');
            }
            await refreshPromoAdminStatus();
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    function refreshAdminPanelUI() {
        const bar = document.getElementById('trnAdminBar');
        const label = document.getElementById('trnAdminRoleLabel');
        const masterControls = document.getElementById('trnAdminMasterControls');
        if (!bar) return;

        if (!state.adminKey) {
            bar.classList.add('hidden');
            return;
        }

        bar.classList.remove('hidden');
        const deluxeBtn = document.getElementById('trnBtnDeluxeAwards');
        if (deluxeBtn) {
            const isDeluxeTrn = String(state.activeTournament?.planType || '').toLowerCase() === 'deluxe';
            deluxeBtn.classList.toggle('hidden', !isDeluxeTrn);
        }
        if (state.adminRole === 'master') {
            if (label) label.textContent = 'Admin Maestro — Control total (Llaves, Torneos y Tráiler)';
            masterControls?.classList.remove('hidden');
            refreshPromoAdminStatus();
        } else {
            const rem = state.adminExpiresAt ? formatRemainingHoursMinutes(state.adminExpiresAt) : '48h';
            if (label) label.textContent = `Operador Pass (${rem}) — Mover llaves, reabrir partidas y editar marcadores de este torneo`;
            masterControls?.classList.add('hidden');
        }
    }

    function openDeluxeAwardsModal() {
        const t = state.activeTournament;
        if (!state.adminKey || !t || String(t.planType || '').toLowerCase() !== 'deluxe') return;
        const allTags = [];
        const seen = new Set();
        for (const team of (t.teams || [])) {
            for (const p of (team.players || [])) {
                const name = String(p?.name || p?.gamertag || '').trim();
                const k = name.toLowerCase();
                if (name && !seen.has(k)) {
                    seen.add(k);
                    allTags.push({ name, teamName: team.name || '' });
                }
            }
        }
        const optsHtml = ['<option value="">-- Sin asignar --</option>'].concat(
            allTags.map(p => `<option value="${safeHtml(p.name)}">${safeHtml(p.name)}${p.teamName ? ` (${safeHtml(p.teamName)})` : ''}</option>`)
        ).join('');
        const mvpSel = document.getElementById('trnDeluxeMvpSelect');
        const revSel = document.getElementById('trnDeluxeRevSelect');
        const clipUrlInp = document.getElementById('trnDeluxeClipUrl');
        const clipTitleInp = document.getElementById('trnDeluxeClipTitle');
        const cur = t.deluxeAwards || {};
        if (mvpSel) { mvpSel.innerHTML = optsHtml; mvpSel.value = cur.mvpGamertag || ''; }
        if (revSel) { revSel.innerHTML = optsHtml; revSel.value = cur.revelationGamertag || ''; }
        if (clipUrlInp) clipUrlInp.value = cur.bestClipUrl || '';
        if (clipTitleInp) clipTitleInp.value = cur.bestClipTitle || '';
        toggleModal('trnDeluxeAwardsModal', true);
    }

    async function saveDeluxeAwards() {
        const t = state.activeTournament;
        if (!state.adminKey || !t || String(t.planType || '').toLowerCase() !== 'deluxe') return;
        const mvpGamertag = String(document.getElementById('trnDeluxeMvpSelect')?.value || '').trim() || null;
        const revelationGamertag = String(document.getElementById('trnDeluxeRevSelect')?.value || '').trim() || null;
        const rawClip = String(document.getElementById('trnDeluxeClipUrl')?.value || '').trim();
        const bestClipUrl = rawClip ? safeHttpUrl(rawClip) : null;
        if (rawClip && !bestClipUrl) {
            notify('El enlace del clip debe iniciar con https:// o http://', 'warning');
            return;
        }
        const bestClipTitle = String(document.getElementById('trnDeluxeClipTitle')?.value || '').trim().slice(0, 100) || null;
        t.deluxeAwards = { mvpGamertag, revelationGamertag, bestClipUrl, bestClipTitle, updatedAt: Date.now() };
        if (Array.isArray(t.winners) && t.winners.length > 0) {
            if (mvpGamertag) { t.winners[0].mvpGamertag = mvpGamertag; t.winners[0].mvpVotes = 0; }
            if (revelationGamertag) t.winners[0].revelationGamertag = revelationGamertag;
            else delete t.winners[0].revelationGamertag;
            if (bestClipUrl) {
                t.winners[0].bestClipUrl = bestClipUrl;
                if (bestClipTitle) t.winners[0].bestClipTitle = bestClipTitle;
            } else {
                delete t.winners[0].bestClipUrl;
                delete t.winners[0].bestClipTitle;
            }
        }
        await saveTournamentToFirestore(t);
        toggleModal('trnDeluxeAwardsModal', false);
        renderBracketView();
        notify('💎 Premios Pass Deluxe guardados y sincronizados.', 'success');
    }

    function downloadChampionCardPng(t, champTeam) {
        if (!t || !champTeam) return;
        const canvas = document.createElement('canvas');
        canvas.width = 1080;
        canvas.height = 1350;
        const ctx = canvas.getContext('2d');
        const grad = ctx.createLinearGradient(0, 0, 1080, 1350);
        grad.addColorStop(0, '#090d16');
        grad.addColorStop(0.55, '#111827');
        grad.addColorStop(1, '#1a1207');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, 1080, 1350);
        ctx.strokeStyle = '#e8a938';
        ctx.lineWidth = 6;
        ctx.strokeRect(36, 36, 1008, 1278);

        ctx.textAlign = 'center';
        ctx.fillStyle = '#c9a255';
        ctx.font = 'bold 28px Orbitron, sans-serif';
        ctx.fillText('HALOMATCH • CAMPEÓN OFICIAL', 540, 130);

        if (t.sponsorText) {
            ctx.fillStyle = '#38bdf8';
            ctx.font = 'bold 24px Orbitron, sans-serif';
            ctx.fillText(`PRESENTADO POR ${String(t.sponsorText).toUpperCase()}`, 540, 185);
        }

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 54px Orbitron, sans-serif';
        ctx.fillText(String(t.name || 'TORNEO HCS').toUpperCase().slice(0, 26), 540, 290);

        ctx.fillStyle = '#facc15';
        ctx.font = 'bold 34px monospace';
        ctx.fillText(`${t.id} • ${String(t.format || '4v4').toUpperCase()}`, 540, 355);

        ctx.fillStyle = champTeam.hex || '#e8a938';
        ctx.fillRect(240, 420, 600, 12);

        ctx.fillStyle = '#facc15';
        ctx.font = 'bold 68px Orbitron, sans-serif';
        ctx.fillText(String(champTeam.name || '').toUpperCase(), 540, 540);

        ctx.fillStyle = '#e2e8f0';
        ctx.font = 'bold 36px sans-serif';
        const players = (champTeam.players || []).map(p => String(p.name || p.gamertag || '')).filter(Boolean);
        players.slice(0, 6).forEach((name, idx) => {
            ctx.fillText(`★ ${name}`, 540, 640 + idx * 62);
        });

        const da = t.deluxeAwards || {};
        if (da.mvpGamertag) {
            ctx.fillStyle = '#fbbf24';
            ctx.font = 'bold 32px Orbitron, sans-serif';
            ctx.fillText(`⭐ MVP: ${da.mvpGamertag}`, 540, 1080);
        }
        if (da.revelationGamertag) {
            ctx.fillStyle = '#22d3ee';
            ctx.font = 'bold 30px Orbitron, sans-serif';
            ctx.fillText(`🚀 REVELACIÓN: ${da.revelationGamertag}`, 540, 1140);
        }
        ctx.fillStyle = '#94a3b8';
        ctx.font = 'bold 22px Orbitron, sans-serif';
        ctx.fillText('halomatch.vercel.app', 540, 1255);

        const a = document.createElement('a');
        a.href = canvas.toDataURL('image/png');
        a.download = `Campeon-${t.id}.png`;
        a.click();
        notify(`📸 Tarjeta oficial descargada: Campeon-${t.id}.png`, 'success');
    }

    function startTempAdminExpiryWatcher() {
        if (state.adminExpiryTimer) {
            clearInterval(state.adminExpiryTimer);
            state.adminExpiryTimer = null;
        }
        if (state.adminRole !== 'bracket_operator' || !state.adminExpiresAt) return;
        state.adminExpiryTimer = setInterval(() => {
            if (!state.adminKey || state.adminRole !== 'bracket_operator') {
                clearInterval(state.adminExpiryTimer);
                state.adminExpiryTimer = null;
                return;
            }
            if (Date.now() >= state.adminExpiresAt) {
                exitTournamentAdmin();
                notify('Tu clave de 48 horas expiró para este torneo.', 'warning');
                return;
            }
            refreshAdminPanelUI();
        }, 30000);
    }

    async function verifyAdminKey() {
        const inp = document.getElementById('trnAdminPassInput');
        const err = document.getElementById('trnAdminAuthError');
        const key = (inp?.value || '').trim();
        if (!key) return;
        let lastErrorMsg = '';
        const tournamentId = state.activeTournament?.id || '';
        const adminEndpoints = IS_LOCAL_HOST
            ? ['/api/tournament-admin', `${LOCAL_BOT_BASE}/api/tournament/admin-verify`]
            : ['/api/tournament-admin'];
        for (const endpoint of adminEndpoints) {
            try {
                const res = await fetch(endpoint, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action: 'verify_auth', key, password: key, tournamentId })
                });
                const data = await res.json();
                if (res.ok && data.ok) {
                    state.adminKey = key;
                    state.adminRole = data.role === 'bracket_operator' ? 'bracket_operator' : 'master';
                    state.adminExpiresAt = data.expiresAt || null;
                    toggleModal('trnAdminAuthModal', false);
                    refreshAdminPanelUI();
                    startTempAdminExpiryWatcher();
                    syncTournamentNavVisibility();
                    renderBracketView();
                    return;
                }
                if (data?.message) lastErrorMsg = data.message;
                else if (data?.error === 'PIN_USED_OTHER_TOURNAMENT') lastErrorMsg = 'Esta clave de 6 dígitos ya fue utilizada en otro torneo';
                else if (data?.error === 'PIN_EXPIRED' || data?.error === 'TEMP_CODE_EXPIRED') lastErrorMsg = 'Esta clave de 6 dígitos expiró (48 horas).';
            } catch (e) {}
        }
        if (err) {
            err.textContent = lastErrorMsg || 'Clave incorrecta o no corresponde a este torneo.';
            err.classList.remove('hidden');
        }
    }

    function exitTournamentAdmin() {
        if (state.adminExpiryTimer) {
            clearInterval(state.adminExpiryTimer);
            state.adminExpiryTimer = null;
        }
        state.adminKey = '';
        state.adminRole = '';
        state.adminExpiresAt = null;
        state.adminNewTournamentUnlocked = false;
        document.getElementById('trnAdminBar')?.classList.add('hidden');
        toggleModal('trnAdminMatchModal', false);
        syncTournamentNavVisibility();
        if (isTournamentLocked() && (state.subView === 'create' || state.subView === 'maps')) {
            setSubView('bracket');
        } else {
            renderBracketView();
        }
    }

    function openAdminMatchModal(matchId) {
        if (!state.adminKey || !state.activeTournament) return;
        if (state.adminRole === 'bracket_operator' && state.adminExpiresAt && Date.now() >= state.adminExpiresAt) {
            exitTournamentAdmin();
            notify('Tu código temporal de 6 horas expiró.', 'warning');
            return;
        }
        const m = state.activeTournament.bracket.matches.find(x => x.id === matchId);
        if (!m) return;
        state.currentAdminMatchId = matchId;
        document.getElementById('trnAdminRoundLabel').textContent = `${m.roundName} (${m.id}) • ${m.status}`;

        const opts = ['<option value="">-- Vacío --</option>'].concat(
            state.activeTournament.teams.map(t => `<option value="${t.id}">${t.name}</option>`)
        ).join('');
        const selA = document.getElementById('trnAdminSlotASel');
        const selB = document.getElementById('trnAdminSlotBSel');
        const winSel = document.getElementById('trnAdminWinnerSel');
        selA.innerHTML = opts;
        selB.innerHTML = opts;
        selA.value = m.teamAId || '';
        selB.value = m.teamBId || '';
        document.getElementById('trnAdminScoreAInp').value = m.scoreA ?? '';
        document.getElementById('trnAdminScoreBInp').value = m.scoreB ?? '';

        const refreshWinners = () => {
            const tA = getTeamById(selA.value);
            const tB = getTeamById(selB.value);
            winSel.innerHTML = `<option value="">-- Sin definir --</option>`
                + (tA ? `<option value="${tA.id}">${tA.name}</option>` : '')
                + (tB ? `<option value="${tB.id}">${tB.name}</option>` : '');
            if (m.winnerId && (m.winnerId === selA.value || m.winnerId === selB.value)) winSel.value = m.winnerId;
        };
        selA.onchange = refreshWinners;
        selB.onchange = refreshWinners;
        refreshWinners();

        document.getElementById('trnAdminMatchStatus')?.classList.add('hidden');
        toggleModal('trnAdminMatchModal', true);
    }

    async function saveAdminMatchEdit(reopen) {
        if (!state.adminKey || !state.activeTournament || !state.currentAdminMatchId) return;
        const payload = {
            slotAId: document.getElementById('trnAdminSlotASel').value || null,
            slotBId: document.getElementById('trnAdminSlotBSel').value || null,
            scoreA: document.getElementById('trnAdminScoreAInp').value === '' ? null : Number(document.getElementById('trnAdminScoreAInp').value),
            scoreB: document.getElementById('trnAdminScoreBInp').value === '' ? null : Number(document.getElementById('trnAdminScoreBInp').value),
            winnerTeamId: document.getElementById('trnAdminWinnerSel').value || null,
            reopen: Boolean(reopen)
        };
        if (typeof window.HaloTournamentEngine?.adminMoveOrSetMatchResult === 'function') {
            window.HaloTournamentEngine.adminMoveOrSetMatchResult(state.activeTournament, state.currentAdminMatchId, payload);
        }
        await saveTournamentToFirestore(state.activeTournament);
        toggleModal('trnAdminMatchModal', false);
        if (state.activeTournament.status === 'COMPLETED' || state.activeTournament.championTeamId) {
            try { window.localStorage?.removeItem('unsc_locked_tournament_id'); } catch (e) {}
            syncTournamentNavVisibility();
            renderBracketView();
            notify(`🏆 ¡Torneo ${state.activeTournament.name} finalizado! Campeón conectado automáticamente a Winners.`, 'success');
        } else {
            renderBracketView();
            notify('Llave actualizada y sincronizada.', 'success');
        }
    }

    function renderWinnersView() {
        const box = document.getElementById('trnWinnersTableContainer');
        if (!box) return;
        const q = (document.getElementById('trnWinnersFilterInput')?.value || '').trim().toLowerCase();
        const filtered = state.winnersHistory.filter(w =>
            !q ||
            String(w.tournamentName || '').toLowerCase().includes(q) ||
            String(w.tournamentId || '').toLowerCase().includes(q) ||
            String(w.teamName || '').toLowerCase().includes(q) ||
            String(w.mvpGamertag || '').toLowerCase().includes(q) ||
            String(w.date || '').toLowerCase().includes(q) ||
            (w.players || []).some(p => String(p).toLowerCase().includes(q))
        );
        if (!filtered.length) {
            box.innerHTML = '<div class="p-6 text-center text-xs text-slate-400">Aún no hay ganadores registrados. Cuando finalice un torneo aparecerán aquí automáticamente.</div>';
            return;
        }
        box.innerHTML = filtered.map(w => {
            const mvpName = String(w.mvpGamertag || '').trim();
            const mvpVotes = Number(w.mvpVotes) || 0;
            const revName = String(w.revelationGamertag || '').trim();
            const clipHref = safeHttpUrl(w.bestClipUrl);
            const mvpBadge = mvpName
                ? `<div class="mt-2 inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-amber-400/20 border border-amber-400/60 text-amber-200 font-orbitron font-bold text-[10px] tracking-wide">⭐ MVP: ${safeHtml(mvpName)}${mvpVotes > 0 ? ` (${mvpVotes} ${mvpVotes === 1 ? 'voto' : 'votos'})` : ''}</div>`
                : '';
            const revBadge = revName
                ? `<div class="mt-2 inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-cyan-500/20 border border-cyan-400/60 text-cyan-200 font-orbitron font-bold text-[10px] tracking-wide">🚀 Revelación: ${safeHtml(revName)}</div>`
                : '';
            const clipBadge = clipHref
                ? `<a href="${safeHtml(clipHref)}" target="_blank" rel="noopener noreferrer" class="mt-2 inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-fuchsia-500/20 border border-fuchsia-400/60 text-fuchsia-200 hover:bg-fuchsia-500/35 font-orbitron font-bold text-[10px] tracking-wide">🎬 ${safeHtml(w.bestClipTitle || 'Mejor Clip')} →</a>`
                : '';
            const awardsWrap = (mvpBadge || revBadge || clipBadge)
                ? `<div class="flex flex-wrap gap-1.5">${mvpBadge}${revBadge}${clipBadge}</div>`
                : '';
            return `
            <div class="hcs-winner-row grid grid-cols-12 items-stretch">
                <div class="col-span-2 sm:col-span-1 bg-[#e8a938] text-[#111317] font-hcs font-extrabold text-2xl sm:text-3xl flex items-center justify-center py-3">
                    ${w.position || '1'}
                </div>
                <div class="col-span-6 sm:col-span-7 px-3 sm:px-4 py-3 flex items-center gap-3 sm:gap-4 min-w-0">
                    <span class="w-9 h-9 flex items-center justify-center shrink-0" style="color:${w.colorHex || '#e8a938'}">
                        <svg class="w-8 h-8" viewBox="0 0 24 24" fill="currentColor"><path d="${w.svgPath || ''}"/></svg>
                    </span>
                    <div class="min-w-0">
                        <div class="font-hcs font-extrabold text-xl sm:text-2xl text-white uppercase tracking-wide leading-tight truncate">${w.teamName}</div>
                        <div class="flex flex-wrap gap-1.5 mt-1">
                            ${(w.players || []).map(p => `<span class="hcs-player-chip-gold">${p}</span>`).join('')}
                        </div>
                        ${awardsWrap}
                    </div>
                </div>
                <div class="col-span-4 border-l border-[#e8a938]/55 px-2.5 sm:px-4 py-3 flex flex-col justify-center items-end text-right">
                    <div class="font-hcs font-bold text-sm sm:text-lg text-white uppercase tracking-wide leading-tight">${w.tournamentName || 'TORNEO HCS'}</div>
                    <div class="font-hcs font-bold text-xs sm:text-sm text-[#e8a938] tracking-wider mt-0.5">${w.tournamentId || ''} • ${w.date || ''}</div>
                </div>
            </div>
        `;
        }).join('');
    }

    async function runVercelParceroSyncTick() {
        if (state.parceroSyncInFlight || document.hidden) return;
        const overlay = document.getElementById('tournamentModuleOverlay');
        if (!overlay || overlay.classList.contains('hidden')) return;
        if (!state.activeTournament || !state.activeTournament.id) return;
        if (state.activeTournament.status === 'COMPLETED' || state.activeTournament.championTeamId) return;
        state.parceroSyncInFlight = true;
        try {
            const res = await fetch('/api/parcero-sync', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tournamentId: state.activeTournament?.id || null })
            });
            if (res.ok) {
                const data = await res.json();
                if (data && state.activeTournament?.id && Array.isArray(data.updatedTournamentIds) && data.updatedTournamentIds.includes(state.activeTournament.id) && !state.unsubTournament) {
                    const fresh = await loadTournamentFromCloud(state.activeTournament.id);
                    if (fresh) {
                        state.activeTournament = fresh;
                        if (state.subView === 'bracket') renderBracketView();
                    }
                }
            }
        } catch (e) {
            // Silencioso en caso de red intermitente o entorno sin serverless
        } finally {
            state.parceroSyncInFlight = false;
        }
    }

    function startVercelParceroSyncLoop() {
        if (state.parceroSyncTimer) return;
        runVercelParceroSyncTick();
        state.parceroSyncTimer = setInterval(runVercelParceroSyncTick, 45000);
    }

    function stopVercelParceroSyncLoop() {
        if (state.parceroSyncTimer) {
            clearInterval(state.parceroSyncTimer);
            state.parceroSyncTimer = null;
        }
    }

    async function openTournamentModule(initialView) {
        const preParams = new URLSearchParams(window.location.search);
        const hasUrlTorneo = Boolean(preParams.get('torneo'));
        const wantsCreate = !hasUrlTorneo && (!initialView || initialView === 'create');
        if (wantsCreate && window.HaloCommunityHub && typeof window.HaloCommunityHub.requireGoogleForAction === 'function') {
            window.HaloCommunityHub.requireGoogleForAction('crear un Torneo HCS', () => {
                openTournamentModuleInternal('create');
            });
            return;
        }
        return openTournamentModuleInternal(initialView);
    }

    async function openTournamentModuleInternal(initialView) {

        try { window.sessionStorage?.removeItem('unsc_trn_user_exited'); } catch (e) {}
        if (typeof window.toggleSidebar === 'function') {
            try { window.toggleSidebar(false); } catch (e) {}
        }
        try { window.HaloTorneoPromo?.close?.(); } catch (e) {}
        const introOverlay = document.getElementById('haloInfiniteIntroOverlay');
        if (introOverlay) {
            introOverlay.classList.add('intro-fading-out', 'hidden');
            introOverlay.style.pointerEvents = 'none';
        }
        ensureMounted();
        syncTournamentNavVisibility();
        const overlay = document.getElementById('tournamentModuleOverlay');
        overlay.classList.remove('hidden');
        document.body.style.overflow = 'hidden';

        const params = new URLSearchParams(window.location.search);
        let qTrn = params.get('torneo');
        if (!qTrn) {
            try { qTrn = window.localStorage?.getItem('unsc_locked_tournament_id') || ''; } catch (e) {}
        }
        let healedCancelled = false;
        if (qTrn && (!state.activeTournament || state.activeTournament.id !== qTrn.toUpperCase())) {
            const loaded = await loadTournamentFromCloud(qTrn);
            if (loaded && loaded.status !== 'CANCELLED') {
                state.activeTournament = loaded;
                document.getElementById('trnTopBadge').textContent = `${loaded.id} • ${loaded.teams.length} Equipos`;
                if (loaded.status !== 'COMPLETED' && !loaded.championTeamId) {
                    subscribeTournamentRealtime(loaded.id);
                }
            } else {
                healedCancelled = true;
                try {
                    window.localStorage?.removeItem('unsc_locked_tournament_id');
                    window.localStorage?.removeItem('unsc_created_tournament_id');
                    window.sessionStorage?.removeItem('unsc_trn_user_exited');
                } catch (e) {}
                state.activeTournament = null;
                try {
                    if (window.location.search) {
                        window.history.replaceState({}, '', window.location.pathname);
                    }
                } catch (e) {}
                notify('El torneo anterior fue cancelado o eliminado. Ya puedes crear uno nuevo.', 'info');
            }
        }
        if (isTournamentLocked()) lockBrowserBackNavigation();
        syncTournamentNavVisibility();
        setSubView(healedCancelled ? 'create' : (initialView || (qTrn ? 'bracket' : 'create')));
        startVercelParceroSyncLoop();
    }

    async function confirmCancelTournament() {
        const activeId = state.activeTournament?.id;
        if (!activeId) return;
        const confirmBtn = document.getElementById('trnConfirmCancelBtn');
        if (confirmBtn) {
            confirmBtn.disabled = true;
            confirmBtn.textContent = 'Cancelando...';
        }
        try {
            await fetch('/api/tournament-cancel', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tournamentId: activeId })
            });
        } catch (e) {}

        try {
            if (window.localStorage) {
                window.localStorage.removeItem('unsc_locked_tournament_id');
                window.localStorage.removeItem('unsc_created_tournament_id');
            }
            window.sessionStorage?.removeItem('unsc_trn_user_exited');
        } catch (e) {}

        if (state.unsubTournament) {
            try { state.unsubTournament(); } catch (e) {}
            state.unsubTournament = null;
        }
        state.activeTournament = null;
        state.adminNewTournamentUnlocked = false;
        toggleModal('trnCancelBracketModal', false);
        closeTournamentModule();
        notify(`Torneo ${activeId} cancelado y bracket eliminado.`, 'success');
        if (confirmBtn) {
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Sí, cancelar y eliminar Bracket';
        }
    }

    function closeTournamentModule() {
        try { window.sessionStorage?.setItem('unsc_trn_user_exited', '1'); } catch (e) {}
        try {
            if (window.location.search) {
                window.history.replaceState({}, '', window.location.pathname);
            }
        } catch (e) {}
        if (state.unsubTournament) {
            try { state.unsubTournament(); } catch (e) {}
            state.unsubTournament = null;
        }
        if (state.unsubWinners) {
            try { state.unsubWinners(); } catch (e) {}
            state.unsubWinners = null;
        }
        stopVercelParceroSyncLoop();
        const overlay = document.getElementById('tournamentModuleOverlay');
        if (overlay) overlay.classList.add('hidden');
        document.body.style.overflow = '';
    }

    window.openTournamentModule = openTournamentModule;
    window.closeTournamentModule = closeTournamentModule;

    window.addEventListener('DOMContentLoaded', () => {
        const params = new URLSearchParams(window.location.search);
        let lockedId = '';
        let userExited = false;
        try {
            lockedId = window.localStorage?.getItem('unsc_locked_tournament_id') || '';
            userExited = window.sessionStorage?.getItem('unsc_trn_user_exited') === '1';
        } catch (e) {}
        if (params.get('torneo')) {
            try { window.sessionStorage?.removeItem('unsc_trn_user_exited'); } catch (e) {}
            openTournamentModule('bracket');
        } else if (lockedId && !userExited) {
            openTournamentModule('bracket');
        } else if (params.get('view') === 'winners') {
            openTournamentModule('winners');
        }
    });
})();
