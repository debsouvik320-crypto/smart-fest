(function (global) {
    "use strict";

    const SELECTED_KEY = "festigoSelectedPandalIds";

    function getSelectedPandalIds() {
        try {
            const raw = localStorage.getItem(SELECTED_KEY);
            const arr = raw ? JSON.parse(raw) : [];
            return Array.isArray(arr) ? arr : [];
        } catch (e) {
            return [];
        }
    }

    function setSelectedPandalIds(ids) {
        const unique = Array.from(new Set(ids || []));
        try {
            localStorage.setItem(SELECTED_KEY, JSON.stringify(unique));
        } catch (e) {
            // ignore
        }
        return unique;
    }

    function toggleSelectedPandal(id) {
        const current = getSelectedPandalIds();
        const idx = current.indexOf(id);
        if (idx >= 0) current.splice(idx, 1);
        else current.push(id);
        return setSelectedPandalIds(current);
    }

    function haversineMeters(lat1, lng1, lat2, lng2) {
        const R = 6371000;
        const toRad = function (d) { return (d * Math.PI) / 180; };
        const dLat = toRad(lat2 - lat1);
        const dLng = toRad(lng2 - lng1);
        const a =
            Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
            Math.sin(dLng / 2) * Math.sin(dLng / 2);
        return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    function solveTspOrder(durationMatrix, distanceMatrix) {
        const n = durationMatrix.length;
        if (n <= 2) {
            const seq = [];
            for (let i = 0; i < n; i++) seq.push(i);
            return seq;
        }
        const visited = new Array(n).fill(false);
        const route = [0];
        visited[0] = true;

        for (let step = 1; step < n; step++) {
            const last = route[route.length - 1];
            let bestNext = -1;
            let bestScore = Infinity;
            for (let j = 1; j < n; j++) {
                if (visited[j]) continue;
                const dur = durationMatrix[last][j];
                const dist = distanceMatrix[last][j];
                const score = (Number.isFinite(dur) ? dur : 1e9) + (Number.isFinite(dist) ? dist * 0.01 : 0);
                if (score < bestScore) {
                    bestScore = score;
                    bestNext = j;
                }
            }
            if (bestNext === -1) break;
            visited[bestNext] = true;
            route.push(bestNext);
        }

        function pathCost(seq) {
            let total = 0;
            for (let i = 0; i < seq.length - 1; i++) {
                const d = durationMatrix[seq[i]][seq[i + 1]];
                const m = distanceMatrix[seq[i]][seq[i + 1]];
                total += (Number.isFinite(d) ? d : 1e9) + (Number.isFinite(m) ? m * 0.01 : 0);
            }
            return total;
        }

        let improved = true;
        let bestCost = pathCost(route);
        let iter = 0;
        while (improved && iter < 50) {
            improved = false;
            iter += 1;
            for (let i = 1; i < route.length - 1; i++) {
                for (let k = i + 1; k < route.length; k++) {
                    const candidate = route.slice(0, i)
                        .concat(route.slice(i, k + 1).reverse())
                        .concat(route.slice(k + 1));
                    const cost = pathCost(candidate);
                    if (cost + 0.5 < bestCost) {
                        for (let x = 0; x < route.length; x++) route[x] = candidate[x];
                        bestCost = cost;
                        improved = true;
                    }
                }
            }
        }
        return route;
    }

    function selectSmartPandals(origin, allPandals, options) {
        const opts = options || {};
        const preset = opts.preset || "half-day";
        const category = opts.category || "all";
        const region = opts.region || "all";

        let targetCount = Number(opts.count || 0);
        if (!targetCount) {
            targetCount = preset === "full-day" ? 7 : (preset === "half-day" ? 4 : 5);
        }
        targetCount = Math.max(2, Math.min(12, targetCount));

        const verifiedOnly = (allPandals || []).filter(function (p) { return p.verificationStatus === "verified"; });
        const sourceList = verifiedOnly.length ? verifiedOnly : (allPandals || []);
        let pool = sourceList.filter(function (p) {
            const catMatch = category === "all" || p.type === category;
            const regMatch = region === "all" || p.region === region;
            return catMatch && regMatch;
        });

        if (!pool.length) {
            pool = sourceList.slice();
        }

        // Gather practical nearby cluster around origin before road-network TSP optimization
        const withDist = pool.map(function (p) {
            return {
                pandal: p,
                dist: haversineMeters(origin.lat, origin.lng, p.lat, p.lng)
            };
        }).sort(function (a, b) { return a.dist - b.dist; });

        return withDist.slice(0, targetCount).map(function (item) { return item.pandal; });
    }

    async function optimizeWithClientOsrm(origin, destinations, travelMode, optimize) {
        const profile = travelMode === "WALK" ? "foot" : "driving";
        const points = [origin].concat(destinations);
        const coordStr = points.map(function (p) { return p.lng + "," + p.lat; }).join(";");

        const tableResp = await fetch("https://router.project-osrm.org/table/v1/" + profile + "/" + coordStr + "?annotations=duration,distance");
        if (!tableResp.ok) throw new Error("Road matrix service unavailable (" + tableResp.status + ")");
        const tableData = await tableResp.json();
        if (tableData.code !== "Ok") throw new Error("Unable to compute road-network matrix");

        const durMat = tableData.durations.map(function (r) { return r.map(function (v) { return v === null ? Infinity : Number(v); }); });
        const distMat = tableData.distances.map(function (r) { return r.map(function (v) { return v === null ? Infinity : Number(v); }); });

        const defaultSeq = points.map(function (_, i) { return i; });
        const seq = optimize !== false ? solveTspOrder(durMat, distMat) : defaultSeq;
        const orderedStops = seq.slice(1).map(function (idx) { return destinations[idx - 1]; });

        const orderedPts = [origin].concat(orderedStops);
        const routeCoordStr = orderedPts.map(function (p) { return p.lng + "," + p.lat; }).join(";");
        const routeResp = await fetch("https://router.project-osrm.org/route/v1/" + profile + "/" + routeCoordStr + "?overview=full&geometries=geojson&steps=false");
        if (!routeResp.ok) throw new Error("Road route service unavailable (" + routeResp.status + ")");
        const routeData = await routeResp.json();
        const route = routeData.routes && routeData.routes[0];
        if (routeData.code !== "Ok" || !route) throw new Error("Unable to compute road route");

        let origDur = 0;
        let origDist = 0;
        for (let i = 0; i < defaultSeq.length - 1; i++) {
            origDur += Number.isFinite(durMat[defaultSeq[i]][defaultSeq[i + 1]]) ? durMat[defaultSeq[i]][defaultSeq[i + 1]] : 0;
            origDist += Number.isFinite(distMat[defaultSeq[i]][defaultSeq[i + 1]]) ? distMat[defaultSeq[i]][defaultSeq[i + 1]] : 0;
        }

        const totalDist = Math.round(route.distance || 0);
        const totalDur = Math.round(route.duration || 0);

        return {
            liveTrafficAvailable: false,
            provider: "osrm",
            travelMode: travelMode,
            routingPreference: "NONE",
            optimized: optimize !== false,
            origin: origin,
            orderedStops: orderedStops,
            legs: (route.legs || []).map(function (leg, idx) {
                return {
                    stopIndex: idx + 1,
                    stop: orderedStops[idx],
                    distanceMeters: Math.round(leg.distance || 0),
                    normalDurationSec: Math.round(leg.duration || 0),
                    trafficDurationSec: null,
                    delaySec: null,
                    trafficLevel: "unavailable",
                    trafficLabel: "Live Traffic Unavailable"
                };
            }),
            coordinates: ((route.geometry && route.geometry.coordinates) || []).map(function (pt) { return [pt[1], pt[0]]; }),
            trafficSegments: [],
            totalDistanceMeters: totalDist,
            totalNormalDurationSec: totalDur,
            totalTrafficDurationSec: null,
            totalDelaySec: null,
            timeSavedSec: Math.max(0, Math.round(origDur - totalDur)),
            distanceSavedMeters: Math.max(0, Math.round(origDist - totalDist)),
            message: "Optimized using real road-network distances and travel times.",
            updatedAt: new Date().toISOString()
        };
    }

    async function optimizeItinerary(origin, destinations, options) {
        const opts = options || {};
        const travelMode = opts.travelMode || "DRIVE";
        const routingPreference = opts.routingPreference || "TRAFFIC_AWARE_OPTIMAL";
        const optimize = opts.optimize !== false;

        const base = (global.SMART_FEST_TRAFFIC && global.SMART_FEST_TRAFFIC.getApiBase()) || "";
        try {
            const controller = new AbortController();
            const timer = setTimeout(function () { controller.abort(); }, 14000);
            const resp = await fetch(base + "/api/itinerary/optimize", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    origin: origin,
                    destinations: destinations,
                    travelMode: travelMode,
                    routingPreference: routingPreference,
                    optimize: optimize
                }),
                signal: controller.signal
            });
            clearTimeout(timer);
            if (resp.ok) {
                const json = await resp.json();
                if (json && Array.isArray(json.orderedStops)) {
                    return json;
                }
            }
        } catch (err) {
            // Fallback to direct client OSRM road-network optimization
        }

        return await optimizeWithClientOsrm(origin, destinations, travelMode, optimize);
    }

    global.FESTIGO_ITINERARY = {
        getSelectedPandalIds: getSelectedPandalIds,
        setSelectedPandalIds: setSelectedPandalIds,
        toggleSelectedPandal: toggleSelectedPandal,
        selectSmartPandals: selectSmartPandals,
        optimizeItinerary: optimizeItinerary,
        solveTspOrder: solveTspOrder
    };
})(window);
