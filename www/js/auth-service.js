(function (global) {
    "use strict";

    // Existing Firebase project web configuration (public client identifiers)
    const FIREBASE_CONFIG = {
        apiKey: "AIzaSyCs04PHkz-wlRWoMrDoekrsXsHuW_fgTXw",
        authDomain: "festigo-6f1cb.firebaseapp.com",
        projectId: "festigo-6f1cb",
        storageBucket: "festigo-6f1cb.firebasestorage.app",
        messagingSenderId: "720991483796",
        appId: "1:720991483796:web:91dc946878ff9d8e3f0181",
        measurementId: "G-6QNY0MG10Q"
    };

    function getSession() {
        try {
            const raw = localStorage.getItem("pujaLoggedInUser");
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === "object") {
                    return parsed;
                }
            }
        } catch (e) {
            // ignore parse errors
        }
        const isLoggedIn = localStorage.getItem("tripuraLoggedIn") === "true";
        if (!isLoggedIn) return null;
        const isGuest = localStorage.getItem("tripuraGuest") === "true";
        return {
            name: localStorage.getItem("festiGoUserName") || localStorage.getItem("tripuraUser") || (isGuest ? "Guest" : "SMART FEST Explorer"),
            email: localStorage.getItem("festiGoUserEmail") || "",
            phone: localStorage.getItem("festiGoUserPhone") || "",
            uid: localStorage.getItem("festiGoUserUid") || "",
            isGuest: isGuest,
            emailVerified: localStorage.getItem("festiGoEmailVerified") === "true",
            loginMethod: isGuest ? "guest" : "email"
        };
    }

    function isGuestUser() {
        const sess = getSession();
        return !sess || Boolean(sess.isGuest);
    }

    function saveLocalSession(profile) {
        const clean = {
            name: profile.name || (profile.isGuest ? "Guest" : "SMART FEST Explorer"),
            email: profile.email || "",
            phone: profile.phone || "",
            uid: profile.uid || "",
            emailVerified: Boolean(profile.emailVerified),
            loginMethod: profile.loginMethod || (profile.isGuest ? "guest" : "email-password"),
            isGuest: Boolean(profile.isGuest)
        };

        localStorage.setItem("pujaLoggedInUser", JSON.stringify(clean));
        localStorage.setItem("tripuraLoggedIn", "true");
        localStorage.setItem("tripuraUser", clean.name);
        localStorage.setItem("smartFestUserName", clean.name);
        localStorage.setItem("festiGoUserName", clean.name);
        localStorage.setItem("festiGoUserUid", clean.uid);
        localStorage.setItem("festiGoEmailVerified", String(clean.emailVerified));

        if (clean.isGuest) {
            localStorage.setItem("tripuraGuest", "true");
            localStorage.removeItem("smartFestUserEmail");
            localStorage.removeItem("festiGoUserEmail");
        } else {
            localStorage.removeItem("tripuraGuest");
            localStorage.setItem("smartFestUserEmail", clean.email);
            localStorage.setItem("festiGoUserEmail", clean.email);
        }
        try {
            if (typeof fetch === "function") {
                fetch("/api/app/sync/user", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        uid: clean.uid || (clean.isGuest ? "guest_local" : clean.email),
                        name: clean.name,
                        email: clean.email,
                        phone: clean.phone,
                        loginMethod: clean.loginMethod,
                        isGuest: clean.isGuest,
                        emailVerified: clean.emailVerified,
                        isLoginEvent: true
                    })
                }).catch(function () {});
            }
        } catch (e) {}
        return clean;
    }

    function clearSession() {
        [
            "pujaLoggedInUser",
            "tripuraLoggedIn",
            "tripuraGuest",
            "tripuraUser",
            "smartFestUserName",
            "smartFestUserEmail",
            "smartFestUserPhone",
            "festiGoUserName",
            "festiGoUserEmail",
            "festiGoUserPhone",
            "festiGoUserUid",
            "festiGoEmailVerified"
        ].forEach(function (key) {
            localStorage.removeItem(key);
        });
    }

    async function logout(redirectUrl) {
        clearSession();
        try {
            const mod = await import("https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js");
            const authMod = await import("https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js");
            const app = mod.getApps().length ? mod.getApps()[0] : mod.initializeApp(FIREBASE_CONFIG);
            const auth = authMod.getAuth(app);
            await authMod.signOut(auth);
        } catch (e) {
            // proceed with local logout even when offline
        }
        window.location.replace(redirectUrl || "login.html");
    }

    function requireAuth() {
        if (localStorage.getItem("tripuraLoggedIn") !== "true") {
            window.location.replace("login.html");
            return false;
        }
        return true;
    }

    global.FESTIGO_AUTH = {
        FIREBASE_CONFIG: FIREBASE_CONFIG,
        getSession: getSession,
        isGuestUser: isGuestUser,
        saveLocalSession: saveLocalSession,
        clearSession: clearSession,
        logout: logout,
        requireAuth: requireAuth
    };
})(window);
