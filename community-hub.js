// ============================================================================
// COMMUNITY-HUB.JS — HUB COMUNIDAD HALO MATCH (PASE SPARTAN + LOBBY + SEASON)
// Registro 100% opcional con Google Identity Services, Lobby 4v4 en 1 toque,
// Temporada del Mes, Rivalidades, Historial Coach IA, Clip de la Semana y
// Tarjeta MVP Canvas 1080x1350 compartible a WhatsApp y Discord.
// ============================================================================
(function () {
    'use strict';

    const GUEST_TAG_KEY = 'halo_guest_gamertag';
    const GOOGLE_WELCOME_SEEN_KEY = 'halo_google_welcome_seen';
    const RECRUIT_PENDING_AUTH_KEY = 'halo_pending_recruit_after_auth';
    const GSI_SCRIPT_URL = 'https://accounts.google.com/gsi/client';

    const state = {
        googleConfigured: false,
        googleClientId: '',
        discordConfigured: false,
        authLoaded: false,
        user: null,
        profile: null,
        monthKey: '',
        tonightLobby: {
            dateKey: '',
            scheduledTime: '8:30 PM',
            maxPlayers: 8,
            players: []
        },
        seasonTop3: [],
        allSeasonPlayers: [],
        rivalriesByPlayer: {},
        recentMatches: [],
        clips: [],
        gsiLoaded: false,
        gsiLoadingPromise: null,
        lastCoachSaveKey: '',
        lastCoachSaveAt: 0,
        busyLobby: false,
        busyVoteId: null,
        pendingActionCallback: null,
        pendingRecruitCallback: null,
        activeHubTab: 'season',
        welcomeScheduled: false,
        registeredMatchCodes: new Set(),
        lookedUpMatch: null
    };

    // ========================================================================
    // UTILIDADES SEGURAS (XSS, URLS, FORMATO, TOAST)
    // ========================================================================
    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function sanitizeUrl(rawUrl) {
        const str = String(rawUrl || '').trim();
        if (!str) return '';
        try {
            const parsed = new URL(str);
            if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
                return parsed.href;
            }
        } catch (e) {}
        return '';
    }

    function normalizeKey(name) {
        if (typeof window.normalizeSpartanKey === 'function') {
            return window.normalizeSpartanKey(name || '');
        }
        return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
    }

    function notify(msg) {
        if (typeof window.showToast === 'function') {
            window.showToast(msg);
        } else {
            console.info('[HaloCommunityHub]', msg);
        }
    }

    function formatMonthLabel(monthKey) {
        const months = [
            'ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO',
            'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'
        ];
        if (monthKey && /^\d{4}-\d{2}$/.test(monthKey)) {
            const [y, m] = monthKey.split('-').map(Number);
            if (m >= 1 && m <= 12) return `${months[m - 1]} ${y}`;
        }
        const now = new Date();
        return `${months[now.getMonth()]} ${now.getFullYear()}`;
    }

    function getActiveGamertag() {
        if (state.profile && state.profile.gamertag) {
            return String(state.profile.gamertag).trim();
        }
        try {
            return String(localStorage.getItem(GUEST_TAG_KEY) || '').trim();
        } catch (e) {
            return '';
        }
    }

    function setGuestGamertag(tag) {
        try {
            const clean = String(tag || '').trim();
            if (clean) localStorage.setItem(GUEST_TAG_KEY, clean);
        } catch (e) {}
    }

    function normalizeLobbyPlayer(entry) {
        if (!entry) return null;
        if (typeof entry === 'string') {
            return { gamertag: entry.trim(), verified: false };
        }
        const gamertag = String(entry.gamertag || entry.name || '').trim();
        if (!gamertag) return null;
        return {
            gamertag,
            verified: Boolean(entry.verified || entry.uid),
            joinedAt: entry.joinedAt || ''
        };
    }

    function getLobbyPlayersList() {
        const raw = state.tonightLobby?.players;
        if (!Array.isArray(raw)) return [];
        return raw.map(normalizeLobbyPlayer).filter(Boolean);
    }

    function detectPlatformLabel(url, explicitPlatform) {
        if (explicitPlatform) return String(explicitPlatform).toUpperCase();
        const u = String(url || '').toLowerCase();
        if (u.includes('youtube.com') || u.includes('youtu.be')) return 'YOUTUBE';
        if (u.includes('xbox.com') || u.includes('xboxclips') || u.includes('gamerdvr')) return 'XBOX';
        if (u.includes('medal.tv')) return 'MEDAL';
        if (u.includes('tiktok.com')) return 'TIKTOK';
        return 'CLIP';
    }

    async function apiJson(url, options = {}) {
        const resp = await fetch(url, {
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/json',
                ...(options.headers || {})
            },
            ...options
        });
        let data = null;
        try {
            data = await resp.json();
        } catch (e) {
            data = { ok: false, error: 'Respuesta inválida del servidor.' };
        }
        return { status: resp.status, ok: resp.ok, data };
    }

    // ========================================================================
    // CARGA INICIAL
    // ========================================================================
    const HUB_CACHE_KEY = 'halomatch_hub_cache_v1';
    const HUB_CACHE_TTL_MS = 2 * 60 * 1000;

    function readWarmHubCache() {
        try {
            const raw = window.sessionStorage?.getItem(HUB_CACHE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (parsed && parsed.at && (Date.now() - parsed.at < HUB_CACHE_TTL_MS) && parsed.data) {
                return parsed.data;
            }
        } catch (e) {}
        return null;
    }

    function writeWarmHubCache(data) {
        if (!data || !data.ok) return;
        try {
            window.sessionStorage?.setItem(HUB_CACHE_KEY, JSON.stringify({ at: Date.now(), data }));
        } catch (e) {}
    }

    async function loadInitialData(forceRefresh = false) {
        const cachedHub = !forceRefresh ? readWarmHubCache() : null;
        const [authRes, hubRes] = await Promise.allSettled([
            apiJson('/api/auth-google', { method: 'GET' }),
            cachedHub ? Promise.resolve({ ok: true, data: cachedHub }) : apiJson('/api/community-hub', { method: 'GET' })
        ]);

        if (authRes.status === 'fulfilled' && authRes.value?.data) {
            applyAuthPayload(authRes.value.data);
        }
        state.authLoaded = true;
        if (hubRes.status === 'fulfilled' && hubRes.value?.data) {
            if (!cachedHub) writeWarmHubCache(hubRes.value.data);
            applyHubPayload(hubRes.value.data);
        }

        renderAll();
        handleDiscordAuthReturn();
        scheduleGoogleWelcomeModal();
    }

    function handleDiscordAuthReturn() {
        try {
            const url = new URL(window.location.href);
            const authStatus = url.searchParams.get('auth');
            if (!authStatus) return;

            url.searchParams.delete('auth');
            const cleanUrl = url.pathname + (url.search ? url.search : '') + (url.hash ? url.hash : '');
            window.history.replaceState({}, '', cleanUrl);

            if (authStatus === 'discord_ok') {
                try { sessionStorage.setItem(GOOGLE_WELCOME_SEEN_KEY, '1'); } catch (e) {}
                let hasPendingRecruit = false;
                try {
                    hasPendingRecruit = sessionStorage.getItem(RECRUIT_PENDING_AUTH_KEY) === '1';
                    sessionStorage.removeItem(RECRUIT_PENDING_AUTH_KEY);
                } catch (e) {}
                if (state.user) {
                    if (hasPendingRecruit && typeof window.openPlayerModal === 'function') {
                        notify('¡Sesión iniciada con Discord! Analiza tu Gamertag para ingresar al Roster.');
                        setTimeout(() => {
                            try { window.openPlayerModal(); } catch (e) {}
                        }, 120);
                    } else if (!state.profile?.gamertag) {
                        notify('¡Sesión iniciada con Discord! Ahora vincula tu Gamertag del roster.');
                        openSpartanClaimModal();
                    } else {
                        notify(`¡Bienvenido de vuelta con Discord, ${state.profile.gamertag}!`);
                    }
                } else {
                    notify('¡Sesión iniciada con Discord!');
                }
            } else if (authStatus === 'discord_cancelled') {
                try { sessionStorage.removeItem(RECRUIT_PENDING_AUTH_KEY); } catch (e) {}
                notify('Inicio de sesión con Discord cancelado.');
            }
        } catch (e) {}
    }

    function applyAuthPayload(data) {
        if (!data || typeof data !== 'object') return;
        if (typeof data.googleConfigured === 'boolean') {
            state.googleConfigured = data.googleConfigured;
        }
        if (typeof data.googleClientId === 'string') {
            state.googleClientId = data.googleClientId;
        }
        if (typeof data.discordConfigured === 'boolean') {
            state.discordConfigured = data.discordConfigured;
        }
        if ('user' in data) state.user = data.user || null;
        if ('profile' in data) state.profile = data.profile || null;
    }

    function applyHubPayload(data) {
        if (!data || typeof data !== 'object') return;
        if (data.monthKey) state.monthKey = data.monthKey;
        if (data.tonightLobby && typeof data.tonightLobby === 'object') {
            state.tonightLobby = {
                dateKey: data.tonightLobby.dateKey || '',
                scheduledTime: data.tonightLobby.targetTime || data.tonightLobby.scheduledTime || '8:30 PM',
                maxPlayers: Number(data.tonightLobby.maxSlots || data.tonightLobby.maxPlayers) || 8,
                players: Array.isArray(data.tonightLobby.players) ? data.tonightLobby.players : []
            };
        }
        if (Array.isArray(data.seasonTop3)) state.seasonTop3 = data.seasonTop3;
        if (Array.isArray(data.allSeasonPlayers)) state.allSeasonPlayers = data.allSeasonPlayers;
        if (data.rivalriesByPlayer && typeof data.rivalriesByPlayer === 'object') {
            state.rivalriesByPlayer = data.rivalriesByPlayer;
        }
        if (Array.isArray(data.recentMatches)) state.recentMatches = data.recentMatches;
        if (Array.isArray(data.clips)) state.clips = data.clips;
    }

    function syncGoogleGatedVisibility() {
        const isAuthed = Boolean(state.user);
        document.querySelectorAll('[data-requires-google="true"]').forEach(el => {
            el.classList.toggle('hidden', !isAuthed);
        });
    }

    function renderAll() {
        syncGoogleGatedVisibility();
        renderHeaderSpartanPass();
        renderSidebarProfileButton();
        renderTonightLobby();
        renderSeasonAndRivalries();
        renderCoachHistorySparkline();
        renderClipOfTheWeek();
        renderLatestMatchRecap();
        renderSpartanProfileModal();
    }

    // ========================================================================
    // 1. HEADER: PASE SPARTAN + GOOGLE IDENTITY SERVICES BAJO DEMANDA
    // ========================================================================
    function renderHeaderSpartanPass() {
        const slot = document.getElementById('spartanPassHeaderSlot');
        if (!slot) return;

        if (!state.user) {
            slot.innerHTML = `
                <button type="button" id="spartanGoogleLoginBtn"
                    class="ek-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#05162b] hover:bg-[#082242] border border-cyan-400/50 text-cyan-200 font-orbitron font-bold text-[11px] sm:text-xs shadow-[0_0_14px_rgba(0,229,255,0.16)] transition">
                    <i class="fa-brands fa-google text-amber-300"></i>
                    <span class="text-slate-500 text-[10px]">/</span>
                    <i class="fa-brands fa-discord text-[#7289da]"></i>
                    <span>Entrar</span>
                </button>
            `;
            const btn = document.getElementById('spartanGoogleLoginBtn');
            if (btn) btn.addEventListener('click', triggerGoogleSignIn);
            return;
        }

        const profile = state.profile || {};
        const gamertag = String(profile.gamertag || '').trim();
        const badges = Array.isArray(profile.badges) ? profile.badges : [];
        const displayName = gamertag || String(state.user.name || state.user.email || 'Spartan').split('@')[0];

        const badgeMeta = (b) => {
            const label = typeof b === 'string' ? b : (b?.label || b?.name || '');
            const low = label.toLowerCase();
            if (low.includes('salón') || low.includes('salon') || low.includes('fama')) {
                return { text: label, cls: 'bg-amber-400/15 border-amber-400/50 text-amber-300', icon: 'fa-crown' };
            }
            if (low.includes('campeón') || low.includes('campeon') || low.includes('hcs')) {
                return { text: label, cls: 'bg-cyan-400/15 border-cyan-400/50 text-cyan-200', icon: 'fa-trophy' };
            }
            return { text: label || 'MVP', cls: 'bg-emerald-400/15 border-emerald-400/50 text-emerald-300', icon: 'fa-star' };
        };

        const badgesHtml = badges.slice(0, 3).map(b => {
            const m = badgeMeta(b);
            if (!m.text) return '';
            return `<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9px] font-orbitron font-bold ${m.cls}"><i class="fa-solid ${m.icon}"></i>${escapeHtml(m.text)}</span>`;
        }).join('');

        const sponsorInfo = typeof window.getSpartanSponsorTier === 'function'
            ? window.getSpartanSponsorTier(gamertag || displayName)
            : null;
        const sponsorFrameCls = sponsorInfo
            ? (sponsorInfo.tier === 'fundador' ? 'nitro-frame-fundador' : sponsorInfo.tier === 'vip' ? 'nitro-frame-vip' : 'nitro-frame-apoyo')
            : 'bg-[#05162b] hover:bg-[#082242] border border-cyan-400/50 hover:border-amber-400/70 shadow-[0_0_14px_rgba(0,229,255,0.16)]';
        const sponsorPillBadge = sponsorInfo
            ? (sponsorInfo.tier === 'fundador'
                ? '<span class="px-1.5 py-0.5 rounded bg-amber-400/25 border border-amber-300/80 text-amber-100 font-orbitron font-black text-[9px] uppercase">👑 Fundador</span>'
                : sponsorInfo.tier === 'vip'
                    ? '<span class="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/65 text-amber-200 font-orbitron font-black text-[9px] uppercase">⚡ VIP</span>'
                    : '<span class="px-1.5 py-0.5 rounded bg-cyan-500/20 border border-cyan-400/60 text-cyan-200 font-orbitron font-bold text-[9px] uppercase">☕ Apoyo</span>')
            : '';

        slot.innerHTML = `
            <div id="spartanHeaderProfilePill" role="button" tabindex="0" title="Abrir Mi Perfil Spartan HCS"
                class="inline-flex flex-wrap items-center justify-end gap-1.5 px-2.5 py-1.5 rounded-lg cursor-pointer transition ${sponsorFrameCls}">
                <span class="relative z-10 inline-flex items-center gap-1.5 font-orbitron font-bold text-[11px] text-white">
                    <span class="w-2 h-2 rounded-full bg-emerald-400"></span>
                    <span>${escapeHtml(displayName)}</span>
                    ${sponsorPillBadge}
                    ${gamertag
                        ? '<span class="text-[10px] text-cyan-300 font-bold">✓ Verificado</span>'
                        : '<button type="button" id="spartanClaimTriggerBtn" class="ek-btn px-2 py-0.5 rounded bg-amber-400 text-black font-orbitron font-black text-[9px] uppercase">Vincular Tag</button>'
                    }
                </span>
                ${badgesHtml ? `<div class="relative z-10 flex flex-wrap items-center gap-1">${badgesHtml}</div>` : ''}
                <button type="button" id="spartanLogoutBtn" title="Cerrar sesión"
                    class="relative z-10 ek-btn ml-1 px-1.5 py-0.5 rounded bg-slate-800/80 hover:bg-rose-500/25 border border-slate-700 hover:border-rose-400/50 text-slate-300 hover:text-rose-200 text-[10px] font-orbitron">
                    <i class="fa-solid fa-right-from-bracket"></i>
                </button>
            </div>
        `;

        const pill = document.getElementById('spartanHeaderProfilePill');
        if (pill) {
            pill.addEventListener('click', () => openSpartanProfileModal());
            pill.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openSpartanProfileModal();
                }
            });
        }
        const claimBtn = document.getElementById('spartanClaimTriggerBtn');
        if (claimBtn) {
            claimBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                openSpartanClaimModal();
            });
        }
        const logoutBtn = document.getElementById('spartanLogoutBtn');
        if (logoutBtn) {
            logoutBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                spartanLogout();
            });
        }
    }

    function loadGsiScript() {
        if (state.gsiLoaded && window.google?.accounts?.id) {
            return Promise.resolve(true);
        }
        if (state.gsiLoadingPromise) return state.gsiLoadingPromise;

        state.gsiLoadingPromise = new Promise((resolve) => {
            const existing = document.querySelector(`script[src="${GSI_SCRIPT_URL}"]`);
            if (existing) {
                if (window.google?.accounts?.id) {
                    state.gsiLoaded = true;
                    resolve(true);
                    return;
                }
                existing.addEventListener('load', () => { state.gsiLoaded = true; resolve(true); }, { once: true });
                existing.addEventListener('error', () => resolve(false), { once: true });
                return;
            }
            const script = document.createElement('script');
            script.src = GSI_SCRIPT_URL;
            script.async = true;
            script.defer = true;
            script.onload = () => { state.gsiLoaded = true; resolve(true); };
            script.onerror = () => resolve(false);
            document.head.appendChild(script);
        });
        return state.gsiLoadingPromise;
    }

    function ensureDynamicModal(id, innerHtml) {
        let modal = document.getElementById(id);
        if (!modal) {
            modal = document.createElement('div');
            modal.id = id;
            modal.className = 'fixed inset-0 z-[120] hidden items-center justify-center bg-black/75 backdrop-blur-sm p-4';
            document.body.appendChild(modal);
            modal.addEventListener('click', (e) => {
                if (e.target === modal) closeDynamicModal(id);
            });
        }
        modal.innerHTML = innerHtml;
        modal.classList.remove('hidden');
        modal.classList.add('flex');
        return modal;
    }

    function closeDynamicModal(id) {
        const modal = document.getElementById(id);
        if (!modal) return;
        modal.classList.add('hidden');
        modal.classList.remove('flex');
    }

    function openGoogleNotConfiguredModal() {
        ensureDynamicModal('googleNotConfiguredModal', `
            <div class="w-full max-w-md rounded-xl bg-[#041020] border border-cyan-400/50 p-5 shadow-[0_0_32px_rgba(0,229,255,0.2)] space-y-4">
                <div class="flex items-center justify-between border-b border-cyan-500/25 pb-2.5">
                    <h3 class="font-orbitron font-black text-sm text-cyan-300 flex items-center gap-2">
                        <i class="fa-brands fa-google text-amber-300"></i> PASE SPARTAN (OPCIONAL)
                    </h3>
                    <button type="button" data-close-dyn="googleNotConfiguredModal" class="text-slate-400 hover:text-white text-lg leading-none">&times;</button>
                </div>
                <div class="space-y-2.5 text-sm text-slate-200 leading-relaxed">
                    <p>El inicio de sesión con Google todavía no está activado en este servidor. El administrador debe añadir la variable de entorno <code class="px-1.5 py-0.5 rounded bg-[#05162b] border border-cyan-500/30 text-amber-300 text-xs">GOOGLE_CLIENT_ID</code> en Vercel.</p>
                    <p class="text-xs text-cyan-200/90 bg-[#05162b] border border-cyan-500/30 rounded-lg p-3">
                        <i class="fa-solid fa-shield-halved text-emerald-400 mr-1.5"></i>
                        <strong>Registro 100% opcional:</strong> puedes seguir usando el Balanceador, Torneos, Tribunal, Callouts, Coach IA y «¿Quién juega hoy?» sin crear cuenta.
                    </p>
                </div>
                <div class="flex justify-end">
                    <button type="button" data-close-dyn="googleNotConfiguredModal"
                        class="ek-btn px-4 py-2 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-black font-orbitron font-black text-xs uppercase">
                        Seguir sin registro
                    </button>
                </div>
            </div>
        `);
        document.querySelectorAll('[data-close-dyn="googleNotConfiguredModal"]').forEach(b => {
            b.addEventListener('click', () => closeDynamicModal('googleNotConfiguredModal'));
        });
    }

    function openDiscordNotConfiguredModal() {
        ensureDynamicModal('discordNotConfiguredModal', `
            <div class="w-full max-w-md rounded-xl bg-[#041020] border border-indigo-400/50 p-5 shadow-[0_0_32px_rgba(88,101,242,0.25)] space-y-4">
                <div class="flex items-center justify-between border-b border-indigo-500/25 pb-2.5">
                    <h3 class="font-orbitron font-black text-sm text-indigo-300 flex items-center gap-2">
                        <i class="fa-brands fa-discord text-[#5865F2]"></i> DISCORD OAUTH2 (CONFIGURACIÓN)
                    </h3>
                    <button type="button" data-close-dyn="discordNotConfiguredModal" class="text-slate-400 hover:text-white text-lg leading-none">&times;</button>
                </div>
                <div class="space-y-2.5 text-xs text-slate-200 leading-relaxed">
                    <p>Para activar <strong>Continuar con Discord</strong>, el administrador debe añadir en Vercel (y <code class="text-amber-300">.env.local</code>) estas 2 variables:</p>
                    <div class="p-2.5 rounded-lg bg-[#05162b] border border-indigo-500/35 font-mono text-[11px] text-amber-300 space-y-1">
                        <div>DISCORD_CLIENT_ID</div>
                        <div>DISCORD_CLIENT_SECRET</div>
                    </div>
                    <p>Y registrar estas <strong>Redirect URIs</strong> en Discord Developer Portal → OAuth2:</p>
                    <div class="p-2.5 rounded-lg bg-[#05162b] border border-cyan-500/30 font-mono text-[10px] text-cyan-200 space-y-1 break-all">
                        <div>http://localhost:3005/api/auth-google?provider=discord&amp;step=callback</div>
                        <div>https://halomatch.vercel.app/api/auth-google?provider=discord&amp;step=callback</div>
                    </div>
                </div>
                <div class="flex flex-wrap justify-end gap-2">
                    ${state.googleConfigured ? `
                    <button type="button" id="discordFallbackGoogleBtn"
                        class="ek-btn px-3 py-2 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-black font-orbitron font-black text-[11px] uppercase">
                        <i class="fa-brands fa-google mr-1"></i>Usar Google
                    </button>` : ''}
                    <button type="button" data-close-dyn="discordNotConfiguredModal"
                        class="ek-btn px-3 py-2 rounded-lg bg-[#05162b] border border-slate-700 text-slate-300 font-orbitron text-[11px]">
                        Entendido
                    </button>
                </div>
            </div>
        `);
        document.querySelectorAll('[data-close-dyn="discordNotConfiguredModal"]').forEach(b => {
            b.addEventListener('click', () => closeDynamicModal('discordNotConfiguredModal'));
        });
        const fbGoogle = document.getElementById('discordFallbackGoogleBtn');
        if (fbGoogle) {
            fbGoogle.addEventListener('click', () => {
                closeDynamicModal('discordNotConfiguredModal');
                triggerGoogleSignIn();
            });
        }
    }

    function triggerDiscordSignIn() {
        closeDynamicModal('googleSignInModal');
        closeGoogleWelcomeModal();
        if (!state.discordConfigured) {
            openDiscordNotConfiguredModal();
            return;
        }
        window.location.href = '/api/auth-google?provider=discord&step=start';
    }

    async function triggerGoogleSignIn() {
        if (!state.googleConfigured || !state.googleClientId) {
            openGoogleNotConfiguredModal();
            return;
        }

        const loaded = await loadGsiScript();
        if (!loaded || !window.google?.accounts?.id) {
            notify('No se pudo cargar Google Sign-In. Revisa tu conexión e inténtalo de nuevo.');
            return;
        }

        ensureDynamicModal('googleSignInModal', `
            <div class="w-full max-w-sm rounded-xl bg-[#041020] border border-cyan-400/50 p-5 shadow-[0_0_32px_rgba(0,229,255,0.22)] space-y-4">
                <div class="flex items-center justify-between border-b border-cyan-500/25 pb-2.5">
                    <h3 class="font-orbitron font-black text-sm text-cyan-300">PASE SPARTAN • INICIAR SESIÓN</h3>
                    <button type="button" data-close-dyn="googleSignInModal" class="text-slate-400 hover:text-white text-lg leading-none">&times;</button>
                </div>
                <p class="text-xs text-slate-300 leading-relaxed">
                    Inicia sesión con Google o Discord para verificar tu Gamertag, desbloquear Coach IA, Torneos HCS, Tribunal y conservar tus medallas.
                </p>
                <div id="gsiButtonMount" class="flex justify-center py-1 min-h-[46px]"></div>
                <div class="flex items-center gap-2 text-[10px] font-orbitron uppercase text-slate-500">
                    <span class="flex-1 h-px bg-slate-800"></span>
                    <span>o</span>
                    <span class="flex-1 h-px bg-slate-800"></span>
                </div>
                <button type="button" id="gsiDiscordBtn"
                    class="ek-btn w-full py-2.5 px-4 rounded-full bg-[#5865F2] hover:bg-[#4752C4] text-white font-orbitron font-bold text-xs flex items-center justify-center gap-2 shadow-[0_0_16px_rgba(88,101,242,0.35)] transition">
                    <i class="fa-brands fa-discord text-base"></i>
                    <span>Continuar con Discord</span>
                </button>
                <div class="flex justify-end pt-1">
                    <button type="button" data-close-dyn="googleSignInModal"
                        class="ek-btn px-3 py-1.5 rounded-lg bg-[#05162b] border border-slate-700 text-slate-300 font-orbitron text-[11px]">
                        Seguir sin cuenta
                    </button>
                </div>
            </div>
        `);
        document.querySelectorAll('[data-close-dyn="googleSignInModal"]').forEach(b => {
            b.addEventListener('click', () => closeDynamicModal('googleSignInModal'));
        });
        const gsiDiscordBtn = document.getElementById('gsiDiscordBtn');
        if (gsiDiscordBtn) {
            gsiDiscordBtn.addEventListener('click', triggerDiscordSignIn);
        }

        try {
            window.google.accounts.id.initialize({
                client_id: state.googleClientId,
                callback: handleGoogleCredentialResponse,
                auto_select: false
            });
            const mount = document.getElementById('gsiButtonMount');
            if (mount) {
                window.google.accounts.id.renderButton(mount, {
                    theme: 'filled_black',
                    size: 'large',
                    shape: 'pill',
                    text: 'signin_with',
                    locale: 'es'
                });
            }
        } catch (err) {
            notify('No se pudo inicializar el botón de Google.');
        }
    }

    async function handleGoogleCredentialResponse(response) {
        const idToken = response?.credential;
        if (!idToken) return;
        closeDynamicModal('googleSignInModal');

        const { ok, data } = await apiJson('/api/auth-google', {
            method: 'POST',
            body: JSON.stringify({ action: 'google_signin', idToken })
        });

        if (!ok || !data?.ok) {
            notify(data?.error || 'No se pudo verificar tu cuenta de Google.');
            return;
        }

        applyAuthPayload(data);
        closeGoogleWelcomeModal();
        renderAll();

        let hasPendingRecruitFlag = false;
        try {
            hasPendingRecruitFlag = sessionStorage.getItem(RECRUIT_PENDING_AUTH_KEY) === '1';
            sessionStorage.removeItem(RECRUIT_PENDING_AUTH_KEY);
        } catch (e) {}

        if (typeof state.pendingRecruitCallback === 'function' || hasPendingRecruitFlag) {
            const recruitCb = state.pendingRecruitCallback;
            state.pendingRecruitCallback = null;
            notify('¡Sesión iniciada! Ahora analiza tu Gamertag para completar el reclutamiento.');
            if (typeof recruitCb === 'function') {
                try { recruitCb(); } catch (e) {}
            } else if (typeof window.openPlayerModal === 'function') {
                try { window.openPlayerModal(); } catch (e) {}
            }
            return;
        }

        if (!state.profile?.gamertag) {
            notify('¡Sesión iniciada! Ahora vincula tu Gamertag del roster.');
            openSpartanClaimModal();
        } else {
            notify(`¡Bienvenido de vuelta, ${state.profile.gamertag}!`);
            if (typeof state.pendingActionCallback === 'function') {
                const cb = state.pendingActionCallback;
                state.pendingActionCallback = null;
                try { cb(); } catch (e) {}
            }
        }
    }

    async function spartanLogout() {
        await apiJson('/api/auth-google', {
            method: 'POST',
            body: JSON.stringify({ action: 'logout' })
        });
        state.user = null;
        state.profile = null;
        closeSpartanProfileModal();
        renderAll();
        notify('Sesión cerrada. Puedes seguir usando Halo Match sin cuenta.');
    }

    // ========================================================================
    // MODAL RECLAMAR GAMERTAG (#spartanClaimModal)
    // ========================================================================
    function populateRosterDatalist(inputEl, listId) {
        if (!inputEl) return;
        let dl = document.getElementById(listId);
        if (!dl) {
            dl = document.createElement('datalist');
            dl.id = listId;
            document.body.appendChild(dl);
        }
        const rosterList = Array.isArray(window.roster) ? window.roster : [];
        dl.innerHTML = rosterList
            .map(p => `<option value="${escapeHtml(p?.name || '')}"></option>`)
            .join('');
        inputEl.setAttribute('list', listId);
    }

    function openSpartanClaimModal() {
        const modal = document.getElementById('spartanClaimModal');
        if (!modal) return;
        const inp = document.getElementById('claimGamertagInput');
        const chk = document.getElementById('claimConsentCheckbox');
        if (inp) {
            inp.value = state.profile?.gamertag || getActiveGamertag() || '';
            populateRosterDatalist(inp, 'haloCommunityRosterDatalist');
        }
        if (chk) chk.checked = false; // Ley 1581: nunca pre-marcada
        modal.classList.remove('hidden');
        modal.classList.add('flex');
    }

    async function submitSpartanClaim(evt) {
        if (evt && typeof evt.preventDefault === 'function') evt.preventDefault();
        const inp = document.getElementById('claimGamertagInput');
        const chk = document.getElementById('claimConsentCheckbox');
        const gamertag = String(inp?.value || '').trim();

        if (!gamertag || gamertag.length < 2) {
            notify('Escribe tu Gamertag para vincular tu Pase Spartan.');
            return;
        }
        if (!chk || !chk.checked) {
            notify('Debes aceptar la autorización de datos (Ley 1581) para vincular tu Gamertag.');
            return;
        }

        const { status, ok, data } = await apiJson('/api/auth-google', {
            method: 'POST',
            body: JSON.stringify({
                action: 'claim_gamertag',
                gamertag,
                consentAccepted: true
            })
        });

        if (!ok || !data?.ok) {
            if (status === 409) {
                notify(data?.error || 'Ese Gamertag ya fue reclamado por otro Spartan.');
            } else {
                notify(data?.error || 'No se pudo vincular tu Gamertag.');
            }
            return;
        }

        if (data.profile) state.profile = data.profile;
        if (data.user) state.user = data.user;
        closeCommunityModal('spartanClaimModal');
        renderAll();
        notify(`¡Pase Spartan activado para ${state.profile?.gamertag || gamertag}!`);
        if (typeof state.pendingActionCallback === 'function') {
            const cb = state.pendingActionCallback;
            state.pendingActionCallback = null;
            try { cb(); } catch (e) {}
        }
    }

    // ========================================================================
    // 2. FRANJA «¿QUIÉN JUEGA HOY? • 4V4 ESTA NOCHE»
    // ========================================================================
    function renderTonightLobby() {
        const timeEl = document.getElementById('tonightLobbyTimeLabel');
        const countEl = document.getElementById('tonightLobbyCount');
        const slotsEl = document.getElementById('tonightLobbySlots');
        const joinBtn = document.getElementById('tonightLobbyJoinBtn');
        const toBalBtn = document.getElementById('tonightLobbyToBalancerBtn');
        const signalEl = document.getElementById('tonightLobbyCompactSignal');
        const signalDot = document.getElementById('tonightLobbyCompactDot');
        const signalText = document.getElementById('tonightLobbyCompactText');
        const signalCta = document.getElementById('tonightLobbyCompactCta');

        const players = getLobbyPlayersList();
        const maxPlayers = Math.max(2, Number(state.tonightLobby?.maxPlayers) || 8);
        const timeLabel = state.tonightLobby?.scheduledTime || '8:30 PM';
        const activeTag = state.profile?.gamertag ? String(state.profile.gamertag).trim() : '';
        const activeNorm = normalizeKey(activeTag);
        const isJoined = Boolean(activeNorm && players.some(p => normalizeKey(p.gamertag) === activeNorm));
        const hasPlayers = players.length >= 1;

        if (signalEl) {
            signalEl.classList.toggle('ch-signal-active', hasPlayers);
            signalEl.classList.toggle('is-live', hasPlayers);
            signalEl.classList.toggle('ch-signal-idle', !hasPlayers);
            signalEl.setAttribute('data-count', String(players.length));
        }
        if (signalDot) {
            signalDot.classList.toggle('animate-ping', hasPlayers);
            signalDot.classList.toggle('bg-cyan-400', hasPlayers);
            signalDot.classList.toggle('bg-slate-500', !hasPlayers);
        }
        if (signalText) {
            signalText.innerHTML = hasPlayers
                ? `<strong class="text-cyan-200">⚡ 4v4 HOY</strong> • <strong class="text-white">${players.length}/${maxPlayers}</strong> confirmados <span class="text-amber-300 hidden sm:inline">(${escapeHtml(timeLabel)})</span>`
                : `<span class="text-slate-400">4v4 hoy (${escapeHtml(timeLabel)}) • ${players.length}/${maxPlayers}</span>`;
        }
        if (signalCta) {
            signalCta.textContent = hasPlayers ? (isJoined ? 'Confirmado ✓' : 'Ver / Apuntarme') : 'Apuntarme';
        }

        if (timeEl) {
            timeEl.textContent = timeLabel;
        }

        if (countEl) {
            countEl.innerHTML = timeEl
                ? `${players.length} / ${maxPlayers} SPARTANS CONFIRMADOS`
                : `${players.length} / ${maxPlayers} SPARTANS CONFIRMADOS <span class="text-amber-300 ml-1">• ${escapeHtml(timeLabel)}</span>`;
        }

        if (slotsEl) {
            const chips = [];
            for (let i = 0; i < maxPlayers; i++) {
                const p = players[i];
                if (p) {
                    const initial = escapeHtml(p.gamertag.charAt(0).toUpperCase() || 'S');
                    const isSelf = activeNorm && normalizeKey(p.gamertag) === activeNorm;
                    chips.push(`
                        <div class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#05162b] border ${isSelf ? 'border-amber-400/70 shadow-[0_0_10px_rgba(251,191,36,0.2)]' : 'border-cyan-400/45'} text-xs">
                            <span class="w-5 h-5 rounded-full bg-cyan-400/20 border border-cyan-400/50 text-cyan-200 font-orbitron font-black text-[10px] flex items-center justify-center shrink-0">${initial}</span>
                            <span class="font-bold text-white truncate max-w-[115px]">${escapeHtml(p.gamertag)}</span>
                            ${p.verified ? '<span class="text-cyan-300 text-[10px]" title="Spartan Verificado">✓</span>' : ''}
                        </div>
                    `);
                } else {
                    chips.push(`
                        <div class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#041020]/70 border border-dashed border-slate-700 text-slate-500 text-xs">
                            <span class="w-5 h-5 rounded-full bg-slate-800/80 text-slate-500 font-orbitron font-bold text-[10px] flex items-center justify-center shrink-0">${i + 1}</span>
                            <span class="font-medium text-[11px]">Cupo libre</span>
                        </div>
                    `);
                }
            }
            slotsEl.innerHTML = chips.join('');
        }

        if (joinBtn) {
            joinBtn.disabled = state.busyLobby;
            if (isJoined) {
                joinBtn.innerHTML = '<i class="fa-solid fa-user-minus mr-1.5"></i>SALIR DEL LOBBY';
                joinBtn.classList.remove('bg-cyan-400', 'hover:bg-cyan-300', 'text-black');
                joinBtn.classList.add('bg-rose-500/20', 'hover:bg-rose-500/30', 'text-rose-200', 'border', 'border-rose-400/60');
            } else {
                joinBtn.innerHTML = '<i class="fa-solid fa-bolt mr-1.5"></i>ME APUNTO EN 1 TOQUE';
                joinBtn.classList.remove('bg-rose-500/20', 'hover:bg-rose-500/30', 'text-rose-200', 'border-rose-400/60');
                joinBtn.classList.add('bg-cyan-400', 'hover:bg-cyan-300', 'text-black');
            }
        }

        if (toBalBtn) {
            const ready = players.length >= maxPlayers;
            toBalBtn.disabled = !ready;
            if (ready) {
                toBalBtn.innerHTML = `<i class="fa-solid fa-scale-balanced mr-1.5"></i>Pasar ${maxPlayers} al Balanceador`;
                toBalBtn.classList.remove('opacity-50', 'cursor-not-allowed');
                toBalBtn.classList.add('border-amber-400/70', 'text-amber-200', 'bg-amber-400/15');
            } else {
                toBalBtn.innerHTML = `<i class="fa-solid fa-scale-balanced mr-1.5"></i>Pasar ${maxPlayers} al Balanceador (${players.length}/${maxPlayers})`;
                toBalBtn.classList.add('opacity-50', 'cursor-not-allowed');
                toBalBtn.classList.remove('border-amber-400/70', 'text-amber-200', 'bg-amber-400/15');
            }
        }
    }

    async function executeTonightLobbyToggle() {
        if (state.busyLobby) return;
        const verifiedTag = state.profile?.gamertag ? String(state.profile.gamertag).trim() : '';
        if (!state.user || !verifiedTag) {
            requireGoogleForAction('apuntarte al 4v4 de esta noche', () => executeTonightLobbyToggle());
            return;
        }

        state.busyLobby = true;
        renderTonightLobby();

        const { status, ok, data } = await apiJson('/api/community-hub', {
            method: 'POST',
            body: JSON.stringify({
                action: 'lobby_toggle',
                gamertag: verifiedTag
            })
        });

        state.busyLobby = false;

        if (!ok || !data?.ok) {
            if (status === 401 || data?.error === 'GOOGLE_AUTH_REQUIRED') {
                state.user = null;
                state.profile = null;
                renderAll();
                openGoogleWelcomeModal('Para apuntarte al 4v4 de esta noche, inicia sesión con Google y vincula tu Gamertag.');
                return;
            }
            if (status === 403 || data?.error === 'GAMERTAG_REQUIRED') {
                openSpartanClaimModal();
                notify('Vincula tu Gamertag del roster para confirmar tu cupo.');
                return;
            }
            notify(data?.error || 'No se pudo actualizar el lobby de hoy.');
            renderTonightLobby();
            return;
        }

        if (data.tonightLobby) {
            applyHubPayload({ tonightLobby: data.tonightLobby });
        } else {
            await refreshHubOnly();
        }
        renderTonightLobby();

        const nowPlayers = getLobbyPlayersList();
        const stillIn = nowPlayers.some(p => normalizeKey(p.gamertag) === normalizeKey(verifiedTag));
        if (stillIn && nowPlayers.length >= (Number(state.tonightLobby.maxPlayers) || 8)) {
            notify('🔥 ¡8/8 Spartans listos! Ya puedes pulsar «Pasar 8 al Balanceador».');
        } else if (stillIn) {
            notify(`✅ ${verifiedTag} confirmado para el 4v4 de esta noche.`);
        } else {
            notify(`👋 ${verifiedTag} salió del lobby de esta noche.`);
        }
    }

    function toggleTonightLobby() {
        requireGoogleForAction('apuntarte al 4v4 de esta noche', () => {
            executeTonightLobbyToggle();
        });
    }

    function openQuickLobbyJoinModal() {
        const rosterList = Array.isArray(window.roster) ? window.roster : [];
        const saved = getActiveGamertag();
        const rosterChips = rosterList.slice(0, 24).map(p => `
            <button type="button" data-quick-tag="${escapeHtml(p.name)}"
                class="ek-btn px-2.5 py-1 rounded-md bg-[#05162b] hover:bg-cyan-500/20 border border-cyan-500/35 text-xs text-slate-100 font-bold">
                ${escapeHtml(p.name)}
            </button>
        `).join('');

        ensureDynamicModal('quickLobbyJoinModal', `
            <div class="w-full max-w-md rounded-xl bg-[#041020] border border-cyan-400/50 p-5 shadow-[0_0_32px_rgba(0,229,255,0.22)] space-y-4">
                <div class="flex items-center justify-between border-b border-cyan-500/25 pb-2.5">
                    <h3 class="font-orbitron font-black text-sm text-cyan-300">APUNTARME AL 4V4 DE HOY</h3>
                    <button type="button" data-close-dyn="quickLobbyJoinModal" class="text-slate-400 hover:text-white text-lg leading-none">&times;</button>
                </div>
                <form id="quickLobbyJoinForm" class="space-y-3">
                    <div>
                        <label class="block text-[11px] font-orbitron text-cyan-200 uppercase mb-1">Tu Gamertag (sin registro)</label>
                        <input id="quickLobbyTagInput" type="text" maxlength="28" value="${escapeHtml(saved)}"
                            placeholder="Ej: ChiefCol"
                            class="w-full px-3 py-2 rounded-lg bg-[#05162b] border border-cyan-500/40 text-white text-sm font-bold focus:outline-none focus:border-cyan-300">
                    </div>
                    ${rosterChips ? `
                    <div>
                        <div class="text-[10px] font-orbitron text-slate-400 uppercase mb-1.5">O toca tu nombre del Roster:</div>
                        <div class="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto pr-1">${rosterChips}</div>
                    </div>` : ''}
                    <div class="flex justify-end gap-2 pt-1">
                        <button type="button" data-close-dyn="quickLobbyJoinModal"
                            class="ek-btn px-3 py-2 rounded-lg bg-[#05162b] border border-slate-700 text-slate-300 font-orbitron text-xs">
                            Cancelar
                        </button>
                        <button type="submit"
                            class="ek-btn px-4 py-2 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-black font-orbitron font-black text-xs uppercase">
                            Confirmar cupo
                        </button>
                    </div>
                </form>
            </div>
        `);

        document.querySelectorAll('[data-close-dyn="quickLobbyJoinModal"]').forEach(b => {
            b.addEventListener('click', () => closeDynamicModal('quickLobbyJoinModal'));
        });
        document.querySelectorAll('#quickLobbyJoinModal [data-quick-tag]').forEach(btn => {
            btn.addEventListener('click', () => {
                const tag = btn.getAttribute('data-quick-tag') || '';
                closeDynamicModal('quickLobbyJoinModal');
                toggleTonightLobby(tag);
            });
        });
        const form = document.getElementById('quickLobbyJoinForm');
        if (form) {
            form.addEventListener('submit', (e) => {
                e.preventDefault();
                const tag = String(document.getElementById('quickLobbyTagInput')?.value || '').trim();
                if (!tag) {
                    notify('Escribe o elige tu Gamertag para apuntarte.');
                    return;
                }
                closeDynamicModal('quickLobbyJoinModal');
                toggleTonightLobby(tag);
            });
        }
    }

    function loadTonightLobbyToBalancer(namesOverride) {
        const names = Array.isArray(namesOverride) && namesOverride.length > 0
            ? namesOverride.map(n => String(n || '').trim()).filter(Boolean)
            : getLobbyPlayersList().map(p => p.gamertag).filter(Boolean);
        if (names.length < 2) {
            notify('Aún no hay suficientes Spartans confirmados en el lobby de hoy.');
            return 0;
        }

        if (typeof window.selectPlayersForBalancerByNames === 'function') {
            const matchedCount = window.selectPlayersForBalancerByNames(names);
            const countNum = typeof matchedCount === 'number' ? matchedCount : names.length;
            notify(`⚡ ${countNum} Spartans del lobby seleccionados en el Balanceador.`);
            const target = document.getElementById('teamsResultContainer') || document.getElementById('rosterGrid');
            if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return countNum;
        } else {
            notify('El selector del Balanceador aún se está cargando. Inténtalo en un segundo.');
            return 0;
        }
    }

    // ========================================================================
    // 3. TEMPORADA DEL MES + RIVALIDADES (MEJOR DÚO / TU NÉMESIS)
    // ========================================================================
    function renderSeasonAndRivalries() {
        const monthEl = document.getElementById('seasonMonthLabel');
        const top3El = document.getElementById('seasonTop3List');
        const duoEl = document.getElementById('rivalryBestDuoCard');
        const nemesisEl = document.getElementById('rivalryNemesisCard');

        if (monthEl) {
            monthEl.textContent = formatMonthLabel(state.monthKey);
        }

        if (top3El) {
            const list = Array.isArray(state.seasonTop3) && state.seasonTop3.length > 0
                ? state.seasonTop3.slice(0, 3)
                : (Array.isArray(state.allSeasonPlayers) ? state.allSeasonPlayers.slice(0, 3) : []);

            if (list.length === 0) {
                top3El.innerHTML = `
                    <div class="p-3 rounded-lg bg-[#041020] border border-cyan-500/20 text-xs text-slate-400 text-center">
                        Aún no hay partidas registradas este mes. Registra la primera partida para inaugurar el Top 3.
                    </div>
                `;
            } else {
                const medals = [
                    { icon: '🥇', border: 'border-amber-400/60', accent: 'text-amber-300', bg: 'bg-amber-400/10' },
                    { icon: '🥈', border: 'border-slate-300/50', accent: 'text-slate-200', bg: 'bg-slate-300/10' },
                    { icon: '🥉', border: 'border-amber-600/60', accent: 'text-amber-400', bg: 'bg-amber-600/10' }
                ];
                top3El.innerHTML = list.map((p, idx) => {
                    const m = medals[idx] || medals[2];
                    const name = p.gamertag || p.name || 'Spartan';
                    const wins = Number(p.wins) || 0;
                    const losses = Number(p.losses) || 0;
                    const total = wins + losses;
                    const wr = typeof p.winRate === 'number'
                        ? Math.round(p.winRate)
                        : (total > 0 ? Math.round((wins / total) * 100) : 0);
                    const mvps = Number(p.mvps) || 0;
                    return `
                        <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#041020] border ${m.border}">
                            <div class="flex items-center gap-2 min-w-0">
                                <span class="text-base shrink-0">${m.icon}</span>
                                <div class="min-w-0">
                                    <div class="font-orbitron font-bold text-xs text-white truncate">${escapeHtml(name)}</div>
                                    <div class="text-[10px] text-slate-400">${wins}V - ${losses}D${mvps > 0 ? ` • <span class="text-amber-300 font-bold">${mvps} MVP</span>` : ''}</div>
                                </div>
                            </div>
                            <span class="px-2 py-0.5 rounded ${m.bg} ${m.accent} font-orbitron font-black text-[11px] shrink-0">${wr}% WR</span>
                        </div>
                    `;
                }).join('');
            }
        }

        // Rivalidades: busca por usuario activo o toma el primer perfil destacado de la comunidad
        const activeTag = getActiveGamertag();
        const activeNorm = normalizeKey(activeTag);
        const rivalriesMap = state.rivalriesByPlayer || {};

        let chosenEntry = null;
        let isPersonal = false;

        for (const [key, val] of Object.entries(rivalriesMap)) {
            if (activeNorm && (normalizeKey(key) === activeNorm || normalizeKey(val?.gamertag) === activeNorm)) {
                chosenEntry = val;
                isPersonal = true;
                break;
            }
        }
        if (!chosenEntry) {
            const entries = Object.values(rivalriesMap).filter(v => v && (v.bestDuo || v.nemesis));
            if (entries.length > 0) chosenEntry = entries[0];
        }

        if (duoEl) {
            const duo = chosenEntry?.bestDuo || null;
            if (duo && duo.partner) {
                const wr = Number.isFinite(Number(duo.winRate)) ? Math.round(Number(duo.winRate)) : 0;
                const wins = Number(duo.wins) || 0;
                duoEl.innerHTML = `
                    <div class="text-[10px] font-orbitron font-bold text-cyan-300 uppercase flex items-center justify-between">
                        <span><i class="fa-solid fa-handshake mr-1"></i>MEJOR COMPAÑERO</span>
                        <span class="text-[9px] text-slate-400">${isPersonal ? 'TÚ' : 'COMUNIDAD'}</span>
                    </div>
                    <div class="font-orbitron font-black text-sm text-white truncate mt-1">${escapeHtml(duo.partner)}</div>
                    <div class="flex items-center justify-between text-[11px] mt-1">
                        <span class="text-emerald-300 font-orbitron font-bold">${wins}V juntos · ${wr}% WR</span>
                    </div>
                `;
            } else {
                duoEl.innerHTML = `
                    <div class="text-[10px] font-orbitron font-bold text-cyan-300 uppercase"><i class="fa-solid fa-handshake mr-1"></i>MEJOR COMPAÑERO</div>
                    <div class="text-[11px] text-slate-400 mt-1.5 leading-snug">Registra partidas 4v4 para descubrir con quién ganas más.</div>
                `;
            }
        }

        if (nemesisEl) {
            const nem = chosenEntry?.nemesis || null;
            if (nem && (nem.opponent || nem.rival)) {
                const rivalName = nem.opponent || nem.rival;
                const wins = Number(nem.wins) || 0;
                const losses = Number(nem.losses) || 0;
                const record = nem.record || `${wins}-${losses}`;
                nemesisEl.innerHTML = `
                    <div class="text-[10px] font-orbitron font-bold text-rose-300 uppercase flex items-center justify-between">
                        <span><i class="fa-solid fa-skull-crossbones mr-1"></i>TU NÉMESIS</span>
                        <span class="text-[9px] text-slate-400">${isPersonal ? 'TÚ' : 'COMUNIDAD'}</span>
                    </div>
                    <div class="font-orbitron font-black text-sm text-white truncate mt-1">${escapeHtml(rivalName)}</div>
                    <div class="flex items-center justify-between text-[11px] mt-1">
                        <span class="text-rose-300 font-orbitron font-bold">${losses}D · ${escapeHtml(record)}</span>
                        <span class="text-slate-400">En contra</span>
                    </div>
                `;
            } else {
                nemesisEl.innerHTML = `
                    <div class="text-[10px] font-orbitron font-bold text-rose-300 uppercase"><i class="fa-solid fa-skull-crossbones mr-1"></i>TU NÉMESIS</div>
                    <div class="text-[11px] text-slate-400 mt-1.5 leading-snug">Aquí aparecerá el rival contra el que más has perdido.</div>
                `;
            }
        }
    }

    // ========================================================================
    // 4. HISTORIAL COACH IA (GRÁFICA SVG DE EVOLUCIÓN K/D)
    // ========================================================================
    function renderCoachHistorySparkline() {
        const badgeEl = document.getElementById('coachHistoryDeltaBadge');
        const chartEl = document.getElementById('coachHistorySparkline');
        if (!chartEl) return;

        const history = Array.isArray(state.profile?.coachHistory)
            ? state.profile.coachHistory.filter(h => h && Number.isFinite(Number(h.kd)))
            : [];

        if (!state.user) {
            if (badgeEl) {
                badgeEl.textContent = 'Opcional con Google';
                badgeEl.className = 'px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/40 text-cyan-200 font-orbitron font-bold text-[10px]';
            }
            chartEl.innerHTML = `
                <div class="flex flex-col sm:flex-row items-center justify-between gap-3 p-2.5 rounded-lg bg-[#041020] border border-cyan-500/20">
                    <div class="text-[11px] text-slate-300 leading-snug">
                        <i class="fa-solid fa-chart-line text-cyan-400 mr-1"></i>
                        Inicia sesión con Google para guardar automáticamente tus últimos 10 análisis de <strong>Coach IA</strong> y ver tu curva de K/D.
                    </div>
                    <button type="button" id="coachHistorySignInCta"
                        class="ek-btn shrink-0 px-2.5 py-1.5 rounded-lg bg-[#05162b] hover:bg-cyan-500/20 border border-cyan-400/50 text-cyan-200 font-orbitron font-bold text-[10px] uppercase">
                        <i class="fa-brands fa-google text-amber-300 mr-1"></i>Activar
                    </button>
                </div>
            `;
            const cta = document.getElementById('coachHistorySignInCta');
            if (cta) cta.addEventListener('click', triggerGoogleSignIn);
            return;
        }

        if (history.length === 0) {
            if (badgeEl) {
                badgeEl.textContent = '0 registros';
                badgeEl.className = 'px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300 font-orbitron font-bold text-[10px]';
            }
            chartEl.innerHTML = `
                <div class="flex flex-col sm:flex-row items-center justify-between gap-2.5 p-2.5 rounded-lg bg-[#041020] border border-cyan-500/20">
                    <div class="text-[11px] text-slate-300">
                        ¡Listo! Cada vez que ejecutes un análisis en <strong>Coach IA</strong> guardaremos tu K/D aquí automáticamente.
                    </div>
                    <button type="button" id="coachHistoryOpenCoachBtn"
                        class="ek-btn shrink-0 px-2.5 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-black font-orbitron font-black text-[10px] uppercase">
                        Abrir Coach IA
                    </button>
                </div>
            `;
            const btn = document.getElementById('coachHistoryOpenCoachBtn');
            if (btn) {
                btn.addEventListener('click', () => {
                    if (typeof window.openCoachIAModal === 'function') {
                        window.openCoachIAModal(state.profile?.gamertag || '');
                    }
                });
            }
            return;
        }

        const values = history.map(h => Number(h.kd));
        const firstKd = values[0];
        const lastKd = values[values.length - 1];
        const delta = Number((lastKd - firstKd).toFixed(2));

        if (badgeEl) {
            if (values.length === 1) {
                badgeEl.textContent = `${lastKd.toFixed(2)} K/D`;
                badgeEl.className = 'px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/45 text-cyan-200 font-orbitron font-bold text-[10px]';
            } else {
                const positive = delta >= 0;
                badgeEl.textContent = `${positive ? '+' : ''}${delta.toFixed(2)} K/D`;
                badgeEl.className = positive
                    ? 'px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/50 text-emerald-300 font-orbitron font-bold text-[10px]'
                    : 'px-2 py-0.5 rounded bg-rose-500/20 border border-rose-400/50 text-rose-300 font-orbitron font-bold text-[10px]';
            }
        }

        // Construir SVG sparkline limpia
        const W = 320;
        const H = 88;
        const padX = 18;
        const padY = 14;
        const minVal = Math.min(...values) - 0.08;
        const maxVal = Math.max(...values) + 0.08;
        const range = Math.max(0.2, maxVal - minVal);

        const coords = values.map((v, i) => {
            const x = values.length === 1
                ? W / 2
                : padX + (i / (values.length - 1)) * (W - padX * 2);
            const y = H - padY - ((v - minVal) / range) * (H - padY * 2);
            return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), v, item: history[i] };
        });

        const polylinePts = coords.map(c => `${c.x},${c.y}`).join(' ');
        const areaPts = coords.length > 1
            ? `${coords[0].x},${H - padY} ${polylinePts} ${coords[coords.length - 1].x},${H - padY}`
            : '';

        const dotsSvg = coords.map((c, idx) => {
            const isLast = idx === coords.length - 1;
            return `<circle cx="${c.x}" cy="${c.y}" r="${isLast ? 4.5 : 3}" fill="${isLast ? '#fbbf24' : '#00e5ff'}" stroke="#041020" stroke-width="1.5">
                <title>${escapeHtml(c.item.dateLabel || '')}: ${c.v.toFixed(2)} K/D</title>
            </circle>`;
        }).join('');

        const firstLbl = escapeHtml(history[0].dateLabel || 'Inicio');
        const lastLbl = escapeHtml(history[history.length - 1].dateLabel || 'Hoy');

        chartEl.innerHTML = `
            <div class="rounded-lg bg-[#041020] border border-cyan-500/25 p-2">
                <svg viewBox="0 0 ${W} ${H}" class="w-full h-20 overflow-visible" role="img" aria-label="Evolución de K/D en Coach IA">
                    <defs>
                        <linearGradient id="haloKdSparkGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stop-color="#00e5ff" stop-opacity="0.32" />
                            <stop offset="100%" stop-color="#00e5ff" stop-opacity="0.02" />
                        </linearGradient>
                    </defs>
                    <line x1="${padX}" y1="${H - padY}" x2="${W - padX}" y2="${H - padY}" stroke="rgba(148,163,184,0.2)" stroke-dasharray="3 3" />
                    ${areaPts ? `<polygon points="${areaPts}" fill="url(#haloKdSparkGrad)" />` : ''}
                    ${coords.length > 1 ? `<polyline fill="none" stroke="#00e5ff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" points="${polylinePts}" />` : ''}
                    ${dotsSvg}
                </svg>
                <div class="flex items-center justify-between text-[10px] text-slate-400 px-1">
                    <span>${firstLbl} (${firstKd.toFixed(2)})</span>
                    <span class="text-amber-300 font-orbitron font-bold">Último: ${lastKd.toFixed(2)} K/D</span>
                    <span>${lastLbl}</span>
                </div>
            </div>
        `;
    }

    async function saveCoachSnapshot(snapshot) {
        if (!state.user || !snapshot) return;
        const kdNum = Number(snapshot.kd);
        if (!Number.isFinite(kdNum) || kdNum <= 0) return;

        const gamertag = String(snapshot.gamertag || state.profile?.gamertag || '').trim();
        const dedupKey = `${normalizeKey(gamertag)}_${kdNum.toFixed(2)}_${snapshot.rank || ''}`;
        if (dedupKey === state.lastCoachSaveKey && (Date.now() - state.lastCoachSaveAt) < 10000) {
            return;
        }
        state.lastCoachSaveKey = dedupKey;
        state.lastCoachSaveAt = Date.now();

        const now = new Date();
        const dateLabel = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}`;

        try {
            const { ok, data } = await apiJson('/api/auth-google', {
                method: 'POST',
                body: JSON.stringify({
                    action: 'save_coach_history',
                    dateLabel,
                    createdAt: now.toISOString(),
                    kd: Number(kdNum.toFixed(2)),
                    accuracy: Number.isFinite(Number(snapshot.accuracy)) ? Number(snapshot.accuracy) : null,
                    damage: Number.isFinite(Number(snapshot.damage)) ? Math.round(Number(snapshot.damage)) : null,
                    rank: String(snapshot.rank || '').slice(0, 8),
                    gamertag
                })
            });
            if (ok && data?.ok) {
                if (data.profile) {
                    state.profile = data.profile;
                } else if (Array.isArray(data.coachHistory)) {
                    state.profile = { ...(state.profile || {}), coachHistory: data.coachHistory };
                }
                renderCoachHistorySparkline();
            }
        } catch (e) {}
    }

    // ========================================================================
    // 5. CLIP DE LA SEMANA + SUBIR CLIP + VOTAR
    // ========================================================================
    function renderClipOfTheWeek() {
        const container = document.getElementById('clipOfWeekContainer');
        if (!container) return;

        const clips = Array.isArray(state.clips) ? state.clips : [];

        if (clips.length === 0) {
            container.innerHTML = `
                <div class="p-3.5 rounded-lg bg-[#041020] border border-cyan-500/25 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                    <div class="space-y-1">
                        <div class="font-orbitron font-bold text-xs text-white">Sin clips esta semana todavía</div>
                        <p class="text-[11px] text-slate-400">Comparte tu mejor Overkill, Ninja o jugada de YouTube, Xbox, Medal o TikTok.</p>
                    </div>
                    <button type="button" data-open-clip-modal="1"
                        class="ek-btn shrink-0 px-3 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-black font-orbitron font-black text-[11px] uppercase">
                        <i class="fa-solid fa-clapperboard mr-1"></i>Subir Clip
                    </button>
                </div>
            `;
            wireClipButtons(container);
            return;
        }

        const topClip = clips[0];
        const safeUrl = sanitizeUrl(topClip.url);
        const platform = detectPlatformLabel(safeUrl, topClip.platform);
        const votes = Number(topClip.votes) || 0;
        const clipId = String(topClip.id || '');
        const runnersUp = clips.slice(1, 3);

        const runnersHtml = runnersUp.map(c => {
            const cUrl = sanitizeUrl(c.url);
            const cVotes = Number(c.votes) || 0;
            return `
                <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#041020]/90 border border-slate-800 text-xs">
                    <div class="min-w-0">
                        <a href="${escapeHtml(cUrl || '#')}" target="_blank" rel="noopener noreferrer" class="font-bold text-slate-200 hover:text-cyan-300 truncate block">${escapeHtml(c.title || 'Clip Spartan')}</a>
                        <span class="text-[10px] text-slate-400">por ${escapeHtml(c.gamertag || 'Spartan')}</span>
                    </div>
                    <button type="button" data-vote-clip="${escapeHtml(c.id || '')}"
                        class="ek-btn shrink-0 px-2 py-1 rounded bg-[#05162b] hover:bg-amber-400/20 border border-amber-400/40 text-amber-300 font-orbitron font-bold text-[10px]">
                        <i class="fa-solid fa-fire mr-1"></i>${cVotes}
                    </button>
                </div>
            `;
        }).join('');

        container.innerHTML = `
            <div class="space-y-2.5">
                <div class="p-3 rounded-lg bg-[#041020] border border-amber-400/45 shadow-[0_0_16px_rgba(251,191,36,0.1)] space-y-2.5">
                    <div class="flex items-start justify-between gap-2">
                        <div class="min-w-0">
                            <div class="flex items-center gap-1.5 mb-1">
                                <span class="px-1.5 py-0.5 rounded bg-amber-400/20 border border-amber-400/50 text-amber-300 font-orbitron font-black text-[9px]">#1 DESTACADO</span>
                                <span class="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/40 text-cyan-200 font-orbitron font-bold text-[9px]">${escapeHtml(platform)}</span>
                            </div>
                            <div class="font-orbitron font-bold text-sm text-white leading-snug break-words">${escapeHtml(topClip.title || 'Jugada de la Semana')}</div>
                            <div class="text-[11px] text-slate-400 mt-0.5">Spartan: <strong class="text-cyan-200">${escapeHtml(topClip.gamertag || 'Spartan')}</strong></div>
                        </div>
                        ${safeUrl ? `
                        <a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer"
                            class="ek-btn shrink-0 px-2.5 py-1.5 rounded-lg bg-[#05162b] hover:bg-cyan-500/20 border border-cyan-400/50 text-cyan-200 font-orbitron font-bold text-[10px] uppercase">
                            Ver Clip <i class="fa-solid fa-arrow-up-right-from-square ml-1"></i>
                        </a>` : ''}
                    </div>
                    <div class="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-800/80">
                        <button type="button" data-vote-clip="${escapeHtml(clipId)}" ${(state.busyVoteId === clipId || topClip.hasVoted) ? 'disabled' : ''}
                            class="ek-btn px-3 py-1.5 rounded-lg ${topClip.hasVoted ? 'bg-emerald-500/20 border border-emerald-400/50 text-emerald-300 cursor-default' : 'bg-amber-400 hover:bg-amber-300 text-black'} font-orbitron font-black text-[11px] uppercase">
                            <i class="fa-solid ${topClip.hasVoted ? 'fa-check' : 'fa-fire'} mr-1"></i>${topClip.hasVoted ? `Votado (${votes})` : `Votar Clip (${votes})`}
                        </button>
                        <button type="button" data-open-clip-modal="1"
                            class="ek-btn px-2.5 py-1.5 rounded-lg bg-[#05162b] hover:bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 font-orbitron font-bold text-[10px] uppercase">
                            <i class="fa-solid fa-plus mr-1"></i>Subir Clip
                        </button>
                    </div>
                </div>
                ${runnersHtml ? `<div class="space-y-1.5">${runnersHtml}</div>` : ''}
            </div>
        `;
        wireClipButtons(container);
    }

    function wireClipButtons(container) {
        container.querySelectorAll('[data-open-clip-modal]').forEach(btn => {
            btn.addEventListener('click', openSubmitClipModal);
        });
        container.querySelectorAll('[data-vote-clip]').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.getAttribute('data-vote-clip');
                if (id) voteCommunityClip(id);
            });
        });
    }

    function openSubmitClipModal() {
        const modal = document.getElementById('submitClipModal');
        if (!modal) return;
        const tagInp = document.getElementById('clipTagInput');
        if (tagInp && !tagInp.value) {
            tagInp.value = getActiveGamertag() || '';
        }
        if (tagInp) populateRosterDatalist(tagInp, 'haloCommunityRosterDatalist');
        modal.classList.remove('hidden');
        modal.classList.add('flex');
    }

    async function submitCommunityClip(evt) {
        if (evt && typeof evt.preventDefault === 'function') evt.preventDefault();
        const title = String(document.getElementById('clipTitleInput')?.value || '').trim();
        const url = String(document.getElementById('clipUrlInput')?.value || '').trim();
        const gamertag = String(document.getElementById('clipTagInput')?.value || getActiveGamertag() || '').trim();

        if (!title || title.length < 3) {
            notify('Escribe un título corto para tu clip.');
            return;
        }
        if (!sanitizeUrl(url)) {
            notify('Pega un enlace válido (https://) de YouTube, Xbox, Medal o TikTok.');
            return;
        }
        if (!gamertag) {
            notify('Indica el Gamertag del autor del clip.');
            return;
        }

        const { ok, data } = await apiJson('/api/community-hub', {
            method: 'POST',
            body: JSON.stringify({
                action: 'submit_clip',
                gamertag,
                title,
                url,
                platform: detectPlatformLabel(url)
            })
        });

        if (!ok || !data?.ok) {
            notify(data?.error || 'No se pudo subir el clip. Revisa el enlace (YouTube, Xbox, Medal o TikTok).');
            return;
        }

        if (Array.isArray(data.clips)) {
            state.clips = data.clips;
        } else {
            await refreshHubOnly();
        }
        const titleEl = document.getElementById('clipTitleInput');
        const urlEl = document.getElementById('clipUrlInput');
        if (titleEl) titleEl.value = '';
        if (urlEl) urlEl.value = '';
        closeCommunityModal('submitClipModal');
        renderClipOfTheWeek();
        notify('🎬 ¡Clip publicado en el Hub Comunidad!');
    }

    async function voteCommunityClip(clipId) {
        if (!clipId || state.busyVoteId) return;
        state.busyVoteId = clipId;
        renderClipOfTheWeek();

        const { ok, data } = await apiJson('/api/community-hub', {
            method: 'POST',
            body: JSON.stringify({ action: 'vote_clip', clipId })
        });

        state.busyVoteId = null;

        if (!ok || !data?.ok) {
            notify(data?.error || 'Ya votaste por este clip o no se pudo registrar el voto.');
            renderClipOfTheWeek();
            return;
        }

        if (Array.isArray(data.clips)) {
            state.clips = data.clips;
        } else {
            await refreshHubOnly();
        }
        renderClipOfTheWeek();
        notify('🔥 ¡Voto registrado para el Clip de la Semana!');
    }

    // ========================================================================
    // 6. RESUMEN DE PARTIDA • TARJETA MVP DE LA NOCHE (CANVAS 1080x1350)
    // ========================================================================
    function renderLatestMatchRecap() {
        const container = document.getElementById('latestMatchRecapCard');
        if (!container) return;

        const latest = Array.isArray(state.recentMatches) && state.recentMatches.length > 0
            ? state.recentMatches[0]
            : null;

        if (!latest) {
            container.innerHTML = `
                <div class="p-3.5 rounded-lg bg-[#041020] border border-cyan-500/25 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                    <div class="space-y-1">
                        <div class="font-orbitron font-bold text-xs text-white">Sin partidas cerradas todavía</div>
                        <p class="text-[11px] text-slate-400">Registra el marcador Eagle vs Cobra y el MVP para generar la tarjeta 1080×1350 lista para WhatsApp y Discord.</p>
                    </div>
                    <button type="button" data-open-match-modal="1"
                        class="ek-btn shrink-0 px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-black font-orbitron font-black text-[11px] uppercase">
                        <i class="fa-solid fa-trophy mr-1"></i>Registrar Partida
                    </button>
                </div>
            `;
            wireMatchButtons(container);
            return;
        }

        const scoreE = Number(latest.scoreEagle) || 0;
        const scoreC = Number(latest.scoreCobra) || 0;
        const winner = latest.winner || (scoreE >= scoreC ? 'eagle' : 'cobra');
        const mapName = latest.mapName || 'Serie Final del Match';
        const mvp = latest.mvpGamertag || latest.mvp || 'Por definir';
        const matchCode = cleanMatchCode(latest.matchCode);
        const eagleList = Array.isArray(latest.teamEagle) ? latest.teamEagle.join(', ') : '';
        const cobraList = Array.isArray(latest.teamCobra) ? latest.teamCobra.join(', ') : '';

        container.innerHTML = `
            <div class="p-3 rounded-lg bg-[#041020] border border-cyan-400/40 space-y-2.5">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <span class="text-[10px] font-orbitron font-bold text-cyan-300 uppercase flex items-center gap-1.5">
                        ${matchCode ? `<span class="px-1.5 py-0.5 rounded bg-cyan-500/20 border border-cyan-400/50 text-cyan-200 font-black">FINAL DEL MATCH #${escapeHtml(matchCode)}</span>` : '<span class="px-1.5 py-0.5 rounded bg-cyan-500/20 border border-cyan-400/50 text-cyan-200 font-black">RESULTADO FINAL DEL MATCH</span>'}
                        <span><i class="fa-solid fa-trophy mr-1"></i>${escapeHtml(mapName)}</span>
                    </span>
                    <span class="px-2 py-0.5 rounded bg-amber-400/20 border border-amber-400/50 text-amber-300 font-orbitron font-black text-[10px]">
                        <i class="fa-solid fa-crown mr-1"></i>MVP: ${escapeHtml(mvp)}
                    </span>
                </div>

                <div class="grid grid-cols-3 items-center gap-2 py-2 px-3 rounded-lg bg-[#05162b] border border-slate-800 text-center">
                    <div>
                        <div class="font-orbitron font-black text-[11px] ${winner === 'eagle' ? 'text-cyan-300' : 'text-slate-400'}">AZUL (EAGLE)</div>
                        <div class="font-orbitron font-black text-2xl text-white">${scoreE}</div>
                    </div>
                    <div class="font-orbitron font-black text-xs text-slate-500">VS</div>
                    <div>
                        <div class="font-orbitron font-black text-[11px] ${winner === 'cobra' ? 'text-rose-300' : 'text-slate-400'}">ROJO (COBRA)</div>
                        <div class="font-orbitron font-black text-2xl text-white">${scoreC}</div>
                    </div>
                </div>

                ${(eagleList || cobraList) ? `
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[10px] text-slate-300">
                    ${eagleList ? `<div class="truncate"><strong class="text-cyan-300">Eagle:</strong> ${escapeHtml(eagleList)}</div>` : ''}
                    ${cobraList ? `<div class="truncate"><strong class="text-rose-300">Cobra:</strong> ${escapeHtml(cobraList)}</div>` : ''}
                </div>` : ''}

                <div class="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-slate-800/80">
                    <div class="flex flex-wrap items-center gap-1.5">
                        <button type="button" data-share-mvp-card="1"
                            class="ek-btn px-2.5 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-black font-orbitron font-black text-[10px] uppercase">
                            <i class="fa-solid fa-image mr-1"></i>Tarjeta MVP
                        </button>
                        <button type="button" data-share-mvp-wa="1"
                            class="ek-btn px-2.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/50 text-emerald-300 font-orbitron font-bold text-[10px] uppercase">
                            <i class="fa-brands fa-whatsapp mr-1"></i>WhatsApp
                        </button>
                        <button type="button" data-share-mvp-dc="1"
                            class="ek-btn px-2.5 py-1.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/50 text-indigo-200 font-orbitron font-bold text-[10px] uppercase">
                            <i class="fa-brands fa-discord mr-1"></i>Discord
                        </button>
                    </div>
                    <button type="button" data-open-match-modal="1"
                        class="ek-btn px-2.5 py-1.5 rounded-lg bg-[#05162b] hover:bg-amber-400/20 border border-amber-400/40 text-amber-300 font-orbitron font-bold text-[10px] uppercase">
                        <i class="fa-solid fa-plus mr-1"></i>Registrar
                    </button>
                </div>
            </div>
        `;
        wireMatchButtons(container);
    }

    function wireMatchButtons(container) {
        container.querySelectorAll('[data-open-match-modal]').forEach(btn => {
            btn.addEventListener('click', openLogMatchModal);
        });
        container.querySelectorAll('[data-share-mvp-card]').forEach(btn => {
            btn.addEventListener('click', shareMvpMatchCard);
        });
        container.querySelectorAll('[data-share-mvp-wa]').forEach(btn => {
            btn.addEventListener('click', copyMvpRecapForWhatsApp);
        });
        container.querySelectorAll('[data-share-mvp-dc]').forEach(btn => {
            btn.addEventListener('click', copyMvpRecapForDiscord);
        });
    }

    function cleanMatchCode(raw) {
        const digits = String(raw ?? '').replace(/[^0-9]/g, '');
        return /^\d{4}$/.test(digits) ? digits : '';
    }

    async function registerGeneratedMatch(matchData) {
        if (!matchData || typeof matchData !== 'object') return false;
        const matchCode = cleanMatchCode(matchData.code || matchData.matchCode);
        if (!matchCode) return false;
        if (state.registeredMatchCodes.has(matchCode)) return true;

        const teamEagle = Array.isArray(matchData.eagle)
            ? matchData.eagle.map(p => String(p?.name || p || '').trim()).filter(Boolean)
            : (Array.isArray(matchData.teamEagle) ? matchData.teamEagle.map(p => String(p?.name || p || '').trim()).filter(Boolean) : []);
        const teamCobra = Array.isArray(matchData.cobra)
            ? matchData.cobra.map(p => String(p?.name || p || '').trim()).filter(Boolean)
            : (Array.isArray(matchData.teamCobra) ? matchData.teamCobra.map(p => String(p?.name || p || '').trim()).filter(Boolean) : []);

        if (teamEagle.length === 0 && teamCobra.length === 0) return false;

        state.registeredMatchCodes.add(matchCode);
        const mode = matchData.mode || `${teamEagle.length}v${teamCobra.length}`;
        try {
            const { ok } = await apiJson('/api/community-hub', {
                method: 'POST',
                body: JSON.stringify({
                    action: 'register_generated_match',
                    matchCode,
                    teamEagle,
                    teamCobra,
                    mode
                })
            });
            if (!ok) state.registeredMatchCodes.delete(matchCode);
            return ok;
        } catch (e) {
            state.registeredMatchCodes.delete(matchCode);
            return false;
        }
    }

    function renderMatchLookupStatus(type, htmlMsg) {
        const statusEl = document.getElementById('matchCodeLookupStatus');
        if (!statusEl) return;
        const clsMap = {
            idle: 'text-[11px] text-slate-400',
            loading: 'text-[11px] text-cyan-300',
            ok: 'text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-400/35 rounded-lg p-2',
            warn: 'text-[11px] text-amber-300 bg-amber-500/10 border border-amber-400/35 rounded-lg p-2',
            error: 'text-[11px] text-rose-300 bg-rose-500/10 border border-rose-400/35 rounded-lg p-2'
        };
        statusEl.className = clsMap[type] || clsMap.idle;
        statusEl.innerHTML = htmlMsg;
    }

    function setLogMatchSubmitEnabled(enabled) {
        const btn = document.getElementById('logMatchSubmitBtn');
        if (!btn) return;
        btn.disabled = !enabled;
        btn.classList.toggle('opacity-50', !enabled);
        btn.classList.toggle('cursor-not-allowed', !enabled);
    }

    function populateMatchMvpSelect(eagleNames, cobraNames) {
        const sel = document.getElementById('matchMvpSelect');
        const all = [...(eagleNames || []), ...(cobraNames || [])].filter(Boolean);
        if (sel) {
            const opts = ['<option value="">Sin MVP / Opcional</option>'].concat(
                all.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`)
            );
            sel.innerHTML = opts.join('');
        }
        const mvpInp = document.getElementById('matchMvpInput');
        if (mvpInp && all.length > 0) {
            let dl = document.getElementById('haloMatchMvpDatalist');
            if (!dl) {
                dl = document.createElement('datalist');
                dl.id = 'haloMatchMvpDatalist';
                document.body.appendChild(dl);
            }
            dl.innerHTML = all.map(n => `<option value="${escapeHtml(n)}"></option>`).join('');
            mvpInp.setAttribute('list', 'haloMatchMvpDatalist');
        }
    }

    function renderLogMatchTeamsPreview(matchObj) {
        const box = document.getElementById('logMatchTeamsPreview');
        if (!box) return { isParticipant: false, inEagle: false, inCobra: false };
        if (!matchObj) {
            box.classList.add('hidden');
            box.innerHTML = '';
            return { isParticipant: false, inEagle: false, inCobra: false };
        }

        const eagleNames = Array.isArray(matchObj.teamEagle) ? matchObj.teamEagle : [];
        const cobraNames = Array.isArray(matchObj.teamCobra) ? matchObj.teamCobra : [];
        const myTag = String(state.profile?.gamertag || '').trim();
        const myNorm = normalizeKey(myTag);

        const inEagle = Boolean(myNorm && eagleNames.some(n => normalizeKey(n) === myNorm));
        const inCobra = Boolean(myNorm && cobraNames.some(n => normalizeKey(n) === myNorm));
        const isParticipant = inEagle || inCobra;

        const renderTeamList = (names, isBlue) => {
            if (!names.length) return '<div class="text-[11px] text-slate-500">Sin jugadores</div>';
            return names.map(name => {
                const isMe = Boolean(myNorm && normalizeKey(name) === myNorm);
                return `
                    <div class="flex items-center justify-between gap-1.5 px-2 py-1 rounded ${isMe ? (isBlue ? 'bg-cyan-500/20 border border-cyan-400/60' : 'bg-rose-500/20 border border-rose-400/60') : 'bg-[#030b16] border border-slate-800/80'} text-xs">
                        <span class="font-bold text-white truncate">${escapeHtml(name)}</span>
                        ${isMe ? '<span class="px-1.5 py-0.5 rounded bg-amber-400 text-black font-orbitron font-black text-[9px] shrink-0">TÚ</span>' : ''}
                    </div>
                `;
            }).join('');
        };

        box.innerHTML = `
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div class="p-2.5 rounded-lg bg-[#041428] border border-cyan-400/50 space-y-1.5">
                    <div class="font-orbitron font-black text-[11px] text-cyan-300 uppercase flex items-center justify-between">
                        <span><i class="fa-solid fa-shield mr-1"></i>EQUIPO AZUL (EAGLE)</span>
                        <span class="text-[10px] text-cyan-200/70">${eagleNames.length}</span>
                    </div>
                    <div class="space-y-1">${renderTeamList(eagleNames, true)}</div>
                </div>
                <div class="p-2.5 rounded-lg bg-[#1a0912] border border-rose-400/50 space-y-1.5">
                    <div class="font-orbitron font-black text-[11px] text-rose-300 uppercase flex items-center justify-between">
                        <span><i class="fa-solid fa-fire mr-1"></i>EQUIPO ROJO (COBRA)</span>
                        <span class="text-[10px] text-rose-200/70">${cobraNames.length}</span>
                    </div>
                    <div class="space-y-1">${renderTeamList(cobraNames, false)}</div>
                </div>
            </div>
            ${!isParticipant && myTag ? `
            <div class="mt-2 p-2 rounded-lg bg-rose-500/15 border border-rose-400/50 text-[11px] text-rose-200 font-semibold">
                <i class="fa-solid fa-ban mr-1 text-rose-400"></i>
                Tu Gamertag (<strong>${escapeHtml(myTag)}</strong>) no aparece en este Match. Solo un jugador participante de Equipo Azul o Equipo Rojo puede registrar su resultado.
            </div>` : ''}
        `;
        box.classList.remove('hidden');
        return { isParticipant, inEagle, inCobra };
    }

    async function lookupGeneratedMatchCode(rawCode) {
        const codeInp = document.getElementById('matchCodeInput');
        const matchCode = cleanMatchCode(rawCode !== undefined ? rawCode : codeInp?.value);
        if (!matchCode) {
            state.lookedUpMatch = null;
            renderLogMatchTeamsPreview(null);
            populateMatchMvpSelect([], []);
            setLogMatchSubmitEnabled(false);
            renderMatchLookupStatus('warn', 'Escribe el ID numérico de 4 dígitos generado en el Balanceador (ej: <strong>4827</strong>).');
            return null;
        }

        setLogMatchSubmitEnabled(false);
        renderMatchLookupStatus('loading', `<i class="fa-solid fa-spinner fa-spin mr-1"></i>Buscando MATCH #${escapeHtml(matchCode)}...`);
        const { ok, data } = await apiJson(`/api/community-hub?lookupMatch=${encodeURIComponent(matchCode)}`, { method: 'GET' });

        if (!ok || !data?.ok || !data.match) {
            state.lookedUpMatch = null;
            renderLogMatchTeamsPreview(null);
            populateMatchMvpSelect([], []);
            setLogMatchSubmitEnabled(false);
            renderMatchLookupStatus('error', `❌ El ID <strong>#${escapeHtml(matchCode)}</strong> no existe. Genera primero las escuadras en el Balanceador.`);
            return null;
        }

        const m = data.match;
        state.lookedUpMatch = m;
        const eagleNames = Array.isArray(m.teamEagle) ? m.teamEagle : [];
        const cobraNames = Array.isArray(m.teamCobra) ? m.teamCobra : [];

        populateMatchMvpSelect(eagleNames, cobraNames);
        const { isParticipant, inEagle } = renderLogMatchTeamsPreview(m);

        if (m.logged) {
            setLogMatchSubmitEnabled(false);
            renderMatchLookupStatus('warn', `⚠️ La partida <strong>MATCH #${escapeHtml(matchCode)}</strong> ya fue registrada anteriormente.`);
            return m;
        }

        if (!isParticipant) {
            setLogMatchSubmitEnabled(false);
            renderMatchLookupStatus('error', `🚫 Solo un jugador que participó en el <strong>MATCH #${escapeHtml(matchCode)}</strong> (Equipo Azul o Equipo Rojo) puede registrar su resultado.`);
            return m;
        }

        setLogMatchSubmitEnabled(true);
        renderMatchLookupStatus(
            'ok',
            `✅ <strong>MATCH #${escapeHtml(matchCode)}</strong> verificado — Participas en <strong>${inEagle ? 'Equipo Azul' : 'Equipo Rojo'}</strong>. Ingresa el marcador final.`
        );
        return m;
    }

    // ========================================================================
    // MODO TORNEO (TRN-XXXX) EN #logMatchModal — MVP POR PARTIDA DE TORNEO
    // ========================================================================
    function cleanTournamentId(raw) {
        const str = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
        if (!str) return '';
        if (/^TRN-[A-Z0-9]{3,8}$/.test(str)) return str;
        if (/^\d{4}$/.test(str)) return `TRN-${str}`;
        const stripped = str.replace(/^#/, '');
        if (/^\d{4}$/.test(stripped)) return `TRN-${stripped}`;
        return '';
    }

    function setTrnMvpSubmitEnabled(enabled) {
        const btn = document.getElementById('trnMvpSubmitBtn');
        if (!btn) return;
        btn.disabled = !enabled;
        btn.classList.toggle('opacity-50', !enabled);
        btn.classList.toggle('cursor-not-allowed', !enabled);
    }

    function renderTrnMvpStatus(type, htmlMsg) {
        const el = document.getElementById('trnMvpLookupStatus');
        if (!el) return;
        const clsMap = {
            idle: 'text-[11px] text-slate-400',
            loading: 'text-[11px] text-cyan-300',
            ok: 'text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-400/35 rounded-lg p-2',
            warn: 'text-[11px] text-amber-300 bg-amber-500/10 border border-amber-400/35 rounded-lg p-2',
            error: 'text-[11px] text-rose-300 bg-rose-500/10 border border-rose-400/35 rounded-lg p-2'
        };
        el.className = clsMap[type] || clsMap.idle;
        el.innerHTML = htmlMsg;
    }

    function renderTrnMvpLeaderBox(topMvp, mvpRanking) {
        const box = document.getElementById('trnMvpLeaderBox');
        if (!box) return;
        const ranking = Array.isArray(mvpRanking) ? mvpRanking : [];
        if (!topMvp && ranking.length === 0) {
            box.classList.add('hidden');
            box.innerHTML = '';
            return;
        }
        const leader = topMvp || ranking[0];
        const runners = ranking.slice(1, 4).map(r =>
            `<span class="px-1.5 py-0.5 rounded bg-[#041020] border border-slate-700 text-slate-300 text-[10px]">${escapeHtml(r.gamertag)} (${Number(r.count) || 0})</span>`
        ).join('');
        box.innerHTML = `
            <div class="p-2.5 rounded-lg bg-amber-400/10 border border-amber-400/45 space-y-1.5">
                <div class="flex items-center justify-between gap-2">
                    <span class="text-[10px] font-orbitron font-bold text-amber-300 uppercase">
                        <i class="fa-solid fa-crown mr-1"></i>Líder MVP del Torneo
                    </span>
                    <span class="px-2 py-0.5 rounded bg-amber-400 text-black font-orbitron font-black text-[10px]">
                        ${Number(leader.count) || 0} ${Number(leader.count) === 1 ? 'mención' : 'menciones'}
                    </span>
                </div>
                <div class="font-orbitron font-black text-sm text-white">${escapeHtml(leader.gamertag)}</div>
                ${runners ? `<div class="flex flex-wrap items-center gap-1 pt-1 border-t border-amber-400/20">${runners}</div>` : ''}
            </div>
        `;
        box.classList.remove('hidden');
    }

    function switchLogMatchMode(mode) {
        const target = mode === 'tournament' ? 'tournament' : 'match';
        const matchBtn = document.getElementById('logModeMatchBtn');
        const trnBtn = document.getElementById('logModeTournamentBtn');
        const matchPanel = document.getElementById('logModeMatchPanel');
        const trnPanel = document.getElementById('logModeTournamentPanel');

        const activeCls = ['bg-cyan-400/20', 'border-cyan-400', 'text-cyan-200'];
        const idleCls = ['bg-[#041020]', 'border-slate-700', 'text-slate-400'];

        if (matchBtn && trnBtn) {
            if (target === 'match') {
                matchBtn.classList.add(...activeCls);
                matchBtn.classList.remove(...idleCls);
                trnBtn.classList.add(...idleCls);
                trnBtn.classList.remove(...activeCls);
            } else {
                trnBtn.classList.add(...activeCls);
                trnBtn.classList.remove(...idleCls);
                matchBtn.classList.add(...idleCls);
                matchBtn.classList.remove(...activeCls);
            }
        }
        if (matchPanel && trnPanel) {
            matchPanel.classList.toggle('hidden', target !== 'match');
            trnPanel.classList.toggle('hidden', target !== 'tournament');
        }
    }

    async function lookupTournamentForMvp(rawId) {
        const inp = document.getElementById('trnMvpCodeInput');
        const trnId = cleanTournamentId(rawId !== undefined ? rawId : inp?.value);
        const sel = document.getElementById('trnMvpPlayerSelect');

        if (!trnId) {
            if (sel) sel.innerHTML = '<option value="">Busca un torneo primero</option>';
            renderTrnMvpLeaderBox(null, []);
            setTrnMvpSubmitEnabled(false);
            renderTrnMvpStatus('warn', 'Escribe el ID del torneo (ej: <strong>TRN-4821</strong> o los 4 dígitos).');
            return null;
        }
        if (inp) inp.value = trnId;

        setTrnMvpSubmitEnabled(false);
        renderTrnMvpStatus('loading', `<i class="fa-solid fa-spinner fa-spin mr-1"></i>Buscando torneo ${escapeHtml(trnId)}...`);
        const { ok, data } = await apiJson(`/api/community-hub?lookupTournament=${encodeURIComponent(trnId)}`, { method: 'GET' });

        if (!ok || !data?.ok || !data.tournament) {
            if (sel) sel.innerHTML = '<option value="">Torneo no encontrado</option>';
            renderTrnMvpLeaderBox(null, []);
            setTrnMvpSubmitEnabled(false);
            renderTrnMvpStatus('error', `❌ No se encontró el torneo <strong>${escapeHtml(trnId)}</strong>.`);
            return null;
        }

        const t = data.tournament;
        const players = Array.isArray(t.players) ? t.players : [];
        if (sel) {
            const opts = ['<option value="">Selecciona al MVP de esta partida</option>'].concat(
                players.map(p => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`)
            );
            sel.innerHTML = opts.join('');
        }

        renderTrnMvpLeaderBox(t.topMvp, t.mvpRanking);
        setTrnMvpSubmitEnabled(players.length > 0);
        renderTrnMvpStatus(
            'ok',
            `🏆 <strong>${escapeHtml(t.name || trnId)}</strong> (${escapeHtml(trnId)}) • ${players.length} Spartans inscritos.`
        );
        return t;
    }

    async function submitTournamentMvp(evt) {
        if (evt && typeof evt.preventDefault === 'function') evt.preventDefault();
        const trnId = cleanTournamentId(document.getElementById('trnMvpCodeInput')?.value);
        const matchLabel = String(document.getElementById('trnMvpMatchLabelInput')?.value || '').trim();
        const mvpGamertag = String(document.getElementById('trnMvpPlayerSelect')?.value || '').trim();

        if (!trnId) {
            notify('Ingresa un ID de torneo válido (ej: TRN-4821).');
            return;
        }
        if (!mvpGamertag) {
            notify('Selecciona al jugador MVP de esta partida.');
            return;
        }

        setTrnMvpSubmitEnabled(false);
        const { status, ok, data } = await apiJson('/api/community-hub', {
            method: 'POST',
            body: JSON.stringify({
                action: 'log_tournament_mvp',
                tournamentId: trnId,
                matchLabel,
                mvpGamertag
            })
        });
        setTrnMvpSubmitEnabled(true);

        if (!ok || !data?.ok) {
            if (status === 401 || data?.error === 'GOOGLE_AUTH_REQUIRED') {
                closeCommunityModal('logMatchModal');
                openGoogleWelcomeModal(data?.message || 'Inicia sesión con Google o Discord para registrar el MVP del torneo.');
                return;
            }
            if (status === 403 && data?.error === 'GAMERTAG_REQUIRED') {
                closeCommunityModal('logMatchModal');
                openSpartanClaimModal();
                notify(data?.message || 'Vincula tu Gamertag antes de registrar el MVP.');
                return;
            }
            const errMsg = data?.message || data?.error || 'No se pudo registrar el MVP del torneo.';
            notify(errMsg);
            renderTrnMvpStatus('error', escapeHtml(errMsg));
            return;
        }

        renderTrnMvpLeaderBox(data.topMvp, data.mvpRanking);
        const labelInp = document.getElementById('trnMvpMatchLabelInput');
        if (labelInp) labelInp.value = '';
        notify(`⭐ ¡MVP registrado en ${trnId}: ${mvpGamertag}!`);
    }

    function openLogMatchModal(initialMode) {
        requireGoogleForAction('registrar el resultado de una partida', async () => {
            const modal = document.getElementById('logMatchModal');
            if (!modal) return;

            state.lookedUpMatch = null;
            renderLogMatchTeamsPreview(null);
            populateMatchMvpSelect([], []);
            setLogMatchSubmitEnabled(false);
            const scoreEInp = document.getElementById('matchScoreEagle');
            const scoreCInp = document.getElementById('matchScoreCobra');
            if (scoreEInp) scoreEInp.value = '3';
            if (scoreCInp) scoreCInp.value = '2';
            switchLogMatchMode(initialMode === 'tournament' ? 'tournament' : 'match');

            modal.classList.remove('hidden');
            modal.classList.add('flex');

            const codeInp = document.getElementById('matchCodeInput');
            const activeCode = cleanMatchCode(window.currentMatchData?.code);
            if (codeInp && activeCode) {
                codeInp.value = activeCode;
                await registerGeneratedMatch(window.currentMatchData);
                await lookupGeneratedMatchCode(activeCode);
            } else if (codeInp && cleanMatchCode(codeInp.value)) {
                await lookupGeneratedMatchCode(codeInp.value);
            } else {
                renderMatchLookupStatus('idle', 'Ingresa el ID de 4 dígitos (MATCH #XXXX) generado en el Balanceador.');
            }
        });
    }

    async function submitCommunityMatch(evt) {
        if (evt && typeof evt.preventDefault === 'function') evt.preventDefault();
        const codeRaw = document.getElementById('matchCodeInput')?.value || '';
        const matchCode = cleanMatchCode(codeRaw);
        const scoreEagle = Number(document.getElementById('matchScoreEagle')?.value);
        const scoreCobra = Number(document.getElementById('matchScoreCobra')?.value);
        const mapName = String(document.getElementById('matchMapInput')?.value || '').trim();
        const mvpSelectEl = document.getElementById('matchMvpSelect');
        const mvpInputEl = document.getElementById('matchMvpInput');
        const mvpGamertag = String(mvpSelectEl ? mvpSelectEl.value : (mvpInputEl?.value || '')).trim();

        if (!matchCode) {
            notify('Ingresa un ID de partida válido de 4 dígitos (MATCH #XXXX).');
            renderMatchLookupStatus('error', '❌ El ID de partida (4 dígitos) es obligatorio.');
            return;
        }
        if (!Number.isFinite(scoreEagle) || !Number.isFinite(scoreCobra) || scoreEagle < 0 || scoreCobra < 0) {
            notify('Ingresa un resultado final de serie válido para Equipo Azul y Equipo Rojo (ej. 3 a 2, 3 a 1 o 3 a 0).');
            return;
        }
        if (scoreEagle === scoreCobra) {
            notify('El resultado final del Match no puede ser empate (ej. ingresa 3 a 2, 3 a 1 o 3 a 0).');
            renderMatchLookupStatus('warn', '⚠️ El resultado final del Match no puede terminar en empate.');
            return;
        }

        const { status, ok, data } = await apiJson('/api/community-hub', {
            method: 'POST',
            body: JSON.stringify({
                action: 'log_match',
                matchCode,
                scoreEagle,
                scoreCobra,
                mvpGamertag,
                mapName
            })
        });

        if (!ok || !data?.ok) {
            if (status === 401 || data?.error === 'GOOGLE_AUTH_REQUIRED') {
                const msg = data?.message || 'Inicia sesión con Google para registrar el resultado.';
                closeCommunityModal('logMatchModal');
                openGoogleWelcomeModal(msg);
                return;
            }
            if (status === 403 && data?.error === 'GAMERTAG_REQUIRED') {
                closeCommunityModal('logMatchModal');
                openSpartanClaimModal();
                notify(data?.message || 'Vincula tu Gamertag antes de registrar el resultado.');
                return;
            }
            const errMsg = data?.message || data?.error || 'No se pudo registrar la partida.';
            notify(errMsg);
            renderMatchLookupStatus(status === 409 ? 'warn' : 'error', escapeHtml(errMsg));
            if (status === 403 && data?.error === 'NOT_IN_MATCH') {
                setLogMatchSubmitEnabled(false);
            }
            return;
        }

        applyHubPayload(data);
        if (!data.recentMatches) await refreshHubOnly();
        state.lookedUpMatch = null;
        const codeInp = document.getElementById('matchCodeInput');
        if (codeInp) codeInp.value = '';
        renderLogMatchTeamsPreview(null);
        populateMatchMvpSelect([], []);
        setLogMatchSubmitEnabled(false);
        renderMatchLookupStatus('idle', '');
        closeCommunityModal('logMatchModal');
        renderSeasonAndRivalries();
        renderLatestMatchRecap();
        renderSpartanProfileModal();
        notify(`🏆 ¡MATCH #${matchCode} registrado!${mvpGamertag ? ` MVP: ${mvpGamertag}.` : ''}`);
    }

    function copyTextToClipboard(text) {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            return navigator.clipboard.writeText(text).catch(() => fallbackCopyText(text));
        }
        fallbackCopyText(text);
        return Promise.resolve();
    }

    function fallbackCopyText(text) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch (e) {}
        document.body.removeChild(ta);
    }

    function copyMvpRecapForWhatsApp() {
        const latest = state.recentMatches?.[0];
        if (!latest) {
            notify('Primero registra una partida para compartir el resumen.');
            return;
        }
        const winnerLabel = (latest.winner || (latest.scoreEagle >= latest.scoreCobra ? 'eagle' : 'cobra')) === 'eagle' ? 'EQUIPO AZUL (EAGLE) 🔵' : 'EQUIPO ROJO (COBRA) 🔴';
        const matchCodeTag = cleanMatchCode(latest.matchCode) ? ` #${cleanMatchCode(latest.matchCode)}` : '';
        const text =
`🏆 *FINAL DEL MATCH${matchCodeTag} • HALO MATCH*
⚔️ *Resultado Final de Serie:* AZUL ${latest.scoreEagle ?? 0} - ${latest.scoreCobra ?? 0} ROJO
👑 *Ganador:* ${winnerLabel}
⭐ *MVP del Match:* ${latest.mvpGamertag || latest.mvp || 'Spartan'}
${latest.mapName ? `📌 *Serie:* ${latest.mapName}\n` : ''}${Array.isArray(latest.teamEagle) && latest.teamEagle.length ? `\n🔵 *Equipo Azul (Eagle):* ${latest.teamEagle.join(', ')}` : ''}${Array.isArray(latest.teamCobra) && latest.teamCobra.length ? `\n🔴 *Equipo Rojo (Cobra):* ${latest.teamCobra.join(', ')}` : ''}

🔗 Juega y balancea tus 4v4 en: https://halomatch.vercel.app`;

        copyTextToClipboard(text).then(() => {
            notify('¡Resultado final del Match copiado para WhatsApp!');
        });
    }

    function copyMvpRecapForDiscord() {
        const latest = state.recentMatches?.[0];
        if (!latest) {
            notify('Primero registra un Match para compartir el resultado final.');
            return;
        }
        const winnerLabel = (latest.winner || (latest.scoreEagle >= latest.scoreCobra ? 'eagle' : 'cobra')) === 'eagle' ? 'EQUIPO AZUL (EAGLE)' : 'EQUIPO ROJO (COBRA)';
        const matchCodeTag = cleanMatchCode(latest.matchCode) ? ` #${cleanMatchCode(latest.matchCode)}` : '';
        const text =
`### 🏆 RESULTADO FINAL DEL MATCH${matchCodeTag} — HALO MATCH
**Serie Final:** \`AZUL ${latest.scoreEagle ?? 0} - ${latest.scoreCobra ?? 0} ROJO\` (**Victoria: ${winnerLabel}**)
**⭐ MVP del Match:** **${latest.mvpGamertag || latest.mvp || 'Spartan'}**${latest.mapName ? `\n**Serie / Nota:** ${latest.mapName}` : ''}
${Array.isArray(latest.teamEagle) && latest.teamEagle.length ? `> 🔵 **Equipo Azul (Eagle):** ${latest.teamEagle.join(' • ')}\n` : ''}${Array.isArray(latest.teamCobra) && latest.teamCobra.length ? `> 🔴 **Equipo Rojo (Cobra):** ${latest.teamCobra.join(' • ')}\n` : ''}<https://halomatch.vercel.app>`;

        copyTextToClipboard(text).then(() => {
            notify('¡Resumen MVP copiado en formato Discord!');
        });
    }

    function shareMvpMatchCard() {
        const latest = state.recentMatches?.[0];
        if (!latest) {
            notify('Primero registra una partida para generar la tarjeta MVP.');
            return;
        }

        const canvas = document.createElement('canvas');
        const W = 1080;
        const H = 1350;
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext('2d');

        // Fondo HUD táctico Halo Match
        const bg = ctx.createLinearGradient(0, 0, W, H);
        bg.addColorStop(0, '#041020');
        bg.addColorStop(0.5, '#05162b');
        bg.addColorStop(1, '#020914');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, W, H);

        // Cuadrícula táctica sutil
        ctx.strokeStyle = 'rgba(0, 229, 255, 0.06)';
        ctx.lineWidth = 1;
        for (let x = 0; x < W; x += 45) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
        for (let y = 0; y < H; y += 45) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

        // Marco dorado
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 5;
        ctx.strokeRect(28, 28, W - 56, H - 56);

        // Encabezado
        ctx.fillStyle = 'rgba(0, 229, 255, 0.12)';
        ctx.fillRect(64, 68, W - 128, 68);
        ctx.strokeStyle = 'rgba(0, 229, 255, 0.55)';
        ctx.lineWidth = 2;
        ctx.strokeRect(64, 68, W - 128, 68);

        const matchCodeCanvas = cleanMatchCode(latest.matchCode);
        ctx.fillStyle = '#00e5ff';
        ctx.font = 'bold 24px Orbitron, sans-serif';
        ctx.fillText(
            matchCodeCanvas
                ? `FINAL DEL MATCH #${matchCodeCanvas}  //  RESULTADO DE SERIE`
                : 'HALO MATCH  //  RESULTADO FINAL DEL MATCH',
            92,
            111
        );

        // Serie y Temporada
        const seriesNote = String(latest.mapName || 'SERIE FINAL 4V4').toUpperCase();
        ctx.fillStyle = '#94a3b8';
        ctx.font = 'bold 22px Orbitron, sans-serif';
        ctx.fillText(`SERIE: ${seriesNote.slice(0, 28)}  •  ${formatMonthLabel(state.monthKey)}`, 64, 186);

        // Marcador gigante EAGLE vs COBRA
        const scoreE = String(latest.scoreEagle ?? 0);
        const scoreC = String(latest.scoreCobra ?? 0);
        const winner = latest.winner || (Number(scoreE) >= Number(scoreC) ? 'eagle' : 'cobra');

        // Caja Eagle
        ctx.fillStyle = 'rgba(4, 16, 32, 0.92)';
        ctx.fillRect(64, 224, 440, 250);
        ctx.strokeStyle = winner === 'eagle' ? '#00e5ff' : 'rgba(56, 189, 248, 0.35)';
        ctx.lineWidth = winner === 'eagle' ? 4 : 2;
        ctx.strokeRect(64, 224, 440, 250);

        ctx.fillStyle = '#00e5ff';
        ctx.font = 'bold 28px Orbitron, sans-serif';
        ctx.fillText('UNSC EAGLE', 96, 280);
        ctx.fillStyle = '#ffffff';
        ctx.font = '900 116px Orbitron, sans-serif';
        ctx.fillText(scoreE, 96, 420);

        // Caja Cobra
        ctx.fillStyle = 'rgba(4, 16, 32, 0.92)';
        ctx.fillRect(576, 224, 440, 250);
        ctx.strokeStyle = winner === 'cobra' ? '#fb7185' : 'rgba(251, 113, 133, 0.35)';
        ctx.lineWidth = winner === 'cobra' ? 4 : 2;
        ctx.strokeRect(576, 224, 440, 250);

        ctx.fillStyle = '#fb7185';
        ctx.font = 'bold 28px Orbitron, sans-serif';
        ctx.fillText('BANISHED COBRA', 608, 280);
        ctx.fillStyle = '#ffffff';
        ctx.font = '900 116px Orbitron, sans-serif';
        ctx.fillText(scoreC, 608, 420);

        // VS central
        ctx.fillStyle = '#fbbf24';
        ctx.font = '900 34px Orbitron, sans-serif';
        ctx.fillText('VS', 514, 362);

        // Tarjeta destacada MVP DE LA NOCHE
        ctx.fillStyle = 'rgba(251, 191, 36, 0.14)';
        ctx.fillRect(64, 520, W - 128, 220);
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 3;
        ctx.strokeRect(64, 520, W - 128, 220);
        ctx.fillStyle = '#fbbf24';
        ctx.fillRect(64, 520, 12, 220);

        ctx.fillStyle = '#fbbf24';
        ctx.font = 'bold 26px Orbitron, sans-serif';
        ctx.fillText('★  MVP DE LA NOCHE', 102, 578);

        const mvpName = String(latest.mvpGamertag || latest.mvp || 'SPARTAN').toUpperCase().slice(0, 20);
        ctx.fillStyle = '#ffffff';
        ctx.font = '900 66px Orbitron, sans-serif';
        ctx.fillText(mvpName, 102, 668);

        ctx.fillStyle = '#cbd5e1';
        ctx.font = '600 24px Rajdhani, sans-serif';
        ctx.fillText(`VICTORIA PARA ${winner === 'eagle' ? 'UNSC EAGLE' : 'BANISHED COBRA'}  •  REGISTRO OFICIAL DE TEMPORADA`, 102, 712);

        // Escuadras
        const drawTeamList = (x, title, color, members) => {
            ctx.fillStyle = 'rgba(5, 22, 43, 0.92)';
            ctx.fillRect(x, 784, 456, 330);
            ctx.strokeStyle = color;
            ctx.lineWidth = 2;
            ctx.strokeRect(x, 784, 456, 330);

            ctx.fillStyle = color;
            ctx.font = 'bold 22px Orbitron, sans-serif';
            ctx.fillText(title, x + 28, 830);

            const list = Array.isArray(members) && members.length > 0 ? members.slice(0, 4) : ['Escuadra confirmada'];
            ctx.fillStyle = '#e2e8f0';
            ctx.font = '700 30px Rajdhani, sans-serif';
            list.forEach((m, idx) => {
                ctx.fillText(`• ${String(m).slice(0, 22)}`, x + 28, 892 + idx * 54);
            });
        };

        drawTeamList(64, 'ESCUADRA EAGLE', '#00e5ff', latest.teamEagle);
        drawTeamList(560, 'ESCUADRA COBRA', '#fb7185', latest.teamCobra);

        // Footer viral
        ctx.fillStyle = 'rgba(88, 101, 242, 0.22)';
        ctx.fillRect(64, 1168, W - 128, 118);
        ctx.strokeStyle = 'rgba(114, 137, 218, 0.65)';
        ctx.lineWidth = 2;
        ctx.strokeRect(64, 1168, W - 128, 118);

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 26px Orbitron, sans-serif';
        ctx.fillText('ARMA TUS 4V4 GRATIS EN: halomatch.vercel.app', 92, 1218);
        ctx.fillStyle = '#a5b4fc';
        ctx.font = 'bold 22px Rajdhani, sans-serif';
        ctx.fillText('Hub Comunidad • Torneos HCS • Coach IA • discord.gg/3K4PCc3YU', 92, 1260);

        const safeMvp = String(latest.mvpGamertag || 'MVP').replace(/[^a-z0-9]/gi, '_');
        const filename = `HaloMatch_MVP_${safeMvp}.png`;

        canvas.toBlob(async (blob) => {
            if (!blob) return;
            try {
                const file = new File([blob], filename, { type: 'image/png' });
                if (navigator.canShare && navigator.canShare({ files: [file] })) {
                    await navigator.share({
                        title: `MVP de la Noche — ${latest.mvpGamertag || 'Spartan'}`,
                        text: `EAGLE ${scoreE} vs ${scoreC} COBRA en ${latest.mapName || 'Ranked Arena'} • MVP: ${latest.mvpGamertag || 'Spartan'} | https://halomatch.vercel.app`,
                        files: [file]
                    });
                    return;
                }
            } catch (err) {
                if (err && err.name === 'AbortError') return;
            }

            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            notify(`🖼️ ¡Tarjeta MVP (${filename}) descargada! Compártela en WhatsApp o Discord.`);
        }, 'image/png');
    }

    // ========================================================================
    // CONTROLADORES DE MODALES, PESTAÑAS, BIENVENIDA GOOGLE Y GUARDIA AUTH
    // ========================================================================
    function closeCommunityModal(modalId) {
        const modal = document.getElementById(modalId);
        if (!modal) return;
        modal.classList.add('hidden');
        modal.classList.remove('flex');
    }

    function openGoogleWelcomeModal(reasonText) {
        const modal = document.getElementById('googleWelcomeModal');
        if (!modal) {
            triggerGoogleSignIn();
            return;
        }
        const reasonEl = document.getElementById('googleWelcomeReason');
        if (reasonEl) {
            if (reasonText) {
                reasonEl.textContent = reasonText;
                reasonEl.classList.remove('hidden');
            } else {
                reasonEl.textContent = 'Vincula tu cuenta de Google y tu Gamertag para apuntarte al 4v4 en 1 toque, disparar el Tribunal Spartan, guardar tu historial Coach IA y desbloquear medallas.';
                reasonEl.classList.remove('hidden');
            }
        }
        modal.classList.remove('hidden');
        modal.classList.add('flex');
    }

    function closeGoogleWelcomeModal() {
        closeCommunityModal('googleWelcomeModal');
        try { sessionStorage.setItem(GOOGLE_WELCOME_SEEN_KEY, '1'); } catch (e) {}
    }

    function isOverlayBlockingWelcome() {
        const intro = document.getElementById('haloInfiniteIntroOverlay');
        if (intro) {
            const st = window.getComputedStyle(intro);
            if (st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0.05 && !intro.classList.contains('hidden')) {
                return true;
            }
        }
        const promoIds = ['promoTrailerModal', 'videoPromoModal', 'tournamentModal'];
        for (const id of promoIds) {
            const el = document.getElementById(id);
            if (el && !el.classList.contains('hidden')) return true;
        }
        return false;
    }

    function scheduleGoogleWelcomeModal() {
        if (state.welcomeScheduled || state.user) return;
        try {
            if (sessionStorage.getItem(GOOGLE_WELCOME_SEEN_KEY) === '1') return;
        } catch (e) {}
        try {
            const params = new URLSearchParams(window.location.search);
            if (params.has('torneo')) return;
        } catch (e) {}

        state.welcomeScheduled = true;
        let attempts = 0;
        const maxAttempts = 45; // ~18 segundos máximo esperando fin de intro
        const check = () => {
            if (state.user) return;
            try {
                if (sessionStorage.getItem(GOOGLE_WELCOME_SEEN_KEY) === '1') return;
            } catch (e) {}

            if (!isOverlayBlockingWelcome()) {
                setTimeout(() => {
                    if (state.user || isOverlayBlockingWelcome()) return;
                    try { sessionStorage.setItem(GOOGLE_WELCOME_SEEN_KEY, '1'); } catch (e) {}
                    openGoogleWelcomeModal();
                }, 350);
                return;
            }

            attempts += 1;
            if (attempts < maxAttempts) {
                setTimeout(check, 400);
            }
        };
        setTimeout(check, 450);
    }

    function requireGoogleForAction(actionLabel, callback) {
        const label = String(actionLabel || 'realizar esta acción').trim();
        if (state.user && state.profile?.gamertag) {
            if (typeof callback === 'function') callback();
            return true;
        }
        if (typeof callback === 'function') {
            state.pendingActionCallback = callback;
        }
        if (state.user && !state.profile?.gamertag) {
            notify(`Vincula tu Gamertag del roster para ${label}.`);
            openSpartanClaimModal();
            return false;
        }
        openGoogleWelcomeModal(`Para ${label}, inicia sesión con Google y vincula tu Gamertag del roster.`);
        return false;
    }

    function requireSignedInForRecruit(callback) {
        if (state.user) {
            try { sessionStorage.removeItem(RECRUIT_PENDING_AUTH_KEY); } catch (e) {}
            state.pendingRecruitCallback = null;
            if (typeof callback === 'function') callback();
            return true;
        }
        state.pendingRecruitCallback = typeof callback === 'function' ? callback : null;
        try { sessionStorage.setItem(RECRUIT_PENDING_AUTH_KEY, '1'); } catch (e) {}
        openGoogleWelcomeModal('Para reclutar un Spartan en el Roster, inicia sesión primero con tu cuenta de Google o Discord.');
        return false;
    }

    async function autoClaimRecruitedGamertag(gamertag, consentAccepted) {
        if (!state.user) {
            return { ok: false, linked: false, error: 'Debes iniciar sesión con Google o Discord.' };
        }
        if (state.profile?.gamertag) {
            return { ok: true, linked: false, alreadyLinked: true, gamertag: state.profile.gamertag };
        }
        const cleanTag = String(gamertag || '').trim();
        if (cleanTag.length < 2) {
            return { ok: false, linked: false, error: 'Gamertag inválido para vincular.' };
        }
        if (consentAccepted !== true) {
            return { ok: false, linked: false, error: 'Debes aceptar la autorización de datos (Ley 1581) para vincular tu Gamertag.' };
        }

        const { status, ok, data } = await apiJson('/api/auth-google', {
            method: 'POST',
            body: JSON.stringify({
                action: 'claim_gamertag',
                gamertag: cleanTag,
                consentAccepted: true
            })
        });

        if (!ok || !data?.ok) {
            return {
                ok: false,
                linked: false,
                status,
                error: data?.error || 'El Spartan ingresó al Roster, pero no se pudo vincular automáticamente a tu cuenta.'
            };
        }

        if (data.profile) state.profile = data.profile;
        if (data.user) state.user = data.user;
        renderAll();
        return {
            ok: true,
            linked: true,
            gamertag: state.profile?.gamertag || cleanTag
        };
    }

    function openTonightLobbyModal() {
        renderTonightLobby();
        const modal = document.getElementById('tonightLobbyModal');
        if (!modal) return;
        modal.classList.remove('hidden');
        modal.classList.add('flex');
    }

    function closeTonightLobbyModal() {
        closeCommunityModal('tonightLobbyModal');
    }

    function switchCommunityHubTab(tabName) {
        const target = tabName === 'clips' ? 'clips' : 'season';
        state.activeHubTab = target;

        const seasonBtn = document.getElementById('communityTabSeasonBtn');
        const clipsBtn = document.getElementById('communityTabClipsBtn');
        const seasonPanel = document.getElementById('communityTabSeasonPanel');
        const clipsPanel = document.getElementById('communityTabClipsPanel');

        const activeCls = ['bg-cyan-400/20', 'border-cyan-400', 'text-cyan-200'];
        const idleCls = ['bg-[#041020]', 'border-slate-700', 'text-slate-400'];

        if (seasonBtn && clipsBtn) {
            if (target === 'season') {
                seasonBtn.classList.add(...activeCls);
                seasonBtn.classList.remove(...idleCls);
                clipsBtn.classList.add(...idleCls);
                clipsBtn.classList.remove(...activeCls);
            } else {
                clipsBtn.classList.add(...activeCls);
                clipsBtn.classList.remove(...idleCls);
                seasonBtn.classList.add(...idleCls);
                seasonBtn.classList.remove(...activeCls);
            }
        }

        if (seasonPanel && clipsPanel) {
            seasonPanel.classList.remove('hidden');
            clipsPanel.classList.remove('hidden');
            if (target === 'season') {
                seasonPanel.classList.remove('ch-tab-mobile-hidden');
                clipsPanel.classList.add('ch-tab-mobile-hidden');
            } else {
                clipsPanel.classList.remove('ch-tab-mobile-hidden');
                seasonPanel.classList.add('ch-tab-mobile-hidden');
            }
        }
    }

    function openCommunityHubModal(tab) {
        renderSeasonAndRivalries();
        renderCoachHistorySparkline();
        renderClipOfTheWeek();
        renderLatestMatchRecap();
        switchCommunityHubTab(tab || state.activeHubTab || 'season');
        const modal = document.getElementById('communityHubModal');
        if (!modal) return;
        modal.classList.remove('hidden');
        modal.classList.add('flex');
    }

    function closeCommunityHubModal() {
        closeCommunityModal('communityHubModal');
    }

    async function refreshHubOnly() {
        try { window.sessionStorage?.removeItem(HUB_CACHE_KEY); } catch (e) {}
        const { ok, data } = await apiJson('/api/community-hub', { method: 'GET' });
        if (ok && data) {
            writeWarmHubCache(data);
            applyHubPayload(data);
        }
    }

    // ========================================================================
    // 7. PERFIL PERSONAL SPARTAN — HALO WORLD CHAMPIONSHIP (HCS)
    // ========================================================================
    function renderAvatarInto(el, pictureUrl, fallbackName, sizeClasses) {
        if (!el) return;
        const safePic = sanitizeUrl(pictureUrl);
        const initial = escapeHtml(String(fallbackName || 'S').trim().charAt(0).toUpperCase() || 'S');
        if (el.tagName === 'IMG') {
            if (safePic) {
                el.src = safePic;
                el.alt = String(fallbackName || 'Spartan');
            }
            return;
        }
        if (safePic) {
            el.innerHTML = `<img src="${escapeHtml(safePic)}" alt="${escapeHtml(fallbackName || 'Spartan')}" referrerpolicy="no-referrer" class="w-full h-full object-cover rounded-full">`;
        } else {
            el.innerHTML = `<span class="font-orbitron font-black ${sizeClasses || 'text-sm'} text-amber-300">${initial}</span>`;
        }
    }

    function renderSidebarProfileButton() {
        const btn = document.getElementById('sidebarSpartanProfileBtn');
        if (!btn) return;

        if (!state.user) {
            btn.classList.add('hidden');
            return;
        }

        btn.classList.remove('hidden');
        const profile = state.profile || {};
        const gamertag = String(profile.gamertag || '').trim();
        const displayName = gamertag || String(state.user.name || state.user.email || 'Spartan').split('@')[0];
        const avatarEl = document.getElementById('sidebarProfileAvatar');
        const tagEl = document.getElementById('sidebarProfileTag');

        renderAvatarInto(avatarEl, state.user.picture || profile.picture, displayName, 'text-xs');
        if (tagEl) {
            tagEl.textContent = displayName;
        }
        const spInfoSide = typeof window.getSpartanSponsorTier === 'function'
            ? window.getSpartanSponsorTier(gamertag || displayName)
            : null;
        btn.classList.remove('nitro-frame-apoyo', 'nitro-frame-vip', 'nitro-frame-fundador');
        avatarEl?.classList.remove('nitro-avatar-apoyo', 'nitro-avatar-vip', 'nitro-avatar-fundador');
        if (spInfoSide) {
            btn.classList.add(`nitro-frame-${spInfoSide.tier}`);
            avatarEl?.classList.add(`nitro-avatar-${spInfoSide.tier}`);
        }
    }

    function renderSpartanProfileModal() {
        const modal = document.getElementById('spartanProfileModal');
        if (!modal) return;

        const profile = state.profile || {};
        const user = state.user || {};
        const gamertag = String(profile.gamertag || '').trim();
        const displayName = gamertag || String(user.name || user.email || 'Spartan').split('@')[0];
        const normTag = normalizeKey(gamertag || displayName);

        // Aplicar efecto motion estilo Discord Nitro al perfil completo según nivel (5k / 10k / 20k)
        const sponsorInfo = typeof window.getSpartanSponsorTier === 'function'
            ? window.getSpartanSponsorTier(gamertag || displayName)
            : null;
        const shellEl = document.getElementById('spartanProfileShell');
        const heroCardEl = document.getElementById('spartanProfileHeroCard');
        const avatarRingEl = document.getElementById('profileHeroAvatarRing');
        [shellEl, heroCardEl].forEach((el) => {
            if (!el) return;
            el.classList.remove('nitro-frame-apoyo', 'nitro-frame-vip', 'nitro-frame-fundador');
            if (sponsorInfo) el.classList.add(`nitro-frame-${sponsorInfo.tier}`);
        });
        if (avatarRingEl) {
            avatarRingEl.classList.remove('nitro-avatar-apoyo', 'nitro-avatar-vip', 'nitro-avatar-fundador');
            if (sponsorInfo) avatarRingEl.classList.add(`nitro-avatar-${sponsorInfo.tier}`);
        }

        // 1. Hero del jugador
        renderAvatarInto(
            document.getElementById('profileHeroAvatar'),
            user.picture || profile.picture,
            displayName,
            'text-2xl'
        );

        const heroTagEl = document.getElementById('profileHeroGamertag');
        if (heroTagEl) {
            heroTagEl.textContent = gamertag || displayName;
            heroTagEl.classList.remove('nitro-name-apoyo', 'nitro-name-vip', 'nitro-name-fundador');
            if (sponsorInfo) heroTagEl.classList.add(`nitro-name-${sponsorInfo.tier}`);
        }

        const heroEmailEl = document.getElementById('profileHeroEmail');
        if (heroEmailEl) {
            const emailStr = String(user.email || '').trim();
            const isDiscord = user.provider === 'discord' || String(user.uid || '').startsWith('discord:');
            const statusStr = gamertag ? 'HCS VERIFICADO ✓' : 'FALTA VINCULAR GAMERTAG';
            if (isDiscord) {
                heroEmailEl.textContent = emailStr ? `Discord (${emailStr}) · ${statusStr}` : `Discord · ${statusStr}`;
            } else {
                heroEmailEl.textContent = emailStr ? `${emailStr} • ${statusStr}` : statusStr;
            }
        }

        const heroBadgesEl = document.getElementById('profileHeroBadges');
        if (heroBadgesEl) {
            const badges = Array.isArray(profile.badges) ? profile.badges : [];
            const sponsorChipHtml = sponsorInfo
                ? (sponsorInfo.tier === 'fundador'
                    ? `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border border-amber-300/85 bg-amber-400/25 text-amber-100 font-orbitron font-black text-[10px] shadow-[0_0_12px_rgba(251,191,36,0.35)]">👑 SPARTAN FUNDADOR · ${sponsorInfo.daysLeft}d</span>`
                    : sponsorInfo.tier === 'vip'
                        ? `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border border-amber-400/75 bg-amber-500/20 text-amber-200 font-orbitron font-black text-[10px]">⚡ SPARTAN VIP · ${sponsorInfo.daysLeft}d</span>`
                        : `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border border-cyan-400/65 bg-cyan-500/15 text-cyan-200 font-orbitron font-bold text-[10px]">☕ APOYO TÁCTICO</span>`)
                : '';
            if (badges.length === 0) {
                heroBadgesEl.innerHTML = sponsorChipHtml + `
                    <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-cyan-400/40 bg-cyan-500/10 text-cyan-200 font-orbitron font-bold text-[10px]">
                        <i class="fa-solid fa-shield-halved text-amber-300"></i>PASE SPARTAN ACTIVO
                    </span>
                `;
            } else {
                heroBadgesEl.innerHTML = sponsorChipHtml + badges.map(b => {
                    const label = typeof b === 'string' ? b : (b?.label || b?.name || '');
                    if (!label) return '';
                    const low = label.toLowerCase();
                    let cls = 'bg-emerald-400/15 border-emerald-400/50 text-emerald-300';
                    let icon = 'fa-star';
                    if (low.includes('salón') || low.includes('salon') || low.includes('fama')) {
                        cls = 'bg-amber-400/15 border-amber-400/60 text-amber-300';
                        icon = 'fa-crown';
                    } else if (low.includes('campeón') || low.includes('campeon') || low.includes('hcs')) {
                        cls = 'bg-cyan-400/15 border-cyan-400/60 text-cyan-200';
                        icon = 'fa-trophy';
                    }
                    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded border font-orbitron font-bold text-[10px] ${cls}"><i class="fa-solid ${icon}"></i>${escapeHtml(label)}</span>`;
                }).join('');
            }
        }

        // 2. KPIs en 4 micro-placas (solo lectura del roster local + temporada)
        const rosterList = Array.isArray(window.roster) ? window.roster : [];
        const rosterHit = normTag
            ? rosterList.find(p => normalizeKey(p?.name) === normTag)
            : null;

        const ptsEl = document.getElementById('profileStatPts');
        if (ptsEl) {
            if (rosterHit) {
                const pts = Number(rosterHit.pts) || 0;
                const rank = rosterHit.rank || (typeof window.calculateRankFromPts === 'function' ? window.calculateRankFromPts(pts) : '');
                ptsEl.textContent = rank ? `${pts} PTS • ${rank}` : `${pts} PTS`;
            } else {
                ptsEl.textContent = 'Sin roster';
            }
        }

        const seasonList = Array.isArray(state.allSeasonPlayers) ? state.allSeasonPlayers : [];
        const seasonHit = normTag
            ? seasonList.find(p => normalizeKey(p?.gamertag || p?.name) === normTag)
            : null;
        const wins = Number(seasonHit?.wins) || 0;
        const losses = Number(seasonHit?.losses) || 0;
        const totalGames = wins + losses;
        const wr = typeof seasonHit?.winRate === 'number'
            ? Math.round(seasonHit.winRate)
            : (totalGames > 0 ? Math.round((wins / totalGames) * 100) : 0);
        const mvps = Number(seasonHit?.mvps) || 0;

        const winsEl = document.getElementById('profileStatWins');
        if (winsEl) winsEl.textContent = `${wins}V - ${losses}D`;

        const wrEl = document.getElementById('profileStatWr');
        if (wrEl) wrEl.textContent = `${wr}%`;

        const mvpsEl = document.getElementById('profileStatMvps');
        if (mvpsEl) mvpsEl.textContent = String(mvps);

        // 3. Badge en vivo de ¿Quién juega hoy?
        const lobbyBadgeEl = document.getElementById('profileLobbyLiveBadge');
        if (lobbyBadgeEl) {
            const players = getLobbyPlayersList();
            const maxPlayers = Math.max(2, Number(state.tonightLobby?.maxPlayers) || 8);
            lobbyBadgeEl.textContent = `${players.length}/${maxPlayers} hoy`;
        }

        // 4. Mis Rivalidades (Mejor Dúo y Tu Némesis personales)
        const rivalriesMap = state.rivalriesByPlayer || {};
        let myRivalry = null;
        if (normTag) {
            for (const [k, v] of Object.entries(rivalriesMap)) {
                if (normalizeKey(k) === normTag || normalizeKey(v?.gamertag) === normTag) {
                    myRivalry = v;
                    break;
                }
            }
        }

        const duoBox = document.getElementById('profileBestDuoBox');
        if (duoBox) {
            const duo = myRivalry?.bestDuo || null;
            if (duo && duo.partner) {
                const dWr = Number.isFinite(Number(duo.winRate)) ? Math.round(Number(duo.winRate)) : 0;
                const dWins = Number(duo.wins) || 0;
                duoBox.innerHTML = `
                    <div class="text-[10px] font-orbitron font-bold text-cyan-300 uppercase"><i class="fa-solid fa-handshake mr-1"></i>MEJOR COMPAÑERO</div>
                    <div class="font-orbitron font-black text-sm text-white truncate mt-1">${escapeHtml(duo.partner)}</div>
                    <div class="flex items-center justify-between text-[11px] mt-1">
                        <span class="text-emerald-300 font-orbitron font-bold">${dWins}V juntos · ${dWr}% WR</span>
                    </div>
                `;
            } else {
                duoBox.innerHTML = `
                    <div class="text-[10px] font-orbitron font-bold text-cyan-300 uppercase"><i class="fa-solid fa-handshake mr-1"></i>MEJOR COMPAÑERO</div>
                    <div class="text-[11px] text-slate-400 mt-1.5 leading-snug">Juega y registra partidas 4v4 para descubrir con quién ganas más.</div>
                `;
            }
        }

        const nemBox = document.getElementById('profileNemesisBox');
        if (nemBox) {
            const nem = myRivalry?.nemesis || null;
            if (nem && (nem.opponent || nem.rival)) {
                const rivalName = nem.opponent || nem.rival;
                const nWins = Number(nem.wins) || 0;
                const nLosses = Number(nem.losses) || 0;
                const nRecord = nem.record || `${nWins}-${nLosses}`;
                nemBox.innerHTML = `
                    <div class="text-[10px] font-orbitron font-bold text-rose-300 uppercase"><i class="fa-solid fa-skull-crossbones mr-1"></i>TU NÉMESIS</div>
                    <div class="font-orbitron font-black text-sm text-white truncate mt-1">${escapeHtml(rivalName)}</div>
                    <div class="flex items-center justify-between text-[11px] mt-1">
                        <span class="text-rose-300 font-orbitron font-bold">${nLosses}D · ${escapeHtml(nRecord)}</span>
                        <span class="text-slate-400">En contra</span>
                    </div>
                `;
            } else {
                nemBox.innerHTML = `
                    <div class="text-[10px] font-orbitron font-bold text-rose-300 uppercase"><i class="fa-solid fa-skull-crossbones mr-1"></i>TU NÉMESIS</div>
                    <div class="text-[11px] text-slate-400 mt-1.5 leading-snug">Aún sin rival directo registrado este mes.</div>
                `;
            }
        }

        // 5. Mi Evolución Coach IA (#profileCoachDelta + #profileCoachSparkline)
        const pDeltaEl = document.getElementById('profileCoachDelta');
        const pSparkEl = document.getElementById('profileCoachSparkline');
        const history = Array.isArray(profile.coachHistory)
            ? profile.coachHistory.filter(h => h && Number.isFinite(Number(h.kd)))
            : [];

        if (pSparkEl) {
            if (history.length === 0) {
                if (pDeltaEl) {
                    pDeltaEl.textContent = '0 registros';
                    pDeltaEl.className = 'px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300 font-orbitron font-bold text-[10px]';
                }
                pSparkEl.innerHTML = `
                    <div class="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 p-2.5 rounded-lg bg-[#040a16] border border-cyan-500/20">
                        <span class="text-[11px] text-slate-300">Corre tu primer análisis en <strong>Coach IA</strong> para ver tu curva de K/D aquí.</span>
                        <button type="button" data-profile-open-coach="1"
                            class="ek-btn shrink-0 px-2.5 py-1 rounded-md bg-cyan-400 hover:bg-cyan-300 text-black font-orbitron font-black text-[10px] uppercase">
                            Abrir Coach IA
                        </button>
                    </div>
                `;
                pSparkEl.querySelectorAll('[data-profile-open-coach]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        closeSpartanProfileModal();
                        if (typeof window.openCoachIAModal === 'function') {
                            window.openCoachIAModal(gamertag || '');
                        }
                    });
                });
            } else {
                const values = history.map(h => Number(h.kd));
                const firstKd = values[0];
                const lastKd = values[values.length - 1];
                const delta = Number((lastKd - firstKd).toFixed(2));

                if (pDeltaEl) {
                    if (values.length === 1) {
                        pDeltaEl.textContent = `${lastKd.toFixed(2)} K/D`;
                        pDeltaEl.className = 'px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/45 text-cyan-200 font-orbitron font-bold text-[10px]';
                    } else {
                        const positive = delta >= 0;
                        pDeltaEl.textContent = `${positive ? '+' : ''}${delta.toFixed(2)} K/D`;
                        pDeltaEl.className = positive
                            ? 'px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/50 text-emerald-300 font-orbitron font-bold text-[10px]'
                            : 'px-2 py-0.5 rounded bg-rose-500/20 border border-rose-400/50 text-rose-300 font-orbitron font-bold text-[10px]';
                    }
                }

                const W = 320;
                const H = 82;
                const padX = 16;
                const padY = 12;
                const minVal = Math.min(...values) - 0.08;
                const maxVal = Math.max(...values) + 0.08;
                const range = Math.max(0.2, maxVal - minVal);
                const coords = values.map((v, i) => {
                    const x = values.length === 1 ? W / 2 : padX + (i / (values.length - 1)) * (W - padX * 2);
                    const y = H - padY - ((v - minVal) / range) * (H - padY * 2);
                    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), v, item: history[i] };
                });
                const polylinePts = coords.map(c => `${c.x},${c.y}`).join(' ');
                const areaPts = coords.length > 1
                    ? `${coords[0].x},${H - padY} ${polylinePts} ${coords[coords.length - 1].x},${H - padY}`
                    : '';
                const dotsSvg = coords.map((c, idx) => {
                    const isLast = idx === coords.length - 1;
                    return `<circle cx="${c.x}" cy="${c.y}" r="${isLast ? 4.5 : 3}" fill="${isLast ? '#fbbf24' : '#00e5ff'}" stroke="#040812" stroke-width="1.5"><title>${escapeHtml(c.item.dateLabel || '')}: ${c.v.toFixed(2)} K/D</title></circle>`;
                }).join('');

                pSparkEl.innerHTML = `
                    <div class="rounded-lg bg-[#040a16] border border-cyan-500/25 p-2">
                        <svg viewBox="0 0 ${W} ${H}" class="w-full h-20 overflow-visible" role="img" aria-label="Evolución personal K/D Coach IA">
                            <defs>
                                <linearGradient id="haloProfileKdSparkGrad" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="0%" stop-color="#fbbf24" stop-opacity="0.28" />
                                    <stop offset="100%" stop-color="#00e5ff" stop-opacity="0.02" />
                                </linearGradient>
                            </defs>
                            <line x1="${padX}" y1="${H - padY}" x2="${W - padX}" y2="${H - padY}" stroke="rgba(148,163,184,0.2)" stroke-dasharray="3 3" />
                            ${areaPts ? `<polygon points="${areaPts}" fill="url(#haloProfileKdSparkGrad)" />` : ''}
                            ${coords.length > 1 ? `<polyline fill="none" stroke="#00e5ff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" points="${polylinePts}" />` : ''}
                            ${dotsSvg}
                        </svg>
                        <div class="flex items-center justify-between text-[10px] text-slate-400 px-1">
                            <span>${escapeHtml(history[0].dateLabel || 'Inicio')} (${firstKd.toFixed(2)})</span>
                            <span class="text-amber-300 font-orbitron font-bold">Actual: ${lastKd.toFixed(2)} K/D</span>
                            <span>${escapeHtml(history[history.length - 1].dateLabel || 'Hoy')}</span>
                        </div>
                    </div>
                `;
            }
        }

        // 6. Mis Clips de la Semana (#profileMyClipsList)
        const myClipsEl = document.getElementById('profileMyClipsList');
        if (myClipsEl) {
            const allClips = Array.isArray(state.clips) ? state.clips : [];
            const myClips = allClips.filter(c => {
                if (!c) return false;
                if (user.uid && c.uid && c.uid === user.uid) return true;
                return Boolean(normTag && normalizeKey(c.gamertag) === normTag);
            });

            if (myClips.length === 0) {
                myClipsEl.innerHTML = `
                    <div class="p-3.5 rounded-lg bg-[#040a16] border border-amber-400/25 text-center space-y-2.5">
                        <div class="text-xs text-slate-300">Todavía no has cargado ningún clip esta semana.</div>
                        <p class="text-[11px] text-slate-400">Comparte tu mejor jugada de YouTube, Xbox, Medal o TikTok y compite por el Clip de la Semana.</p>
                        <button type="button" data-profile-upload-clip="1"
                            class="ek-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-black font-orbitron font-black text-[11px] uppercase">
                            <i class="fa-solid fa-clapperboard"></i>+ Subir mi primer clip
                        </button>
                    </div>
                `;
            } else {
                const itemsHtml = myClips.slice(0, 5).map(c => {
                    const cUrl = sanitizeUrl(c.url);
                    const plat = detectPlatformLabel(cUrl, c.platform);
                    const votes = Number(c.votes) || 0;
                    return `
                        <div class="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-[#040a16] border border-cyan-500/25">
                            <div class="min-w-0">
                                <div class="flex items-center gap-1.5 mb-0.5">
                                    <span class="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/40 text-cyan-200 font-orbitron font-bold text-[9px]">${escapeHtml(plat)}</span>
                                    <span class="text-[10px] text-amber-300 font-orbitron font-bold"><i class="fa-solid fa-fire mr-0.5"></i>${votes} votos</span>
                                </div>
                                <div class="font-bold text-xs text-white truncate">${escapeHtml(c.title || 'Clip Spartan')}</div>
                            </div>
                            ${cUrl ? `<a href="${escapeHtml(cUrl)}" target="_blank" rel="noopener noreferrer" class="ek-btn shrink-0 px-2 py-1 rounded bg-[#05162b] hover:bg-cyan-500/20 border border-cyan-400/40 text-cyan-200 font-orbitron font-bold text-[10px]">Ver ↗</a>` : ''}
                        </div>
                    `;
                }).join('');

                myClipsEl.innerHTML = `
                    <div class="space-y-2">
                        ${itemsHtml}
                        <div class="flex justify-end pt-1">
                            <button type="button" data-profile-upload-clip="1"
                                class="ek-btn px-3 py-1.5 rounded-lg bg-amber-400/15 hover:bg-amber-400/25 border border-amber-400/50 text-amber-300 font-orbitron font-bold text-[10px] uppercase">
                                <i class="fa-solid fa-plus mr-1"></i>Subir nuevo clip
                            </button>
                        </div>
                    </div>
                `;
            }

            myClipsEl.querySelectorAll('[data-profile-upload-clip]').forEach(btn => {
                btn.addEventListener('click', openSubmitClipFromProfile);
            });
        }
    }

    function openSpartanProfileModal() {
        if (!state.user) {
            openGoogleWelcomeModal('Para abrir tu Perfil Personal Spartan HCS, inicia sesión con Google.');
            return;
        }
        renderSpartanProfileModal();
        const modal = document.getElementById('spartanProfileModal');
        if (!modal) return;
        modal.classList.remove('hidden');
        modal.classList.add('flex');
    }

    function closeSpartanProfileModal() {
        closeCommunityModal('spartanProfileModal');
    }

    function openSubmitClipFromProfile() {
        closeSpartanProfileModal();
        const tagInp = document.getElementById('clipTagInput');
        const verifiedTag = String(state.profile?.gamertag || state.user?.name || '').trim();
        if (tagInp && verifiedTag) {
            tagInp.value = verifiedTag;
        }
        openSubmitClipModal();
    }

    function wireStaticDomEvents() {
        const joinBtn = document.getElementById('tonightLobbyJoinBtn');
        if (joinBtn) joinBtn.addEventListener('click', () => toggleTonightLobby());

        const toBalBtn = document.getElementById('tonightLobbyToBalancerBtn');
        if (toBalBtn) toBalBtn.addEventListener('click', () => {
            closeTonightLobbyModal();
            loadTonightLobbyToBalancer();
        });

        const welcomeSignInBtn = document.getElementById('googleWelcomeSignInBtn');
        if (welcomeSignInBtn) {
            welcomeSignInBtn.addEventListener('click', () => {
                closeGoogleWelcomeModal();
                triggerGoogleSignIn();
            });
        }
        const welcomeDiscordBtn = document.getElementById('googleWelcomeDiscordBtn');
        if (welcomeDiscordBtn) {
            welcomeDiscordBtn.addEventListener('click', () => {
                closeGoogleWelcomeModal();
                triggerDiscordSignIn();
            });
        }
        const welcomeDismissBtn = document.getElementById('googleWelcomeDismissBtn');
        if (welcomeDismissBtn) {
            welcomeDismissBtn.addEventListener('click', () => {
                state.pendingActionCallback = null;
                closeGoogleWelcomeModal();
            });
        }

        const tabSeasonBtn = document.getElementById('communityTabSeasonBtn');
        if (tabSeasonBtn) tabSeasonBtn.addEventListener('click', () => switchCommunityHubTab('season'));
        const tabClipsBtn = document.getElementById('communityTabClipsBtn');
        if (tabClipsBtn) tabClipsBtn.addEventListener('click', () => switchCommunityHubTab('clips'));

        // Conectar formularios dentro de los 3 modales del contrato
        const claimModal = document.getElementById('spartanClaimModal');
        const claimForm = claimModal ? claimModal.querySelector('form') : null;
        if (claimForm) claimForm.addEventListener('submit', submitSpartanClaim);

        const clipModal = document.getElementById('submitClipModal');
        const clipForm = clipModal ? clipModal.querySelector('form') : null;
        if (clipForm) clipForm.addEventListener('submit', submitCommunityClip);

        const matchModal = document.getElementById('logMatchModal');
        const matchPanelForm = document.querySelector('#logModeMatchPanel form') || (matchModal ? matchModal.querySelector('form') : null);
        if (matchPanelForm) matchPanelForm.addEventListener('submit', submitCommunityMatch);

        const trnPanelForm = document.querySelector('#logModeTournamentPanel form');
        if (trnPanelForm && trnPanelForm !== matchPanelForm) {
            trnPanelForm.addEventListener('submit', submitTournamentMvp);
        } else {
            const trnSubmitBtn = document.getElementById('trnMvpSubmitBtn');
            if (trnSubmitBtn) trnSubmitBtn.addEventListener('click', submitTournamentMvp);
        }

        const logModeMatchBtn = document.getElementById('logModeMatchBtn');
        if (logModeMatchBtn) logModeMatchBtn.addEventListener('click', () => switchLogMatchMode('match'));
        const logModeTrnBtn = document.getElementById('logModeTournamentBtn');
        if (logModeTrnBtn) logModeTrnBtn.addEventListener('click', () => switchLogMatchMode('tournament'));

        const trnLookupBtn = document.getElementById('trnMvpLookupBtn');
        if (trnLookupBtn) trnLookupBtn.addEventListener('click', () => lookupTournamentForMvp());
        const trnCodeInp = document.getElementById('trnMvpCodeInput');
        if (trnCodeInp) {
            trnCodeInp.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    lookupTournamentForMvp();
                }
            });
        }

        const matchLookupBtn = document.getElementById('matchCodeLookupBtn');
        if (matchLookupBtn) {
            matchLookupBtn.addEventListener('click', () => lookupGeneratedMatchCode());
        }
        const matchCodeInp = document.getElementById('matchCodeInput');
        if (matchCodeInp) {
            matchCodeInp.addEventListener('input', () => {
                const code = cleanMatchCode(matchCodeInp.value);
                if (code) lookupGeneratedMatchCode(code);
            });
        }

        const visionFileInp = document.getElementById('matchScoreboardFileInput');
        if (visionFileInp) {
            visionFileInp.addEventListener('change', async (ev) => {
                const file = ev.target?.files?.[0];
                if (!file) return;
                const statusEl = document.getElementById('matchVisionStatus');
                const setVisionMsg = (msg, isErr) => {
                    if (!statusEl) return;
                    statusEl.classList.remove('hidden');
                    statusEl.className = isErr
                        ? 'text-[11px] text-rose-200 bg-rose-950/50 border border-rose-500/35 rounded-lg px-2.5 py-1.5 leading-snug'
                        : 'text-[11px] text-emerald-200 bg-emerald-950/50 border border-emerald-500/30 rounded-lg px-2.5 py-1.5 leading-snug';
                    statusEl.textContent = msg;
                };
                setVisionMsg('⏳ Analizando foto del marcador con Gemini Vision...', false);

                try {
                    // Comprimir foto en canvas local antes de enviar (máx 1280px JPEG)
                    const dataUrl = await new Promise((resolve, reject) => {
                        const reader = new FileReader();
                        reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
                        reader.onload = () => {
                            const img = new Image();
                            img.onerror = () => reject(new Error('Formato de imagen no soportado.'));
                            img.onload = () => {
                                const maxW = 1280;
                                const scale = img.width > maxW ? (maxW / img.width) : 1;
                                const c = document.createElement('canvas');
                                c.width = Math.max(1, Math.round(img.width * scale));
                                c.height = Math.max(1, Math.round(img.height * scale));
                                c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
                                resolve(c.toDataURL('image/jpeg', 0.82));
                            };
                            img.src = reader.result;
                        };
                        reader.readAsDataURL(file);
                    });

                    const eaglePlayers = Array.isArray(state.lookedUpMatch?.eagle) ? state.lookedUpMatch.eagle : [];
                    const cobraPlayers = Array.isArray(state.lookedUpMatch?.cobra) ? state.lookedUpMatch.cobra : [];
                    const res = await fetch('/api/ai-coach', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            action: 'parse_scoreboard',
                            imageBase64: dataUrl,
                            mimeType: 'image/jpeg',
                            eaglePlayers,
                            cobraPlayers
                        })
                    });
                    const json = await res.json().catch(() => ({}));
                    if (!res.ok || !json.ok || !json.data) {
                        setVisionMsg(`⚠️ ${json.error || json.message || 'No se pudo leer el marcador. Escríbelo manualmente.'}`, true);
                        return;
                    }

                    const d = json.data;
                    const scoreEInp = document.getElementById('matchScoreEagle');
                    const scoreCInp = document.getElementById('matchScoreCobra');
                    const mapInp = document.getElementById('matchMapInput');
                    const mvpSel = document.getElementById('matchMvpSelect');

                    if (d.winnerSide === 'eagle' && scoreEInp && scoreCInp) {
                        const eVal = (Number.isFinite(d.eagleScore) && d.eagleScore <= 9) ? d.eagleScore : 1;
                        const cVal = (Number.isFinite(d.cobraScore) && d.cobraScore <= 9 && d.cobraScore < eVal) ? d.cobraScore : 0;
                        scoreEInp.value = String(eVal);
                        scoreCInp.value = String(cVal);
                    } else if (d.winnerSide === 'cobra' && scoreEInp && scoreCInp) {
                        const cVal = (Number.isFinite(d.cobraScore) && d.cobraScore <= 9) ? d.cobraScore : 1;
                        const eVal = (Number.isFinite(d.eagleScore) && d.eagleScore <= 9 && d.eagleScore < cVal) ? d.eagleScore : 0;
                        scoreEInp.value = String(eVal);
                        scoreCInp.value = String(cVal);
                    }

                    if (mapInp && (d.mapName || d.modeName)) {
                        mapInp.value = [d.modeName, d.mapName].filter(Boolean).join(' • ').slice(0, 48);
                    }

                    if (mvpSel && d.mvpGamertag) {
                        const targetNorm = String(d.mvpGamertag).toLowerCase().replace(/[^a-z0-9]/g, '');
                        const matchOpt = Array.from(mvpSel.options).find((opt) =>
                            opt.value && opt.value.toLowerCase().replace(/[^a-z0-9]/g, '') === targetNorm
                        );
                        if (matchOpt) mvpSel.value = matchOpt.value;
                    }

                    const summary = d.summaryNote || 'Marcador detectado. Revisa los números y pulsa GUARDAR RESULTADO.';
                    setVisionMsg(`✅ ${summary}`, false);
                    if (typeof window.trackCommercialEvent === 'function') window.trackCommercialEvent('vision_scoreboard_ok');
                } catch (err) {
                    setVisionMsg(`⚠️ ${err?.message || 'Error procesando la foto.'}`, true);
                } finally {
                    visionFileInp.value = '';
                }
            });
        }

        // Cierre haciendo clic en el fondo de los modales
        ['spartanClaimModal', 'submitClipModal', 'logMatchModal', 'googleWelcomeModal', 'tonightLobbyModal', 'communityHubModal', 'spartanProfileModal'].forEach(id => {
            const modal = document.getElementById(id);
            if (!modal) return;
            modal.addEventListener('click', (e) => {
                if (e.target === modal) {
                    if (id === 'googleWelcomeModal') closeGoogleWelcomeModal();
                    else closeCommunityModal(id);
                }
            });
        });
    }

    // ========================================================================
    // API PÚBLICA EN WINDOW
    // ========================================================================
    window.loadTonightLobbyToBalancer = loadTonightLobbyToBalancer;
    window.openGoogleWelcomeModal = openGoogleWelcomeModal;
    window.closeGoogleWelcomeModal = closeGoogleWelcomeModal;
    window.openTonightLobbyModal = openTonightLobbyModal;
    window.closeTonightLobbyModal = closeTonightLobbyModal;
    window.openCommunityHubModal = openCommunityHubModal;
    window.closeCommunityHubModal = closeCommunityHubModal;
    window.switchCommunityHubTab = switchCommunityHubTab;
    window.openSpartanProfileModal = openSpartanProfileModal;
    window.closeSpartanProfileModal = closeSpartanProfileModal;
    window.openSubmitClipFromProfile = openSubmitClipFromProfile;
    window.openSpartanClaimModal = openSpartanClaimModal;
    window.openSubmitClipModal = openSubmitClipModal;
    window.openLogMatchModal = openLogMatchModal;
    window.switchLogMatchMode = switchLogMatchMode;
    window.lookupTournamentForMvp = lookupTournamentForMvp;
    window.submitTournamentMvp = submitTournamentMvp;
    window.closeCommunityModal = closeCommunityModal;
    window.submitSpartanClaim = submitSpartanClaim;
    window.submitCommunityClip = submitCommunityClip;
    window.submitCommunityMatch = submitCommunityMatch;
    window.triggerGoogleSignIn = triggerGoogleSignIn;
    window.triggerDiscordSignIn = triggerDiscordSignIn;
    window.spartanLogout = spartanLogout;
    window.shareMvpMatchCard = shareMvpMatchCard;
    window.copyMvpRecapForWhatsApp = copyMvpRecapForWhatsApp;
    window.copyMvpRecapForDiscord = copyMvpRecapForDiscord;

    window.HaloCommunityHub = {
        getState: () => state,
        refresh: loadInitialData,
        saveCoachSnapshot,
        requireGoogleForAction,
        requireSignedInForRecruit,
        autoClaimRecruitedGamertag,
        isSignedIn: () => Boolean(state.user),
        hasLinkedGamertag: () => Boolean(state.profile?.gamertag),
        getLinkedGamertag: () => String(state.profile?.gamertag || ''),
        openGoogleWelcomeModal,
        closeGoogleWelcomeModal,
        openTonightLobbyModal,
        closeTonightLobbyModal,
        openCommunityHubModal,
        closeCommunityHubModal,
        switchCommunityHubTab,
        openSpartanProfileModal,
        closeSpartanProfileModal,
        openSubmitClipFromProfile,
        renderSpartanProfileModal,
        renderSidebarProfileButton,
        refreshSponsorMotion: () => {
            renderAuthHeader();
            renderSidebarProfileButton();
            const profModal = document.getElementById('spartanProfileModal');
            if (profModal && !profModal.classList.contains('hidden')) {
                renderSpartanProfileModal();
            }
        },
        syncGoogleGatedVisibility,
        registerGeneratedMatch,
        lookupGeneratedMatchCode,
        switchLogMatchMode,
        lookupTournamentForMvp,
        submitTournamentMvp,
        toggleTonightLobby,
        loadTonightLobbyToBalancer,
        triggerGoogleSignIn,
        triggerDiscordSignIn,
        spartanLogout,
        openSpartanClaimModal,
        openSubmitClipModal,
        openLogMatchModal,
        closeCommunityModal,
        submitSpartanClaim,
        submitCommunityClip,
        submitCommunityMatch,
        voteCommunityClip,
        shareMvpMatchCard,
        copyMvpRecapForWhatsApp,
        copyMvpRecapForDiscord
    };

    function init() {
        wireStaticDomEvents();
        renderAll();
        loadInitialData();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
