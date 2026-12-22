// ============================================================================
// HOLIDAY-25D-BG.JS — AMBIENTACIÓN NAVIDEÑA HALO "WINTER CONTINGENCY 2.5D"
// Despiece 2.5D por islas recortadas animado al scroll (Desktop + Móvil).
// Vigencia automática hasta el 01 de enero de 2027 (00:00 hora Colombia).
// Independiente del Roster, Balanceador, Torneos y Firestore.
// ============================================================================
(function () {
    'use strict';

    // 2027-01-01 00:00:00 COT (UTC-5) === 2027-01-01T05:00:00Z
    const HOLIDAY_END_UTC = Date.parse('2027-01-01T05:00:00Z');
    const isHolidayActive = Date.now() < HOLIDAY_END_UTC;

    window.HALO_HOLIDAY_25D_ACTIVE = isHolidayActive;
    if (!isHolidayActive) return;

    const STYLE_ID = 'haloHoliday25dStyles';
    const BACKDROP_ID = 'haloHoliday25dBackdrop';
    const FOREGROUND_SNOW_ID = 'haloHolidaySnowForeground';
    const MOBILE_CARD_ID = 'hh25MobileExplodeCard';

    // Geometría normalizada sobre unión de islas Hayabusa (464 x 1009) — regla anti-salto visual:
    // nunca se cambia la imagen entera por piezas; siempre son las 4 piezas recortadas.
    const HELMET_PARTS = [
        {
            id: 'crown',
            label: 'CRESTA HAYABUSA',
            src: 'assets/holiday-25d/parts/hayabusa-1.webp',
            z: 4,
            leftPct: 0.0,
            widthPct: 100.0,
            baseTopPct: 19.6,
            explodeDeltaPct: -19.6
        },
        {
            id: 'visor',
            label: 'VISOR DORADO',
            src: 'assets/holiday-25d/parts/hayabusa-2.webp',
            z: 3,
            leftPct: 33.19,
            widthPct: 61.64,
            baseTopPct: 40.8,
            explodeDeltaPct: -6.41
        },
        {
            id: 'chassis',
            label: 'MANDÍBULA SHINOBI',
            src: 'assets/holiday-25d/parts/hayabusa-3.webp',
            z: 2,
            leftPct: 8.41,
            widthPct: 87.5,
            baseTopPct: 45.2,
            explodeDeltaPct: 4.25
        },
        {
            id: 'collar',
            label: 'MÓDULO UNSC',
            src: 'assets/holiday-25d/parts/hayabusa-4.webp',
            z: 1,
            leftPct: 6.9,
            widthPct: 81.47,
            baseTopPct: 60.4,
            explodeDeltaPct: 17.0
        }
    ];

    function injectHolidayStyles() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            :root {
                --hud-accent: #7dd3fc;
                --hud-accent-2: #f5b800;
                --hud-glow: rgba(125, 211, 252, 0.22);
                --hud-visor-tint: rgba(125, 211, 252, 0.05);
                --hud-bg: rgba(4, 14, 28, 0.90);
                --hud-base-bg: #030914;
            }
            #bgDroneCanvas,
            #calloutContainer,
            #droneCalloutTooltip {
                display: none !important;
            }
            #haloHoliday25dBackdrop {
                position: fixed;
                inset: 0;
                z-index: 0;
                pointer-events: none;
                overflow: hidden;
                background: radial-gradient(circle at 50% 16%, #101824 0%, #070b12 58%, #04070d 100%);
            }
            .hh25-layer {
                position: absolute;
                inset: -4%;
                width: 108%;
                height: 108%;
                object-fit: cover;
                object-position: center center;
                will-change: transform;
                transform: translate3d(0, 0, 0);
                user-select: none;
            }
            .hh25-sky {
                opacity: 1;
                object-position: center 8%;
                filter: brightness(1.12) saturate(1.1);
            }
            @media (max-width: 767px) {
                .hh25-sky {
                    object-position: center 2%;
                }
            }
            .hh25-mid {
                opacity: 0.94;
                object-position: center bottom;
                filter: brightness(1.06);
                -webkit-mask-image: linear-gradient(to bottom, rgba(0,0,0,0) 0%, rgba(0,0,0,0.42) 28%, rgba(0,0,0,1) 54%, rgba(0,0,0,0.92) 100%);
                mask-image: linear-gradient(to bottom, rgba(0,0,0,0) 0%, rgba(0,0,0,0.42) 28%, rgba(0,0,0,1) 54%, rgba(0,0,0,0.92) 100%);
            }
            .hh25-fg-right {
                position: absolute;
                bottom: 8px;
                right: -12px;
                width: min(19vw, 240px);
                max-height: 50vh;
                height: auto;
                opacity: 0.88;
                will-change: transform;
                transform: translate3d(0, 0, 0);
                pointer-events: none;
                user-select: none;
                display: none;
                filter: drop-shadow(0 18px 36px rgba(0, 0, 0, 0.8)) brightness(1.12);
                -webkit-mask-image: radial-gradient(ellipse 82% 90% at 52% 48%, rgba(0,0,0,1) 58%, rgba(0,0,0,0) 100%);
                mask-image: radial-gradient(ellipse 82% 90% at 52% 48%, rgba(0,0,0,1) 58%, rgba(0,0,0,0) 100%);
            }
            /* Escenario Desktop 2.5D de Despiece del Casco Hayabusa (margen izquierdo libre) */
            .hh25-helmet-stage-desktop {
                position: absolute;
                left: 12px;
                top: 53%;
                transform: translate3d(0, -50%, 0);
                width: clamp(106px, calc((100vw - 1024px) / 2 - 18px), 218px);
                aspect-ratio: 464 / 1009;
                max-height: 68vh;
                display: none;
                perspective: 900px;
                will-change: transform, opacity;
                transition: opacity 220ms cubic-bezier(0.23, 1, 0.32, 1);
            }
            @media (min-width: 1260px) {
                .hh25-fg-right,
                .hh25-helmet-stage-desktop {
                    display: block;
                }
            }
            .hh25-studio-backlight {
                position: absolute;
                inset: 6% -18% 8% -18%;
                border-radius: 999px;
                background:
                    radial-gradient(ellipse 68% 42% at 50% 42%, rgba(245, 184, 0, 0.24) 0%, rgba(125, 211, 252, 0.14) 48%, transparent 78%);
                filter: blur(18px);
                opacity: 0.62;
                will-change: transform, opacity;
            }
            .hh25-helmet-rig {
                position: relative;
                width: 100%;
                height: 100%;
                transform-style: preserve-3d;
                will-change: transform;
            }
            .hh25-part-wrap {
                position: absolute;
                will-change: transform;
                transform: translate3d(0, 0, 0);
            }
            .hh25-part-img {
                display: block;
                width: 100%;
                height: auto;
                user-select: none;
                filter: drop-shadow(0 10px 18px rgba(0, 0, 0, 0.72));
            }
            .hh25-part-wrap[data-part-id="visor"] .hh25-part-img {
                filter: drop-shadow(0 0 14px rgba(245, 184, 0, 0.45)) drop-shadow(0 10px 16px rgba(0, 0, 0, 0.72));
            }
            .hh25-part-tag {
                position: absolute;
                left: 50%;
                bottom: -14px;
                transform: translateX(-50%);
                white-space: nowrap;
                font-family: 'Orbitron', sans-serif;
                font-size: 8px;
                font-weight: 700;
                letter-spacing: 0.08em;
                color: #e0f2fe;
                background: rgba(3, 10, 22, 0.94);
                border: 1px solid rgba(125, 211, 252, 0.52);
                border-radius: 4px;
                padding: 1px 6px;
                opacity: 0;
                display: none;
                transition: opacity 220ms cubic-bezier(0.23, 1, 0.32, 1);
            }
            @media (min-width: 1400px) {
                .hh25-part-tag {
                    display: inline-block;
                }
            }
            .hh25-part-wrap[data-part-id="visor"] .hh25-part-tag {
                color: #fde68a;
                border-color: rgba(245, 184, 0, 0.55);
            }
            .hh25-stage-hud {
                position: absolute;
                left: 50%;
                bottom: -24px;
                transform: translateX(-50%);
                white-space: nowrap;
                font-family: 'Orbitron', sans-serif;
                font-size: 7.5px;
                font-weight: 800;
                letter-spacing: 0.08em;
                color: rgba(186, 230, 253, 0.92);
                text-transform: uppercase;
                background: rgba(4, 14, 28, 0.86);
                border: 1px solid rgba(125, 211, 252, 0.34);
                padding: 2px 6px;
                border-radius: 999px;
            }
            .hh25-contrast-veil {
                position: absolute;
                inset: 0;
                background:
                    radial-gradient(ellipse 54% 74% at 50% 52%, rgba(2, 8, 18, 0.44) 0%, rgba(2, 8, 18, 0.14) 68%, rgba(2, 8, 18, 0.06) 100%),
                    linear-gradient(180deg, rgba(3, 9, 20, 0.18) 0%, rgba(3, 9, 20, 0.06) 34%, rgba(3, 9, 20, 0.30) 100%);
            }
            .hh25-season-glow {
                position: absolute;
                inset: 0;
                background:
                    radial-gradient(circle at 12% 55%, rgba(245, 184, 0, 0.09) 0%, transparent 32%),
                    radial-gradient(circle at 86% 80%, rgba(225, 29, 72, 0.07) 0%, transparent 34%),
                    radial-gradient(circle at 50% 10%, rgba(125, 211, 252, 0.08) 0%, transparent 45%);
            }
            #haloHolidaySnowCanvas {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
            }
            #${FOREGROUND_SNOW_ID} {
                position: fixed;
                inset: 0;
                width: 100%;
                height: 100%;
                z-index: 25;
                pointer-events: none;
            }

            /* Vitrina compacta 2.5D Hayabusa para Móvil / Tablet (<1200px) — ubicada al cierre del Roster (0px robados arriba) */
            #${MOBILE_CARD_ID} {
                display: grid;
                grid-template-columns: minmax(0, 1fr) 98px;
                gap: 12px;
                align-items: center;
                padding: 12px 14px;
                border-radius: 14px;
                background: linear-gradient(135deg, rgba(12, 18, 28, 0.88) 0%, rgba(5, 11, 22, 0.94) 100%);
                backdrop-filter: blur(14px);
                -webkit-backdrop-filter: blur(14px);
                border: 1px solid rgba(125, 211, 252, 0.28);
                box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
                position: relative;
                overflow: hidden;
            }
            @media (min-width: 1260px) {
                #${MOBILE_CARD_ID} {
                    display: none;
                }
            }
            .hh25-mob-stage {
                position: relative;
                width: 92px;
                aspect-ratio: 464 / 1009;
                margin: 0 auto;
            }
            .hh25-mob-progress-track {
                height: 4px;
                border-radius: 999px;
                background: rgba(148, 163, 184, 0.22);
                overflow: hidden;
            }
            .hh25-mob-progress-fill {
                height: 100%;
                width: 0%;
                border-radius: 999px;
                background: linear-gradient(90deg, #7dd3fc 0%, #f5b800 100%);
                will-change: width;
            }
            .hh25-mob-btn {
                min-height: 42px;
                padding: 6px 12px;
                border-radius: 8px;
                font-family: 'Orbitron', sans-serif;
                font-size: 10px;
                font-weight: 700;
                border: 1px solid rgba(125, 211, 252, 0.4);
                background: rgba(125, 211, 252, 0.12);
                color: #e0f2fe;
                transition: transform 150ms cubic-bezier(0.23, 1, 0.32, 1), background-color 150ms;
            }
            .hh25-mob-btn:active {
                transform: scale(0.96);
            }
            @media (prefers-reduced-motion: reduce) {
                .hh25-layer,
                .hh25-fg-right,
                .hh25-part-wrap {
                    transition: none !important;
                }
            }
        `;
        document.head.appendChild(style);
    }

    function buildHelmetPartsMarkup(includeTags) {
        return HELMET_PARTS.map((p) => `
            <div class="hh25-part-wrap" data-part-id="${p.id}" data-base-top="${p.baseTopPct}" data-explode-delta="${p.explodeDeltaPct}" style="left:${p.leftPct}%;width:${p.widthPct}%;top:${p.baseTopPct}%;z-index:${p.z};">
                <img class="hh25-part-img" src="${p.src}" alt="" loading="eager" decoding="async" />
                ${includeTags ? `<span class="hh25-part-tag">${p.label}</span>` : ''}
            </div>
        `).join('');
    }

    function buildMobileExplodeCard() {
        if (document.getElementById(MOBILE_CARD_ID)) return null;
        const mainGrid = document.getElementById('mainGridContainer');
        const rosterCol = document.getElementById('rosterSectionCol');
        const targetParent = mainGrid || (rosterCol ? rosterCol.parentNode : null);
        if (!targetParent) return null;

        const card = document.createElement('section');
        card.id = MOBILE_CARD_ID;
        card.setAttribute('aria-label', 'Ambientación invernal Halo Hayabusa 2.5D');
        card.className = 'col-span-full w-full';
        card.innerHTML = `
            <div class="space-y-2 min-w-0">
                <div class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-400/35 text-[9px] font-orbitron font-bold text-cyan-200 tracking-wider uppercase whitespace-nowrap">
                    <span>❄️ WINTER CONTINGENCY · 2.5D</span>
                </div>
                <h3 class="font-orbitron font-black text-sm text-white leading-tight">Casco Hayabusa en Despiece</h3>
                <p class="text-[11px] text-slate-300 leading-snug">Sus 4 capas se abren con el scroll o tócalo para armarlo y despiezarlo.</p>
                <div class="space-y-1 pt-0.5">
                    <div class="flex items-center justify-between text-[9px] font-orbitron text-slate-400">
                        <span id="hh25MobStateLabel">ENSAMBLADO</span>
                        <span id="hh25MobPctLabel" class="text-amber-300 tabular-nums">0%</span>
                    </div>
                    <div class="hh25-mob-progress-track">
                        <div id="hh25MobProgressFill" class="hh25-mob-progress-fill"></div>
                    </div>
                </div>
                <div class="pt-0.5">
                    <button type="button" id="hh25MobToggleBtn" class="hh25-mob-btn">Despiezar / Armar</button>
                </div>
            </div>
            <div class="hh25-mob-stage" id="hh25MobHelmetStage">
                <div class="hh25-studio-backlight" data-hh25-backlight="1"></div>
                <div class="hh25-helmet-rig" data-hh25-rig="1">
                    ${buildHelmetPartsMarkup(false)}
                </div>
            </div>
        `;

        // Ubicación móvil limpia: al cierre del contenedor principal (0px desperdiciados antes del Roster)
        targetParent.appendChild(card);
        return card;
    }

    function buildHolidayBackdrop() {
        if (document.getElementById(BACKDROP_ID) || !document.body) return;

        const root = document.createElement('div');
        root.id = BACKDROP_ID;
        root.setAttribute('aria-hidden', 'true');
        root.innerHTML = `
            <img class="hh25-layer hh25-sky" data-depth="0.10" src="assets/holiday-25d/layer1-sky.webp" alt="" loading="eager" decoding="async" />
            <img class="hh25-layer hh25-mid" data-depth="0.24" src="assets/holiday-25d/layer2-forerunner.webp" alt="" loading="eager" decoding="async" />
            <div class="hh25-season-glow"></div>
            <div class="hh25-contrast-veil"></div>
            <div class="hh25-helmet-stage-desktop" id="hh25DesktopHelmetStage">
                <div class="hh25-studio-backlight" data-hh25-backlight="1"></div>
                <div class="hh25-helmet-rig" data-hh25-rig="1">
                    ${buildHelmetPartsMarkup(true)}
                </div>
                <div class="hh25-stage-hud" id="hh25DesktopStateHud">HAYABUSA · 0%</div>
            </div>
            <img class="hh25-fg-right" data-depth="0.40" src="assets/holiday-25d/layer3-right.webp" alt="" loading="lazy" decoding="async" />
            <canvas id="haloHolidaySnowCanvas"></canvas>
        `;

        const droneCanvas = document.getElementById('bgDroneCanvas');
        if (droneCanvas && droneCanvas.parentNode === document.body) {
            document.body.insertBefore(root, droneCanvas);
        } else {
            document.body.prepend(root);
        }

        const mapLbl = document.getElementById('currentMapLabel');
        if (mapLbl) {
            mapLbl.textContent = '❄️ WINTER CONTINGENCY • TEMPORADA NAVIDEÑA (Zeta Halo 2.5D)';
        }

        // Lienzo de nieve en primer plano (z-index: 25, pasa por delante del Roster sin bloquear clics)
        let fgSnowCanvas = document.getElementById(FOREGROUND_SNOW_ID);
        if (!fgSnowCanvas) {
            fgSnowCanvas = document.createElement('canvas');
            fgSnowCanvas.id = FOREGROUND_SNOW_ID;
            fgSnowCanvas.setAttribute('aria-hidden', 'true');
            document.body.appendChild(fgSnowCanvas);
        }

        const mobileCard = buildMobileExplodeCard();
        initExplodeParallaxAndSnow(root, mobileCard, fgSnowCanvas);
    }

    function computeScrollExplodeProgress() {
        const doc = document.documentElement;
        const maxScroll = Math.max(480, (doc.scrollHeight - window.innerHeight) || 900);
        const y = Math.max(0, window.scrollY || 0);
        // Curva simétrica suave:
        // 0..55% del recorrido abre progresivamente (0 -> 1)
        // 55..75% mantiene el despiece abierto en punto óptimo (1)
        // 75..100% vuelve a re-ensamblar suavemente (1 -> 0)
        const p = Math.min(1, y / Math.min(maxScroll, 1300));
        if (p <= 0.55) {
            const t = p / 0.55;
            return 1 - Math.pow(1 - t, 3); // easeOutCubic
        }
        if (p <= 0.78) {
            return 1;
        }
        const back = (p - 0.78) / 0.22;
        return Math.max(0, 1 - (back * back * (3 - 2 * back)));
    }

    function initExplodeParallaxAndSnow(root, mobileCard, fgSnowCanvas) {
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
        const parallaxNodes = Array.from(root.querySelectorAll('[data-depth]'));
        const desktopStage = document.getElementById('hh25DesktopHelmetStage');
        const desktopHud = document.getElementById('hh25DesktopStateHud');
        const mobileStage = document.getElementById('hh25MobHelmetStage');
        const mobStateLabel = document.getElementById('hh25MobStateLabel');
        const mobPctLabel = document.getElementById('hh25MobPctLabel');
        const mobProgressFill = document.getElementById('hh25MobProgressFill');
        const mobToggleBtn = document.getElementById('hh25MobToggleBtn');
        const snowCanvas = document.getElementById('haloHolidaySnowCanvas');
        const ctx = snowCanvas ? snowCanvas.getContext('2d') : null;
        const fgCtx = fgSnowCanvas ? fgSnowCanvas.getContext('2d') : null;

        let manualMobileOverride = null; // null = auto scroll, 0 = armado, 1 = despiezado
        let manualOverrideScrollY = 0;
        let cachedDesktopHeight = 340;
        let cachedMobileHeight = 200;
        let cachedMobileScrollExplode = 0;
        let cachedDesktopScrollExplode = 0;

        function refreshScrollTargets() {
            cachedDesktopScrollExplode = computeScrollExplodeProgress();
            if (width < 1260 && mobileCard) {
                const rect = mobileCard.getBoundingClientRect();
                const vh = Math.max(1, window.innerHeight);
                const raw = (vh - rect.top) / (vh * 0.72);
                const clamped = Math.max(0, Math.min(1, raw));
                cachedMobileScrollExplode = 1 - Math.pow(1 - clamped, 3);
            }
            if (desktopStage && width >= 1260) {
                const mg = document.getElementById('mainGridContainer');
                const expandedNarrow = Boolean(mg && mg.classList.contains('max-w-7xl') && width < 1560);
                desktopStage.style.opacity = expandedNarrow ? '0' : '1';
            }
        }

        if (mobToggleBtn) {
            mobToggleBtn.addEventListener('click', () => {
                manualOverrideScrollY = window.scrollY || 0;
                if (manualMobileOverride === null) {
                    manualMobileOverride = currentExplode > 0.4 ? 0 : 1;
                } else {
                    manualMobileOverride = manualMobileOverride > 0.5 ? 0 : 1;
                }
                if (reduceMotion) {
                    currentExplode = manualMobileOverride;
                    applyExplodeToStage(mobileStage, currentExplode, 0, 0, cachedMobileHeight);
                    const pct = Math.round(currentExplode * 100);
                    if (mobStateLabel) mobStateLabel.textContent = pct >= 65 ? 'DESPIEZADO' : 'ENSAMBLADO';
                    if (mobPctLabel) mobPctLabel.textContent = `${pct}%`;
                    if (mobProgressFill) mobProgressFill.style.width = `${pct}%`;
                }
            });
        }

        let targetX = 0;
        let targetY = 0;
        let currentX = 0;
        let currentY = 0;
        let currentExplode = 0;
        let width = window.innerWidth;
        let height = window.innerHeight;
        let bgFlakes = [];
        let fgFlakes = [];
        let rafId = 0;

        function createFlakes() {
            const bgCount = width < 768 ? 50 : 95;
            bgFlakes = Array.from({ length: bgCount }, (_, idx) => ({
                x: Math.random() * width,
                y: Math.random() * height,
                r: 0.75 + Math.random() * 1.15,
                vy: 0.25 + Math.random() * 0.42,
                vx: 0.08 + Math.random() * 0.16,
                phase: Math.random() * Math.PI * 2,
                alpha: 0.22 + Math.random() * 0.26,
                tint: (idx % 10 === 0) ? '245, 215, 130' : '214, 240, 255'
            }));

            const fgCount = width < 768 ? 38 : 70;
            fgFlakes = Array.from({ length: fgCount }, (_, idx) => {
                const isHeroFlake = idx % 4 === 0;
                return {
                    x: Math.random() * width,
                    y: Math.random() * height,
                    r: isHeroFlake ? (2.3 + Math.random() * 1.7) : (1.3 + Math.random() * 1.2),
                    vy: isHeroFlake ? (0.72 + Math.random() * 0.58) : (0.48 + Math.random() * 0.42),
                    vx: isHeroFlake ? (0.26 + Math.random() * 0.26) : (0.14 + Math.random() * 0.2),
                    phase: Math.random() * Math.PI * 2,
                    alpha: isHeroFlake ? (0.44 + Math.random() * 0.28) : (0.30 + Math.random() * 0.24),
                    glow: isHeroFlake,
                    tint: (idx % 11 === 0) ? '253, 224, 130' : '236, 248, 255'
                };
            });
        }

        function resizeCanvas() {
            width = window.innerWidth;
            height = window.innerHeight;
            const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
            if (snowCanvas) {
                snowCanvas.width = Math.floor(width * dpr);
                snowCanvas.height = Math.floor(height * dpr);
                if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            }
            if (fgSnowCanvas) {
                fgSnowCanvas.width = Math.floor(width * dpr);
                fgSnowCanvas.height = Math.floor(height * dpr);
                if (fgCtx) fgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
            }
            createFlakes();
            if (desktopStage && width >= 1260) {
                cachedDesktopHeight = desktopStage.clientHeight || 340;
            }
            if (mobileStage && width < 1260) {
                cachedMobileHeight = mobileStage.clientHeight || 200;
            }
            refreshScrollTargets();
        }

        function applyExplodeToStage(stageEl, explodeVal, tiltX, tiltY, cachedHeight) {
            if (!stageEl) return;
            const stageHeight = cachedHeight || 340;
            const rig = stageEl.querySelector('[data-hh25-rig]');
            const backlight = stageEl.querySelector('[data-hh25-backlight]');
            const parts = stageEl.querySelectorAll('.hh25-part-wrap');

            if (rig && finePointer && !reduceMotion) {
                rig.style.transform = `rotateY(${(tiltX * 7).toFixed(2)}deg) rotateX(${(-tiltY * 5).toFixed(2)}deg)`;
            }
            if (backlight) {
                const blOpacity = (0.48 + explodeVal * 0.44).toFixed(2);
                const blScale = (0.94 + explodeVal * 0.18).toFixed(3);
                backlight.style.opacity = blOpacity;
                backlight.style.transform = `scale(${blScale})`;
            }

            parts.forEach((wrap) => {
                const deltaPct = Number(wrap.getAttribute('data-explode-delta') || 0);
                const dyPx = ((deltaPct / 100) * stageHeight * explodeVal).toFixed(2);
                const pid = wrap.getAttribute('data-part-id');
                const scaleBoost = (pid === 'visor') ? (1 + explodeVal * 0.05) : 1;
                wrap.style.transform = `translate3d(0, ${dyPx}px, 0) scale(${scaleBoost.toFixed(3)})`;

                const tag = wrap.querySelector('.hh25-part-tag');
                if (tag) {
                    tag.style.opacity = explodeVal > 0.50 ? String(Math.min(0.96, (explodeVal - 0.50) / 0.30).toFixed(2)) : '0';
                }
            });
        }

        resizeCanvas();
        window.addEventListener('resize', resizeCanvas, { passive: true });
        window.addEventListener('scroll', () => {
            if (manualMobileOverride !== null && Math.abs((window.scrollY || 0) - manualOverrideScrollY) > 140) {
                manualMobileOverride = null;
            }
            refreshScrollTargets();
        }, { passive: true });

        if (!reduceMotion && finePointer) {
            window.addEventListener('pointermove', (e) => {
                targetX = ((e.clientX / Math.max(1, width)) - 0.5) * 2;
                targetY = ((e.clientY / Math.max(1, height)) - 0.5) * 2;
            }, { passive: true });
        }

        if (reduceMotion) {
            applyExplodeToStage(desktopStage, 0.35, 0, 0, cachedDesktopHeight);
            applyExplodeToStage(mobileStage, 0.35, 0, 0, cachedMobileHeight);
            return;
        }

        let tick = 0;
        function frame() {
            rafId = 0;
            if (document.hidden) return;
            tick += 0.014;

            if (tick % 4 < 0.02 && Date.now() >= HOLIDAY_END_UTC) {
                window.HALO_HOLIDAY_25D_ACTIVE = false;
                root.remove();
                fgSnowCanvas?.remove();
                mobileCard?.remove();
                document.getElementById(STYLE_ID)?.remove();
                if (typeof window.initThreeDroneBackground === 'function') {
                    window.initThreeDroneBackground();
                }
                return;
            }

            currentX += (targetX - currentX) * 0.05;
            currentY += (targetY - currentY) * 0.05;

            const targetExplode = (width < 1260)
                ? (manualMobileOverride !== null ? manualMobileOverride : cachedMobileScrollExplode)
                : cachedDesktopScrollExplode;
            currentExplode += (targetExplode - currentExplode) * 0.12;

            // 1. Paralaje de planos ambientales (Anillo + Forerunner + Baliza derecha)
            for (const el of parallaxNodes) {
                const depth = Number(el.getAttribute('data-depth') || 0.2);
                const maxShift = finePointer ? 22 : 0;
                const tx = (-currentX * maxShift * depth).toFixed(2);
                const ty = ((-currentY * maxShift * 0.6 * depth) - (currentExplode * 24 * depth)).toFixed(2);
                el.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
            }

            // 2. Despiece 2.5D en vivo del Casco Hayabusa (solo escenario activo)
            const pct = Math.round(currentExplode * 100);
            if (width >= 1260) {
                applyExplodeToStage(desktopStage, currentExplode, currentX, currentY, cachedDesktopHeight);
                if (desktopHud) {
                    desktopHud.textContent = pct >= 65
                        ? 'HAYABUSA · ABIERTO'
                        : (pct >= 18 ? `HAYABUSA · ${pct}%` : 'HAYABUSA · 2.5D');
                }
            } else {
                applyExplodeToStage(mobileStage, currentExplode, 0, 0, cachedMobileHeight);
                if (mobStateLabel) {
                    mobStateLabel.textContent = pct >= 65 ? 'DESPIEZADO' : (pct >= 18 ? 'ABRIENDO CAPAS' : 'ENSAMBLADO');
                }
                if (mobPctLabel) mobPctLabel.textContent = `${pct}%`;
                if (mobProgressFill) mobProgressFill.style.width = `${pct}%`;
            }

            // 3. Nieve polar en 2 planos reales (fondo detrás del Roster + primer plano delante del Roster)
            if (ctx) {
                ctx.clearRect(0, 0, width, height);
                for (const f of bgFlakes) {
                    f.y += f.vy;
                    f.x += f.vx + Math.sin(tick + f.phase) * 0.24;
                    if (f.y > height + 8) {
                        f.y = -8;
                        f.x = Math.random() * width;
                    }
                    if (f.x > width + 8) f.x = -8;
                    if (f.x < -8) f.x = width + 8;

                    ctx.beginPath();
                    ctx.fillStyle = `rgba(${f.tint}, ${f.alpha})`;
                    ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
                    ctx.fill();
                }
            }
            if (fgCtx) {
                fgCtx.clearRect(0, 0, width, height);
                for (const f of fgFlakes) {
                    f.y += f.vy;
                    f.x += f.vx + Math.sin(tick * 1.25 + f.phase) * 0.42;
                    if (f.y > height + 10) {
                        f.y = -10;
                        f.x = Math.random() * width;
                    }
                    if (f.x > width + 10) f.x = -10;
                    if (f.x < -10) f.x = width + 10;

                    if (f.glow) {
                        const grad = fgCtx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.r * 2.1);
                        grad.addColorStop(0, `rgba(${f.tint}, ${f.alpha})`);
                        grad.addColorStop(0.55, `rgba(${f.tint}, ${(f.alpha * 0.42).toFixed(2)})`);
                        grad.addColorStop(1, `rgba(${f.tint}, 0)`);
                        fgCtx.beginPath();
                        fgCtx.fillStyle = grad;
                        fgCtx.arc(f.x, f.y, f.r * 2.1, 0, Math.PI * 2);
                        fgCtx.fill();
                    } else {
                        fgCtx.beginPath();
                        fgCtx.fillStyle = `rgba(${f.tint}, ${f.alpha})`;
                        fgCtx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
                        fgCtx.fill();
                    }
                }
            }

            rafId = requestAnimationFrame(frame);
        }

        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && !rafId) {
                rafId = requestAnimationFrame(frame);
            }
        });

        rafId = requestAnimationFrame(frame);
    }

    injectHolidayStyles();
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', buildHolidayBackdrop, { once: true });
    } else {
        buildHolidayBackdrop();
    }
})();
