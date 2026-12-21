(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.HaloTournamentEngine = factory();
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const OFFICIAL_COLORS = [
        { id: 'rojo',      name: 'Rojo',      hex: '#e31e24', textHex: '#ffffff', icon: 'shield',    svgPath: 'M12 2L4 5.5v6c0 5.1 3.4 9.7 8 10.9 4.6-1.2 8-5.8 8-10.9v-6L12 2zm0 3.2l5 2.2v4.1c0 3.5-2.1 6.8-5 7.9-2.9-1.1-5-4.4-5-7.9V7.4l5-2.2z' },
        { id: 'azul',      name: 'Azul',      hex: '#009fe3', textHex: '#ffffff', icon: 'rings',     svgPath: 'M12 3a9 9 0 100 18 9 9 0 000-18zm0 3.2a5.8 5.8 0 110 11.6 5.8 5.8 0 010-11.6zm0 2.8a3 3 0 100 6 3 3 0 000-6z' },
        { id: 'amarillo',  name: 'Amarillo',  hex: '#f5b800', textHex: '#111317', icon: 'bolt',      svgPath: 'M13.5 2L4 14h6.8l-1.3 8L20 10h-6.8l.3-8z' },
        { id: 'verde',     name: 'Verde',     hex: '#70c517', textHex: '#ffffff', icon: 'crest',     svgPath: 'M11 2h2v3.1a7 7 0 015.9 5.9H22v2h-3.1a7 7 0 01-5.9 5.9V22h-2v-3.1A7 7 0 015.1 13H2v-2h3.1A7 7 0 0111 5.1V2zm1 5a5 5 0 100 10 5 5 0 000-10zm0 3a2 2 0 110 4 2 2 0 010-4z' },
        { id: 'gris',      name: 'Gris',      hex: '#64748b', textHex: '#ffffff', icon: 'hexagon',   svgPath: 'M12 2l8.66 5v10L12 22l-8.66-5V7L12 2zm0 3.8L6.5 9v6l5.5 3.2 5.5-3.2V9L12 5.8z' },
        { id: 'magenta',   name: 'Magenta',   hex: '#d946ef', textHex: '#ffffff', icon: 'diamond',   svgPath: 'M12 2l9 10-9 10-9-10L12 2zm0 4.2L6.8 12 12 17.8 17.2 12 12 6.2z' },
        { id: 'morado',    name: 'Morado',    hex: '#2b1e3d', textHex: '#ffffff', icon: 'helm',      svgPath: 'M12 2C7.6 2 4 5.4 4 9.8v4.7L6.8 19h10.4L20 14.5V9.8C20 5.4 16.4 2 12 2zm-4.5 8.5h9l-1.5 3h-6l-1.5-3z' },
        { id: 'naranja',   name: 'Naranja',   hex: '#ea580c', textHex: '#ffffff', icon: 'flame',     svgPath: 'M12.5 2c1.8 3.6 6.5 5.9 6.5 11.2a7 7 0 11-14 0c0-2.7 1.3-5.2 3.4-6.9-.2 2 .8 3.3 2.2 3.8-1-2.6-.3-5.5 1.9-8.1z' },
        { id: 'cian',      name: 'Cian',      hex: '#06b6d4', textHex: '#111317', icon: 'prism',     svgPath: 'M12 2.5L2 19.5h20L12 2.5zm0 5.4l4.9 8.6H7.1L12 7.9z' },
        { id: 'blanco',    name: 'Blanco',    hex: '#f8fafc', textHex: '#111317', icon: 'crown',     svgPath: 'M3 18h18v2.5H3V18zm0-2.2l2.2-9.3 4.8 4.2L12 4l2 6.7 4.8-4.2L21 15.8H3z' },
        { id: 'negro',     name: 'Negro',     hex: '#111317', textHex: '#f5b800', icon: 'helmet',    svgPath: 'M12 2C7.6 2 4 5.4 4 9.8v4.7L6.8 19h10.4L20 14.5V9.8C20 5.4 16.4 2 12 2zm-4.5 8.5h9l-1.5 3h-6l-1.5-3z' },
        { id: 'rosa',      name: 'Rosa',      hex: '#e5195b', textHex: '#ffffff', icon: 'star',      svgPath: 'M12 2l2.9 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l7.1-1.01L12 2z' },
        { id: 'lima',      name: 'Lima',      hex: '#d8f000', textHex: '#111317', icon: 'radar',     svgPath: 'M12 3a9 9 0 109 9h-2.8a6.2 6.2 0 11-6.2-6.2V3zm0 4a5 5 0 105 5h-2.5a2.5 2.5 0 11-2.5-2.5V7z' },
        { id: 'turquesa',  name: 'Turquesa',  hex: '#0d9488', textHex: '#ffffff', icon: 'trident',   svgPath: 'M11 2h2v14h2.5l1.5-8 2 .5-1.8 9.5H13v4h-2v-4H6.8L5 8.5l2-.5 1.5 8H11V2z' },
        { id: 'dorado',    name: 'Dorado',    hex: '#c9a255', textHex: '#111317', icon: 'trophy',    svgPath: 'M5 3h14v4a7 7 0 01-5.5 6.8V17H17v3H7v-3h3.5v-3.2A7 7 0 015 7V3z' },
        { id: 'carmesi',   name: 'Carmesí',   hex: '#991b1b', textHex: '#ffffff', icon: 'sword',     svgPath: 'M16.5 2L22 7.5 10.5 19l-2.5-.5L5.5 21 3 18.5l2.5-2.5-.5-2.5L16.5 2z' }
    ].map((c) => ({
        ...c,
        voiceChannel: `🔊 Voz: Equipo ${c.name}`
    }));

    const ARENA_PASS_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const ARENA_PASS_PLANS = {
        casual: { id: 'casual', name: 'Casual', priceCop: 0, maxPlayers: 16, requiresPin: false, allowBracketAdmin: false },
        express: { id: 'express', name: 'Pass Express', priceCop: 15000, maxPlayers: 20, requiresPin: true, allowBracketAdmin: false },
        pro: { id: 'pro', name: 'Pass Pro', priceCop: 50000, maxPlayers: 60, requiresPin: true, allowBracketAdmin: false },
        legends: { id: 'legends', name: 'Pass Legends', priceCop: 80000, maxPlayers: 100, requiresPin: true, allowBracketAdmin: true },
        deluxe: { id: 'deluxe', name: 'Pass Deluxe', priceCop: 100000, maxPlayers: 999, requiresPin: true, allowBracketAdmin: true }
    };

    function generateTournamentId(rng) {
        const rand = typeof rng === 'function' ? rng : Math.random;
        let code = '';
        for (let i = 0; i < 6; i++) {
            code += ARENA_PASS_ALPHABET.charAt(Math.floor(rand() * ARENA_PASS_ALPHABET.length));
        }
        return `TRN-${code}`;
    }

    function getTeamColorByIndex(idx) {
        const base = OFFICIAL_COLORS[idx % OFFICIAL_COLORS.length];
        const cycle = Math.floor(idx / OFFICIAL_COLORS.length);
        if (cycle === 0) {
            return { ...base, teamId: `team-${base.id}` };
        }
        const suffixes = ['', ' II', ' III', ' IV'];
        const suffix = suffixes[cycle] || ` ${cycle + 1}`;
        const name = `${base.name}${suffix}`;
        return {
            ...base,
            id: `${base.id}-${cycle + 1}`,
            teamId: `team-${base.id}-${cycle + 1}`,
            name,
            voiceChannel: `🔊 Voz: Equipo ${name}`
        };
    }

    function shuffle(arr, rng) {
        const copy = arr.slice();
        const rand = typeof rng === 'function' ? rng : Math.random;
        for (let i = copy.length - 1; i > 0; i--) {
            const j = Math.floor(rand() * (i + 1));
            const tmp = copy[i];
            copy[i] = copy[j];
            copy[j] = tmp;
        }
        return copy;
    }

    function getTeamSize(teamFormat) {
        if (teamFormat === '2v2' || teamFormat === 2 || teamFormat === 4) return 2;
        if (teamFormat === '3v3' || teamFormat === 3 || teamFormat === 6) return 3;
        if (teamFormat === '4v4' || teamFormat === 4 || teamFormat === 8) return 4;
        throw new Error(`Formato no válido: ${teamFormat}`);
    }

    function normalizeKey(str) {
        return String(str || '').trim().toLowerCase().replace(/\s+/g, ' ');
    }

    function computeTeamsSpread(teams) {
        let min = Infinity;
        let max = -Infinity;
        for (const t of teams) {
            const sum = t.reduce((acc, p) => acc + p.pts, 0);
            if (sum < min) min = sum;
            if (sum > max) max = sum;
        }
        return max - min;
    }

    function buildSingleStrictPartition(players, teamCount, teamSize, rng, useRandomInit) {
        const randomized = shuffle(players, rng).map((p) => ({
            ...p,
            pts: Math.max(1, Math.min(25, Math.round(Number(p.pts) || 12)))
        }));

        const buckets = Array.from({ length: teamCount }, () => []);
        if (useRandomInit) {
            for (let i = 0; i < randomized.length; i++) {
                buckets[i % teamCount].push(randomized[i]);
            }
        } else {
            const sorted = randomized.slice().sort((a, b) => b.pts - a.pts);
            // Snake draft inicial
            for (let i = 0; i < sorted.length; i++) {
                const cycle = Math.floor(i / teamCount);
                const idx = cycle % 2 === 0 ? (i % teamCount) : (teamCount - 1 - (i % teamCount));
                buckets[idx].push(sorted[i]);
            }
        }

        // Búsqueda local por intercambios (2-swap) hasta alcanzar brecha <= 1 (ideal 0)
        const sums = buckets.map((b) => b.reduce((a, p) => a + p.pts, 0));
        for (let iter = 0; iter < 4000; iter++) {
            let maxIdx = 0;
            let minIdx = 0;
            for (let i = 1; i < teamCount; i++) {
                if (sums[i] > sums[maxIdx]) maxIdx = i;
                if (sums[i] < sums[minIdx]) minIdx = i;
            }
            const curSpread = sums[maxIdx] - sums[minIdx];
            if (curSpread === 0) break;

            let improved = false;
            let bestSwap = null;
            let bestNewDiff = curSpread;

            // Intentar reducir distancia entre maxIdx y minIdx, o contra cualquier otro equipo
            const targets = [minIdx];
            for (let t = 0; t < teamCount; t++) {
                if (t !== maxIdx && t !== minIdx) targets.push(t);
            }

            for (const otherIdx of targets) {
                for (let i = 0; i < teamSize; i++) {
                    for (let j = 0; j < teamSize; j++) {
                        const pA = buckets[maxIdx][i];
                        const pB = buckets[otherIdx][j];
                        if (pA.pts === pB.pts) continue;
                        const newMax = sums[maxIdx] - pA.pts + pB.pts;
                        const newOther = sums[otherIdx] - pB.pts + pA.pts;
                        const oldPairSpread = Math.abs(sums[maxIdx] - sums[otherIdx]);
                        const newPairSpread = Math.abs(newMax - newOther);
                        if (newPairSpread < oldPairSpread && newMax <= sums[maxIdx] && newOther <= sums[maxIdx]) {
                            const tempSums = sums.slice();
                            tempSums[maxIdx] = newMax;
                            tempSums[otherIdx] = newOther;
                            const nextSpread = Math.max(...tempSums) - Math.min(...tempSums);
                            if (nextSpread < bestNewDiff || (nextSpread === curSpread && newPairSpread < bestNewDiff)) {
                                bestNewDiff = nextSpread;
                                bestSwap = { a: maxIdx, i, b: otherIdx, j };
                            }
                        }
                    }
                }
                if (bestSwap && bestNewDiff <= 1) break;
            }

            if (bestSwap) {
                const { a, i, b, j } = bestSwap;
                const tmp = buckets[a][i];
                buckets[a][i] = buckets[b][j];
                buckets[b][j] = tmp;
                sums[a] = buckets[a].reduce((acc, p) => acc + p.pts, 0);
                sums[b] = buckets[b].reduce((acc, p) => acc + p.pts, 0);
                improved = true;
            }

            if (!improved) {
                // Perturbación aleatoria pequeña si se estancó con spread > 1
                if (curSpread <= 1) break;
                const rA = Math.floor((typeof rng === 'function' ? rng : Math.random)() * teamCount);
                const rB = Math.floor((typeof rng === 'function' ? rng : Math.random)() * teamCount);
                if (rA !== rB) {
                    const ri = Math.floor((typeof rng === 'function' ? rng : Math.random)() * teamSize);
                    const rj = Math.floor((typeof rng === 'function' ? rng : Math.random)() * teamSize);
                    const tmp = buckets[rA][ri];
                    buckets[rA][ri] = buckets[rB][rj];
                    buckets[rB][rj] = tmp;
                    sums[rA] = buckets[rA].reduce((acc, p) => acc + p.pts, 0);
                    sums[rB] = buckets[rB].reduce((acc, p) => acc + p.pts, 0);
                }
            }
        }

        return {
            buckets: buckets.map((b) => b.slice().sort((x, y) => y.pts - x.pts)),
            spread: computeTeamsSpread(buckets)
        };
    }

    function partitionSignature(buckets) {
        return buckets
            .map((b) => b.map((p) => normalizeKey(p.name || p.gamertag || p.id)).sort().join(','))
            .sort()
            .join('|');
    }

    function balanceTournamentTeams(players, teamFormat, options) {
        const teamSize = getTeamSize(teamFormat);
        if (!Array.isArray(players) || players.length < teamSize * 2) {
            throw new Error(`Se requieren al menos ${teamSize * 2} jugadores para armar 2 equipos ${teamFormat}.`);
        }
        if (players.length % teamSize !== 0) {
            throw new Error(`Cantidad de jugadores (${players.length}) no es múltiplo exacto del formato (${teamSize} por equipo).`);
        }
        const teamCount = players.length / teamSize;
        if (teamCount < 2 || teamCount > 64) {
            throw new Error(`El torneo soporta entre 2 y 64 equipos (actual: ${teamCount}).`);
        }

        const rng = options && typeof options.rng === 'function' ? options.rng : Math.random;
        const candidates = [];
        const seenSigs = new Set();

        const addCandidate = (buckets, spread) => {
            const sortedBuckets = buckets.map((b) => b.slice().sort((x, y) => y.pts - x.pts));
            const sig = partitionSignature(sortedBuckets);
            if (!seenSigs.has(sig)) {
                seenSigs.add(sig);
                candidates.push({ buckets: sortedBuckets, spread });
            }
        };

        const maxAttempts = teamCount > 20 ? 20 : 60;
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            const res = buildSingleStrictPartition(players, teamCount, teamSize, rng, attempt > 0);
            addCandidate(res.buckets, res.spread);
            const count0 = candidates.filter((c) => c.spread === 0).length;
            const count1 = candidates.filter((c) => c.spread === 1).length;
            const count2 = candidates.filter((c) => c.spread === 2).length;
            if (attempt >= 12 && count0 >= 2 && (count1 >= 1 || count2 >= 1)) {
                break;
            }
        }

        candidates.sort((a, b) => a.spread - b.spread);
        const primary = candidates[0];
        if (!primary || primary.spread > 2) {
            throw new Error(
                `Balanceo estricto imposible con esta combinación de puntajes (brecha mínima encontrada: ${primary ? primary.spread : '?'} PTS; máximo permitido: 2 PTS).`
            );
        }

        // Expandir vecinos por intercambio simple (2-swap) desde las mejores particiones para garantizar 3 opciones distintas (<= 2 PTS) y encontrar la brecha siguiente
        const seedLimit = teamCount > 20 ? 1 : 4;
        const seeds = candidates.filter((c) => c.spread <= 2).slice(0, seedLimit);
        for (const seed of seeds) {
            for (let tA = 0; tA < teamCount; tA++) {
                for (let tB = tA + 1; tB < teamCount; tB++) {
                    for (let i = 0; i < teamSize; i++) {
                        for (let j = 0; j < teamSize; j++) {
                            if (seed.buckets[tA][i].pts === seed.buckets[tB][j].pts) continue;
                            const cloned = seed.buckets.map((b) => b.slice());
                            const tmp = cloned[tA][i];
                            cloned[tA][i] = cloned[tB][j];
                            cloned[tB][j] = tmp;
                            const sp = computeTeamsSpread(cloned);
                            if (sp <= 2) {
                                addCandidate(cloned, sp);
                                if (teamCount > 20 && candidates.length >= 6) break;
                            }
                        }
                        if (teamCount > 20 && candidates.length >= 6) break;
                    }
                    if (teamCount > 20 && candidates.length >= 6) break;
                }
                if (teamCount > 20 && candidates.length >= 6) break;
            }
        }

        const formatPartition = (res, optionIdx) => {
            const teams = res.buckets.map((roster, idx) => {
                const color = getTeamColorByIndex(idx);
                const totalPts = roster.reduce((acc, p) => acc + p.pts, 0);
                return {
                    id: color.teamId || `team-${color.id}`,
                    seed: idx + 1,
                    name: `Equipo ${color.name}`,
                    colorId: color.id,
                    colorName: color.name,
                    hex: color.hex,
                    textHex: color.textHex,
                    icon: color.icon,
                    svgPath: color.svgPath,
                    voiceChannel: color.voiceChannel,
                    totalPts,
                    avgPts: Number((totalPts / teamSize).toFixed(1)),
                    players: roster
                };
            });
            // Ordenar seeds por totalPts descendente preservando color asignado
            teams.sort((a, b) => b.totalPts - a.totalPts);
            teams.forEach((t, i) => { t.seed = i + 1; });
            return {
                optionNumber: optionIdx + 1,
                spread: res.spread,
                isLessFavorable: optionIdx === 2,
                teams
            };
        };

        const validPool = candidates.filter((c) => c.spread <= 2).sort((a, b) => a.spread - b.spread);
        // Opción 1 y Opción 2: siempre las 2 mejores disponibles (menor brecha, desde 0 PTS hasta máx 2 PTS)
        const chosenOptions = validPool.slice(0, 2);
        const usedSigs = new Set(chosenOptions.map((c) => partitionSignature(c.buckets)));

        // Opción 3: preferir la brecha siguiente más cercana (spread > op2.spread y <= 2), o si no existe, otra distinta <= 2
        if (validPool.length > chosenOptions.length) {
            const refSpread = chosenOptions.length > 0 ? chosenOptions[chosenOptions.length - 1].spread : 0;
            const remaining = validPool.filter((c) => !usedSigs.has(partitionSignature(c.buckets)));
            let option3 = remaining.find((c) => c.spread > refSpread && c.spread <= 2);
            if (!option3) {
                option3 = remaining.find((c) => c.spread <= 2);
            }
            if (option3) {
                chosenOptions.push(option3);
            }
        }

        // Ordenar estrictamente de menor a mayor brecha (Opción 1 <= Opción 2 <= Opción 3 <= 2 PTS)
        chosenOptions.sort((a, b) => a.spread - b.spread);

        return {
            format: `${teamSize}v${teamSize}`,
            teamCount,
            teamSize,
            alternatives: chosenOptions.map((res, idx) => formatPartition(res, idx))
        };
    }

    function buildSeedOrder(bracketSize) {
        let order = [1, 2];
        while (order.length < bracketSize) {
            const nextSum = order.length * 2 + 1;
            const next = [];
            for (const s of order) {
                next.push(s, nextSum - s);
            }
            order = next;
        }
        return order;
    }

    function getWinnersRoundName(roundIdx, totalWinnersRounds, eliminationType) {
        const remaining = totalWinnersRounds - roundIdx;
        if (remaining === 1) {
            return eliminationType === 'double' ? 'WINNERS FINAL' : 'GRAND FINAL';
        }
        if (remaining === 2) return 'WINNERS SEMIFINALS';
        if (remaining === 3) return 'WINNERS QUARTERFINALS';
        return `WINNERS ROUND ${roundIdx + 1}`;
    }

    function generateBracket(teams, options) {
        if (!Array.isArray(teams) || teams.length < 2 || teams.length > 64) {
            throw new Error(`El bracket requiere entre 2 y 64 equipos (recibidos: ${teams ? teams.length : 0}).`);
        }
        const elimination = (options && options.elimination === 'double') ? 'double' : 'single';
        const bestOf = (options && Number(options.bestOf) === 5) ? 5 : 3;

        const n = teams.length;
        let bracketSize = 2;
        while (bracketSize < n) bracketSize *= 2;

        const sortedTeams = teams.slice().sort((a, b) => (a.seed || 99) - (b.seed || 99));
        const seedOrder = buildSeedOrder(bracketSize);
        const totalWinnersRounds = Math.log2(bracketSize);

        const matches = [];
        const matchMap = new Map();
        const roundsMeta = [];

        // Construir rondas de Winners
        const winnersRounds = [];
        for (let r = 0; r < totalWinnersRounds; r++) {
            const matchCount = bracketSize / Math.pow(2, r + 1);
            const roundName = getWinnersRoundName(r, totalWinnersRounds, elimination);
            const roundMatches = [];
            for (let m = 0; m < matchCount; m++) {
                const matchObj = {
                    id: `W-R${r + 1}-M${m + 1}`,
                    bracket: 'WINNERS',
                    roundIndex: r,
                    roundName,
                    matchIndex: m,
                    bestOf,
                    teamAId: null,
                    teamBId: null,
                    scoreA: null,
                    scoreB: null,
                    winnerId: null,
                    loserId: null,
                    isBye: false,
                    status: 'PENDING',
                    nextMatchId: null,
                    nextSlot: null,
                    loserToMatchId: null,
                    loserToSlot: null,
                    confirmDeadline: null,
                    pendingReport: null
                };
                roundMatches.push(matchObj);
                matches.push(matchObj);
                matchMap.set(matchObj.id, matchObj);
            }
            winnersRounds.push(roundMatches);
            roundsMeta.push({ bracket: 'WINNERS', roundIndex: r, roundName, matchIds: roundMatches.map((x) => x.id) });
        }

        // Enlazar Winners -> siguiente ronda Winners
        for (let r = 0; r < totalWinnersRounds - 1; r++) {
            for (let m = 0; m < winnersRounds[r].length; m++) {
                const target = winnersRounds[r + 1][Math.floor(m / 2)];
                winnersRounds[r][m].nextMatchId = target.id;
                winnersRounds[r][m].nextSlot = (m % 2 === 0) ? 'A' : 'B';
            }
        }

        // Poblar Ronda 1 con seeding oficial + BYEs automáticos para mejores seeds
        for (let m = 0; m < winnersRounds[0].length; m++) {
            const seedA = seedOrder[m * 2];
            const seedB = seedOrder[m * 2 + 1];
            const teamA = seedA <= n ? sortedTeams[seedA - 1] : null;
            const teamB = seedB <= n ? sortedTeams[seedB - 1] : null;
            const matchObj = winnersRounds[0][m];
            matchObj.teamAId = teamA ? teamA.id : null;
            matchObj.teamBId = teamB ? teamB.id : null;
        }

        // Si es Doble Eliminación, construir Losers Bracket (ELIMINATION) + GRAND FINAL
        let grandFinal = null;
        if (elimination === 'double') {
            const losersRounds = [];
            if (totalWinnersRounds === 1) {
                // 2 equipos: W-R1-M1 (Winners Final), ganador vs perdedor en Grand Final directo o Elims
                grandFinal = {
                    id: 'GF-1',
                    bracket: 'GRAND_FINAL',
                    roundIndex: 0,
                    roundName: 'GRAND FINAL',
                    matchIndex: 0,
                    bestOf,
                    teamAId: null,
                    teamBId: null,
                    scoreA: null,
                    scoreB: null,
                    winnerId: null,
                    loserId: null,
                    isBye: false,
                    status: 'PENDING',
                    nextMatchId: null,
                    nextSlot: null,
                    loserToMatchId: null,
                    loserToSlot: null,
                    confirmDeadline: null,
                    pendingReport: null
                };
                winnersRounds[0][0].nextMatchId = grandFinal.id;
                winnersRounds[0][0].nextSlot = 'A';
                winnersRounds[0][0].loserToMatchId = grandFinal.id;
                winnersRounds[0][0].loserToSlot = 'B';
                matches.push(grandFinal);
                matchMap.set(grandFinal.id, grandFinal);
                roundsMeta.push({ bracket: 'GRAND_FINAL', roundIndex: 0, roundName: 'GRAND FINAL', matchIds: [grandFinal.id] });
            } else {
                const totalLosersRounds = (totalWinnersRounds - 1) * 2;
                for (let lr = 0; lr < totalLosersRounds; lr++) {
                    const power = Math.floor(lr / 2) + 2;
                    const count = Math.max(1, bracketSize / Math.pow(2, power));
                    const roundName = lr === totalLosersRounds - 1 ? 'ELIMINATION FINAL' : `ELIMINATION ROUND ${lr + 1}`;
                    const lMatches = [];
                    for (let m = 0; m < count; m++) {
                        const obj = {
                            id: `L-R${lr + 1}-M${m + 1}`,
                            bracket: 'ELIMINATION',
                            roundIndex: lr,
                            roundName,
                            matchIndex: m,
                            bestOf,
                            teamAId: null,
                            teamBId: null,
                            scoreA: null,
                            scoreB: null,
                            winnerId: null,
                            loserId: null,
                            isBye: false,
                            status: 'PENDING',
                            nextMatchId: null,
                            nextSlot: null,
                            loserToMatchId: null,
                            loserToSlot: null,
                            confirmDeadline: null,
                            pendingReport: null
                        };
                        lMatches.push(obj);
                        matches.push(obj);
                        matchMap.set(obj.id, obj);
                    }
                    losersRounds.push(lMatches);
                    roundsMeta.push({ bracket: 'ELIMINATION', roundIndex: lr, roundName, matchIds: lMatches.map((x) => x.id) });
                }

                // Enlazar Losers -> siguiente ronda Losers
                for (let lr = 0; lr < losersRounds.length - 1; lr++) {
                    const cur = losersRounds[lr];
                    const nxt = losersRounds[lr + 1];
                    if (cur.length === nxt.length) {
                        // Ronda impar -> ronda par (recibe perdedores de Winners en slot B)
                        for (let m = 0; m < cur.length; m++) {
                            cur[m].nextMatchId = nxt[m].id;
                            cur[m].nextSlot = 'A';
                        }
                    } else {
                        for (let m = 0; m < cur.length; m++) {
                            cur[m].nextMatchId = nxt[Math.floor(m / 2)].id;
                            cur[m].nextSlot = (m % 2 === 0) ? 'A' : 'B';
                        }
                    }
                }

                // Perdedores de Winners R1 caen a L-R1
                for (let m = 0; m < winnersRounds[0].length; m++) {
                    winnersRounds[0][m].loserToMatchId = losersRounds[0][Math.floor(m / 2)].id;
                    winnersRounds[0][m].loserToSlot = (m % 2 === 0) ? 'A' : 'B';
                }
                // Perdedores de Winners R(k >= 1) caen a L-R(2k - 1) en slot B
                for (let wr = 1; wr < totalWinnersRounds; wr++) {
                    const targetLr = (wr * 2) - 1;
                    const targetMatches = losersRounds[targetLr];
                    for (let m = 0; m < winnersRounds[wr].length; m++) {
                        // Invertir orden para evitar rematches tempranos
                        const tIdx = targetMatches.length - 1 - m;
                        winnersRounds[wr][m].loserToMatchId = targetMatches[tIdx].id;
                        winnersRounds[wr][m].loserToSlot = 'B';
                    }
                }

                grandFinal = {
                    id: 'GF-1',
                    bracket: 'GRAND_FINAL',
                    roundIndex: 0,
                    roundName: 'GRAND FINAL',
                    matchIndex: 0,
                    bestOf,
                    teamAId: null,
                    teamBId: null,
                    scoreA: null,
                    scoreB: null,
                    winnerId: null,
                    loserId: null,
                    isBye: false,
                    status: 'PENDING',
                    nextMatchId: null,
                    nextSlot: null,
                    loserToMatchId: null,
                    loserToSlot: null,
                    confirmDeadline: null,
                    pendingReport: null
                };
                winnersRounds[totalWinnersRounds - 1][0].nextMatchId = grandFinal.id;
                winnersRounds[totalWinnersRounds - 1][0].nextSlot = 'A';
                losersRounds[losersRounds.length - 1][0].nextMatchId = grandFinal.id;
                losersRounds[losersRounds.length - 1][0].nextSlot = 'B';

                matches.push(grandFinal);
                matchMap.set(grandFinal.id, grandFinal);
                roundsMeta.push({ bracket: 'GRAND_FINAL', roundIndex: 0, roundName: 'GRAND FINAL', matchIds: [grandFinal.id] });
            }
        }

        // Propagar BYEs automáticamente en Winners Ronda 1 (y cascada en Losers si aplica)
        for (const m of winnersRounds[0]) {
            if (m.teamAId && !m.teamBId) {
                m.isBye = true;
                m.status = 'COMPLETED';
                m.winnerId = m.teamAId;
                if (m.nextMatchId) {
                    const nxt = matchMap.get(m.nextMatchId);
                    if (m.nextSlot === 'A') nxt.teamAId = m.teamAId;
                    else nxt.teamBId = m.teamAId;
                }
            } else if (!m.teamAId && m.teamBId) {
                m.isBye = true;
                m.status = 'COMPLETED';
                m.winnerId = m.teamBId;
                if (m.nextMatchId) {
                    const nxt = matchMap.get(m.nextMatchId);
                    if (m.nextSlot === 'A') nxt.teamAId = m.teamBId;
                    else nxt.teamBId = m.teamBId;
                }
            } else if (!m.teamAId && !m.teamBId) {
                m.isBye = true;
                m.status = 'COMPLETED';
            }
        }

        // Si en Losers R1 un match recibió un equipo real y un hueco vacío porque su contraparte en W-R1 fue BYE, marcar BYE también
        if (elimination === 'double') {
            for (const m of matches) {
                if (m.bracket === 'ELIMINATION' && m.roundIndex === 0) {
                    const feedersFromW = matches.filter((w) => w.loserToMatchId === m.id);
                    const allFeedersResolved = feedersFromW.every((w) => w.status === 'COMPLETED' && !w.loserId);
                    if (allFeedersResolved && !m.teamAId && !m.teamBId) {
                        m.isBye = true;
                        m.status = 'COMPLETED';
                    }
                }
            }
        }

        return {
            elimination,
            bestOf,
            bracketSize,
            teamCount: n,
            byeCount: bracketSize - n,
            rounds: roundsMeta,
            matches
        };
    }

    function generatePhaseMaps(manifest, format, bestOf, mapEngineOrOpts, maybeOpts) {
        let engine = (typeof globalThis !== 'undefined' ? globalThis.HaloMapEngine : null);
        let opts = {};
        if (mapEngineOrOpts && typeof mapEngineOrOpts.drawMaps === 'function') {
            engine = mapEngineOrOpts;
            if (maybeOpts && typeof maybeOpts === 'object') opts = maybeOpts;
        } else if (mapEngineOrOpts && typeof mapEngineOrOpts === 'object') {
            opts = mapEngineOrOpts;
            if (opts.mapEngine && typeof opts.mapEngine.drawMaps === 'function') engine = opts.mapEngine;
        }
        if (!engine || typeof engine.drawMaps !== 'function') {
            throw new Error('HaloMapEngine no está disponible para generar los mapas por fase.');
        }
        const count = Number(bestOf) === 5 ? 5 : 3;
        const teamCount = Number(opts.teamCount || 0);
        const includeGrandFinal = (opts.elimination === undefined) ? true : (opts.elimination === 'double');
        const phases = [];
        if (teamCount > 8) phases.push('Win 1');
        phases.push('Quarterfinals', 'Semifinals', 'Final');
        if (includeGrandFinal) phases.push('Grand Final');
        const out = {};
        for (const phase of phases) {
            const draw = engine.drawMaps(manifest, format);
            out[phase] = draw.maps.slice(0, count);
        }
        return out;
    }

    function parseParceroMessage(text, teams) {
        const raw = String(text || '').trim();
        if (!/\bparcero\b/i.test(raw)) {
            return { ok: false, reason: 'NOT_PARCERO_TRIGGER', message: 'El mensaje debe invocar a "Parcero".' };
        }
        const trnMatch = raw.match(/\b(TRN-[A-Z0-9]{4,8})\b/i);
        if (!trnMatch) {
            return { ok: false, reason: 'MISSING_TRN_ID', message: 'Falta el ID del torneo (ej. TRN-4821).' };
        }
        const tournamentId = trnMatch[1].toUpperCase();

        const scoreMatch = raw.match(/(?<!\d)(\d{1,2})\s*(?:-|a|vs|:)\s*(\d{1,2})(?!\d)/i);
        if (!scoreMatch) {
            return { ok: false, reason: 'MISSING_SCORE', message: 'Falta el marcador de la serie (ej. 2-1 o 3-0).' };
        }
        const score1 = parseInt(scoreMatch[1], 10);
        const score2 = parseInt(scoreMatch[2], 10);
        if (score1 === score2) {
            return { ok: false, reason: 'TIE_NOT_ALLOWED', message: 'El marcador no puede ser empate.' };
        }

        // Detectar los 2 equipos mencionados en orden de aparición en el texto
        const foundTeams = [];
        const lowerRaw = raw.toLowerCase();
        for (const team of (teams || [])) {
            const colorLower = String(team.colorName || '').toLowerCase();
            const nameLower = String(team.name || '').toLowerCase();
            let pos = -1;
            if (nameLower && lowerRaw.indexOf(nameLower) !== -1) {
                pos = lowerRaw.indexOf(nameLower);
            } else if (colorLower) {
                const re = new RegExp(`\\b${colorLower}\\b`, 'i');
                const m = raw.match(re);
                if (m) pos = m.index;
            }
            if (pos !== -1) {
                foundTeams.push({ team, pos });
            }
        }
        foundTeams.sort((a, b) => a.pos - b.pos);
        if (foundTeams.length < 2) {
            return { ok: false, reason: 'MISSING_TEAMS', message: 'Debes mencionar los 2 equipos del enfrentamiento.' };
        }

        return {
            ok: true,
            tournamentId,
            firstTeam: foundTeams[0].team,
            secondTeam: foundTeams[1].team,
            score1,
            score2
        };
    }

    function sealMatchResult(tournament, matchObj, winnerId, loserId, scoreA, scoreB, sealedBy) {
        matchObj.winnerId = winnerId;
        matchObj.loserId = loserId;
        matchObj.scoreA = scoreA;
        matchObj.scoreB = scoreB;
        matchObj.status = 'COMPLETED';
        matchObj.confirmDeadline = null;
        matchObj.sealedBy = sealedBy;

        const byId = new Map(tournament.matches.map((m) => [m.id, m]));
        if (matchObj.nextMatchId && byId.has(matchObj.nextMatchId)) {
            const nxt = byId.get(matchObj.nextMatchId);
            if (matchObj.nextSlot === 'A') nxt.teamAId = winnerId;
            else nxt.teamBId = winnerId;
        }
        if (matchObj.loserToMatchId && byId.has(matchObj.loserToMatchId) && loserId) {
            const lNxt = byId.get(matchObj.loserToMatchId);
            if (matchObj.loserToSlot === 'A') lNxt.teamAId = loserId;
            else lNxt.teamBId = loserId;
        }

        // Si es el último match del torneo (GRAND FINAL o único WINNERS FINAL en Simple), registrar en winners
        const isFinalMatch = matchObj.bracket === 'GRAND_FINAL'
            || (tournament.bracket.elimination === 'single' && !matchObj.nextMatchId);

        if (isFinalMatch) {
            const champTeam = (tournament.teams || []).find((t) => t.id === winnerId);
            if (champTeam) {
                if (!Array.isArray(tournament.winners)) tournament.winners = [];
                const topMvp = tournament.mvpVoting && tournament.mvpVoting.topMvp ? tournament.mvpVoting.topMvp : null;
                const existingIdx = tournament.winners.findIndex((w) => w.tournamentId === tournament.id);
                const prevWinner = existingIdx > -1 ? tournament.winners[existingIdx] : null;
                const winnerEntry = {
                    tournamentId: tournament.id,
                    tournamentName: tournament.name,
                    format: tournament.format,
                    date: (prevWinner && prevWinner.date) || new Date().toISOString().slice(0, 10),
                    teamId: champTeam.id,
                    teamName: champTeam.name,
                    colorHex: champTeam.hex,
                    svgPath: champTeam.svgPath || '',
                    finishedAt: (prevWinner && prevWinner.finishedAt) || Date.now(),
                    players: champTeam.players.map((p) => p.name || p.gamertag)
                };
                if (tournament.sponsorText) {
                    winnerEntry.sponsorText = String(tournament.sponsorText).slice(0, 80);
                }
                const deluxeAwards = (tournament.deluxeAwards && typeof tournament.deluxeAwards === 'object') ? tournament.deluxeAwards : null;
                if (deluxeAwards && deluxeAwards.mvpGamertag) {
                    winnerEntry.mvpGamertag = String(deluxeAwards.mvpGamertag).trim();
                    winnerEntry.mvpVotes = 0;
                } else if (topMvp && topMvp.gamertag) {
                    winnerEntry.mvpGamertag = topMvp.gamertag;
                    winnerEntry.mvpVotes = Number(topMvp.count) || 0;
                } else if (prevWinner && prevWinner.mvpGamertag) {
                    winnerEntry.mvpGamertag = prevWinner.mvpGamertag;
                    winnerEntry.mvpVotes = Number(prevWinner.mvpVotes) || 0;
                }
                if (deluxeAwards && deluxeAwards.revelationGamertag) {
                    winnerEntry.revelationGamertag = String(deluxeAwards.revelationGamertag).trim();
                } else if (prevWinner && prevWinner.revelationGamertag) {
                    winnerEntry.revelationGamertag = prevWinner.revelationGamertag;
                }
                if (deluxeAwards && deluxeAwards.bestClipUrl) {
                    winnerEntry.bestClipUrl = String(deluxeAwards.bestClipUrl).trim();
                    if (deluxeAwards.bestClipTitle) winnerEntry.bestClipTitle = String(deluxeAwards.bestClipTitle).trim();
                } else if (prevWinner && prevWinner.bestClipUrl) {
                    winnerEntry.bestClipUrl = prevWinner.bestClipUrl;
                    if (prevWinner.bestClipTitle) winnerEntry.bestClipTitle = prevWinner.bestClipTitle;
                }
                if (existingIdx > -1) {
                    tournament.winners[existingIdx] = winnerEntry;
                } else {
                    tournament.winners.unshift(winnerEntry);
                }
                tournament.championTeamId = champTeam.id;
                tournament.status = 'COMPLETED';
            }
        }
        syncBracketStructure(tournament);
    }

    function syncBracketStructure(tournament) {
        if (!tournament || !Array.isArray(tournament.matches)) return tournament;
        const byId = new Map(tournament.matches.map((m) => [m.id, m]));
        const FIELDS = ['teamAId', 'teamBId', 'scoreA', 'scoreB', 'winnerId', 'loserId', 'status', 'confirmDeadline', 'pendingReport', 'sealedBy', 'isBye'];
        const copyFields = (target) => {
            if (!target || !target.id) return;
            const src = byId.get(target.id);
            if (!src || src === target) return;
            for (const f of FIELDS) {
                if (f in src) target[f] = src[f];
            }
        };
        const b = tournament.bracket;
        if (b && typeof b === 'object') {
            if (Array.isArray(b.matches)) b.matches.forEach(copyFields);
            if (Array.isArray(b.winnersRounds)) {
                b.winnersRounds.forEach((rnd) => {
                    if (rnd && Array.isArray(rnd.matches)) rnd.matches.forEach(copyFields);
                });
            }
            if (Array.isArray(b.losersRounds)) {
                b.losersRounds.forEach((rnd) => {
                    if (rnd && Array.isArray(rnd.matches)) rnd.matches.forEach(copyFields);
                });
            }
            if (b.grandFinal) copyFields(b.grandFinal);
        }
        return tournament;
    }

    function resolveExpiredConfirmations(tournament, nowMs) {
        const now = Number.isFinite(nowMs) ? nowMs : Date.now();
        const autoSealed = [];
        for (const m of (tournament.matches || [])) {
            if (m.status === 'CONFIRMING' && m.confirmDeadline && now >= m.confirmDeadline && m.pendingReport) {
                const pr = m.pendingReport;
                sealMatchResult(tournament, m, pr.winnerId, pr.loserId, pr.scoreA, pr.scoreB, 'AUTO_TIMEOUT_10M');
                autoSealed.push(m.id);
            }
        }
        if (autoSealed.length > 0) syncBracketStructure(tournament);
        return autoSealed;
    }

    function evaluateAndSubmitReport(tournament, matchObj, scoreA, scoreB, payload, now) {
        const gtKey = normalizeKey(payload && payload.authorGamertag);
        const authorId = String((payload && payload.authorId) || '').trim();
        if (!gtKey) {
            return { ok: false, reason: 'MISSING_GAMERTAG', message: 'Debes vincular tu Gamertag para reportar.' };
        }
        if (!tournament.gamertagSessions) tournament.gamertagSessions = {};
        if (authorId && tournament.gamertagSessions[gtKey] && tournament.gamertagSessions[gtKey] !== authorId) {
            return {
                ok: false,
                reason: 'SESSION_CONFLICT',
                message: `⛔ El Gamertag ${payload.authorGamertag} ya está vinculado a otra sesión activa.`
            };
        }

        const teamA = (tournament.teams || []).find((t) => t.id === matchObj.teamAId);
        const teamB = (tournament.teams || []).find((t) => t.id === matchObj.teamBId);
        const inA = teamA && teamA.players.some((p) => normalizeKey(p.name || p.gamertag) === gtKey);
        const inB = teamB && teamB.players.some((p) => normalizeKey(p.name || p.gamertag) === gtKey);

        // Regla 3a: Candado por Gamertag
        if (!inA && !inB) {
            return {
                ok: false,
                reason: 'UNAUTHORIZED_GAMERTAG',
                message: '⛔ Acceso denegado: no perteneces a ninguno de los equipos de este enfrentamiento'
            };
        }

        if (authorId) {
            tournament.gamertagSessions[gtKey] = authorId;
        }

        const reporterTeamId = inA ? teamA.id : teamB.id;
        const winnerId = scoreA > scoreB ? teamA.id : teamB.id;
        const loserId = scoreA > scoreB ? teamB.id : teamA.id;

        // Regla 4: Confirmación cruzada
        if (reporterTeamId === loserId) {
            sealMatchResult(tournament, matchObj, winnerId, loserId, scoreA, scoreB, 'LOSER_CONFIRM');
            matchObj.pendingReport = null;
            return {
                ok: true,
                action: 'SEALED_IMMEDIATE',
                matchId: matchObj.id,
                winnerId,
                loserId,
                scoreA,
                scoreB,
                message: `✅ Resultado sellado de inmediato (${teamA.name} ${scoreA} - ${scoreB} ${teamB.name}).`
            };
        }

        // El ganador reporta -> abre ventana de 5 minutos (CONFIRMING)
        matchObj.status = 'CONFIRMING';
        matchObj.confirmDeadline = now + 300000;
        matchObj.pendingReport = {
            winnerId,
            loserId,
            scoreA,
            scoreB,
            submittedByTeamId: reporterTeamId,
            submittedByGamertag: payload.authorGamertag
        };
        syncBracketStructure(tournament);
        return {
            ok: true,
            action: 'CONFIRMING_OPENED',
            matchId: matchObj.id,
            confirmDeadline: matchObj.confirmDeadline,
            winnerId,
            loserId,
            scoreA,
            scoreB,
            message: `⏳ Reporte recibido (${teamA.name} ${scoreA} - ${scoreB} ${teamB.name}). Esperando confirmación del rival o auto-sellado en 5 min.`
        };
    }

    function cancelledResponse(tournament) {
        const tid = tournament && tournament.id ? tournament.id : 'TRN';
        return {
            ok: false,
            reason: 'TOURNAMENT_CANCELLED',
            message: `🚫 El torneo ${tid} fue cancelado y eliminado. Ya no se aceptan reportes.`
        };
    }

    function isTournamentCancelled(tournament) {
        return Boolean(tournament && String(tournament.status || '').toUpperCase() === 'CANCELLED');
    }

    function processParceroCommand(tournament, payload, nowMs) {
        if (isTournamentCancelled(tournament)) return cancelledResponse(tournament);
        const now = Number.isFinite(nowMs) ? nowMs : Date.now();
        resolveExpiredConfirmations(tournament, now);

        const parsed = parseParceroMessage(payload && payload.text, tournament && tournament.teams);
        if (!parsed.ok) return parsed;

        if (parsed.tournamentId !== String(tournament.id || '').toUpperCase()) {
            return {
                ok: false,
                reason: 'TOURNAMENT_MISMATCH',
                message: `El ID ${parsed.tournamentId} no coincide con este torneo (${tournament.id}).`
            };
        }

        // Regla 2: Buscar llave PENDING o CONFIRMING con esos 2 equipos
        const id1 = parsed.firstTeam.id;
        const id2 = parsed.secondTeam.id;
        const matchObj = (tournament.matches || []).find((m) =>
            (m.status === 'PENDING' || m.status === 'READY' || m.status === 'CONFIRMING')
            && ((m.teamAId === id1 && m.teamBId === id2) || (m.teamAId === id2 && m.teamBId === id1))
        );
        if (!matchObj) {
            return {
                ok: false,
                reason: 'MATCH_NOT_FOUND',
                message: `No existe una llave activa (PENDING/CONFIRMING) entre ${parsed.firstTeam.name} y ${parsed.secondTeam.name}.`
            };
        }

        const teamA = tournament.teams.find((t) => t.id === matchObj.teamAId);
        const scoreA = (parsed.firstTeam.id === teamA.id) ? parsed.score1 : parsed.score2;
        const scoreB = (parsed.firstTeam.id === teamA.id) ? parsed.score2 : parsed.score1;
        return evaluateAndSubmitReport(tournament, matchObj, scoreA, scoreB, payload, now);
    }

    function findPlayerActiveMatch(tournament, authorGamertag, nowMs) {
        if (isTournamentCancelled(tournament)) return cancelledResponse(tournament);
        const now = Number.isFinite(nowMs) ? nowMs : Date.now();
        if (!tournament || !Array.isArray(tournament.teams) || !Array.isArray(tournament.matches)) {
            return { ok: false, reason: 'INVALID_TOURNAMENT', message: 'Torneo no válido.' };
        }
        resolveExpiredConfirmations(tournament, now);

        const gtKey = normalizeKey(authorGamertag);
        if (!gtKey) {
            return { ok: false, reason: 'MISSING_GAMERTAG', message: 'Debes vincular tu Gamertag primero.' };
        }

        const playerTeam = tournament.teams.find((t) =>
            Array.isArray(t.players) && t.players.some((p) => normalizeKey(p.name || p.gamertag) === gtKey)
        );
        if (!playerTeam) {
            return {
                ok: false,
                reason: 'PLAYER_NOT_IN_TOURNAMENT',
                message: `⛔ Acceso denegado: **${authorGamertag}** no pertenece a ningún equipo de este torneo.`
            };
        }

        const matchObj = tournament.matches.find((m) =>
            (m.status === 'PENDING' || m.status === 'READY' || m.status === 'CONFIRMING')
            && (m.teamAId === playerTeam.id || m.teamBId === playerTeam.id)
        );
        if (!matchObj) {
            return {
                ok: false,
                reason: 'NO_ACTIVE_MATCH',
                playerTeam,
                message: `Tu equipo (**${playerTeam.name}**) no tiene ningún enfrentamiento activo pendiente de marcador en este momento.`
            };
        }

        const teamA = tournament.teams.find((t) => t.id === matchObj.teamAId) || null;
        const teamB = tournament.teams.find((t) => t.id === matchObj.teamBId) || null;
        if (!teamA || !teamB) {
            return {
                ok: false,
                reason: 'WAITING_RIVAL',
                playerTeam,
                message: `⏳ Tu llave (**${matchObj.roundLabel || matchObj.id}**) aún espera rival.`
            };
        }

        const rivalTeam = (teamA.id === playerTeam.id) ? teamB : teamA;
        const bestOf = Number(tournament.bestOf || (tournament.bracket && tournament.bracket.bestOf) || 3);
        return {
            ok: true,
            match: matchObj,
            teamA,
            teamB,
            playerTeam,
            rivalTeam,
            bestOf
        };
    }

    function submitInteractiveMatchScore(tournament, params, nowMs) {
        if (isTournamentCancelled(tournament)) return cancelledResponse(tournament);
        const now = Number.isFinite(nowMs) ? nowMs : Date.now();
        if (!tournament || !Array.isArray(tournament.matches)) {
            return { ok: false, reason: 'INVALID_TOURNAMENT', message: 'Torneo no encontrado.' };
        }
        resolveExpiredConfirmations(tournament, now);

        const cfg = params || {};
        const matchObj = tournament.matches.find((m) => m.id === cfg.matchId);
        if (!matchObj || (matchObj.status !== 'PENDING' && matchObj.status !== 'READY' && matchObj.status !== 'CONFIRMING')) {
            return {
                ok: false,
                reason: 'MATCH_NOT_ACTIVE',
                message: 'Esta llave ya fue cerrada o no está activa para reportar.'
            };
        }

        const scoreA = parseInt(cfg.scoreA, 10);
        const scoreB = parseInt(cfg.scoreB, 10);
        if (!Number.isFinite(scoreA) || !Number.isFinite(scoreB) || scoreA < 0 || scoreB < 0 || scoreA === scoreB) {
            return {
                ok: false,
                reason: 'INVALID_SCORE',
                message: 'Marcador inválido (no puede ser empate ni negativo).'
            };
        }

        return evaluateAndSubmitReport(tournament, matchObj, scoreA, scoreB, cfg, now);
    }

    function confirmOrDisputeMatch(tournament, params, nowMs) {
        if (isTournamentCancelled(tournament)) return cancelledResponse(tournament);
        const now = Number.isFinite(nowMs) ? nowMs : Date.now();
        if (!tournament || !Array.isArray(tournament.matches)) {
            return { ok: false, reason: 'INVALID_TOURNAMENT', message: 'Torneo no encontrado.' };
        }
        resolveExpiredConfirmations(tournament, now);

        const cfg = params || {};
        const matchObj = tournament.matches.find((m) => m.id === cfg.matchId);
        if (!matchObj) {
            return { ok: false, reason: 'MATCH_NOT_FOUND', message: 'Llave no encontrada.' };
        }
        if (matchObj.status === 'COMPLETED') {
            return { ok: false, reason: 'ALREADY_COMPLETED', message: 'Este enfrentamiento ya fue sellado en el Bracket.' };
        }
        if (matchObj.status !== 'CONFIRMING' || !matchObj.pendingReport) {
            return { ok: false, reason: 'NOT_CONFIRMING', message: 'Este cruce no tiene un reporte pendiente de confirmación.' };
        }

        const gtKey = normalizeKey(cfg.authorGamertag);
        const authorId = String(cfg.authorId || '').trim();
        if (!gtKey) {
            return { ok: false, reason: 'MISSING_GAMERTAG', message: 'Debes vincular tu Gamertag para confirmar o disputar.' };
        }
        if (!tournament.gamertagSessions) tournament.gamertagSessions = {};
        if (authorId && tournament.gamertagSessions[gtKey] && tournament.gamertagSessions[gtKey] !== authorId) {
            return {
                ok: false,
                reason: 'SESSION_CONFLICT',
                message: `⛔ El Gamertag ${cfg.authorGamertag} ya está vinculado a otra sesión activa.`
            };
        }

        const pr = matchObj.pendingReport;
        const loserTeam = (tournament.teams || []).find((t) => t.id === pr.loserId);
        const teamA = (tournament.teams || []).find((t) => t.id === matchObj.teamAId);
        const teamB = (tournament.teams || []).find((t) => t.id === matchObj.teamBId);
        const inLoser = loserTeam && loserTeam.players.some((p) => normalizeKey(p.name || p.gamertag) === gtKey);

        if (!inLoser) {
            return {
                ok: false,
                reason: 'ONLY_LOSER_CAN_CONFIRM',
                message: `⛔ Acceso denegado: solo un jugador de **${loserTeam ? loserTeam.name : 'equipo rival'}** puede confirmar o disputar este resultado.`
            };
        }

        if (authorId) {
            tournament.gamertagSessions[gtKey] = authorId;
        }

        if (cfg.action === 'dispute') {
            matchObj.status = 'PENDING';
            matchObj.confirmDeadline = null;
            matchObj.pendingReport = null;
            matchObj.disputedBy = cfg.authorGamertag;
            syncBracketStructure(tournament);
            return {
                ok: true,
                action: 'DISPUTED_REOPENED',
                matchId: matchObj.id,
                message: `⚠️ Marcador disputado por **${cfg.authorGamertag}** (${loserTeam.name}). La llave vuelve a quedar pendiente para revisión o nuevo reporte.`
            };
        }

        sealMatchResult(tournament, matchObj, pr.winnerId, pr.loserId, pr.scoreA, pr.scoreB, 'LOSER_CONFIRM_BTN');
        matchObj.pendingReport = null;
        return {
            ok: true,
            action: 'CONFIRMED_SEALED',
            matchId: matchObj.id,
            winnerId: pr.winnerId,
            loserId: pr.loserId,
            scoreA: pr.scoreA,
            scoreB: pr.scoreB,
            message: `✅ Marcador confirmado por **${cfg.authorGamertag}** y sellado en el Bracket (${teamA ? teamA.name : 'Equipo A'} ${pr.scoreA} - ${pr.scoreB} ${teamB ? teamB.name : 'Equipo B'}).`
        };
    }

    function adminMoveOrSetMatchResult(tournament, matchId, opts) {
        if (!tournament || !Array.isArray(tournament.matches)) {
            return { ok: false, error: 'INVALID_TOURNAMENT' };
        }
        const matchObj = tournament.matches.find((m) => m.id === matchId);
        if (!matchObj) {
            return { ok: false, error: 'MATCH_NOT_FOUND' };
        }
        const cfg = opts || {};

        if (cfg.slotAId !== undefined) matchObj.teamAId = cfg.slotAId || null;
        if (cfg.slotBId !== undefined) matchObj.teamBId = cfg.slotBId || null;

        if (cfg.reopen) {
            matchObj.status = 'PENDING';
            matchObj.winnerId = null;
            matchObj.loserId = null;
            matchObj.scoreA = null;
            matchObj.scoreB = null;
            matchObj.confirmDeadline = null;
            matchObj.pendingReport = null;
            matchObj.sealedBy = null;
            matchObj.isBye = false;
            const isFinalMatch = matchObj.bracket === 'GRAND_FINAL'
                || (tournament.bracket && tournament.bracket.elimination === 'single' && !matchObj.nextMatchId);
            if (isFinalMatch) {
                tournament.status = 'ACTIVE';
                tournament.championTeamId = null;
            }
            syncBracketStructure(tournament);
            return { ok: true, action: 'REOPENED', match: matchObj };
        }

        if (cfg.winnerTeamId) {
            const loserId = (cfg.winnerTeamId === matchObj.teamAId)
                ? matchObj.teamBId
                : (cfg.winnerTeamId === matchObj.teamBId ? matchObj.teamAId : null);
            const sA = cfg.scoreA !== undefined && cfg.scoreA !== null ? Number(cfg.scoreA) : (cfg.winnerTeamId === matchObj.teamAId ? 2 : 0);
            const sB = cfg.scoreB !== undefined && cfg.scoreB !== null ? Number(cfg.scoreB) : (cfg.winnerTeamId === matchObj.teamBId ? 2 : 0);
            sealMatchResult(tournament, matchObj, cfg.winnerTeamId, loserId, sA, sB, 'ADMIN_OVERRIDE');
            syncBracketStructure(tournament);
            return { ok: true, action: 'ADMIN_SEALED', match: matchObj };
        }

        if (cfg.scoreA !== undefined) matchObj.scoreA = cfg.scoreA === null || cfg.scoreA === '' ? null : Number(cfg.scoreA);
        if (cfg.scoreB !== undefined) matchObj.scoreB = cfg.scoreB === null || cfg.scoreB === '' ? null : Number(cfg.scoreB);

        syncBracketStructure(tournament);
        return { ok: true, action: 'SLOTS_UPDATED', match: matchObj };
    }

    function findGrandFinalMatch(tournament) {
        if (!tournament || !Array.isArray(tournament.matches) || !tournament.matches.length) return null;
        const gf = tournament.matches.find((m) => m.bracket === 'GRAND_FINAL');
        if (gf) return gf;
        return tournament.matches.find((m) => m.bracket === 'WINNERS' && !m.nextMatchId) || null;
    }

    function getGrandFinalCandidates(tournament) {
        const gf = findGrandFinalMatch(tournament);
        if (!gf || !gf.teamAId || !gf.teamBId || gf.teamAId === 'BYE' || gf.teamBId === 'BYE') {
            return [];
        }
        const teams = Array.isArray(tournament.teams) ? tournament.teams : [];
        const teamA = teams.find((t) => t.id === gf.teamAId);
        const teamB = teams.find((t) => t.id === gf.teamBId);
        if (!teamA || !teamB) return [];

        const candidates = [];
        const seen = new Set();
        for (const team of [teamA, teamB]) {
            const roster = Array.isArray(team.players) ? team.players : [];
            for (const p of roster) {
                const gt = String((p && (p.name || p.gamertag)) || '').trim();
                const key = normalizeKey(gt);
                if (!key || seen.has(key)) continue;
                seen.add(key);
                candidates.push({
                    gamertag: gt,
                    teamId: team.id,
                    teamName: team.name
                });
            }
        }
        return candidates;
    }

    function computeTournamentMvpLeader(mvpVoting, championTeamId, teams) {
        const votesMap = (mvpVoting && mvpVoting.votes && typeof mvpVoting.votes === 'object') ? mvpVoting.votes : {};
        const championTeam = (Array.isArray(teams) && championTeamId) ? teams.find((t) => t.id === championTeamId) : null;
        const championKeys = new Set(
            (championTeam && Array.isArray(championTeam.players) ? championTeam.players : [])
                .map((p) => normalizeKey(p && (p.name || p.gamertag)))
                .filter(Boolean)
        );

        const tally = new Map();
        let totalVotes = 0;
        for (const v of Object.values(votesMap)) {
            if (!v || !v.candidateGt) continue;
            const key = normalizeKey(v.candidateGt);
            if (!key) continue;
            totalVotes++;
            const votedAt = Number(v.votedAt || 0);
            const existing = tally.get(key);
            if (!existing) {
                tally.set(key, {
                    gamertag: String(v.candidateGt).trim(),
                    teamName: String(v.candidateTeamName || '').trim(),
                    count: 1,
                    firstAt: votedAt,
                    isChampion: championKeys.has(key)
                });
            } else {
                existing.count += 1;
                if (votedAt && (!existing.firstAt || votedAt < existing.firstAt)) {
                    existing.firstAt = votedAt;
                }
            }
        }

        const ranking = Array.from(tally.values())
            .sort((a, b) => {
                if (b.count !== a.count) return b.count - a.count;
                if (a.isChampion !== b.isChampion) return a.isChampion ? -1 : 1;
                return (a.firstAt || 0) - (b.firstAt || 0);
            })
            .map(({ gamertag, count, teamName }) => ({ gamertag, count, teamName }));

        const topMvp = ranking.length > 0 ? { gamertag: ranking[0].gamertag, count: ranking[0].count } : null;
        return { totalVotes, ranking, topMvp };
    }

    function castGrandFinalMvpVote(tournament, params, nowMs) {
        if (isTournamentCancelled(tournament)) return cancelledResponse(tournament);
        const now = Number.isFinite(nowMs) ? nowMs : Date.now();
        const cfg = params || {};
        const authorId = String(cfg.authorId || '').trim();
        const voterGt = String(cfg.authorGamertag || '').trim();
        const candidateGtRaw = String(cfg.candidateGamertag || '').trim();
        const voterKey = normalizeKey(voterGt);
        const candidateKey = normalizeKey(candidateGtRaw);

        if (!voterKey || !authorId) {
            return {
                ok: false,
                reason: 'MISSING_GAMERTAG',
                message: '⚠️ Vincula tu Gamertag primero antes de votar por el MVP.'
            };
        }

        const candidates = getGrandFinalCandidates(tournament);
        if (candidates.length < 2) {
            return {
                ok: false,
                reason: 'GRAND_FINAL_NOT_READY',
                message: '⏳ La votación de MVP se abre cuando estén definidos los 2 equipos de la Gran Final.'
            };
        }

        const isRegisteredPlayer = (tournament.teams || []).some((t) =>
            Array.isArray(t.players) && t.players.some((p) => normalizeKey(p && (p.name || p.gamertag)) === voterKey)
        );
        if (!isRegisteredPlayer) {
            return {
                ok: false,
                reason: 'NOT_TOURNAMENT_PLAYER',
                message: `⛔ Solo jugadores inscritos en **${tournament.id}** pueden votar por el MVP.`
            };
        }

        const candidateObj = candidates.find((c) => normalizeKey(c.gamertag) === candidateKey);
        if (!candidateObj) {
            return {
                ok: false,
                reason: 'INVALID_CANDIDATE',
                message: '⚠️ Solo puedes elegir a un jugador de los 2 equipos de la Gran Final.'
            };
        }

        if (voterKey === normalizeKey(candidateObj.gamertag)) {
            return {
                ok: false,
                reason: 'SELF_VOTE_FORBIDDEN',
                message: '⛔ No puedes votar por ti mismo para el MVP.'
            };
        }

        if (!tournament.mvpVoting || typeof tournament.mvpVoting !== 'object') {
            tournament.mvpVoting = { status: 'open', openedAt: now, votes: {}, votersByGt: {} };
        }
        if (!tournament.mvpVoting.votes || typeof tournament.mvpVoting.votes !== 'object') {
            tournament.mvpVoting.votes = {};
        }
        if (!tournament.mvpVoting.votersByGt || typeof tournament.mvpVoting.votersByGt !== 'object') {
            tournament.mvpVoting.votersByGt = {};
        }

        if (tournament.mvpVoting.votes[authorId] || tournament.mvpVoting.votersByGt[voterKey]) {
            return {
                ok: false,
                reason: 'ALREADY_VOTED',
                message: '⚠️ Ya emitiste tu voto para el MVP de este torneo (1 voto por jugador).'
            };
        }

        tournament.mvpVoting.votes[authorId] = {
            voterGt,
            candidateGt: candidateObj.gamertag,
            candidateTeamName: candidateObj.teamName,
            votedAt: now
        };
        tournament.mvpVoting.votersByGt[voterKey] = candidateObj.gamertag;
        tournament.mvpVoting.updatedAt = now;

        const summary = computeTournamentMvpLeader(tournament.mvpVoting, tournament.championTeamId, tournament.teams);
        tournament.mvpVoting.topMvp = summary.topMvp;
        tournament.mvpVoting.ranking = summary.ranking;

        if (summary.topMvp && Array.isArray(tournament.winners) && tournament.winners.length > 0) {
            tournament.winners[0].mvpGamertag = summary.topMvp.gamertag;
            tournament.winners[0].mvpVotes = summary.topMvp.count;
        }

        return {
            ok: true,
            candidateGamertag: candidateObj.gamertag,
            candidateTeamName: candidateObj.teamName,
            topMvp: summary.topMvp,
            ranking: summary.ranking,
            totalVotes: summary.totalVotes
        };
    }

    function buildMvpDiscordCard(tournament) {
        const trnId = String((tournament && tournament.id) || '').toUpperCase();
        const candidates = getGrandFinalCandidates(tournament);
        const gf = findGrandFinalMatch(tournament);
        const teams = (tournament && Array.isArray(tournament.teams)) ? tournament.teams : [];
        const teamA = teams.find((t) => t.id === (gf && gf.teamAId));
        const teamB = teams.find((t) => t.id === (gf && gf.teamBId));
        const summary = computeTournamentMvpLeader(tournament && tournament.mvpVoting, tournament && tournament.championTeamId, teams);
        const bracketUrl = `https://halomatch.vercel.app/?torneo=${encodeURIComponent(trnId)}`;

        const boardLines = summary.ranking.length
            ? summary.ranking.slice(0, 8).map((r, idx) =>
                `${idx === 0 ? '👑' : `${idx + 1}.`} **${r.gamertag}**${r.teamName ? ` (${r.teamName})` : ''} — **${r.count}** ${r.count === 1 ? 'voto' : 'votos'}`
            )
            : ['_Aún no hay votos. ¡Sé el primer jugador en votar abajo!_'];

        const options = candidates.slice(0, 25).map((c) => ({
            label: String(c.gamertag).slice(0, 100),
            description: String(c.teamName || 'Finalista').slice(0, 100),
            value: String(c.gamertag).slice(0, 100)
        }));

        return {
            embeds: [{
                title: `⭐ MVP • ${trnId}`,
                url: bracketUrl,
                color: 0xe8a938,
                description: [
                    `🏆 **GRAN FINAL:** ${teamA ? teamA.name : 'Finalista A'} vs ${teamB ? teamB.name : 'Finalista B'}`,
                    '• **Solo jugadores inscritos en el torneo** • **1 voto por jugador** • **Sin auto-voto**',
                    '• El más votado quedará guardado automáticamente en el **Historial Oficial de Campeones**.',
                    '',
                    `📊 **Votos acumulados (${summary.totalVotes}):**`,
                    ...boardLines,
                    '',
                    `🔗 [Ver Bracket y Campeones](${bracketUrl})`
                ].join('\n'),
                footer: { text: `MVP Oficial Gran Final • ${trnId}` },
                timestamp: new Date().toISOString()
            }],
            components: [
                {
                    type: 1,
                    components: [{
                        type: 3,
                        custom_id: `parcero_mvp_vote:${trnId}`,
                        placeholder: '⭐ Votar por el MVP de la Gran Final...',
                        min_values: 1,
                        max_values: 1,
                        options
                    }]
                },
                {
                    type: 1,
                    components: [{
                        type: 2,
                        style: 2,
                        label: 'Vincular Gamertag',
                        emoji: { name: '🔗' },
                        custom_id: `parcero_link:${trnId}`
                    }]
                }
            ]
        };
    }

    return {
        OFFICIAL_COLORS,
        ARENA_PASS_ALPHABET,
        ARENA_PASS_PLANS,
        generateTournamentId,
        getTeamColorByIndex,
        balanceTournamentTeams,
        generateBracket,
        generatePhaseMaps,
        parseParceroMessage,
        processParceroCommand,
        findPlayerActiveMatch,
        submitInteractiveMatchScore,
        confirmOrDisputeMatch,
        resolveExpiredConfirmations,
        adminMoveOrSetMatchResult,
        syncBracketStructure,
        findGrandFinalMatch,
        getGrandFinalCandidates,
        computeTournamentMvpLeader,
        castGrandFinalMvpVote,
        buildMvpDiscordCard
    };
}));
