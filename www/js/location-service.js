(function (global) {
    "use strict";

    const MANUAL_LOC_KEY = "festigoManualOrigin";

    function getSavedManualLocation() {
        try {
            const raw = localStorage.getItem(MANUAL_LOC_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (parsed && Number.isFinite(parsed.lat) && Number.isFinite(parsed.lng)) {
                return parsed;
            }
        } catch (e) {
            // ignore
        }
        return null;
    }

    function setManualLocation(loc) {
        if (!loc || !Number.isFinite(Number(loc.lat)) || !Number.isFinite(Number(loc.lng))) return null;
        const clean = {
            lat: Number(loc.lat),
            lng: Number(loc.lng),
            region: loc.region || "custom",
            label: loc.label || ("Custom (" + Number(loc.lat).toFixed(4) + ", " + Number(loc.lng).toFixed(4) + ")"),
            source: "manual"
        };
        try {
            localStorage.setItem(MANUAL_LOC_KEY, JSON.stringify(clean));
        } catch (e) {
            // ignore
        }
        return clean;
    }

    function clearManualLocation() {
        try {
            localStorage.removeItem(MANUAL_LOC_KEY);
        } catch (e) {
            // ignore
        }
    }

    function getCurrentPosition(options) {
        const opts = Object.assign({ enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }, options || {});
        return new Promise(function (resolve, reject) {
            if (!("geolocation" in navigator)) {
                reject({ code: "UNSUPPORTED", message: "GPS geolocation is not supported on this device/browser." });
                return;
            }
            navigator.geolocation.getCurrentPosition(
                function (pos) {
                    resolve({
                        lat: pos.coords.latitude,
                        lng: pos.coords.longitude,
                        accuracy: Math.round(pos.coords.accuracy || 0),
                        source: "gps",
                        label: "My Current Location (" + pos.coords.latitude.toFixed(4) + ", " + pos.coords.longitude.toFixed(4) + ")"
                    });
                },
                function (err) {
                    let message = "Unable to detect your current GPS location.";
                    if (err && err.code === 1) {
                        message = "Location permission was denied. Please allow browser location access or choose a starting town manually.";
                    } else if (err && err.code === 2) {
                        message = "GPS signal / device location is unavailable. Please enable Location Services or select a starting town manually.";
                    } else if (err && err.code === 3) {
                        message = "GPS location request timed out. Please retry or select a starting town manually.";
                    }
                    reject({ code: err ? err.code : "ERROR", message: message });
                },
                opts
            );
        });
    }

    function watchPosition(onUpdate, onError) {
        if (!("geolocation" in navigator)) {
            if (onError) onError({ code: "UNSUPPORTED", message: "GPS geolocation unavailable." });
            return null;
        }
        return navigator.geolocation.watchPosition(
            function (pos) {
                onUpdate({
                    lat: pos.coords.latitude,
                    lng: pos.coords.longitude,
                    accuracy: Math.round(pos.coords.accuracy || 0),
                    source: "gps",
                    label: "GPS (" + pos.coords.latitude.toFixed(4) + ", " + pos.coords.longitude.toFixed(4) + ")"
                });
            },
            function (err) {
                if (onError) onError(err);
            },
            { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
        );
    }

    function clearWatch(watchId) {
        if (watchId !== null && watchId !== undefined && "geolocation" in navigator) {
            navigator.geolocation.clearWatch(watchId);
        }
    }

    async function resolveBestOrigin(defaultRegionKey) {
        try {
            return await getCurrentPosition();
        } catch (err) {
            const manual = getSavedManualLocation();
            if (manual) {
                return Object.assign({}, manual, { gpsError: err.message });
            }
            const regions = (global.SMART_FEST_DATA && global.SMART_FEST_DATA.TRIPURA_REGIONS) || {};
            const fallback = regions[defaultRegionKey || "agartala"] || { label: "Agartala", lat: 23.8315, lng: 91.2868 };
            return {
                lat: fallback.lat,
                lng: fallback.lng,
                region: defaultRegionKey || "agartala",
                label: fallback.label + " Center (Manual Fallback)",
                source: "fallback",
                gpsError: err.message
            };
        }
    }

    global.FESTIGO_LOCATION = {
        getCurrentPosition: getCurrentPosition,
        watchPosition: watchPosition,
        clearWatch: clearWatch,
        getSavedManualLocation: getSavedManualLocation,
        setManualLocation: setManualLocation,
        clearManualLocation: clearManualLocation,
        resolveBestOrigin: resolveBestOrigin
    };
})(window);
