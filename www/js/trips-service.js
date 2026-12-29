(function (global) {
    "use strict";

    const GUEST_TEMP_KEY = "festigoGuestTempTrips";

    function getSession() {
        return (global.FESTIGO_AUTH && global.FESTIGO_AUTH.getSession()) || null;
    }

    function canSavePermanently() {
        const sess = getSession();
        return Boolean(sess && !sess.isGuest && sess.uid);
    }

    function getLocalKey(uid) {
        return "festigoTrips_" + (uid || "anon");
    }

    function readLocalTrips(uid) {
        try {
            const raw = localStorage.getItem(getLocalKey(uid));
            const list = raw ? JSON.parse(raw) : [];
            return Array.isArray(list) ? list : [];
        } catch (e) {
            return [];
        }
    }

    function writeLocalTrips(uid, trips) {
        try {
            localStorage.setItem(getLocalKey(uid), JSON.stringify(trips || []));
        } catch (e) {
            // ignore
        }
    }

    function readGuestTrips() {
        try {
            const raw = sessionStorage.getItem(GUEST_TEMP_KEY);
            const list = raw ? JSON.parse(raw) : [];
            return Array.isArray(list) ? list : [];
        } catch (e) {
            return [];
        }
    }

    function writeGuestTrips(trips) {
        try {
            sessionStorage.setItem(GUEST_TEMP_KEY, JSON.stringify(trips || []));
        } catch (e) {
            // ignore
        }
    }

    async function getFirestoreContext() {
        const cfg = global.FESTIGO_AUTH && global.FESTIGO_AUTH.FIREBASE_CONFIG;
        if (!cfg) return null;
        const appMod = await import("https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js");
        const fsMod = await import("https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js");
        const app = appMod.getApps().length ? appMod.getApps()[0] : appMod.initializeApp(cfg);
        const db = fsMod.getFirestore(app);
        return { db: db, fs: fsMod };
    }

    async function listTrips() {
        const sess = getSession();
        if (!sess || sess.isGuest || !sess.uid) {
            return { isGuest: true, trips: readGuestTrips() };
        }

        const localTrips = readLocalTrips(sess.uid);
        try {
            const ctx = await getFirestoreContext();
            if (ctx) {
                const colRef = ctx.fs.collection(ctx.db, "users", sess.uid, "trips");
                const q = ctx.fs.query(colRef, ctx.fs.orderBy("updatedAt", "desc"));
                const snap = await ctx.fs.getDocs(q);
                const cloudTrips = [];
                snap.forEach(function (docSnap) {
                    cloudTrips.push(Object.assign({ id: docSnap.id }, docSnap.data()));
                });
                if (cloudTrips.length || !localTrips.length) {
                    writeLocalTrips(sess.uid, cloudTrips);
                    return { isGuest: false, trips: cloudTrips, synced: true };
                }
            }
        } catch (err) {
            // Fall back cleanly to user-scoped local cache if Firestore rules or offline block cloud sync
        }
        return { isGuest: false, trips: localTrips, synced: false };
    }

    async function saveTrip(tripPayload) {
        const sess = getSession();
        const nowIso = new Date().toISOString();
        const tripId = tripPayload.id || ("trip_" + Date.now());
        const record = Object.assign({}, tripPayload, {
            id: tripId,
            title: String(tripPayload.title || "My Tripura Puja Trip").trim(),
            updatedAt: nowIso,
            createdAt: tripPayload.createdAt || nowIso
        });

        if (!sess || sess.isGuest || !sess.uid) {
            const guestList = readGuestTrips().filter(function (t) { return t.id !== tripId; });
            writeGuestTrips(guestList.slice(0, 10));
            try {
                fetch("/api/app/sync/trip", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        trip: Object.assign({}, record, {
                            userUid: (sess && sess.uid) || "guest_local",
                            userName: (sess && sess.name) || "Guest Explorer",
                            isGuest: true
                        })
                    })
                }).catch(function () {});
            } catch (e) {}
            return {
                savedPermanently: false,
                requiresAuth: true,
                trip: record,
                message: "Saved temporarily for this guest session. Register or Sign In to permanently save your itineraries."
            };
        }

        const local = readLocalTrips(sess.uid).filter(function (t) { return t.id !== tripId; });
        local.unshift(record);
        writeLocalTrips(sess.uid, local);

        try {
            fetch("/api/app/sync/trip", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    trip: Object.assign({}, record, {
                        userUid: sess.uid,
                        userName: sess.name || "Explorer",
                        userEmail: sess.email || "",
                        isGuest: false
                    })
                })
            }).catch(function () {});
        } catch (e) {}

        let synced = false;
        try {
            const ctx = await getFirestoreContext();
            if (ctx) {
                const docRef = ctx.fs.doc(ctx.db, "users", sess.uid, "trips", tripId);
                await ctx.fs.setDoc(docRef, record);
                synced = true;
            }
        } catch (err) {
            synced = false;
        }

        return {
            savedPermanently: true,
            requiresAuth: false,
            synced: synced,
            trip: record,
            message: synced ? "Trip saved to your account." : "Trip saved to your device account cache."
        };
    }

    async function deleteTrip(tripId) {
        const sess = getSession();
        if (!sess || sess.isGuest || !sess.uid) {
            const nextGuest = readGuestTrips().filter(function (t) { return t.id !== tripId; });
            writeGuestTrips(nextGuest);
            try {
            fetch("/api/app/sync/trip/" + encodeURIComponent(tripId), { method: "DELETE" }).catch(function () {});
        } catch (e) {}
        return { deleted: true };
        }

        const nextLocal = readLocalTrips(sess.uid).filter(function (t) { return t.id !== tripId; });
        writeLocalTrips(sess.uid, nextLocal);

        try {
            const ctx = await getFirestoreContext();
            if (ctx) {
                await ctx.fs.deleteDoc(ctx.fs.doc(ctx.db, "users", sess.uid, "trips", tripId));
            }
        } catch (err) {
            // ignore cloud delete error if offline
        }
        try {
            fetch("/api/app/sync/trip/" + encodeURIComponent(tripId), { method: "DELETE" }).catch(function () {});
        } catch (e) {}
        return { deleted: true };
    }

    async function getTripById(tripId) {
        const res = await listTrips();
        return (res.trips || []).find(function (t) { return t.id === tripId; }) || null;
    }

    global.FESTIGO_TRIPS = {
        canSavePermanently: canSavePermanently,
        listTrips: listTrips,
        saveTrip: saveTrip,
        deleteTrip: deleteTrip,
        getTripById: getTripById
    };
})(window);
