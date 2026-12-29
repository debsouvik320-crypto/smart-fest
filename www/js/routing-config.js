(function (global) {
    "use strict";

    /**
     * Central routing & map configuration for SMART FEST.
     * Supports switching between testing (public OSRM demo) and custom production
     * OSRM-compatible endpoints without modifying application UI code.
     */
    const ENVIRONMENT = (typeof window !== "undefined" && window.SMART_FEST_ENV) || "testing";

    const PROFILES = {
        testing: {
            name: "OSRM Testing / Public OpenStreetMap",
            tileUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
            tileAttribution: "&copy; <a href='https://www.openstreetmap.org/copyright' target='_blank' rel='noopener noreferrer'>OpenStreetMap</a> contributors",
            tileMaxZoom: 19,
            // Note: Public OSRM demo only guarantees the 'driving' profile path on router.project-osrm.org.
            // Dedicated foot/bike OpenStreetMap routing mirrors also serve under '/route/v1/driving'.
            routingProviders: {
                DRIVE: {
                    baseUrl: "https://router.project-osrm.org",
                    profilePath: "driving",
                    supported: true,
                    label: "OSRM Car Routing"
                },
                TWO_WHEELER: {
                    baseUrl: "https://router.project-osrm.org",
                    profilePath: "driving",
                    supported: true,
                    label: "Road Network (Two-Wheeler)"
                },
                BICYCLE: {
                    baseUrl: "https://routing.openstreetmap.de/routed-bike",
                    profilePath: "driving",
                    supported: true,
                    label: "OSM Bicycle Routing"
                },
                WALK: {
                    baseUrl: "https://routing.openstreetmap.de/routed-foot",
                    profilePath: "driving",
                    supported: true,
                    label: "OSM Pedestrian Routing"
                }
            },
            valhallaBaseUrl: "https://valhalla1.openstreetmap.de",
            valhallaCostings: {
                DRIVE: "auto",
                TWO_WHEELER: "motorcycle",
                BICYCLE: "bicycle",
                WALK: "pedestrian"
            },
            independenceRules: {
                maxSharedDistanceRatio: 0.60,
                maxSharedNodeRatio: 0.60,
                segmentToleranceMeters: 30,
                maxRoutes: 3
            },
            requestOptions: {
                overview: "full",
                geometries: "geojson",
                alternatives: true,
                steps: true,
                annotations: "nodes"
            },
            overpassUrl: "https://overpass-api.de/api/interpreter"
        },
        production: {
            name: "Production OSRM Server",
            tileUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
            tileAttribution: "&copy; <a href='https://www.openstreetmap.org/copyright' target='_blank' rel='noopener noreferrer'>OpenStreetMap</a> contributors",
            tileMaxZoom: 19,
            routingProviders: {
                DRIVE: {
                    baseUrl: "https://router.project-osrm.org",
                    profilePath: "driving",
                    supported: true,
                    label: "OSRM Production Car"
                },
                TWO_WHEELER: {
                    baseUrl: "https://router.project-osrm.org",
                    profilePath: "driving",
                    supported: true,
                    label: "OSRM Two-Wheeler"
                },
                BICYCLE: {
                    baseUrl: "https://routing.openstreetmap.de/routed-bike",
                    profilePath: "driving",
                    supported: true,
                    label: "OSRM Bicycle"
                },
                WALK: {
                    baseUrl: "https://routing.openstreetmap.de/routed-foot",
                    profilePath: "driving",
                    supported: true,
                    label: "OSRM Pedestrian"
                }
            },
            valhallaBaseUrl: "https://valhalla1.openstreetmap.de",
            valhallaCostings: {
                DRIVE: "auto",
                TWO_WHEELER: "motorcycle",
                BICYCLE: "bicycle",
                WALK: "pedestrian"
            },
            independenceRules: {
                maxSharedDistanceRatio: 0.60,
                maxSharedNodeRatio: 0.60,
                segmentToleranceMeters: 30,
                maxRoutes: 3
            },
            requestOptions: {
                overview: "full",
                geometries: "geojson",
                alternatives: true,
                steps: true,
                annotations: "nodes"
            },
            overpassUrl: "https://overpass-api.de/api/interpreter"
        }
    };

    function getCustomRoutingServer() {
        try {
            const val = localStorage.getItem("smartFestOsrmServerUrl");
            if (val && /^https?:\/\//i.test(val.trim())) {
                return val.trim().replace(/\/+$/, "");
            }
        } catch (e) {}
        return "";
    }

    function setCustomRoutingServer(url) {
        try {
            if (!url || !url.trim()) {
                localStorage.removeItem("smartFestOsrmServerUrl");
            } else {
                localStorage.setItem("smartFestOsrmServerUrl", url.trim().replace(/\/+$/, ""));
            }
        } catch (e) {}
    }

    function getActiveProfile() {
        return PROFILES[ENVIRONMENT] || PROFILES.testing;
    }

    function getProviderForMode(travelMode) {
        const active = getActiveProfile();
        const modeKey = String(travelMode || "DRIVE").toUpperCase();
        const provider = active.routingProviders[modeKey] || active.routingProviders.DRIVE;
        const customBase = getCustomRoutingServer();
        if (customBase) {
            return Object.assign({}, provider, {
                baseUrl: customBase,
                label: "Custom OSRM Server"
            });
        }
        return provider;
    }

    function buildOsrmWaypointsUrl(points, travelMode) {
        const active = getActiveProfile();
        const provider = getProviderForMode(travelMode);
        const opts = active.requestOptions || {};
        const coords = (points || []).map(function (pt) { return pt.lng + "," + pt.lat; }).join(";");
        const qs = new URLSearchParams({
            overview: opts.overview || "full",
            geometries: opts.geometries || "geojson",
            alternatives: String(opts.alternatives !== undefined ? opts.alternatives : true),
            steps: String(opts.steps !== false)
        });
        if (opts.annotations) {
            qs.set("annotations", String(opts.annotations));
        }
        return {
            url: provider.baseUrl.replace(/\/+$/, "") + "/route/v1/" + provider.profilePath + "/" + coords + "?" + qs.toString(),
            provider: provider
        };
    }

    function getValhallaConfig(travelMode) {
        const active = getActiveProfile();
        const modeKey = String(travelMode || "DRIVE").toUpperCase();
        const customBase = getCustomRoutingServer();
        const costings = active.valhallaCostings || {};
        return {
            enabled: Boolean(active.valhallaBaseUrl) && !customBase,
            url: (active.valhallaBaseUrl || "https://valhalla1.openstreetmap.de").replace(/\/+$/, "") + "/route",
            costing: costings[modeKey] || costings.DRIVE || "auto",
            alternates: 2
        };
    }

    function getIndependenceRules() {
        const active = getActiveProfile();
        return Object.assign({
            maxSharedDistanceRatio: 0.60,
            maxSharedNodeRatio: 0.60,
            segmentToleranceMeters: 30,
            maxRoutes: 3
        }, active.independenceRules || {});
    }

    function buildOsrmRouteUrl(origin, destination, travelMode) {
        return buildOsrmWaypointsUrl([origin, destination], travelMode);
    }

    global.SMART_FEST_ROUTING_CONFIG = {
        environment: ENVIRONMENT,
        profiles: PROFILES,
        getActiveProfile: getActiveProfile,
        getProviderForMode: getProviderForMode,
        getCustomRoutingServer: getCustomRoutingServer,
        setCustomRoutingServer: setCustomRoutingServer,
        buildOsrmWaypointsUrl: buildOsrmWaypointsUrl,
        buildOsrmRouteUrl: buildOsrmRouteUrl,
        getValhallaConfig: getValhallaConfig,
        getIndependenceRules: getIndependenceRules
    };
})(window);
