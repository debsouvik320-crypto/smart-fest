(function (global) {
    "use strict";

    if (global.__SMART_FEST_SYNC_INIT__) return;
    global.__SMART_FEST_SYNC_INIT__ = true;

    function escHtml(str) {
        return String(str === undefined || str === null ? "" : str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function syncActiveUser(isLoginEvent) {
        try {
            const auth = global.FESTIGO_AUTH;
            if (!auth) return;
            const sess = auth.getSession();
            if (!sess) return;
            const uid = sess.uid || (sess.isGuest ? "guest_local" : (sess.email || "user_local"));
            const savedAddress = localStorage.getItem("savedUserAddress") || localStorage.getItem("smartFestUserAddress") || "";
            fetch("/api/app/sync/user", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    uid: uid,
                    name: sess.name,
                    email: sess.email || "",
                    phone: sess.phone || "",
                    loginMethod: sess.loginMethod || (sess.isGuest ? "guest" : "email-password"),
                    isGuest: Boolean(sess.isGuest),
                    emailVerified: Boolean(sess.emailVerified),
                    savedAddress: savedAddress,
                    isLoginEvent: Boolean(isLoginEvent)
                })
            }).catch(function () {});
        } catch (e) {}
    }

    function applyBootstrapToData(bootstrap) {
        if (!bootstrap) return;
        global.SMART_FEST_LIVE_BOOTSTRAP = bootstrap;
        if (global.SMART_FEST_DATA) {
            if (Array.isArray(bootstrap.pandals) && bootstrap.pandals.length) {
                global.SMART_FEST_DATA.SMART_FEST_PANDALS = bootstrap.pandals;
            }
            if (bootstrap.categories && Object.keys(bootstrap.categories).length) {
                global.SMART_FEST_DATA.PUJA_CATEGORIES = bootstrap.categories;
            }
        }
        try {
            global.dispatchEvent(new CustomEvent("smartfest:bootstrap", { detail: bootstrap }));
        } catch (e) {}
    }

    function applyHomepageUpdates(bootstrap) {
        const path = (global.location && global.location.pathname) || "";
        const isHome = path === "/" || path.endsWith("/index.html") || path.endsWith("index.html");
        if (!isHome || !bootstrap) return;

        const cmsHome = (bootstrap.cms && bootstrap.cms.homepage) || {};
        const subEl = document.getElementById("headerUserSubtitle");
        if (subEl && cmsHome.brandSubtitle && subEl.textContent.indexOf("Smart Puja Guide") >= 0) {
            subEl.textContent = cmsHome.brandSubtitle;
        }
        if (cmsHome.traditionTitle) {
            const tradTitle = document.querySelector(".tradition strong");
            if (tradTitle) tradTitle.textContent = cmsHome.traditionTitle;
        }

        // Render active Announcements & Banners cleanly if present
        const mainApp = document.querySelector(".app");
        const firstSection = mainApp && mainApp.querySelector(".section");
        if (mainApp && firstSection) {
            let liveBox = document.getElementById("smartFestLiveNoticesSlot");
            const activeAnnouncements = (bootstrap.announcements || []).filter(function (a) {
                return a.targetPage === "all" || a.targetPage === "index";
            });
            const activeBanners = bootstrap.banners || [];

            if (activeAnnouncements.length || activeBanners.length) {
                if (!liveBox) {
                    liveBox = document.createElement("section");
                    liveBox.id = "smartFestLiveNoticesSlot";
                    liveBox.style.cssText = "padding:0 16px;margin-top:12px;display:flex;flex-direction:column;gap:8px;";
                    firstSection.parentNode.insertBefore(liveBox, firstSection);
                }

                const noticesHtml = activeAnnouncements.slice(0, 2).map(function (a) {
                    return "<div style='padding:10px 13px;border-radius:14px;background:rgba(228,173,76,0.1);border:1px solid rgba(228,173,76,0.28);'>" +
                        "<div style='font-size:12px;font-weight:700;color:#f4ca70;'>🔔 " + escHtml(a.title) + "</div>" +
                        "<div style='font-size:11px;color:#ded5ca;margin-top:2px;line-height:1.4;'>" + escHtml(a.body) + "</div>" +
                    "</div>";
                }).join("");

                const bannersHtml = activeBanners.slice(0, 2).map(function (b) {
                    return "<a href='" + escHtml(b.ctaLink || "explore.html") + "' style='text-decoration:none;display:flex;align-items:center;gap:11px;padding:11px 13px;border-radius:16px;background:linear-gradient(135deg,#1d160e,#120e09);border:1px solid rgba(255,215,0,0.24);'>" +
                        (b.imageUrl ? "<img src='" + escHtml(b.imageUrl) + "' alt='' style='width:50px;height:50px;border-radius:10px;object-fit:cover;flex-shrink:0;'>" : "<div style='width:42px;height:42px;border-radius:10px;background:#1f170f;display:flex;align-items:center;justify-content:center;color:#e4ad4c;font-size:20px;flex-shrink:0;'>卐</div>") +
                        "<div style='min-width:0;flex:1;'>" +
                            "<span style='font-size:9px;font-weight:800;color:#e4ad4c;letter-spacing:0.6px;text-transform:uppercase;'>" + escHtml(b.badgeText || "FEATURED") + "</span>" +
                            "<div style='font-size:13px;font-weight:700;color:#fff;'>" + escHtml(b.title) + "</div>" +
                            (b.subtitle ? "<div style='font-size:11px;color:#a59c93;'>" + escHtml(b.subtitle) + "</div>" : "") +
                        "</div>" +
                        "<span style='font-size:11px;font-weight:700;color:#f4ca70;white-space:nowrap;'>" + escHtml(b.ctaLabel || "Open") + " →</span>" +
                    "</a>";
                }).join("");

                liveBox.innerHTML = noticesHtml + bannersHtml;
            }
        }
    }

    async function init() {
        syncActiveUser(false);
        try {
            const resp = await fetch("/api/public/bootstrap", { cache: "no-store" });
            if (!resp.ok) return;
            const bootstrap = await resp.json();
            applyBootstrapToData(bootstrap);
            applyHomepageUpdates(bootstrap);
        } catch (e) {
            // Static bundle remains fully functional offline / without local backend
        }
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }

    global.SMART_FEST_SYNC = {
        syncActiveUser: syncActiveUser,
        refreshBootstrap: init
    };
})(window);
