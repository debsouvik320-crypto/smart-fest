"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const ROOT_DIR = path.resolve(__dirname, "..");
const WWW_DIR = path.join(ROOT_DIR, "www");
const ALERTS_FILE = path.join(__dirname, "data", "verified-alerts.json");
const PANDAL_DATA = require(path.join(WWW_DIR, "js", "pandal-data.js"));

loadEnvFile(path.join(ROOT_DIR, ".env"));
const adminDb = require("./admin-db");
const adminRoutes = require("./admin-routes");

const PORT = Number(process.env.PORT) || 3000;
const GOOGLE_MAPS_SERVER_KEY = (process.env.GOOGLE_MAPS_SERVER_KEY || "").trim();
const GOOGLE_MAPS_PUBLIC_KEY = (process.env.GOOGLE_MAPS_PUBLIC_KEY || "").trim();
const TOMTOM_API_KEY = (process.env.TOMTOM_API_KEY || "").trim();
const RATE_LIMIT_MAX = Number(process.env.API_RATE_LIMIT_PER_MIN) || 60;

const CACHE = {
    nearby: new Map(),
    pandalTraffic: new Map(),
    routes: new Map(),
    itineraries: new Map()
};

const RATE_LIMITS = new Map();

const MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".webp": "image/webp"
};

function loadEnvFile(filePath) {
    if (!fs.existsSync(filePath)) return;
    const raw = fs.readFileSync(filePath, "utf8");
    raw.split(/\r?\n/).forEach(function (line) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) return;
        const eqIdx = trimmed.indexOf("=");
        if (eqIdx <= 0) return;
        const key = trimmed.slice(0, eqIdx).trim();
        let val = trimmed.slice(eqIdx + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
        }
        if (!(key in process.env)) {
            process.env[key] = val;
        }
    });
}

function checkRateLimit(req) {
    const ip = (req.headers["x-forwarded-for"] || (req.socket && req.socket.remoteAddress) || "local").split(",")[0].trim();
    const now = Date.now();
    let entry = RATE_LIMITS.get(ip);
    if (!entry || now - entry.windowStart > 60000) {
        entry = { windowStart: now, count: 1 };
        RATE_LIMITS.set(ip, entry);
        return { allowed: true, remaining: RATE_LIMIT_MAX - 1 };
    }
    entry.count += 1;
    if (entry.count > RATE_LIMIT_MAX) {
        return { allowed: false, remaining: 0 };
    }
    return { allowed: true, remaining: RATE_LIMIT_MAX - entry.count };
}

function sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Cache-Control": "no-store"
    });
    res.end(body);
}

function readJsonBody(req) {
    return new Promise(function (resolve, reject) {
        let data = "";
        req.on("data", function (chunk) {
            data += chunk;
            if (data.length > 1024 * 1024) {
                reject(new Error("Request body too large"));
                req.destroy();
            }
        });
        req.on("end", function () {
            if (!data) return resolve({});
            try {
                resolve(JSON.parse(data));
            } catch (err) {
                reject(new Error("Invalid JSON body"));
            }
        });
        req.on("error", reject);
    });
}

function isValidCoord(lat, lng) {
    return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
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

function decodePolyline(encoded) {
    if (!encoded) return [];
    const points = [];
    let index = 0;
    let lat = 0;
    let lng = 0;

    while (index < encoded.length) {
        let shift = 0;
        let result = 0;
        let byte;
        do {
            byte = encoded.charCodeAt(index++) - 63;
            result |= (byte & 0x1f) << shift;
            shift += 5;
        } while (byte >= 0x20);
        const dlat = (result & 1) ? ~(result >> 1) : (result >> 1);
        lat += dlat;

        shift = 0;
        result = 0;
        do {
            byte = encoded.charCodeAt(index++) - 63;
            result |= (byte & 0x1f) << shift;
            shift += 5;
        } while (byte >= 0x20);
        const dlng = (result & 1) ? ~(result >> 1) : (result >> 1);
        lng += dlng;

        points.push([lat / 1e5, lng / 1e5]);
    }
    return points;
}

function parseGoogleDurationSeconds(durationStr) {
    if (!durationStr || typeof durationStr !== "string") return 0;
    const match = durationStr.match(/^([\d.]+)s$/);
    return match ? Math.round(Number(match[1])) : 0;
}

function classifyTrafficFromRatio(normalSec, trafficSec) {
    if (!Number.isFinite(trafficSec) || trafficSec <= 0) {
        return { level: "unavailable", label: "Live Traffic Unavailable" };
    }
    const base = normalSec > 0 ? normalSec : trafficSec;
    const ratio = trafficSec / base;
    const delayMin = Math.max(0, Math.round((trafficSec - base) / 60));

    if (ratio >= 1.8 || delayMin >= 20) {
        return { level: "severe", label: "Severe Traffic / Road Block" };
    }
    if (ratio >= 1.4 || delayMin >= 10) {
        return { level: "heavy", label: "Heavy Traffic" };
    }
    if (ratio >= 1.15 || delayMin >= 3) {
        return { level: "moderate", label: "Moderate Traffic" };
    }
    return { level: "smooth", label: "No Traffic / Smooth Road" };
}

function getActiveProvider() {
    if (TOMTOM_API_KEY) return "tomtom";
    if (GOOGLE_MAPS_SERVER_KEY) return "google";
    return "none";
}

function classifyHttpApiError(status, detail) {
    if (status === 401) {
        return { errorCode: "INVALID_API_KEY", message: "Invalid TomTom API key. Check TOMTOM_API_KEY in .env." };
    }
    if (status === 403) {
        return { errorCode: "API_FORBIDDEN", message: "TomTom API product/endpoint not enabled on your subscription or domain." };
    }
    if (status === 429) {
        return { errorCode: "RATE_LIMITED", message: "TomTom API quota/rate limit reached. Please retry shortly." };
    }
    return { errorCode: "UPSTREAM_ERROR", message: "Traffic service error (HTTP " + status + ")." };
}

function normalizeTravelMode(mode) {
    const m = String(mode || "DRIVE").toUpperCase();
    if (m === "WALK" || m === "WALKING" || m === "FOOT") return "WALK";
    if (m === "BICYCLE" || m === "CYCLING" || m === "CYCLE") return "BICYCLE";
    if (m === "TWO_WHEELER" || m === "MOTORCYCLE" || m === "BIKE") return "TWO_WHEELER";
    return "DRIVE";
}

function normalizeRoutingPreference(pref) {
    return String(pref || "").toUpperCase() === "TRAFFIC_AWARE" ? "TRAFFIC_AWARE" : "TRAFFIC_AWARE_OPTIMAL";
}

function solveTspOrder(durationMatrix, distanceMatrix) {
    const n = durationMatrix.length;
    if (n <= 2) {
        const order = [];
        for (let i = 0; i < n; i++) order.push(i);
        return order;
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

    // 2-Opt refinement keeping origin fixed at index 0
    let improved = true;
    let bestCost = pathCost(route);
    let iterations = 0;
    while (improved && iterations < 50) {
        improved = false;
        iterations += 1;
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

function sumMatrixPath(seq, matrix) {
    let total = 0;
    for (let i = 0; i < seq.length - 1; i++) {
        const val = matrix[seq[i]][seq[i + 1]];
        if (Number.isFinite(val)) total += val;
    }
    return total;
}

function handleConfig(res) {
    const provider = getActiveProvider();
    const liveTrafficAvailable = provider !== "none";
    sendJson(res, 200, {
        liveTrafficAvailable: liveTrafficAvailable,
        provider: provider,
        googleMapsJsEnabled: Boolean(GOOGLE_MAPS_PUBLIC_KEY),
        googleMapsPublicKey: GOOGLE_MAPS_PUBLIC_KEY || null,
        tomtomTilesEnabled: Boolean(TOMTOM_API_KEY),
        tomtomOrbisVersion: TOMTOM_API_KEY ? { tiles: 2, incidents: 1, routing: 2 } : null,
        nearbyProvider: GOOGLE_MAPS_SERVER_KEY ? "google_places" : "overpass",
        supportedTravelModes: ["DRIVE", "TWO_WHEELER", "BICYCLE", "WALK"],
        supportedRoutingPreferences: ["TRAFFIC_AWARE_OPTIMAL", "TRAFFIC_AWARE"],
        message: liveTrafficAvailable ? "Live Traffic Active" : "Live Traffic Unavailable"
    });
}

function labelRoutes(routes) {
    if (!routes.length) return routes;
    let fastestIdx = 0;
    let shortestIdx = 0;
    routes.forEach(function (r, idx) {
        if (r.trafficDurationSec < routes[fastestIdx].trafficDurationSec) fastestIdx = idx;
        const curDist = Number.isFinite(r.distanceMeters) && r.distanceMeters > 0 ? r.distanceMeters : Infinity;
        const bestDist = Number.isFinite(routes[shortestIdx].distanceMeters) && routes[shortestIdx].distanceMeters > 0 ? routes[shortestIdx].distanceMeters : Infinity;
        if (curDist < bestDist || (curDist === bestDist && r.trafficDurationSec < routes[shortestIdx].trafficDurationSec)) {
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

async function fetchGoogleRoutes(origin, destination, options) {
    const opts = options || {};
    const travelMode = normalizeTravelMode(opts.travelMode);
    const routingPref = normalizeRoutingPreference(opts.routingPreference);
    const endpoint = "https://routes.googleapis.com/directions/v2:computeRoutes";

    const body = {
        origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
        destination: { location: { latLng: { latitude: destination.lat, longitude: destination.lng } } },
        travelMode: travelMode,
        computeAlternativeRoutes: true,
        languageCode: "en-IN",
        units: "METRIC"
    };

    if (travelMode === "DRIVE" || travelMode === "TWO_WHEELER") {
        body.routingPreference = routingPref;
        body.extraComputations = ["TRAFFIC_ON_POLYLINE"];
    }

    const fieldMask = [
        "routes.description",
        "routes.routeLabels",
        "routes.distanceMeters",
        "routes.duration",
        "routes.staticDuration",
        "routes.polyline.encodedPolyline",
        "routes.travelAdvisory.speedReadingIntervals",
        "routes.legs.steps.navigationInstruction",
        "routes.legs.steps.distanceMeters",
        "routes.legs.steps.staticDuration",
        "routes.legs.steps.startLocation",
        "routes.legs.steps.endLocation"
    ].join(",");

    const resp = await fetch(endpoint, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": GOOGLE_MAPS_SERVER_KEY,
            "X-Goog-FieldMask": fieldMask
        },
        body: JSON.stringify(body)
    });

    if (!resp.ok) {
        const errText = await resp.text();
        throw new Error("Google Routes API failed (" + resp.status + "): " + errText);
    }

    const data = await resp.json();
    const rawRoutes = Array.isArray(data.routes) ? data.routes : [];
    const trafficEnabledForMode = travelMode === "DRIVE" || travelMode === "TWO_WHEELER";

    const parsed = rawRoutes.map(function (route, index) {
        const coords = decodePolyline(route.polyline && route.polyline.encodedPolyline);
        const normalSec = parseGoogleDurationSeconds(route.staticDuration);
        const trafficSec = parseGoogleDurationSeconds(route.duration) || normalSec;
        const delaySec = trafficEnabledForMode ? Math.max(0, trafficSec - normalSec) : 0;
        const classification = trafficEnabledForMode
            ? classifyTrafficFromRatio(normalSec, trafficSec)
            : { level: "unavailable", label: travelMode === "WALK" ? "Walking Mode (No Road Traffic)" : "Cycling Mode (No Road Traffic)" };

        const intervals = (route.travelAdvisory && route.travelAdvisory.speedReadingIntervals) || [];
        const segments = intervals.map(function (seg) {
            const start = Number(seg.startPolylinePointIndex || 0);
            const end = Number(seg.endPolylinePointIndex || coords.length - 1);
            let level = "smooth";
            if (seg.speed === "SLOW") level = "moderate";
            else if (seg.speed === "TRAFFIC_JAM") {
                level = classification.level === "severe" ? "severe" : "heavy";
            }
            return {
                level: level,
                coordinates: coords.slice(start, end + 1)
            };
        }).filter(function (s) { return s.coordinates.length >= 2; });

        const legs = Array.isArray(route.legs) ? route.legs : [];
        const steps = [];
        legs.forEach(function (leg) {
            (leg.steps || []).forEach(function (step) {
                const instr = step.navigationInstruction || {};
                const startLoc = step.startLocation && step.startLocation.latLng;
                const endLoc = step.endLocation && step.endLocation.latLng;
                steps.push({
                    instruction: instr.instructions || "Continue straight",
                    maneuver: instr.maneuver || "STRAIGHT",
                    distanceMeters: Number(step.distanceMeters || 0),
                    durationSec: parseGoogleDurationSeconds(step.staticDuration),
                    startLocation: startLoc ? { lat: startLoc.latitude, lng: startLoc.longitude } : null,
                    endLocation: endLoc ? { lat: endLoc.latitude, lng: endLoc.longitude } : null
                });
            });
        });

        return {
            id: "google-route-" + index,
            summary: route.description || "Route " + (index + 1),
            travelMode: travelMode,
            routingPreference: trafficEnabledForMode ? routingPref : "NONE",
            distanceMeters: Number(route.distanceMeters || 0),
            distanceKm: Number(((route.distanceMeters || 0) / 1000).toFixed(2)),
            normalDurationSec: normalSec,
            trafficDurationSec: trafficSec,
            delaySec: delaySec,
            trafficLevel: classification.level,
            trafficLabel: classification.label,
            coordinates: coords,
            trafficSegments: segments,
            steps: steps,
            liveTrafficAvailable: trafficEnabledForMode
        };
    });

    return labelRoutes(parsed);
}

function parseTomTomOrbisRoute(route, index, routeKind) {
    const summary = route.summary || {};
    const legs = Array.isArray(route.legs) ? route.legs : [];
    const coords = [];
    legs.forEach(function (leg) {
        (leg.points || []).forEach(function (pt) {
            coords.push([pt.latitude, pt.longitude]);
        });
    });

    const trafficSec = Number(summary.travelTimeInSeconds || 0);
    const delaySec = Math.max(0, Number(summary.trafficDelayInSeconds || 0));
    const normalSec = Number(summary.noTrafficTravelTimeInSeconds || Math.max(0, trafficSec - delaySec));
    const classification = classifyTrafficFromRatio(normalSec, trafficSec);

    const sections = Array.isArray(route.sections) ? route.sections : [];
    const segments = [];
    sections.forEach(function (sec) {
        if (sec.sectionType !== "TRAFFIC") return;
        const start = Number(sec.startPointIndex || 0);
        const end = Number(sec.endPointIndex || coords.length - 1);
        const cat = String(sec.simpleCategory || "").toUpperCase();
        const mag = Number(sec.magnitudeOfDelay || 0);
        let level = "smooth";
        if (cat === "ROAD_CLOSURE" || mag >= 4) {
            level = "severe";
        } else if (cat === "JAM" || mag === 3) {
            level = mag >= 3 ? "heavy" : "moderate";
        } else if (cat === "SLOW" || mag === 1 || mag === 2) {
            level = "moderate";
        }
        const segCoords = coords.slice(start, end + 1);
        if (segCoords.length >= 2) {
            segments.push({ level: level, coordinates: segCoords });
        }
    });

    const instructions = (route.guidance && route.guidance.instructions) || [];
    const steps = instructions.map(function (inst, idx) {
        const next = instructions[idx + 1];
        const dist = next
            ? Math.max(0, Number(next.routeOffsetInMeters || 0) - Number(inst.routeOffsetInMeters || 0))
            : Math.max(0, Number(summary.lengthInMeters || 0) - Number(inst.routeOffsetInMeters || 0));
        return {
            instruction: inst.message || "Continue",
            maneuver: inst.maneuver || "STRAIGHT",
            distanceMeters: dist,
            durationSec: Math.round(dist / 8.3),
            startLocation: inst.point ? { lat: inst.point.latitude, lng: inst.point.longitude } : null,
            endLocation: next && next.point ? { lat: next.point.latitude, lng: next.point.longitude } : null
        };
    });

    return {
        id: "tomtom-orbis-" + routeKind + "-" + index,
        summary: routeKind === "short"
            ? "Shortest Distance Route (May differ from fastest)"
            : (index === 0 ? "Fastest Live-Traffic Route" : "Alternative Live-Traffic Route " + index),
        routeKind: routeKind,
        distanceMeters: Number(summary.lengthInMeters || 0),
        distanceKm: Number(((summary.lengthInMeters || 0) / 1000).toFixed(2)),
        normalDurationSec: normalSec,
        trafficDurationSec: trafficSec,
        delaySec: delaySec,
        trafficLevel: classification.level,
        trafficLabel: classification.label,
        coordinates: coords,
        trafficSegments: segments,
        steps: steps,
        liveTrafficAvailable: true
    };
}

async function callTomTomOrbisCalculateRoute(locationsStr, paramsObj) {
    const qs = new URLSearchParams(Object.assign({ apiVersion: "2" }, paramsObj));
    const url = "https://api.tomtom.com/maps/orbis/routing/calculateRoute/" + locationsStr + "/json?" + qs.toString();
    const resp = await fetch(url, {
        headers: {
            "TomTom-Api-Key": TOMTOM_API_KEY,
            "TomTom-Api-Version": "2"
        }
    });
    if (!resp.ok) {
        const errInfo = classifyHttpApiError(resp.status);
        const err = new Error(errInfo.message);
        err.errorCode = errInfo.errorCode;
        err.httpStatus = resp.status;
        throw err;
    }
    return await resp.json();
}

async function fetchTomTomRoutes(origin, destination, options) {
    const opts = options || {};
    const travelMode = normalizeTravelMode(opts.travelMode);
    const tomtomMode = travelMode === "WALK" ? "pedestrian" : (travelMode === "BICYCLE" ? "bicycle" : (travelMode === "TWO_WHEELER" ? "motorcycle" : "car"));
    const locations = origin.lat + "," + origin.lng + ":" + destination.lat + "," + destination.lng;

    // Fetch Fastest (+ up to 2 alternatives) and Shortest routes using TomTom Orbis Routing API v2
    const fastPromise = callTomTomOrbisCalculateRoute(locations, {
        traffic: "live",
        routeType: "fast",
        travelMode: tomtomMode,
        routeRepresentation: "polyline",
        sectionType: "traffic",
        instructionsType: "text",
        maxAlternatives: "2"
    });

    const shortPromise = callTomTomOrbisCalculateRoute(locations, {
        traffic: "live",
        routeType: "short",
        travelMode: tomtomMode,
        routeRepresentation: "polyline",
        sectionType: "traffic",
        instructionsType: "text",
        maxAlternatives: "0"
    }).catch(function () { return null; });

    const [fastData, shortData] = await Promise.all([fastPromise, shortPromise]);
    const parsed = [];

    (Array.isArray(fastData.routes) ? fastData.routes : []).forEach(function (r, idx) {
        const p = parseTomTomOrbisRoute(r, idx, "fast");
        p.travelMode = travelMode;
        p.liveTrafficAvailable = travelMode !== "WALK" && travelMode !== "BICYCLE";
        parsed.push(p);
    });

    if (shortData && Array.isArray(shortData.routes) && shortData.routes[0]) {
        const shortParsed = parseTomTomOrbisRoute(shortData.routes[0], 0, "short");
        shortParsed.travelMode = travelMode;
        shortParsed.liveTrafficAvailable = travelMode !== "WALK" && travelMode !== "BICYCLE";
        const isDuplicate = parsed.some(function (existing) {
            return Math.abs(existing.distanceMeters - shortParsed.distanceMeters) < 40 &&
                Math.abs(existing.trafficDurationSec - shortParsed.trafficDurationSec) < 15;
        });
        if (!isDuplicate) {
            parsed.push(shortParsed);
        }
    }

    return labelRoutes(parsed);
}

async function handleRoutes(req, res) {
    let body;
    try {
        body = await readJsonBody(req);
    } catch (err) {
        return sendJson(res, 400, { error: err.message });
    }

    const origin = body.origin || {};
    const destination = body.destination || {};
    const oLat = Number(origin.lat);
    const oLng = Number(origin.lng);
    const dLat = Number(destination.lat);
    const dLng = Number(destination.lng);
    const travelMode = normalizeTravelMode(body.travelMode);
    const routingPreference = normalizeRoutingPreference(body.routingPreference);

    if (!isValidCoord(oLat, oLng) || !isValidCoord(dLat, dLng)) {
        return sendJson(res, 400, { error: "Valid origin and destination coordinates are required." });
    }

    const provider = getActiveProvider();
    if (provider === "none") {
        return sendJson(res, 200, {
            liveTrafficAvailable: false,
            provider: "none",
            message: "Live Traffic Unavailable",
            routes: []
        });
    }

    const cacheKey = [provider, travelMode, routingPreference, oLat.toFixed(4), oLng.toFixed(4), dLat.toFixed(4), dLng.toFixed(4)].join(":");
    const cached = CACHE.routes.get(cacheKey);
    if (cached && Date.now() - cached.ts < 60000) {
        return sendJson(res, 200, cached.payload);
    }

    try {
        const routes = provider === "google"
            ? await fetchGoogleRoutes({ lat: oLat, lng: oLng }, { lat: dLat, lng: dLng }, { travelMode: travelMode, routingPreference: routingPreference })
            : await fetchTomTomRoutes({ lat: oLat, lng: oLng }, { lat: dLat, lng: dLng }, { travelMode: travelMode, routingPreference: routingPreference });

        const payload = {
            liveTrafficAvailable: travelMode === "DRIVE" || travelMode === "TWO_WHEELER",
            provider: provider,
            travelMode: travelMode,
            routingPreference: routingPreference,
            updatedAt: new Date().toISOString(),
            routes: routes
        };
        CACHE.routes.set(cacheKey, { ts: Date.now(), payload: payload });
        return sendJson(res, 200, payload);
    } catch (err) {
        return sendJson(res, 200, {
            liveTrafficAvailable: false,
            provider: provider,
            errorCode: err.errorCode || "TRAFFIC_UNAVAILABLE",
            message: err.message || "Live Traffic Unavailable",
            error: err.message,
            routes: []
        });
    }
}

async function fetchGoogleMatrix(points, travelMode, routingPreference) {
    const waypoints = points.map(function (pt) {
        return { waypoint: { location: { latLng: { latitude: pt.lat, longitude: pt.lng } } } };
    });
    const body = {
        origins: waypoints,
        destinations: waypoints,
        travelMode: travelMode
    };
    if (travelMode !== "WALK") {
        body.routingPreference = routingPreference;
    }

    const resp = await fetch("https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": GOOGLE_MAPS_SERVER_KEY,
            "X-Goog-FieldMask": "originIndex,destinationIndex,duration,distanceMeters,status,condition"
        },
        body: JSON.stringify(body)
    });
    if (!resp.ok) {
        const text = await resp.text();
        throw new Error("Google Route Matrix API failed (" + resp.status + "): " + text);
    }
    const entries = await resp.json();
    const n = points.length;
    const durationMatrix = Array.from({ length: n }, function () { return new Array(n).fill(Infinity); });
    const distanceMatrix = Array.from({ length: n }, function () { return new Array(n).fill(Infinity); });

    (Array.isArray(entries) ? entries : []).forEach(function (item) {
        const i = Number(item.originIndex);
        const j = Number(item.destinationIndex);
        if (i === j) {
            durationMatrix[i][j] = 0;
            distanceMatrix[i][j] = 0;
            return;
        }
        if (item.condition === "ROUTE_EXISTS") {
            durationMatrix[i][j] = parseGoogleDurationSeconds(item.duration);
            distanceMatrix[i][j] = Number(item.distanceMeters || 0);
        }
    });

    return { durationMatrix: durationMatrix, distanceMatrix: distanceMatrix };
}

async function fetchGoogleMultiLegRoute(origin, orderedStops, travelMode, routingPreference) {
    const destination = orderedStops[orderedStops.length - 1];
    const intermediates = orderedStops.slice(0, -1).map(function (stop) {
        return { location: { latLng: { latitude: stop.lat, longitude: stop.lng } } };
    });

    const body = {
        origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
        destination: { location: { latLng: { latitude: destination.lat, longitude: destination.lng } } },
        intermediates: intermediates,
        travelMode: travelMode,
        languageCode: "en-IN",
        units: "METRIC"
    };
    if (travelMode !== "WALK") {
        body.routingPreference = routingPreference;
        body.extraComputations = ["TRAFFIC_ON_POLYLINE"];
    }

    const fieldMask = [
        "routes.distanceMeters",
        "routes.duration",
        "routes.staticDuration",
        "routes.polyline.encodedPolyline",
        "routes.travelAdvisory.speedReadingIntervals",
        "routes.legs.distanceMeters",
        "routes.legs.duration",
        "routes.legs.staticDuration"
    ].join(",");

    const resp = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": GOOGLE_MAPS_SERVER_KEY,
            "X-Goog-FieldMask": fieldMask
        },
        body: JSON.stringify(body)
    });
    if (!resp.ok) {
        const text = await resp.text();
        throw new Error("Google Multi-Stop Route failed (" + resp.status + "): " + text);
    }

    const data = await resp.json();
    const route = data.routes && data.routes[0];
    if (!route) throw new Error("No multi-stop route returned by Google Routes API");

    const coords = decodePolyline(route.polyline && route.polyline.encodedPolyline);
    const totalNormalSec = parseGoogleDurationSeconds(route.staticDuration);
    const totalTrafficSec = parseGoogleDurationSeconds(route.duration) || totalNormalSec;
    const trafficEnabled = travelMode !== "WALK";

    const segments = ((route.travelAdvisory && route.travelAdvisory.speedReadingIntervals) || []).map(function (seg) {
        const start = Number(seg.startPolylinePointIndex || 0);
        const end = Number(seg.endPolylinePointIndex || coords.length - 1);
        let level = "smooth";
        if (seg.speed === "SLOW") level = "moderate";
        else if (seg.speed === "TRAFFIC_JAM") level = "heavy";
        return { level: level, coordinates: coords.slice(start, end + 1) };
    }).filter(function (s) { return s.coordinates.length >= 2; });

    const legs = (route.legs || []).map(function (leg, idx) {
        const normalSec = parseGoogleDurationSeconds(leg.staticDuration);
        const trafficSec = parseGoogleDurationSeconds(leg.duration) || normalSec;
        const delaySec = trafficEnabled ? Math.max(0, trafficSec - normalSec) : 0;
        const cls = trafficEnabled
            ? classifyTrafficFromRatio(normalSec, trafficSec)
            : { level: "unavailable", label: "Walking Mode" };
        return {
            stopIndex: idx + 1,
            stop: orderedStops[idx],
            distanceMeters: Number(leg.distanceMeters || 0),
            normalDurationSec: normalSec,
            trafficDurationSec: trafficEnabled ? trafficSec : null,
            delaySec: trafficEnabled ? delaySec : null,
            trafficLevel: cls.level,
            trafficLabel: cls.label
        };
    });

    return {
        coordinates: coords,
        trafficSegments: segments,
        totalDistanceMeters: Number(route.distanceMeters || 0),
        totalNormalDurationSec: totalNormalSec,
        totalTrafficDurationSec: trafficEnabled ? totalTrafficSec : null,
        totalDelaySec: trafficEnabled ? Math.max(0, totalTrafficSec - totalNormalSec) : null,
        legs: legs
    };
}

async function fetchTomTomMatrix(points, travelMode) {
    const tomtomMode = travelMode === "WALK" ? "pedestrian" : (travelMode === "TWO_WHEELER" ? "motorcycle" : "car");
    const coords = points.map(function (p) { return { point: { latitude: p.lat, longitude: p.lng } }; });
    const url = "https://api.tomtom.com/routing/matrix/2/sync/json?key=" + encodeURIComponent(TOMTOM_API_KEY);
    const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            origins: coords,
            destinations: coords,
            options: {
                travelMode: tomtomMode,
                routeType: "fastest",
                traffic: "live"
            }
        })
    });
    if (!resp.ok) {
        const info = classifyHttpApiError(resp.status);
        const err = new Error(info.message);
        err.errorCode = info.errorCode;
        throw err;
    }
    const json = await resp.json();
    const n = points.length;
    const durationMatrix = Array.from({ length: n }, function () { return new Array(n).fill(Infinity); });
    const distanceMatrix = Array.from({ length: n }, function () { return new Array(n).fill(Infinity); });

    (Array.isArray(json.data) ? json.data : []).forEach(function (cell) {
        const i = Number(cell.originIndex);
        const j = Number(cell.destinationIndex);
        if (i === j) {
            durationMatrix[i][j] = 0;
            distanceMatrix[i][j] = 0;
            return;
        }
        const summary = cell.routeSummary;
        if (summary) {
            durationMatrix[i][j] = Number(summary.travelTimeInSeconds || Infinity);
            distanceMatrix[i][j] = Number(summary.lengthInMeters || Infinity);
        }
    });
    return { durationMatrix: durationMatrix, distanceMatrix: distanceMatrix };
}

async function fetchTomTomOrbisMultiLegRoute(origin, orderedStops, travelMode) {
    const tomtomMode = travelMode === "WALK" ? "pedestrian" : (travelMode === "TWO_WHEELER" ? "motorcycle" : "car");
    const allPts = [origin].concat(orderedStops);
    const locations = allPts.map(function (p) { return p.lat + "," + p.lng; }).join(":");
    const data = await callTomTomOrbisCalculateRoute(locations, {
        traffic: "live",
        routeType: "fast",
        travelMode: tomtomMode,
        routeRepresentation: "polyline",
        sectionType: "traffic",
        maxAlternatives: "0"
    });
    const route = data.routes && data.routes[0];
    if (!route) throw new Error("No multi-stop route returned by TomTom Orbis Routing API");

    const parsed = parseTomTomOrbisRoute(route, 0, "fast");
    const legs = (route.legs || []).map(function (leg, idx) {
        const sum = leg.summary || {};
        const trafficSec = Number(sum.travelTimeInSeconds || 0);
        const delaySec = Math.max(0, Number(sum.trafficDelayInSeconds || 0));
        const normalSec = Number(sum.noTrafficTravelTimeInSeconds || Math.max(0, trafficSec - delaySec));
        const cls = classifyTrafficFromRatio(normalSec, trafficSec);
        return {
            stopIndex: idx + 1,
            stop: orderedStops[idx],
            distanceMeters: Number(sum.lengthInMeters || 0),
            normalDurationSec: normalSec,
            trafficDurationSec: trafficSec,
            delaySec: delaySec,
            trafficLevel: cls.level,
            trafficLabel: cls.label
        };
    });

    return {
        coordinates: parsed.coordinates,
        trafficSegments: parsed.trafficSegments,
        totalDistanceMeters: parsed.distanceMeters,
        totalNormalDurationSec: parsed.normalDurationSec,
        totalTrafficDurationSec: parsed.trafficDurationSec,
        totalDelaySec: parsed.delaySec,
        legs: legs
    };
}

async function fetchOsrmMatrix(points, travelMode) {
    const profile = travelMode === "WALK" ? "foot" : "driving";
    const coordStr = points.map(function (p) { return p.lng + "," + p.lat; }).join(";");
    const url = "https://router.project-osrm.org/table/v1/" + profile + "/" + coordStr + "?annotations=duration,distance";
    const resp = await fetch(url);
    if (!resp.ok) {
        throw new Error("OSRM table service returned " + resp.status);
    }
    const data = await resp.json();
    if (data.code !== "Ok" || !Array.isArray(data.durations) || !Array.isArray(data.distances)) {
        throw new Error("OSRM table matrix unavailable");
    }
    return {
        durationMatrix: data.durations.map(function (row) {
            return row.map(function (val) { return val === null ? Infinity : Number(val); });
        }),
        distanceMatrix: data.distances.map(function (row) {
            return row.map(function (val) { return val === null ? Infinity : Number(val); });
        })
    };
}

async function fetchOsrmMultiLegRoute(origin, orderedStops, travelMode) {
    const profile = travelMode === "WALK" ? "foot" : "driving";
    const allPts = [origin].concat(orderedStops);
    const coordStr = allPts.map(function (p) { return p.lng + "," + p.lat; }).join(";");
    const url = "https://router.project-osrm.org/route/v1/" + profile + "/" + coordStr + "?overview=full&geometries=geojson&steps=false";
    const resp = await fetch(url);
    if (!resp.ok) {
        throw new Error("OSRM route service returned " + resp.status);
    }
    const data = await resp.json();
    const route = data.routes && data.routes[0];
    if (data.code !== "Ok" || !route) {
        throw new Error("OSRM could not compute multi-stop road route");
    }
    const coords = ((route.geometry && route.geometry.coordinates) || []).map(function (pt) {
        return [pt[1], pt[0]];
    });
    const legs = (route.legs || []).map(function (leg, idx) {
        return {
            stopIndex: idx + 1,
            stop: orderedStops[idx],
            distanceMeters: Math.round(Number(leg.distance || 0)),
            normalDurationSec: Math.round(Number(leg.duration || 0)),
            trafficDurationSec: null,
            delaySec: null,
            trafficLevel: "unavailable",
            trafficLabel: "Live Traffic Unavailable"
        };
    });

    return {
        coordinates: coords,
        trafficSegments: [],
        totalDistanceMeters: Math.round(Number(route.distance || 0)),
        totalNormalDurationSec: Math.round(Number(route.duration || 0)),
        totalTrafficDurationSec: null,
        totalDelaySec: null,
        legs: legs
    };
}

async function handleOptimizeItinerary(req, res) {
    let body;
    try {
        body = await readJsonBody(req);
    } catch (err) {
        return sendJson(res, 400, { error: err.message });
    }

    const origin = body.origin || {};
    const destinations = Array.isArray(body.destinations) ? body.destinations : [];
    const travelMode = normalizeTravelMode(body.travelMode);
    const routingPreference = normalizeRoutingPreference(body.routingPreference);
    const optimize = body.optimize !== false;

    if (!isValidCoord(Number(origin.lat), Number(origin.lng))) {
        return sendJson(res, 400, { error: "Valid origin coordinates are required." });
    }
    if (destinations.length < 1 || destinations.length > 15) {
        return sendJson(res, 400, { error: "Select between 1 and 15 Puja pandals to optimize." });
    }
    for (const d of destinations) {
        if (!isValidCoord(Number(d.lat), Number(d.lng))) {
            return sendJson(res, 400, { error: "All selected pandals must have valid coordinates." });
        }
    }

    const cleanOrigin = { lat: Number(origin.lat), lng: Number(origin.lng), label: origin.label || "Starting Location" };
    const cleanDests = destinations.map(function (d) {
        return Object.assign({}, d, { lat: Number(d.lat), lng: Number(d.lng) });
    });

    const provider = getActiveProvider();
    const cacheKey = [
        provider,
        travelMode,
        routingPreference,
        optimize ? "opt" : "seq",
        cleanOrigin.lat.toFixed(3),
        cleanOrigin.lng.toFixed(3),
        cleanDests.map(function (d) { return d.id || (d.lat.toFixed(3) + "," + d.lng.toFixed(3)); }).join("|")
    ].join(":");

    const cached = CACHE.itineraries.get(cacheKey);
    if (cached && Date.now() - cached.ts < 60000) {
        return sendJson(res, 200, cached.payload);
    }

    const points = [cleanOrigin].concat(cleanDests);
    const defaultSeq = points.map(function (_, idx) { return idx; });

    try {
        let matrix;
        let usedLiveTraffic = false;
        let activeProvider = "osrm";
        let matrixNote = "";

        if (provider === "tomtom") {
            try {
                matrix = await fetchTomTomMatrix(points, travelMode);
            } catch (matErr) {
                // TomTom Orbis removed computeBestOrder; if Matrix v2 isn't enabled on key, use OSRM road matrix for stop ordering, then route with TomTom Orbis live traffic
                matrix = await fetchOsrmMatrix(points, travelMode);
                matrixNote = " (Stop order via road matrix; live traffic routing via TomTom Orbis)";
            }
            usedLiveTraffic = true;
            activeProvider = "tomtom";
        } else if (provider === "google") {
            matrix = await fetchGoogleMatrix(points, travelMode, routingPreference);
            usedLiveTraffic = travelMode !== "WALK";
            activeProvider = "google";
        } else {
            matrix = await fetchOsrmMatrix(points, travelMode);
            usedLiveTraffic = false;
            activeProvider = "osrm";
        }

        const optimizedSeq = optimize ? solveTspOrder(matrix.durationMatrix, matrix.distanceMatrix) : defaultSeq;
        const orderedStops = optimizedSeq.slice(1).map(function (idx) { return cleanDests[idx - 1]; });

        const originalDurationSec = sumMatrixPath(defaultSeq, matrix.durationMatrix);
        const originalDistanceMeters = sumMatrixPath(defaultSeq, matrix.distanceMatrix);

        let routeResult;
        if (activeProvider === "tomtom") {
            try {
                routeResult = await fetchTomTomOrbisMultiLegRoute(cleanOrigin, orderedStops, travelMode);
            } catch (ttErr) {
                routeResult = await fetchOsrmMultiLegRoute(cleanOrigin, orderedStops, travelMode);
                usedLiveTraffic = false;
                activeProvider = "osrm";
                matrixNote = " (" + ttErr.message + ")";
            }
        } else if (activeProvider === "google") {
            routeResult = await fetchGoogleMultiLegRoute(cleanOrigin, orderedStops, travelMode, routingPreference);
        } else {
            routeResult = await fetchOsrmMultiLegRoute(cleanOrigin, orderedStops, travelMode);
        }

        const optDuration = usedLiveTraffic && routeResult.totalTrafficDurationSec !== null
            ? routeResult.totalTrafficDurationSec
            : routeResult.totalNormalDurationSec;
        const timeSavedSec = Math.max(0, Math.round(originalDurationSec - optDuration));
        const distanceSavedMeters = Math.max(0, Math.round(originalDistanceMeters - routeResult.totalDistanceMeters));

        const payload = {
            liveTrafficAvailable: usedLiveTraffic,
            provider: activeProvider,
            travelMode: travelMode,
            routingPreference: usedLiveTraffic ? routingPreference : "NONE",
            optimized: optimize,
            origin: cleanOrigin,
            orderedStops: orderedStops,
            legs: routeResult.legs,
            coordinates: routeResult.coordinates,
            trafficSegments: routeResult.trafficSegments,
            totalDistanceMeters: routeResult.totalDistanceMeters,
            totalNormalDurationSec: routeResult.totalNormalDurationSec,
            totalTrafficDurationSec: routeResult.totalTrafficDurationSec,
            totalDelaySec: routeResult.totalDelaySec,
            timeSavedSec: timeSavedSec,
            distanceSavedMeters: distanceSavedMeters,
            message: (usedLiveTraffic ? "Optimized using live road traffic" : "Optimized using real road-network distances and travel times") + matrixNote,
            updatedAt: new Date().toISOString()
        };

        CACHE.itineraries.set(cacheKey, { ts: Date.now(), payload: payload });
        return sendJson(res, 200, payload);
    } catch (err) {
        return sendJson(res, 502, {
            error: "Road-network optimization unavailable: " + err.message,
            liveTrafficAvailable: false
        });
    }
}

async function handleTrafficTile(res, z, x, y) {
    if (!TOMTOM_API_KEY) {
        return sendJson(res, 503, { liveTrafficAvailable: false, errorCode: "NO_API_KEY", message: "Live Traffic Unavailable" });
    }
    const zi = Number(z);
    const xi = Number(x);
    const yi = Number(y);
    if (!Number.isInteger(zi) || !Number.isInteger(xi) || !Number.isInteger(yi) || zi < 0 || zi > 22) {
        return sendJson(res, 400, { error: "Invalid tile coordinates" });
    }

    const tileUrl =
        "https://api.tomtom.com/maps/orbis/traffic/flow/raster/tile/" +
        zi + "/" + xi + "/" + yi + "?apiVersion=2&style=dark&tileSize=256";

    try {
        const resp = await fetch(tileUrl, {
            headers: {
                "TomTom-Api-Key": TOMTOM_API_KEY,
                "TomTom-Api-Version": "2"
            }
        });
        if (!resp.ok) {
            const errInfo = classifyHttpApiError(resp.status);
            return sendJson(res, resp.status, {
                liveTrafficAvailable: false,
                errorCode: errInfo.errorCode,
                message: errInfo.message
            });
        }
        const buf = Buffer.from(await resp.arrayBuffer());
        res.writeHead(200, {
            "Content-Type": "image/png",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "public, max-age=45"
        });
        res.end(buf);
    } catch (err) {
        return sendJson(res, 502, { liveTrafficAvailable: false, errorCode: "NETWORK_ERROR", message: "Unable to reach TomTom Traffic tile service." });
    }
}

async function handlePlaceSearch(reqUrl, res) {
    const query = String(reqUrl.searchParams.get("q") || "").trim();
    if (query.length < 2 || query.length > 120) {
        return sendJson(res, 400, { errorCode: "INVALID_QUERY", message: "Enter a place name with 2 to 120 characters." });
    }
    if (!TOMTOM_API_KEY) {
        return sendJson(res, 503, {
            available: false,
            errorCode: "NO_API_KEY",
            message: "TomTom place search is unavailable. Add TOMTOM_API_KEY to the server .env file."
        });
    }

    const params = new URLSearchParams({
        key: TOMTOM_API_KEY,
        limit: "6",
        countrySet: "IN",
        language: "en-GB",
        typeahead: "true"
    });
    const lat = Number(reqUrl.searchParams.get("lat"));
    const lng = Number(reqUrl.searchParams.get("lng"));
    if (isValidCoord(lat, lng)) {
        params.set("lat", String(lat));
        params.set("lon", String(lng));
    }

    try {
        const url = "https://api.tomtom.com/search/2/search/" + encodeURIComponent(query) + ".json?" + params.toString();
        const resp = await fetch(url);
        if (!resp.ok) {
            const errInfo = classifyHttpApiError(resp.status);
            return sendJson(res, resp.status, {
                available: false,
                errorCode: errInfo.errorCode,
                message: errInfo.message
            });
        }

        const data = await resp.json();
        const results = (Array.isArray(data.results) ? data.results : []).map(function (item) {
            const position = item.position || {};
            const address = item.address || {};
            const poiName = item.poi && item.poi.name;
            return {
                id: item.id || null,
                name: poiName || address.freeformAddress || query,
                address: address.freeformAddress || address.municipality || "India",
                lat: Number(position.lat),
                lng: Number(position.lon)
            };
        }).filter(function (item) {
            return Number.isFinite(item.lat) && Number.isFinite(item.lng) && isValidCoord(item.lat, item.lng);
        });

        return sendJson(res, 200, {
            available: true,
            provider: "tomtom",
            results: results
        });
    } catch (err) {
        return sendJson(res, 502, {
            available: false,
            errorCode: "NETWORK_ERROR",
            message: "Unable to reach TomTom place search right now."
        });
    }
}

function readVerifiedAlerts() {
    if (!fs.existsSync(ALERTS_FILE)) return [];
    try {
        const parsed = JSON.parse(fs.readFileSync(ALERTS_FILE, "utf8"));
        const now = Date.now();
        return (parsed.alerts || []).filter(function (alert) {
            if (!alert || !alert.verified) return false;
            if (alert.expiresAt) {
                const exp = Date.parse(alert.expiresAt);
                if (Number.isFinite(exp) && exp < now) return false;
            }
            return true;
        });
    } catch (err) {
        return [];
    }
}

function parseIncidentSeverity(mag) {
    const str = String(mag || "").toLowerCase();
    if (str === "major" || str === "undefined" || str === "indefinite" || Number(mag) >= 3) return "severe";
    if (str === "moderate" || Number(mag) === 2) return "heavy";
    return "moderate";
}

function isRoadClosureCategory(cat) {
    const str = String(cat || "").toLowerCase();
    return Number(cat) === 8 || str === "roadclosed" || str === "road_closed";
}

async function handleIncidents(reqUrl, res) {
    const minLat = Number(reqUrl.searchParams.get("minLat") || 22.9);
    const minLng = Number(reqUrl.searchParams.get("minLng") || 91.05);
    const maxLat = Number(reqUrl.searchParams.get("maxLat") || 24.6);
    const maxLng = Number(reqUrl.searchParams.get("maxLng") || 92.45);

    const verifiedAlerts = readVerifiedAlerts();
    const incidents = [];
    let apiError = null;

    if (TOMTOM_API_KEY) {
        try {
            const bbox = [minLng, minLat, maxLng, maxLat].join(",");
            const url =
                "https://api.tomtom.com/maps/orbis/traffic/incidentDetails?apiVersion=1&bbox=" +
                encodeURIComponent(bbox) +
                "&fields=%7Bincidents%7Btype%2Cgeometry%7Btype%2Ccoordinates%7D%2Cproperties%7Bid%2CiconCategory%2CmagnitudeOfDelay%2Cevents%7Bdescription%2Ccode%7D%2CstartTime%2CendTime%2Cfrom%2Cto%2Clength%2Cdelay%7D%7D%7D" +
                "&language=en-GB&categoryFilter=0,1,2,3,4,5,6,7,8,9,10,11,14&timeValidityFilter=present";
            const resp = await fetch(url, {
                headers: {
                    "TomTom-Api-Key": TOMTOM_API_KEY,
                    "TomTom-Api-Version": "1"
                }
            });
            if (resp.ok) {
                const data = await resp.json();
                (data.incidents || []).forEach(function (inc) {
                    const props = inc.properties || {};
                    const geom = inc.geometry || {};
                    let lat = null;
                    let lng = null;
                    if (geom.type === "Point" && Array.isArray(geom.coordinates)) {
                        lng = geom.coordinates[0];
                        lat = geom.coordinates[1];
                    } else if (Array.isArray(geom.coordinates) && Array.isArray(geom.coordinates[0])) {
                        lng = geom.coordinates[0][0];
                        lat = geom.coordinates[0][1];
                    }
                    const eventDesc = (props.events && props.events[0] && props.events[0].description) || "Traffic incident";
                    incidents.push({
                        id: props.id || "inc-" + incidents.length,
                        type: isRoadClosureCategory(props.iconCategory) ? "road_closure" : "traffic_incident",
                        severity: parseIncidentSeverity(props.magnitudeOfDelay),
                        title: eventDesc,
                        message: [props.from, props.to].filter(Boolean).join(" → ") || eventDesc,
                        delaySec: Number(props.delay || 0),
                        lat: lat,
                        lng: lng,
                        verified: true,
                        source: "TomTom Orbis Traffic Incidents",
                        reportedAt: props.startTime || new Date().toISOString()
                    });
                });
            } else {
                apiError = classifyHttpApiError(resp.status);
            }
        } catch (err) {
            apiError = { errorCode: "NETWORK_ERROR", message: "Unable to reach TomTom Orbis Traffic Incidents API." };
        }
    }

    sendJson(res, 200, {
        liveTrafficAvailable: getActiveProvider() !== "none" && !apiError,
        incidents: incidents,
        verifiedAlerts: verifiedAlerts,
        errorCode: apiError ? apiError.errorCode : null,
        errorMessage: apiError ? apiError.message : null,
        updatedAt: new Date().toISOString()
    });
}

async function handlePandalCongestion(reqUrl, res) {
    const lat = Number(reqUrl.searchParams.get("lat"));
    const lng = Number(reqUrl.searchParams.get("lng"));
    if (!isValidCoord(lat, lng)) {
        return sendJson(res, 400, { error: "Valid lat and lng are required." });
    }

    if (!TOMTOM_API_KEY) {
        return sendJson(res, 200, {
            liveTrafficAvailable: false,
            message: "Live Traffic Unavailable",
            pandals: []
        });
    }

    const allPandals = adminDb.getAllPandals();
    const nearest = (allPandals && allPandals.length ? allPandals : PANDAL_DATA.SMART_FEST_PANDALS)
        .map(function (p) {
            return Object.assign({}, p, {
                distanceMeters: Math.round(haversineMeters(lat, lng, p.lat, p.lng))
            });
        })
        .sort(function (a, b) { return a.distanceMeters - b.distanceMeters; })
        .slice(0, 6);

    const results = [];
    let apiError = null;
    for (const p of nearest) {
        const cacheKey = p.id;
        const cached = CACHE.pandalTraffic.get(cacheKey);
        if (cached && Date.now() - cached.ts < 60000) {
            results.push(cached.value);
            continue;
        }
        try {
            const url =
                "https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json?point=" +
                p.lat + "," + p.lng + "&unit=KMPH";
            const resp = await fetch(url, {
                headers: { "TomTom-Api-Key": TOMTOM_API_KEY }
            });
            if (!resp.ok) {
                apiError = classifyHttpApiError(resp.status);
                if (resp.status === 401 || resp.status === 403 || resp.status === 429) {
                    break;
                }
                continue;
            }
            if (resp.ok) {
                const json = await resp.json();
                const seg = json.flowSegmentData || {};
                const currentSpeed = Number(seg.currentSpeed || 0);
                const freeFlowSpeed = Number(seg.freeFlowSpeed || 0);
                let level = "smooth";
                let label = "No Traffic / Smooth Road";
                if (seg.roadClosure) {
                    level = "severe";
                    label = "Severe Traffic / Road Block";
                } else if (freeFlowSpeed > 0 && currentSpeed > 0) {
                    const ratio = currentSpeed / freeFlowSpeed;
                    if (ratio <= 0.35) {
                        level = "severe";
                        label = "Severe Traffic / Road Block";
                    } else if (ratio <= 0.55) {
                        level = "heavy";
                        label = "Heavy Traffic";
                    } else if (ratio <= 0.78) {
                        level = "moderate";
                        label = "Moderate Traffic";
                    }
                }
                const entry = {
                    pandalId: p.id,
                    name: p.name,
                    loc: p.loc,
                    lat: p.lat,
                    lng: p.lng,
                    distanceMeters: p.distanceMeters,
                    currentSpeedKmph: currentSpeed,
                    freeFlowSpeedKmph: freeFlowSpeed,
                    roadClosure: Boolean(seg.roadClosure),
                    trafficLevel: level,
                    trafficLabel: label
                };
                CACHE.pandalTraffic.set(cacheKey, { ts: Date.now(), value: entry });
                results.push(entry);
            }
        } catch (err) {
            apiError = { errorCode: "NETWORK_ERROR", message: "Unable to reach TomTom Flow Segment service." };
            break;
        }
    }

    sendJson(res, 200, {
        liveTrafficAvailable: results.length > 0,
        errorCode: apiError ? apiError.errorCode : null,
        errorMessage: apiError ? apiError.message : null,
        message: results.length > 0 ? "Live Traffic Active" : (apiError ? apiError.message : "Live Traffic Unavailable"),
        pandals: results,
        updatedAt: new Date().toISOString()
    });
}

async function fetchGoogleNearby(lat, lng, radius, category) {
    const typeMap = {
        parking: ["parking"],
        toilets: ["restroom", "public_bath"],
        hospital: ["hospital", "doctor", "pharmacy"],
        food: ["restaurant", "cafe", "fast_food_restaurant"],
        petrol: ["gas_station"]
    };
    const categories = category === "all" ? Object.keys(typeMap) : (typeMap[category] ? [category] : Object.keys(typeMap));
    const items = [];

    for (const cat of categories) {
        const resp = await fetch("https://places.googleapis.com/v1/places:searchNearby", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Goog-Api-Key": GOOGLE_MAPS_SERVER_KEY,
                "X-Goog-FieldMask": "places.id,places.displayName,places.formattedAddress,places.location"
            },
            body: JSON.stringify({
                includedTypes: typeMap[cat],
                maxResultCount: 8,
                locationRestriction: {
                    circle: {
                        center: { latitude: lat, longitude: lng },
                        radius: radius
                    }
                }
            })
        });
        if (!resp.ok) continue;
        const data = await resp.json();
        (data.places || []).forEach(function (pl) {
            if (!pl.location) return;
            items.push({
                id: pl.id,
                category: cat,
                name: (pl.displayName && pl.displayName.text) || cat,
                address: pl.formattedAddress || "Tripura",
                lat: pl.location.latitude,
                lng: pl.location.longitude,
                distanceMeters: Math.round(haversineMeters(lat, lng, pl.location.latitude, pl.location.longitude)),
                source: "Google Places"
            });
        });
    }
    return items.sort(function (a, b) { return a.distanceMeters - b.distanceMeters; });
}

async function fetchOverpassNearby(lat, lng, radius, category) {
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

    const overpassQuery = "[out:json][timeout:18];(\n" + queryParts + "\n);out center 60;";
    const resp = await fetch("https://overpass-api.de/api/interpreter", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
        body: "data=" + encodeURIComponent(overpassQuery)
    });

    if (!resp.ok) {
        throw new Error("Overpass API returned " + resp.status);
    }

    const data = await resp.json();
    const elements = Array.isArray(data.elements) ? data.elements : [];
    const mapped = [];

    elements.forEach(function (el) {
        const elLat = typeof el.lat === "number" ? el.lat : (el.center && el.center.lat);
        const elLng = typeof el.lon === "number" ? el.lon : (el.center && el.center.lon);
        if (!isValidCoord(elLat, elLng)) return;
        const tags = el.tags || {};
        const amenity = tags.amenity || "";
        let cat = "food";
        if (amenity === "parking") cat = "parking";
        else if (amenity === "toilets") cat = "toilets";
        else if (["hospital", "clinic", "doctors", "pharmacy"].includes(amenity)) cat = "hospital";
        else if (amenity === "fuel") cat = "petrol";

        const defaultNames = {
            parking: "Public Parking Area",
            toilets: "Public Toilet",
            hospital: "Medical / Emergency Facility",
            food: "Food Stall / Restaurant",
            petrol: "Petrol Pump"
        };

        mapped.push({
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

    return mapped.sort(function (a, b) { return a.distanceMeters - b.distanceMeters; });
}

async function handleNearby(reqUrl, res) {
    const lat = Number(reqUrl.searchParams.get("lat"));
    const lng = Number(reqUrl.searchParams.get("lng"));
    const radius = Math.min(5000, Math.max(500, Number(reqUrl.searchParams.get("radius") || 2500)));
    const category = (reqUrl.searchParams.get("category") || "all").toLowerCase();

    if (!isValidCoord(lat, lng)) {
        return sendJson(res, 400, { error: "Valid lat and lng are required." });
    }

    const cacheKey = lat.toFixed(3) + ":" + lng.toFixed(3) + ":" + radius + ":" + category;
    const cached = CACHE.nearby.get(cacheKey);
    if (cached && Date.now() - cached.ts < 15 * 60 * 1000) {
        return sendJson(res, 200, cached.payload);
    }

    try {
        let items = [];
        let provider = "overpass";
        if (GOOGLE_MAPS_SERVER_KEY) {
            try {
                items = await fetchGoogleNearby(lat, lng, radius, category);
                provider = "google_places";
            } catch (err) {
                items = await fetchOverpassNearby(lat, lng, radius, category);
            }
        } else {
            items = await fetchOverpassNearby(lat, lng, radius, category);
        }

        const payload = {
            available: true,
            provider: provider,
            facilities: items,
            updatedAt: new Date().toISOString()
        };
        CACHE.nearby.set(cacheKey, { ts: Date.now(), payload: payload });
        return sendJson(res, 200, payload);
    } catch (err) {
        return sendJson(res, 200, {
            available: false,
            provider: "none",
            facilities: [],
            message: "Unable to load nearby facilities right now.",
            error: err.message
        });
    }
}

function serveStatic(reqPath, res) {
    let cleanPath = decodeURIComponent(reqPath.split("?")[0]);
    if (cleanPath === "/") cleanPath = "/index.html";

    let baseDir = WWW_DIR;
    let relPath = "." + cleanPath;
    if (cleanPath.startsWith("/uploads/")) {
        baseDir = adminDb.UPLOADS_DIR;
        relPath = "." + cleanPath.slice("/uploads".length);
    }

    const resolved = path.resolve(baseDir, relPath);

    if (!resolved.startsWith(baseDir)) {
        res.writeHead(403);
        return res.end("Forbidden");
    }

    fs.readFile(resolved, function (err, content) {
        if (err) {
            if (cleanPath === "/favicon.ico") {
                res.writeHead(204);
                return res.end();
            }
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            return res.end("Not Found");
        }
        const ext = path.extname(resolved).toLowerCase();
        res.writeHead(200, {
            "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
            "Referrer-Policy": "strict-origin-when-cross-origin",
            "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=300"
        });
        res.end(content);
    });
}

const server = http.createServer(async function (req, res) {
    if (req.method === "OPTIONS") {
        res.writeHead(204, {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, Authorization"
        });
        return res.end();
    }

    const reqUrl = new URL(req.url, "http://localhost:" + PORT);
    const pathname = reqUrl.pathname;

    if (req.method === "GET" && pathname === "/api/health") {
        adminDb.getDb();
        return sendJson(res, 200, {
            ok: true,
            status: "healthy",
            provider: getActiveProvider(),
            db: "sqlite",
            timestamp: new Date().toISOString()
        });
    }

    if (pathname.startsWith("/api/public/") || pathname.startsWith("/api/app/")) {
        const handled = await adminRoutes.handlePublicAndTelemetry(req, res, reqUrl, pathname);
        if (handled !== false) return;
    }

    if (pathname.startsWith("/api/admin/")) {
        const handledAdmin = await adminRoutes.handleAdminRoutes(
            req,
            res,
            reqUrl,
            pathname,
            readVerifiedAlerts().length
        );
        if (handledAdmin !== false) return;
    }

    if (pathname.startsWith("/api/")) {
        const limit = checkRateLimit(req);
        if (!limit.allowed) {
            return sendJson(res, 429, { error: "Too many API requests. Please wait a minute and try again." });
        }
    }

    if (req.method === "GET" && pathname === "/api/traffic/config") {
        return handleConfig(res);
    }
    if (req.method === "GET" && pathname === "/api/traffic/search") {
        return handlePlaceSearch(reqUrl, res);
    }
    if (req.method === "POST" && pathname === "/api/traffic/routes") {
        return handleRoutes(req, res);
    }
    if (req.method === "POST" && pathname === "/api/itinerary/optimize") {
        return handleOptimizeItinerary(req, res);
    }
    if (req.method === "GET" && pathname.startsWith("/api/traffic/tiles/")) {
        const parts = pathname.replace("/api/traffic/tiles/", "").split("/");
        if (parts.length === 3) {
            return handleTrafficTile(res, parts[0], parts[1], parts[2].replace(".png", ""));
        }
        return sendJson(res, 400, { error: "Invalid tile path" });
    }
    if (req.method === "GET" && pathname === "/api/traffic/incidents") {
        return handleIncidents(reqUrl, res);
    }
    if (req.method === "GET" && pathname === "/api/traffic/pandal-congestion") {
        return handlePandalCongestion(reqUrl, res);
    }
    if (req.method === "GET" && pathname === "/api/traffic/nearby") {
        return handleNearby(reqUrl, res);
    }

    if (req.method === "GET") {
        return serveStatic(pathname, res);
    }

    sendJson(res, 404, { error: "Not Found" });
});

if (require.main === module) {
    server.on("error", function (err) {
        if (err && err.code === "EADDRINUSE") {
            console.error("Port " + PORT + " is already in use. Stop the conflicting process or change PORT in .env.");
        } else if (err && err.code === "EACCES") {
            console.error("Permission denied binding to port " + PORT + ".");
        } else {
            console.error("Server failed to start:", err && err.message ? err.message : err);
        }
        process.exit(1);
    });

    server.listen(PORT, function () {
        adminDb.getDb();
        console.log("SMART FEST server running at http://localhost:" + PORT);
        console.log("Live Traffic Provider:", getActiveProvider());
        console.log("Admin Panel: http://localhost:" + PORT + "/admin.html");
    });
}

module.exports = {
    server,
    classifyTrafficFromRatio,
    decodePolyline,
    solveTspOrder,
    checkRateLimit
};
