(function (global) {
    "use strict";

    const ROUTE_TIME_DISCLAIMER = "Travel times indicate minimum estimates (+) and may increase depending on traffic, signals, and road conditions.";

    const TRAFFIC_COLORS = {
        smooth: "#22c55e",
        moderate: "#f97316",
        heavy: "#ef4444",
        severe: "#881337",
        unavailable: "#d7a34a"
    };

    const TRAFFIC_LABELS = {
        smooth: "No Traffic / Smooth Road",
        moderate: "Moderate Traffic",
        heavy: "Heavy Traffic",
        severe: "Severe Traffic / Road Block",
        unavailable: "Live Traffic Unavailable"
    };

    function getApiBase() {
        try {
            const custom = localStorage.getItem("smartFestTrafficApiUrl");
            if (custom && custom.trim()) {
                return custom.trim().replace(/\/+$/, "");
            }
        } catch (e) {
            // ignore storage errors
        }
        if (typeof window !== "undefined" && /^https?:$/.test(window.location.protocol)) {
            return "";
        }
        return "http://localhost:3000";
    }

    function setApiBase(url) {
        try {
            if (!url || !url.trim()) {
                localStorage.removeItem("smartFestTrafficApiUrl");
            } else {
                localStorage.setItem("smartFestTrafficApiUrl", url.trim().replace(/\/+$/, ""));
            }
        } catch (e) {
            // ignore
        }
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

    function formatDistance(meters) {
        if (!Number.isFinite(meters)) return "--";
        if (meters < 1000) return Math.round(meters) + " m";
        return (meters / 1000).toFixed(1) + " KM";
    }

    function formatDurationMinutes(seconds) {
        if (!Number.isFinite(seconds) || seconds < 0) return "Unavailable";
        const totalMin = Math.max(1, Math.round(seconds / 60));
        return totalMin + "+ min";
    }

    function formatApproxDuration(seconds) {
        if (!Number.isFinite(seconds) || seconds < 0) return "Time estimate unavailable";
        return formatDurationMinutes(seconds);
    }

    function formatEta(secondsFromNow) {
        if (!Number.isFinite(secondsFromNow) || secondsFromNow < 0) return "--:--";
        const eta = new Date(Date.now() + secondsFromNow * 1000);
        return eta.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
    }

    function formatEstimatedEta(secondsFromNow) {
        if (!Number.isFinite(secondsFromNow) || secondsFromNow < 0) return "Est. ETA --:--";
        return "Est. ETA " + formatEta(secondsFromNow);
    }

    function formatDelay(delaySec, liveTrafficAvailable) {
        if (!liveTrafficAvailable || !Number.isFinite(delaySec)) {
            return "Live Traffic Unavailable";
        }
        const mins = Math.round(delaySec / 60);
        if (mins <= 0) return "No Delay";
        return "+" + mins + (mins === 1 ? " Minute" : " Minutes");
    }

    async function fetchJsonWithTimeout(url, options, timeoutMs) {
        const controller = new AbortController();
        const timer = setTimeout(function () { controller.abort(); }, timeoutMs || 10000);
        try {
            const resp = await fetch(url, Object.assign({}, options || {}, { signal: controller.signal }));
            if (!resp.ok) throw new Error("HTTP " + resp.status);
            return await resp.json();
        } finally {
            clearTimeout(timer);
        }
    }

    async function getConfig() {
        const base = getApiBase();
        try {
            const data = await fetchJsonWithTimeout(base + "/api/traffic/config", null, 4500);
            return Object.assign({ apiBase: base }, data);
        } catch (err) {
            return {
                apiBase: base,
                liveTrafficAvailable: false,
                provider: "none",
                googleMapsJsEnabled: false,
                tomtomTilesEnabled: false,
                nearbyProvider: "overpass",
                message: "Live Traffic Unavailable"
            };
        }
    }

    function buildOsrmInstruction(step) {
        const m = step.maneuver || {};
        const type = String(m.type || "continue").toLowerCase();
        const mod = String(m.modifier || "").toLowerCase();
        const street = step.name && String(step.name).trim() ? " onto " + String(step.name).trim() : "";
        const modMap = {
            "straight": "straight",
            "slight left": "slight left",
            "left": "left",
            "sharp left": "sharp left",
            "slight right": "slight right",
            "right": "right",
            "sharp right": "sharp right",
            "uturn": "U-turn"
        };
        const dirText = modMap[mod] || mod;

        if (type === "depart") {
            return (dirText ? "Head " + dirText : "Head") + street;
        }
        if (type === "arrive") {
            return "Final destination: Arrive at destination" + (step.name ? " (" + step.name + ")" : "");
        }
        if (type === "roundabout" || type === "rotary" || type === "exit roundabout" || type === "exit rotary") {
            const exitTxt = Number.isFinite(Number(m.exit)) && Number(m.exit) > 0 ? " (take exit " + Number(m.exit) + ")" : "";
            return "Roundabout" + exitTxt + street;
        }
        if (type === "fork") {
            if (mod.includes("left")) return "Keep left" + street;
            if (mod.includes("right")) return "Keep right" + street;
            return "Continue at fork" + street;
        }
        if (type === "merge" || type === "on ramp" || type === "off ramp") {
            if (mod.includes("left")) return "Keep left" + street;
            if (mod.includes("right")) return "Keep right" + street;
            return "Merge" + street;
        }
        if (type === "turn" || type === "end of road" || type === "new name") {
            if (dirText === "straight") return "Continue straight" + street;
            if (dirText === "U-turn") return "Make a U-turn" + street;
            if (dirText) return "Turn " + dirText + street;
            return "Continue" + street;
        }
        if (dirText === "straight" || !dirText) {
            return "Continue straight" + street;
        }
        return "Continue " + dirText + street;
    }

    function labelOsrmRoutes(routes) {
        if (!routes.length) return routes;
        let fastestIdx = 0;
        let shortestIdx = 0;
        routes.forEach(function (r, idx) {
            if (r.normalDurationSec < routes[fastestIdx].normalDurationSec) fastestIdx = idx;
            const curDist = Number.isFinite(r.distanceMeters) && r.distanceMeters > 0 ? r.distanceMeters : Infinity;
            const bestDist = Number.isFinite(routes[shortestIdx].distanceMeters) && routes[shortestIdx].distanceMeters > 0 ? routes[shortestIdx].distanceMeters : Infinity;
            if (curDist < bestDist || (curDist === bestDist && r.normalDurationSec < routes[shortestIdx].normalDurationSec)) {
                shortestIdx = idx;
            }
        });
        return routes.map(function (r, idx) {
            let role = "ALTERNATIVE";
            let tag = "Alternative";
            if (idx === fastestIdx && idx === shortestIdx) {
                role = "SHORTEST & FASTEST";
                tag = "Shortest · Fastest";
            } else if (idx === shortestIdx) {
                role = "SHORTEST";
                tag = "Shortest";
            } else if (idx === fastestIdx) {
                role = "FASTEST";
                tag = "Fastest";
            }
            return Object.assign({}, r, {
                routeNumber: idx + 1,
                isShortest: idx === shortestIdx,
                isFastest: idx === fastestIdx,
                role: role,
                tag: tag
            });
        });
    }

    function decodePolyline6(encoded) {
        if (!encoded) return [];
        const coords = [];
        let index = 0;
        let lat = 0;
        let lng = 0;
        while (index < encoded.length) {
            let b;
            let shift = 0;
            let result = 0;
            do {
                b = encoded.charCodeAt(index++) - 63;
                result |= (b & 0x1f) << shift;
                shift += 5;
            } while (b >= 0x20);
            lat += (result & 1) ? ~(result >> 1) : (result >> 1);
            shift = 0;
            result = 0;
            do {
                b = encoded.charCodeAt(index++) - 63;
                result |= (b & 0x1f) << shift;
                shift += 5;
            } while (b >= 0x20);
            lng += (result & 1) ? ~(result >> 1) : (result >> 1);
            coords.push([lat / 1e6, lng / 1e6]);
        }
        return coords;
    }

    function pointToSegmentMeters(pt, a, b) {
        const cosLat = Math.cos((pt[0] * Math.PI) / 180);
        const ax = (a[1] - pt[1]) * 111320 * cosLat;
        const ay = (a[0] - pt[0]) * 110540;
        const bx = (b[1] - pt[1]) * 111320 * cosLat;
        const by = (b[0] - pt[0]) * 110540;
        const dx = bx - ax;
        const dy = by - ay;
        const lenSq = dx * dx + dy * dy;
        const t = lenSq ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq)) : 0;
        return Math.hypot(ax + t * dx, ay + t * dy);
    }

    function computeSharedDistanceRatio(coordsA, coordsB, toleranceMeters) {
        if (!Array.isArray(coordsA) || !Array.isArray(coordsB) || coordsA.length < 2 || coordsB.length < 2) {
            return 1;
        }
        const tol = Number.isFinite(toleranceMeters) && toleranceMeters > 0 ? toleranceMeters : 30;
        const degTol = (tol / 110000) + 0.0018;
        let totalMeters = 0;
        let sharedMeters = 0;

        for (let i = 1; i < coordsA.length; i++) {
            const segLen = haversineMeters(coordsA[i - 1][0], coordsA[i - 1][1], coordsA[i][0], coordsA[i][1]);
            if (segLen <= 0.1) continue;
            totalMeters += segLen;
            const mid = [
                (coordsA[i - 1][0] + coordsA[i][0]) / 2,
                (coordsA[i - 1][1] + coordsA[i][1]) / 2
            ];
            let matchesSegment = false;
            for (let j = 1; j < coordsB.length; j++) {
                const segMinLat = Math.min(coordsB[j - 1][0], coordsB[j][0]) - degTol;
                const segMaxLat = Math.max(coordsB[j - 1][0], coordsB[j][0]) + degTol;
                const segMinLng = Math.min(coordsB[j - 1][1], coordsB[j][1]) - degTol;
                const segMaxLng = Math.max(coordsB[j - 1][1], coordsB[j][1]) + degTol;
                if (mid[0] < segMinLat || mid[0] > segMaxLat || mid[1] < segMinLng || mid[1] > segMaxLng) {
                    continue;
                }
                if (pointToSegmentMeters(mid, coordsB[j - 1], coordsB[j]) <= tol) {
                    matchesSegment = true;
                    break;
                }
            }
            if (matchesSegment) sharedMeters += segLen;
        }

        return totalMeters > 0 ? sharedMeters / totalMeters : 1;
    }

    function computeSharedNodeRatio(nodesA, nodesB) {
        if (!Array.isArray(nodesA) || !Array.isArray(nodesB) || nodesA.length < 3 || nodesB.length < 3) {
            return null;
        }
        const edgesA = new Set();
        for (let i = 1; i < nodesA.length; i++) {
            edgesA.add(nodesA[i - 1] + ">" + nodesA[i]);
        }
        const edgesB = new Set();
        for (let j = 1; j < nodesB.length; j++) {
            edgesB.add(nodesB[j - 1] + ">" + nodesB[j]);
        }
        const smaller = edgesA.size <= edgesB.size ? edgesA : edgesB;
        const larger = edgesA.size <= edgesB.size ? edgesB : edgesA;
        if (!smaller.size) return null;
        let overlap = 0;
        smaller.forEach(function (edge) {
            if (larger.has(edge)) overlap += 1;
        });
        return overlap / smaller.size;
    }

    function computeRouteOverlapRatio(routeA, routeB, rules) {
        const cfg = rules || {};
        const tol = Number.isFinite(cfg.segmentToleranceMeters) ? cfg.segmentToleranceMeters : 30;
        const distRatioAB = computeSharedDistanceRatio(routeA && routeA.coordinates, routeB && routeB.coordinates, tol);
        const distRatioBA = computeSharedDistanceRatio(routeB && routeB.coordinates, routeA && routeA.coordinates, tol);
        const distanceOverlapRatio = Math.max(distRatioAB, distRatioBA);
        const nodeOverlapRatio = computeSharedNodeRatio(routeA && routeA.osmNodes, routeB && routeB.osmNodes);
        const maxSharedRatio = nodeOverlapRatio !== null
            ? Math.max(distanceOverlapRatio, nodeOverlapRatio)
            : distanceOverlapRatio;
        return {
            distanceOverlapRatio: distanceOverlapRatio,
            nodeOverlapRatio: nodeOverlapRatio,
            maxSharedRatio: maxSharedRatio
        };
    }

    function filterIndependentRoutes(candidates, rules) {
        const cfg = rules || (global.SMART_FEST_ROUTING_CONFIG && typeof global.SMART_FEST_ROUTING_CONFIG.getIndependenceRules === "function"
            ? global.SMART_FEST_ROUTING_CONFIG.getIndependenceRules()
            : { maxSharedDistanceRatio: 0.60, maxSharedNodeRatio: 0.60, segmentToleranceMeters: 30, maxRoutes: 3 });

        const maxSharedDist = Number.isFinite(cfg.maxSharedDistanceRatio) ? cfg.maxSharedDistanceRatio : 0.60;
        const maxSharedNodes = Number.isFinite(cfg.maxSharedNodeRatio) ? cfg.maxSharedNodeRatio : 0.60;
        const maxRoutes = Number.isFinite(cfg.maxRoutes) ? cfg.maxRoutes : 3;

        const validCandidates = (Array.isArray(candidates) ? candidates : []).filter(function (c) {
            return c && Array.isArray(c.coordinates) && c.coordinates.length >= 2 && Number.isFinite(c.distanceMeters) && c.distanceMeters >= 10;
        });
        if (!validCandidates.length) return [];

        const minDist = Math.min.apply(null, validCandidates.map(function (c) { return c.distanceMeters; }));
        const maxAllowedDist = Math.max(minDist * 1.9, minDist + 1500);

        const accepted = [];
        for (let i = 0; i < validCandidates.length; i++) {
            const candidate = validCandidates[i];
            if (candidate.distanceMeters > maxAllowedDist && accepted.length >= 1) continue;

            let maxOverlapRatio = 0;
            let isTooSimilar = false;
            for (let j = 0; j < accepted.length; j++) {
                const stats = computeRouteOverlapRatio(candidate, accepted[j], cfg);
                maxOverlapRatio = Math.max(maxOverlapRatio, stats.maxSharedRatio);
                if (stats.distanceOverlapRatio >= maxSharedDist) {
                    isTooSimilar = true;
                    break;
                }
                if (stats.nodeOverlapRatio !== null && stats.nodeOverlapRatio >= maxSharedNodes) {
                    isTooSimilar = true;
                    break;
                }
            }

            if (!isTooSimilar) {
                accepted.push(Object.assign({}, candidate, {
                    maxSharedRatio: Number(maxOverlapRatio.toFixed(3)),
                    distinctCorridorPercent: accepted.length === 0 ? 100 : Math.max(1, Math.round((1 - maxOverlapRatio) * 100))
                }));
                if (accepted.length >= maxRoutes) break;
            }
        }
        return accepted;
    }

    function mapValhallaManeuver(mType, instruction) {
        const text = String(instruction || "").toLowerCase();
        if (mType === 1 || mType === 2 || mType === 3) return "DEPART";
        if (mType === 4 || mType === 5 || mType === 6) return "ARRIVE";
        if (mType === 12 || mType === 13 || mType === 14) return "UTURN";
        if (mType === 26 || mType === 27) return "ROUNDABOUT";
        if (mType === 18 || mType === 19 || mType === 23 || text.includes("keep right")) return "KEEP RIGHT";
        if (mType === 20 || mType === 21 || mType === 22 || text.includes("keep left")) return "KEEP LEFT";
        if (mType === 9 || mType === 10 || mType === 11) return "RIGHT";
        if (mType === 15 || mType === 16 || mType === 17) return "LEFT";
        return "STRAIGHT";
    }

    function parseValhallaTrip(trip, index) {
        const leg = trip && Array.isArray(trip.legs) ? trip.legs[0] : null;
        if (!leg || !leg.shape) return null;
        const coords = decodePolyline6(leg.shape);
        if (coords.length < 2) return null;

        const maneuvers = Array.isArray(leg.maneuvers) ? leg.maneuvers : [];
        const streetSet = [];
        const steps = maneuvers.map(function (m) {
            const names = Array.isArray(m.street_names) ? m.street_names : [];
            names.forEach(function (nm) {
                const clean = String(nm || "").trim();
                if (clean && streetSet.indexOf(clean) === -1) streetSet.push(clean);
            });
            const idx = Number.isFinite(Number(m.begin_shape_index)) ? Math.max(0, Math.min(coords.length - 1, Number(m.begin_shape_index))) : 0;
            return {
                instruction: m.instruction || "Continue straight",
                maneuver: mapValhallaManeuver(Number(m.type), m.instruction),
                roadName: names.join(", "),
                distanceMeters: Math.round(Number(m.length || 0) * 1000),
                durationSec: Math.round(Number(m.time || 0)),
                startLocation: coords[idx] ? { lat: coords[idx][0], lng: coords[idx][1] } : null,
                endLocation: null
            };
        });

        const distKm = Number((trip.summary && trip.summary.length) || (leg.summary && leg.summary.length) || 0);
        const durSec = Math.round(Number((trip.summary && trip.summary.time) || (leg.summary && leg.summary.time) || 0));

        return {
            id: "valhalla-route-" + index,
            provider: "valhalla",
            summary: streetSet.slice(0, 3).join(", "),
            distanceMeters: Math.round(distKm * 1000),
            distanceKm: Number(distKm.toFixed(2)),
            normalDurationSec: durSec,
            trafficDurationSec: null,
            delaySec: null,
            trafficLevel: "unavailable",
            trafficLabel: "OpenStreetMap Road Network",
            coordinates: coords,
            trafficSegments: [],
            steps: steps,
            liveTrafficAvailable: false
        };
    }

    async function fetchValhallaRoutes(origin, destination, travelMode) {
        const vCfg = global.SMART_FEST_ROUTING_CONFIG && typeof global.SMART_FEST_ROUTING_CONFIG.getValhallaConfig === "function"
            ? global.SMART_FEST_ROUTING_CONFIG.getValhallaConfig(travelMode)
            : { enabled: true, url: "https://valhalla1.openstreetmap.de/route", costing: "auto", alternates: 2 };

        if (!vCfg.enabled) return [];

        const body = {
            locations: [
                { lat: origin.lat, lon: origin.lng },
                { lat: destination.lat, lon: destination.lng }
            ],
            costing: vCfg.costing || "auto",
            alternates: vCfg.alternates || 2,
            directions_options: { units: "kilometers", language: "en-US" }
        };

        const data = await fetchJsonWithTimeout(vCfg.url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body)
        }, 10000);

        const rawTrips = [];
        if (data && data.trip) rawTrips.push(data.trip);
        if (data && Array.isArray(data.alternates)) {
            data.alternates.forEach(function (alt) {
                if (alt && alt.trip) rawTrips.push(alt.trip);
            });
        }
        return rawTrips.map(parseValhallaTrip).filter(Boolean);
    }

    function parseRawOsrmRoute(r, index) {
        const coords = ((r.geometry && r.geometry.coordinates) || []).map(function (pt) {
            return [pt[1], pt[0]];
        });
        const steps = [];
        const osmNodes = [];
        (r.legs || []).forEach(function (leg) {
            if (leg.annotation && Array.isArray(leg.annotation.nodes)) {
                leg.annotation.nodes.forEach(function (nid) { osmNodes.push(nid); });
            }
            (leg.steps || []).forEach(function (st) {
                const loc = st.maneuver && st.maneuver.location;
                const mType = (st.maneuver && st.maneuver.type) || "continue";
                const mMod = (st.maneuver && st.maneuver.modifier) || "";
                steps.push({
                    instruction: buildOsrmInstruction(st),
                    maneuver: (mType + (mMod ? " " + mMod : "")).toUpperCase(),
                    maneuverType: mType,
                    maneuverModifier: mMod,
                    exit: st.maneuver && st.maneuver.exit ? Number(st.maneuver.exit) : null,
                    roadName: st.name || "",
                    distanceMeters: Math.round(st.distance || 0),
                    durationSec: Math.round(st.duration || 0),
                    startLocation: loc ? { lat: loc[1], lng: loc[0] } : null,
                    endLocation: null
                });
            });
        });

        const legSummaries = (r.legs || []).map(function (l) { return l.summary; }).filter(Boolean);
        let routeSummary = legSummaries.join(" · ");
        if (!routeSummary) {
            const roadNames = [];
            (r.legs || []).forEach(function (leg) {
                (leg.steps || []).forEach(function (st) {
                    const name = st && st.name ? String(st.name).trim() : "";
                    if (name && roadNames.indexOf(name) === -1) roadNames.push(name);
                });
            });
            routeSummary = roadNames.slice(0, 3).join(", ");
        }
        return {
            id: "osrm-route-" + index,
            provider: "osrm",
            summary: routeSummary,
            distanceMeters: Math.round(r.distance || 0),
            distanceKm: Number(((r.distance || 0) / 1000).toFixed(2)),
            normalDurationSec: Math.round(r.duration || 0),
            trafficDurationSec: null,
            delaySec: null,
            trafficLevel: "unavailable",
            trafficLabel: "OpenStreetMap Road Network",
            coordinates: coords,
            osmNodes: osmNodes.length ? osmNodes : null,
            trafficSegments: [],
            steps: steps,
            liveTrafficAvailable: false
        };
    }

    async function fetchDirectOsrmRoutes(origin, destination, travelMode) {
        let reqInfo;
        if (global.SMART_FEST_ROUTING_CONFIG && typeof global.SMART_FEST_ROUTING_CONFIG.buildOsrmWaypointsUrl === "function") {
            reqInfo = global.SMART_FEST_ROUTING_CONFIG.buildOsrmWaypointsUrl([origin, destination], travelMode);
        } else {
            const service = travelMode === "WALK"
                ? "https://routing.openstreetmap.de/routed-foot"
                : (travelMode === "BICYCLE" ? "https://routing.openstreetmap.de/routed-bike" : "https://router.project-osrm.org");
            reqInfo = {
                url: service + "/route/v1/driving/" + origin.lng + "," + origin.lat + ";" + destination.lng + "," + destination.lat +
                    "?overview=full&geometries=geojson&alternatives=true&steps=true&annotations=nodes"
            };
        }
        const data = await fetchJsonWithTimeout(reqInfo.url, null, 10000);
        if (!data || data.code !== "Ok" || !Array.isArray(data.routes)) return [];
        return data.routes.map(parseRawOsrmRoute).filter(function (rt) {
            return rt && Array.isArray(rt.coordinates) && rt.coordinates.length >= 2;
        });
    }

    async function fetchOsrmFallbackRoutes(origin, destination, travelMode) {
        const [valhallaList, osrmList] = await Promise.all([
            fetchValhallaRoutes(origin, destination, travelMode).catch(function () { return []; }),
            fetchDirectOsrmRoutes(origin, destination, travelMode).catch(function () { return []; })
        ]);

        // Combine legitimate network routes: primary multi-corridor routes first, then OSRM alternatives
        const combined = [].concat(valhallaList, osrmList);
        if (!combined.length) {
            throw new Error("Road routing service returned no routes for this origin and destination");
        }

        const rules = global.SMART_FEST_ROUTING_CONFIG && typeof global.SMART_FEST_ROUTING_CONFIG.getIndependenceRules === "function"
            ? global.SMART_FEST_ROUTING_CONFIG.getIndependenceRules()
            : { maxSharedDistanceRatio: 0.60, maxSharedNodeRatio: 0.60, segmentToleranceMeters: 30, maxRoutes: 3 };

        const independent = filterIndependentRoutes(combined, rules).map(function (r, idx) {
            return Object.assign({}, r, { id: "route-" + idx });
        });

        return labelOsrmRoutes(independent);
    }

    async function fetchRoutes(origin, destination, options) {
        const opts = options || {};
        const travelMode = opts.travelMode || "DRIVE";
        const routingPreference = opts.routingPreference || "TRAFFIC_AWARE_OPTIMAL";
        const base = getApiBase();
        let backendError = null;
        try {
            const res = await fetchJsonWithTimeout(
                base + "/api/traffic/routes",
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        origin: origin,
                        destination: destination,
                        travelMode: travelMode,
                        routingPreference: routingPreference
                    })
                },
                9000
            );
            if (res && Array.isArray(res.routes) && res.routes.length > 0) {
                return {
                    liveTrafficAvailable: Boolean(res.liveTrafficAvailable),
                    provider: res.provider,
                    updatedAt: res.updatedAt || new Date().toISOString(),
                    routes: res.routes
                };
            }
            if (res && res.errorCode) {
                backendError = { errorCode: res.errorCode, message: res.message || res.error };
            }
        } catch (err) {
            backendError = { errorCode: "NETWORK_ERROR", message: "Traffic backend unreachable; using standard road routing." };
        }

        try {
            const osrmRoutes = await fetchOsrmFallbackRoutes(origin, destination, travelMode);
            return {
                liveTrafficAvailable: false,
                provider: "osrm",
                errorCode: backendError ? backendError.errorCode : null,
                message: (backendError && backendError.errorCode && backendError.errorCode !== "NETWORK_ERROR")
                    ? backendError.message
                    : "Live Traffic Unavailable",
                updatedAt: new Date().toISOString(),
                routes: osrmRoutes
            };
        } catch (err) {
            return {
                liveTrafficAvailable: false,
                provider: "none",
                errorCode: backendError ? backendError.errorCode : "NETWORK_ERROR",
                message: "Live Traffic Unavailable",
                error: err.message || "Unable to fetch road routes",
                routes: []
            };
        }
    }

    async function probeTrafficTile() {
        const base = getApiBase();
        try {
            const resp = await fetch(base + "/api/traffic/tiles/12/3086/1781.png");
            if (resp.ok) return { ok: true };
            let errJson = {};
            try { errJson = await resp.json(); } catch (e) {}
            return {
                ok: false,
                status: resp.status,
                errorCode: errJson.errorCode || "TILE_ERROR",
                message: errJson.message || ("Traffic tiles returned HTTP " + resp.status)
            };
        } catch (err) {
            return { ok: false, errorCode: "NETWORK_ERROR", message: "Unable to reach traffic tile proxy." };
        }
    }

    async function fetchIncidents(bounds) {
        const base = getApiBase();
        const qs = bounds
            ? "?minLat=" + bounds.minLat + "&minLng=" + bounds.minLng + "&maxLat=" + bounds.maxLat + "&maxLng=" + bounds.maxLng
            : "";
        try {
            return await fetchJsonWithTimeout(base + "/api/traffic/incidents" + qs, null, 6000);
        } catch (err) {
            return {
                liveTrafficAvailable: false,
                incidents: [],
                verifiedAlerts: []
            };
        }
    }

    async function searchPlaces(query, near) {
        const base = getApiBase();
        const params = new URLSearchParams({ q: query });
        if (near && Number.isFinite(near.lat) && Number.isFinite(near.lng)) {
            params.set("lat", String(near.lat));
            params.set("lng", String(near.lng));
        }
        const controller = new AbortController();
        const timer = setTimeout(function () { controller.abort(); }, 8000);
        try {
            const resp = await fetch(base + "/api/traffic/search?" + params.toString(), { signal: controller.signal });
            const data = await resp.json();
            if (!resp.ok) {
                return {
                    available: false,
                    results: [],
                    errorCode: data.errorCode || "SEARCH_ERROR",
                    message: data.message || "TomTom place search is unavailable."
                };
            }
            return data;
        } catch (err) {
            return {
                available: false,
                results: [],
                errorCode: "NETWORK_ERROR",
                message: err.name === "AbortError" ? "Place search timed out. Please try again." : "Unable to reach TomTom place search."
            };
        } finally {
            clearTimeout(timer);
        }
    }

    async function fetchPandalCongestion(lat, lng) {
        const base = getApiBase();
        try {
            return await fetchJsonWithTimeout(
                base + "/api/traffic/pandal-congestion?lat=" + lat + "&lng=" + lng,
                null,
                7000
            );
        } catch (err) {
            return {
                liveTrafficAvailable: false,
                message: "Live Traffic Unavailable",
                pandals: []
            };
        }
    }

    async function fetchOverpassDirect(lat, lng, category, radius) {
        const filters = {
            parking: 'nwr["amenity"="parking"](around:' + radius + ',' + lat + ',' + lng + ');',
            toilets: 'nwr["amenity"="toilets"](around:' + radius + ',' + lat + ',' + lng + ');',
            hospital: 'nwr["amenity"~"^(hospital|clinic|doctors|pharmacy)$"](around:' + radius + ',' + lat + ',' + lng + ');',
            food: 'nwr["amenity"~"^(restaurant|fast_food|cafe|food_court)$"](around:' + radius + ',' + lat + ',' + lng + ');',
            petrol: 'nwr["amenity"="fuel"](around:' + radius + ',' + lat + ',' + lng + ');'
        };
        const queryParts = category === "all"
            ? Object.values(filters).join("\n")
            : (filters[category] || Object.values(filters).join("\n"));

        const body = "data=" + encodeURIComponent("[out:json][timeout:18];(\n" + queryParts + "\n);out center 60;");
        const resp = await fetch("https://overpass-api.de/api/interpreter", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
            body: body
        });
        if (!resp.ok) throw new Error("Overpass HTTP " + resp.status);
        const data = await resp.json();
        const defaultNames = {
            parking: "Public Parking Area",
            toilets: "Public Toilet",
            hospital: "Medical / Emergency Facility",
            food: "Food Stall / Restaurant",
            petrol: "Petrol Pump"
        };

        const facilities = [];
        (data.elements || []).forEach(function (el) {
            const elLat = typeof el.lat === "number" ? el.lat : (el.center && el.center.lat);
            const elLng = typeof el.lon === "number" ? el.lon : (el.center && el.center.lon);
            if (typeof elLat !== "number" || typeof elLng !== "number") return;
            const tags = el.tags || {};
            const amenity = tags.amenity || "";
            let cat = "food";
            if (amenity === "parking") cat = "parking";
            else if (amenity === "toilets") cat = "toilets";
            else if (["hospital", "clinic", "doctors", "pharmacy"].includes(amenity)) cat = "hospital";
            else if (amenity === "fuel") cat = "petrol";

            facilities.push({
                id: "osm-" + el.type + "-" + el.id,
                category: cat,
                name: tags.name || tags.operator || defaultNames[cat],
                address: [tags["addr:street"], tags["addr:city"] || tags["addr:suburb"]].filter(Boolean).join(", ") || "Nearby Facility",
                lat: elLat,
                lng: elLng,
                distanceMeters: Math.round(haversineMeters(lat, lng, elLat, elLng)),
                source: "OpenStreetMap"
            });
        });

        facilities.sort(function (a, b) { return a.distanceMeters - b.distanceMeters; });
        return {
            available: true,
            provider: "overpass",
            facilities: facilities
        };
    }

    async function fetchNearbyFacilities(lat, lng, category, radius) {
        const base = getApiBase();
        const cat = category || "all";
        const rad = radius || 2500;
        try {
            const res = await fetchJsonWithTimeout(
                base + "/api/traffic/nearby?lat=" + lat + "&lng=" + lng + "&category=" + encodeURIComponent(cat) + "&radius=" + rad,
                null,
                9000
            );
            if (res && typeof res.available === "boolean") {
                return res;
            }
        } catch (err) {
            // Fall back to direct Overpass query when backend server isn't running
        }

        try {
            return await fetchOverpassDirect(lat, lng, cat, rad);
        } catch (err) {
            return {
                available: false,
                provider: "none",
                facilities: [],
                message: "Unable to load nearby facilities right now."
            };
        }
    }

    global.SMART_FEST_TRAFFIC = {
        TRAFFIC_COLORS: TRAFFIC_COLORS,
        TRAFFIC_LABELS: TRAFFIC_LABELS,
        ROUTE_TIME_DISCLAIMER: ROUTE_TIME_DISCLAIMER,
        getApiBase: getApiBase,
        setApiBase: setApiBase,
        haversineMeters: haversineMeters,
        formatDistance: formatDistance,
        formatDurationMinutes: formatDurationMinutes,
        formatApproxDuration: formatApproxDuration,
        formatEta: formatEta,
        formatEstimatedEta: formatEstimatedEta,
        formatDelay: formatDelay,
        getConfig: getConfig,
        probeTrafficTile: probeTrafficTile,
        fetchRoutes: fetchRoutes,
        fetchIncidents: fetchIncidents,
        searchPlaces: searchPlaces,
        fetchPandalCongestion: fetchPandalCongestion,
        fetchNearbyFacilities: fetchNearbyFacilities,
        computeRouteOverlapRatio: computeRouteOverlapRatio,
        filterIndependentRoutes: filterIndependentRoutes
    };
})(window);
