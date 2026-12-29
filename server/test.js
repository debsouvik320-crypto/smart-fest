"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT_DIR = path.resolve(__dirname, "..");
const WWW_DIR = path.join(ROOT_DIR, "www");
const SERVER_DIR = path.join(ROOT_DIR, "server");

function runSyntaxChecks() {
    const jsTargets = [
        path.join(SERVER_DIR, "server.js"),
        path.join(SERVER_DIR, "admin-db.js"),
        path.join(SERVER_DIR, "admin-routes.js"),
        path.join(WWW_DIR, "js", "pandal-data.js"),
        path.join(WWW_DIR, "js", "routing-config.js"),
        path.join(WWW_DIR, "js", "auth-service.js"),
        path.join(WWW_DIR, "js", "trips-service.js"),
        path.join(WWW_DIR, "js", "location-service.js"),
        path.join(WWW_DIR, "js", "traffic-service.js"),
        path.join(WWW_DIR, "js", "itinerary-engine.js"),
        path.join(WWW_DIR, "js", "live-cms-sync.js"),
        path.join(WWW_DIR, "js", "i18n.js"),
        path.join(WWW_DIR, "js", "admin-app.js")
    ];
    for (const file of jsTargets) {
        assert(fs.existsSync(file), "Missing JS file: " + file);
        execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
    }
    console.log("PASS syntax check (" + jsTargets.length + " files)");
}

function runHtmlAssetChecks() {
    const htmls = fs.readdirSync(WWW_DIR).filter((f) => f.endsWith(".html"));
    assert(htmls.length >= 9, "Expected SMART FEST HTML pages in www/");
    const broken = [];
    for (const h of htmls) {
        const txt = fs.readFileSync(path.join(WWW_DIR, h), "utf8");
        const rx = /(?:src|href)=["']([^"'#?]+)["']/g;
        let m;
        while ((m = rx.exec(txt)) !== null) {
            const r = m[1].trim();
            if (!r || /^(https?:|data:|tel:|mailto:|javascript:|#)/i.test(r)) continue;
            if (r.includes("${") || r.includes("'+") || r.includes("\"+")) continue;
            const rel = r.startsWith("/") ? r.slice(1) : r;
            if (!fs.existsSync(path.join(WWW_DIR, rel))) {
                broken.push(h + " -> " + r);
            }
        }
    }
    assert.strictEqual(broken.length, 0, "Broken local references: " + broken.join(", "));

    // Assert zero Google Maps redirects across all www/*.html and www/js/*.js
    const externalRedirects = [];
    for (const h of htmls) {
        const txt = fs.readFileSync(path.join(WWW_DIR, h), "utf8");
        if (/google\.com\/maps|maps\.google|maps\.googleapis\.com/i.test(txt)) {
            externalRedirects.push(h);
        }
    }
    const jsFiles = fs.readdirSync(path.join(WWW_DIR, "js")).filter((f) => f.endsWith(".js"));
    for (const jf of jsFiles) {
        const txt = fs.readFileSync(path.join(WWW_DIR, "js", jf), "utf8");
        if (/google\.com\/maps|maps\.google|maps\.googleapis\.com/i.test(txt)) {
            externalRedirects.push("js/" + jf);
        }
    }
    assert.strictEqual(externalRedirects.length, 0, "Unexpected external Google Maps references in: " + externalRedirects.join(", "));

    const mapHtml = fs.readFileSync(path.join(WWW_DIR, "map.html"), "utf8");
    assert(mapHtml.includes("leaflet.js") && mapHtml.includes("js/routing-config.js"), "Expected Leaflet + routing-config.js in map.html");
    assert(mapHtml.includes("watchPosition"), "Expected live watchPosition tracking in map.html");

    const trafficSvcSrc = fs.readFileSync(path.join(WWW_DIR, "js", "traffic-service.js"), "utf8");
    const routingCfgSrc = fs.readFileSync(path.join(WWW_DIR, "js", "routing-config.js"), "utf8");
    assert(routingCfgSrc.includes("maxSharedDistanceRatio: 0.60"), "Expected configurable <60% overlap threshold");
    assert(trafficSvcSrc.includes("computeRouteOverlapRatio") && trafficSvcSrc.includes("filterIndependentRoutes"), "Expected route independence validator");

    console.log("PASS HTML asset & in-app navigation audit (" + htmls.length + " pages)");
}

function runSecretChecks() {
    const envExample = fs.readFileSync(path.join(ROOT_DIR, ".env.example"), "utf8");
    const serverSrc = fs.readFileSync(path.join(SERVER_DIR, "server.js"), "utf8");
    assert(envExample.includes("TOMTOM_API_KEY="), ".env.example must document TOMTOM_API_KEY");
    assert(!/GOOGLE_MAPS_SERVER_KEY\s*=\s*["'][A-Za-z0-9_-]{15,}["']/.test(serverSrc), "Never hardcode Google server key");
    console.log("PASS secret safety check");
}

async function runServerAndDbTests() {
    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "smartfest-test-"));
    const tmpUploads = path.join(tmpData, "uploads");
    process.env.DATA_DIR = tmpData;
    process.env.UPLOADS_DIR = tmpUploads;

    const { server } = require("./server");
    const adminDb = require("./admin-db");

    await new Promise((resolve) => server.listen(0, resolve));
    const port = server.address().port;
    const base = "http://127.0.0.1:" + port;

    try {
        const health = await fetch(base + "/api/health").then((r) => r.json());
        assert.strictEqual(health.ok, true);
        assert.strictEqual(health.db, "sqlite");

        const boot = await fetch(base + "/api/public/bootstrap").then((r) => r.json());
        assert(Array.isArray(boot.pandals) && boot.pandals.length >= 80, "Expected seeded pandals");
        assert(Object.keys(boot.categories || {}).length >= 9, "Expected seeded categories");
        assert(Array.isArray(boot.communityCategories) && boot.communityCategories.length === 16, "Expected all 16 community categories");
        assert(Array.isArray(boot.stories) && boot.stories.length >= 6, "Expected seeded community stories");
        assert(Array.isArray(boot.festivals) && boot.festivals.some((f) => f.religionGroup === "muslim") && boot.festivals.some((f) => f.religionGroup === "christian") && boot.festivals.some((f) => f.religionGroup === "indigenous"), "Expected multi-community festivals");
        const pilak = boot.pandals.find((p) => p.id === "southtripura-pilak-jolaibari");
        const neermahal = boot.pandals.find((p) => p.id === "sepahijala-neermahal-melaghar");
        assert(pilak && pilak.communities.includes("buddhist") && pilak.communities.includes("hindu"), "Expected verified Hindu-Buddhist community mapping for Pilak");
        assert(neermahal && neermahal.communities.length === 0, "Expected unverified community list to remain empty for Neermahal fair");

        const unauthDash = await fetch(base + "/api/admin/dashboard");
        assert.strictEqual(unauthDash.status, 401, "Admin dashboard must require auth");

        const unauthCreate = await fetch(base + "/api/admin/festivals", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: "Unauthorized" })
        });
        assert.strictEqual(unauthCreate.status, 401, "Guests must not create admin festivals");

        const setup = await fetch(base + "/api/admin/auth/setup", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: "CI Admin", email: "ci@smartfest.local", password: "CiPassword123!" })
        });
        assert.strictEqual(setup.status, 201, "Setup should succeed cleanly");
        const setupJson = await setup.json();
        assert(setupJson.token, "Token should be issued");

        const badLogin = await fetch(base + "/api/admin/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "ci@smartfest.local", password: "WrongPassword" })
        });
        assert.strictEqual(badLogin.status, 401, "Wrong password should return 401");

        const badEmailLogin = await fetch(base + "/api/admin/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "invalid-email", password: "CiPassword123!" })
        });
        assert.strictEqual(badEmailLogin.status, 400, "Invalid email should return 400");

        const validLogin = await fetch(base + "/api/admin/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "ci@smartfest.local", password: "CiPassword123!" })
        });
        assert.strictEqual(validLogin.status, 200, "Valid admin login should return 200");
        const loginJson = await validLogin.json();
        assert(loginJson.token && loginJson.admin, "Login should issue token and admin object");

        const authDash = await fetch(base + "/api/admin/dashboard", {
            headers: { Authorization: "Bearer " + loginJson.token }
        });
        assert.strictEqual(authDash.status, 200, "Authenticated dashboard should return 200");

        const createdComm = await fetch(base + "/api/admin/pandals", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + loginJson.token },
            body: JSON.stringify({
                name: "Test Indigenous Community Event",
                district: "dhalai",
                type: "other",
                address: "Ambassa, Dhalai",
                lat: 23.92,
                lng: 91.85,
                communities: ["tripuri", "reang-bru"]
            })
        }).then((r) => r.json());
        assert(createdComm.ok && createdComm.pandal.communities.includes("tripuri") && createdComm.pandal.communities.includes("reang-bru"), "Expected admin to assign multi-community tags");

        const subRes = await fetch(base + "/api/app/submissions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ eventName: "Test Community Fair", religionGroup: "cultural", district: "gomati", locality: "Udaipur" })
        }).then((r) => r.json());
        assert(subRes.ok && subRes.id, "Expected community event submission to succeed");
        const approveRes = await fetch(base + "/api/admin/submissions/" + encodeURIComponent(subRes.id), {
            method: "PATCH",
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + loginJson.token },
            body: JSON.stringify({ status: "approved", publish: true })
        });
        assert.strictEqual(approveRes.status, 200, "Admin submission approval should succeed");

        for (const page of ["/", "/index.html", "/explore.html", "/culture.html", "/map.html", "/itinerary.html", "/trips.html", "/profile.html", "/admin.html", "/puja-details.html", "/login.html"]) {
            const resp = await fetch(base + page);
            assert.strictEqual(resp.status, 200, "Expected 200 for " + page);
        }

        console.log("PASS server, SQLite DB, auth guard, and route checks");
    } finally {
        try { adminDb.getDb().close(); } catch (e) {}
        await new Promise((resolve) => server.close(resolve));
        try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch (e) {}
    }
}

(async function main() {
    runSyntaxChecks();
    runHtmlAssetChecks();
    runSecretChecks();
    await runServerAndDbTests();
    console.log("ALL SMART FEST TESTS PASSED");
})().catch((err) => {
    console.error("TEST FAILED:", err);
    process.exit(1);
});
