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
        const type = m.type || "continue";
        const mod = m.modifier ? " " + m.modifier : "";
        const street = step.name ? " onto " + step.name : "";
        if (type === "depart") return "Head" + mod + street;
        if (type === "arrive") return "Arrive at your destination";
        if (type === "roundabout" || type === "rotary") return "Enter roundabout" + street;
        if (type === "turn" || type === "end of road" || type === "fork" || type === "merge") {
            return "Turn" + mod + street;
        }
        return "Continue" + mod + street;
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
            let role = "Alternative Route";
            let tag = "Alternative";
            if (idx === fastestIdx && idx === shortestIdx) {
                role = "Shortest & Fastest Route";
                tag = "Shortest Route";
            } else if (idx === shortestIdx) {
                role = "Shortest Route";
                tag = "Shortest Route";
            } else if (idx === fastestIdx) {
                role = "Fastest Route";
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

    function isSimilarRouteGeometry(coordsA, coordsB) {
        if (!coordsA || !coordsB || coordsA.length < 2 || coordsB.length < 2) return false;
        const fractions = [0.25, 0.5, 0.75];
        let total = 0;
        fractions.forEach(function (f) {
            const pA = coordsA[Math.floor((coordsA.length - 1) * f)];
            const pB = coordsB[Math.floor((coordsB.length - 1) * f)];
            total += haversineMeters(pA[0], pA[1], pB[0], pB[1]);
        });
        return (total / fractions.length) < 120;
    }

    function routeHasUturn(rawRoute) {
        return (rawRoute.legs || []).some(function (leg) {
            return (leg.steps || []).some(function (step) {
                const m = step.maneuver || {};
                return m.type === "uturn" || m.modifier === "uturn";
            });
        });
    }

    function parseRawOsrmRoute(r, index) {
        const coords = ((r.geometry && r.geometry.coordinates) || []).map(function (pt) {
            return [pt[1], pt[0]];
        });
        const steps = [];
        (r.legs || []).forEach(function (leg) {
            (leg.steps || []).forEach(function (st) {
                const loc = st.maneuver && st.maneuver.location;
                steps.push({
                    instruction: buildOsrmInstruction(st),
                    maneuver: (st.maneuver && st.maneuver.type) || "STRAIGHT",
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
            routeSummary = roadNames.slice(0, 2).join(", ");
        }
        return {
            id: "osrm-route-" + index,
            summary: routeSummary,
            distanceMeters: Math.round(r.distance || 0),
            distanceKm: Number(((r.distance || 0) / 1000).toFixed(2)),
            normalDurationSec: Math.round(r.duration || 0),
            trafficDurationSec: null,
            delaySec: null,
            trafficLevel: "unavailable",
            trafficLabel: "Live Traffic Unavailable",
            coordinates: coords,
            trafficSegments: [],
            steps: steps,
            liveTrafficAvailable: false
        };
    }

    async function fetchOsrmFallbackRoutes(origin, destination, travelMode) {
        const service = travelMode === "WALK"
            ? "https://routing.openstreetmap.de/routed-foot"
            : (travelMode === "BICYCLE" ? "https://routing.openstreetmap.de/routed-bike" : "https://router.project-osrm.org");
        const profile = "driving";
        const buildUrl = function (waypointsStr) {
            return service + "/route/v1/" + profile + "/" + waypointsStr +
                "?overview=full&geometries=geojson&alternatives=3&steps=true";
        };
        const originCoord = origin.lng + "," + origin.lat;
        const destCoord = destination.lng + "," + destination.lat;

        const data = await fetchJsonWithTimeout(buildUrl(originCoord + ";" + destCoord), null, 10000);
        if (data.code !== "Ok" || !Array.isArray(data.routes)) {
            throw new Error("Road routing service returned no routes");
        }

        const collected = [];
        const tryAddCandidate = function (rawRoute, requireCleanVia, baseDist) {
            if (!rawRoute || !rawRoute.geometry || !Array.isArray(rawRoute.geometry.coordinates) || rawRoute.geometry.coordinates.length < 2) {
                return;
            }
            if (requireCleanVia) {
                if (routeHasUturn(rawRoute)) return;
                if (baseDist > 0 && rawRoute.distance > Math.max(baseDist * 1.9, baseDist + 1000)) return;
            }
            const candidate = parseRawOsrmRoute(rawRoute, collected.length);
            const isDup = collected.some(function (ex) {
                return isSimilarRouteGeometry(ex.coordinates, candidate.coordinates) ||
                    (Math.abs(ex.distanceMeters - candidate.distanceMeters) < 40 &&
                     Math.abs(ex.normalDurationSec - candidate.normalDurationSec) < 15);
            });
            if (!isDup) {
                collected.push(candidate);
            }
        };

        data.routes.forEach(function (r) { tryAddCandidate(r, false, 0); });

        // If direct OSRM returns fewer than 3 distinct connecting routes and distance >= 400m,
        // query real parallel street corridors via perpendicular mid-waypoints.
        const straightDist = haversineMeters(origin.lat, origin.lng, destination.lat, destination.lng);
        const directBaseDist = collected[0] ? collected[0].distanceMeters : 0;
        if (collected.length < 3 && straightDist >= 400) {
            const midLat = (origin.lat + destination.lat) / 2;
            const midLng = (origin.lng + destination.lng) / 2;
            const dx = destination.lng - origin.lng;
            const dy = destination.lat - origin.lat;
            const span = Math.hypot(dy, dx) || 1;
            const ux = -dy / span;
            const uy = dx / span;
            const maxOffset = straightDist > 20000 ? 0.16 : 0.04;

            const factors = [0.22, -0.22];
            const extraResponses = await Promise.all(factors.map(function (factor) {
                const off = Math.min(maxOffset, Math.max(0.004, span * Math.abs(factor))) * (factor >= 0 ? 1 : -1);
                const wp = (midLng + ux * off).toFixed(5) + "," + (midLat + uy * off).toFixed(5);
                return fetchJsonWithTimeout(buildUrl(originCoord + ";" + wp + ";" + destCoord), null, 6000)
                    .catch(function () { return null; });
            }));

            extraResponses.forEach(function (extra) {
                if (collected.length >= 3 || !extra || extra.code !== "Ok" || !Array.isArray(extra.routes)) return;
                extra.routes.forEach(function (r) {
                    if (collected.length < 3) tryAddCandidate(r, true, directBaseDist);
                });
            });

            // Second corridor band if we still have fewer than 3 distinct connecting routes
            if (collected.length < 3 && straightDist >= 1000) {
                const outerFactors = [0.38, -0.38];
                const outerResponses = await Promise.all(outerFactors.map(function (factor) {
                    const off = Math.min(maxOffset, Math.max(0.006, span * Math.abs(factor))) * (factor >= 0 ? 1 : -1);
                    const wp = (midLng + ux * off).toFixed(5) + "," + (midLat + uy * off).toFixed(5);
                    return fetchJsonWithTimeout(buildUrl(originCoord + ";" + wp + ";" + destCoord), null, 6000)
                        .catch(function () { return null; });
                }));
                outerResponses.forEach(function (extra) {
                    if (collected.length >= 3 || !extra || extra.code !== "Ok" || !Array.isArray(extra.routes)) return;
                    extra.routes.forEach(function (r) {
                        if (collected.length < 3) tryAddCandidate(r, true, directBaseDist);
                    });
                });
            }
        }

        const finalRoutes = collected.slice(0, 3).map(function (r, idx) {
            return Object.assign({}, r, { id: "osrm-route-" + idx });
        });
        return labelOsrmRoutes(finalRoutes);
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
        fetchNearbyFacilities: fetchNearbyFacilities
    };
})(window);
