const crypto = require("crypto");
const adminDb = require("./admin-db");

function sendJson(res, statusCode, payload, extraHeaders) {
    const body = JSON.stringify(payload);
    const headers = Object.assign({
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*"
    }, extraHeaders || {});
    res.writeHead(statusCode, headers);
    res.end(body);
}

function readJsonBody(req, maxBytes) {
    const limit = maxBytes || 256 * 1024;
    return new Promise(function (resolve, reject) {
        let raw = "";
        let total = 0;
        req.on("data", function (chunk) {
            total += chunk.length;
            if (total > limit) {
                reject(new Error("Request payload too large."));
                req.destroy();
                return;
            }
            raw += chunk;
        });
        req.on("end", function () {
            if (!raw.trim()) return resolve({});
            try {
                resolve(JSON.parse(raw));
            } catch (e) {
                reject(new Error("Invalid JSON request body."));
            }
        });
        req.on("error", reject);
    });
}

function parseCookies(req) {
    const header = req.headers.cookie || "";
    const out = {};
    header.split(";").forEach(function (pair) {
        const idx = pair.indexOf("=");
        if (idx > 0) {
            const k = pair.slice(0, idx).trim();
            const v = pair.slice(idx + 1).trim();
            try {
                out[k] = decodeURIComponent(v);
            } catch (e) {
                out[k] = v;
            }
        }
    });
    return out;
}

function extractAdminToken(req) {
    const authHeader = req.headers.authorization || "";
    if (authHeader.startsWith("Bearer ")) {
        return authHeader.slice(7).trim();
    }
    const cookies = parseCookies(req);
    return cookies.festigo_admin_session || "";
}

function requireAdmin(req, res, capability) {
    const token = extractAdminToken(req);
    const admin = adminDb.verifyAdminSession(token);
    if (!admin) {
        sendJson(res, 401, { error: "Administrator authentication required." });
        return null;
    }
    if (capability && !adminDb.hasCapability(admin, capability)) {
        sendJson(res, 403, { error: "Insufficient role permissions (" + admin.roleLabel + ")." });
        return null;
    }
    return { admin: admin, token: token };
}

function buildCookieHeader(req, token, maxAgeSeconds) {
    const xfProto = String((req && req.headers && req.headers["x-forwarded-proto"]) || "").toLowerCase();
    const isHttps = xfProto === "https" || Boolean(req && req.socket && req.socket.encrypted);
    return "festigo_admin_session=" + encodeURIComponent(token) +
        "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + maxAgeSeconds +
        (isHttps ? "; Secure" : "");
}

async function handlePublicAndTelemetry(req, res, reqUrl, pathname) {
    const db = adminDb.getDb();

    if (req.method === "GET" && pathname === "/api/public/bootstrap") {
        return sendJson(res, 200, adminDb.getPublicBootstrap());
    }

    if (req.method === "POST" && pathname === "/api/app/sync/user") {
        try {
            const body = await readJsonBody(req);
            const uid = String(body.uid || "").trim();
            if (!uid) return sendJson(res, 400, { error: "User uid is required." });

            const existing = db.prepare("SELECT * FROM users WHERE uid = ?").get(uid);
            const now = new Date().toISOString();
            const isGuest = body.isGuest ? 1 : 0;
            const name = String(body.name || (isGuest ? "Guest Explorer" : "SMART FEST Explorer")).trim().slice(0, 100);
            const email = String(body.email || "").trim().slice(0, 160);
            const phone = String(body.phone || "").trim().slice(0, 40);
            const savedAddress = body.savedAddress !== undefined
                ? String(body.savedAddress || "").slice(0, 300)
                : (existing ? existing.saved_address : "");

            if (existing) {
                db.prepare(`
                    UPDATE users
                    SET name = ?, email = ?, phone = ?, auth_provider = ?, is_guest = ?, email_verified = ?, saved_address = ?, login_count = login_count + ?, last_seen_at = ?
                    WHERE uid = ?
                `).run(
                    name,
                    email || existing.email,
                    phone || existing.phone,
                    String(body.loginMethod || existing.auth_provider),
                    isGuest,
                    body.emailVerified ? 1 : existing.email_verified,
                    savedAddress,
                    body.isLoginEvent ? 1 : 0,
                    now,
                    uid
                );
            } else {
                db.prepare(`
                    INSERT INTO users (uid, name, email, phone, auth_provider, is_guest, email_verified, status, saved_address, login_count, trip_count, last_seen_at, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, 1, 0, ?, ?)
                `).run(uid, name, email, phone, String(body.loginMethod || (isGuest ? "guest" : "email-password")), isGuest, body.emailVerified ? 1 : 0, savedAddress, now, now);

                adminDb.logActivity("user", uid, name, isGuest ? "Guest session started" : "User registered/signed in", "user", uid, email || uid);
            }
            const updated = db.prepare("SELECT status FROM users WHERE uid = ?").get(uid);
            return sendJson(res, 200, { ok: true, status: updated ? updated.status : "active" });
        } catch (err) {
            return sendJson(res, 400, { error: err.message });
        }
    }

    if (req.method === "POST" && pathname === "/api/app/sync/trip") {
        try {
            const body = await readJsonBody(req);
            const trip = body.trip || body;
            const id = String(trip.id || "").trim();
            if (!id) return sendJson(res, 400, { error: "Trip id is required." });

            const now = new Date().toISOString();
            const stops = Array.isArray(trip.stops) ? trip.stops : [];
            const uid = String(trip.userUid || body.userUid || "");
            const userName = String(trip.userName || body.userName || (trip.isGuest ? "Guest Explorer" : "Explorer")).slice(0, 100);
            const userEmail = String(trip.userEmail || body.userEmail || "").slice(0, 160);
            const isGuest = trip.isGuest || body.isGuest ? 1 : 0;

            const existing = db.prepare("SELECT id FROM itineraries WHERE id = ?").get(id);
            if (existing) {
                db.prepare(`
                    UPDATE itineraries
                    SET title = ?, travel_mode = ?, origin_label = ?, stops_json = ?, stop_count = ?, total_distance_km = ?, total_duration_min = ?, updated_at = ?
                    WHERE id = ?
                `).run(
                    String(trip.title || "Tripura Puja Trip").slice(0, 140),
                    String(trip.travelMode || "DRIVE"),
                    String(trip.originLabel || ""),
                    JSON.stringify(stops),
                    stops.length,
                    Number(trip.totalDistanceKm || 0),
                    Number(trip.totalDurationMin || 0),
                    now,
                    id
                );
            } else {
                db.prepare(`
                    INSERT INTO itineraries (id, user_uid, user_name, user_email, is_guest, title, travel_mode, origin_label, stops_json, stop_count, total_distance_km, total_duration_min, status, notes, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', '', ?, ?)
                `).run(
                    id,
                    uid,
                    userName,
                    userEmail,
                    isGuest,
                    String(trip.title || "Tripura Puja Trip").slice(0, 140),
                    String(trip.travelMode || "DRIVE"),
                    String(trip.originLabel || ""),
                    JSON.stringify(stops),
                    stops.length,
                    Number(trip.totalDistanceKm || 0),
                    Number(trip.totalDurationMin || 0),
                    trip.createdAt || now,
                    now
                );
                if (uid) {
                    db.prepare("UPDATE users SET trip_count = trip_count + 1 WHERE uid = ?").run(uid);
                }
                adminDb.logActivity("user", uid, userName, "Saved trip itinerary", "itinerary", id, String(trip.title || ""));
            }
            return sendJson(res, 200, { ok: true, id: id });
        } catch (err) {
            return sendJson(res, 400, { error: err.message });
        }
    }

    if (req.method === "DELETE" && pathname.startsWith("/api/app/sync/trip/")) {
        const tripId = decodeURIComponent(pathname.replace("/api/app/sync/trip/", ""));
        db.prepare("DELETE FROM itineraries WHERE id = ?").run(tripId);
        return sendJson(res, 200, { ok: true });
    }

    if (req.method === "POST" && pathname === "/api/app/feedback") {
        try {
            const body = await readJsonBody(req);
            const subject = String(body.subject || "").trim().slice(0, 140);
            const message = String(body.message || "").trim().slice(0, 2000);
            if (!subject || !message) {
                return sendJson(res, 400, { error: "Subject and message are required." });
            }
            const now = new Date().toISOString();
            const id = "fb_" + Date.now() + "_" + crypto.randomBytes(3).toString("hex");
            const category = ["feedback", "bug", "pandal_correction", "crowd_report"].includes(body.category)
                ? body.category
                : "feedback";

            db.prepare(`
                INSERT INTO feedback_reports (id, user_uid, user_name, user_email, category, subject, message, pandal_id, status, admin_note, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', '', ?, ?)
            `).run(
                id,
                String(body.userUid || ""),
                String(body.userName || "Visitor").slice(0, 100),
                String(body.userEmail || "").slice(0, 160),
                category,
                subject,
                message,
                String(body.pandalId || ""),
                now,
                now
            );
            adminDb.logActivity("user", String(body.userUid || ""), String(body.userName || "Visitor"), "Submitted " + category + " report", "feedback", id, subject);
            return sendJson(res, 201, { ok: true, id: id, message: "Thank you! Your report has been sent to SMART FEST Admins." });
        } catch (err) {
            return sendJson(res, 400, { error: err.message });
        }
    }

    if (req.method === "POST" && pathname === "/api/app/submissions") {
        try {
            const body = await readJsonBody(req);
            const eventName = String(body.eventName || "").trim().slice(0, 140);
            const district = String(body.district || "west-tripura").trim();
            const address = String(body.address || "").trim().slice(0, 240);
            if (!eventName || eventName.length < 3) {
                return sendJson(res, 400, { error: "Event or festival name (min 3 characters) is required." });
            }
            const now = new Date().toISOString();
            const id = "sub_" + Date.now() + "_" + crypto.randomBytes(3).toString("hex");
            const communitiesJson = JSON.stringify(adminDb.normalizeCommunities(body.communities));
            const lat = Number.isFinite(Number(body.lat)) && body.lat !== "" ? Number(body.lat) : null;
            const lng = Number.isFinite(Number(body.lng)) && body.lng !== "" ? Number(body.lng) : null;

            db.prepare(`
                INSERT INTO event_submissions (
                    id, submitted_by_uid, submitted_by_name, submitted_by_email,
                    event_name, religion_group, category_key, communities_json,
                    district, locality, venue, address, date_label, duration_label,
                    description, significance, organiser, contact_info, google_maps_url,
                    lat, lng, status, admin_note, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', ?)
            `).run(
                id,
                String(body.userUid || ""),
                String(body.userName || "Community Contributor").slice(0, 100),
                String(body.userEmail || "").slice(0, 160),
                eventName,
                String(body.religionGroup || "cultural"),
                String(body.categoryKey || "other"),
                communitiesJson,
                district,
                String(body.locality || "").slice(0, 100),
                String(body.venue || "").slice(0, 140),
                address,
                String(body.dateLabel || "").slice(0, 120),
                String(body.durationLabel || "").slice(0, 80),
                String(body.description || "").slice(0, 1500),
                String(body.significance || "").slice(0, 800),
                String(body.organiser || "").slice(0, 140),
                String(body.contactInfo || "").slice(0, 100),
                String(body.googleMapsUrl || "").slice(0, 300),
                lat,
                lng,
                now
            );
            adminDb.logActivity("user", String(body.userUid || ""), String(body.userName || "Visitor"), "Submitted community event", "submission", id, eventName);
            return sendJson(res, 201, {
                ok: true,
                id: id,
                message: "Submission received! Our Admin team will review and verify this event before publishing."
            });
        } catch (err) {
            return sendJson(res, 400, { error: err.message });
        }
    }

    return false;
}

async function handleAdminRoutes(req, res, reqUrl, pathname, verifiedAlertsCount) {
    const db = adminDb.getDb();

    // ---------- AUTH ENDPOINTS ----------
    if (req.method === "GET" && pathname === "/api/admin/auth/status") {
        const needsSetup = adminDb.needsInitialAdminSetup();
        const token = extractAdminToken(req);
        const admin = needsSetup ? null : adminDb.verifyAdminSession(token);
        return sendJson(res, 200, {
            needsSetup: needsSetup,
            authenticated: Boolean(admin),
            admin: admin
        });
    }

    if (req.method === "POST" && pathname === "/api/admin/auth/setup") {
        try {
            const body = await readJsonBody(req);
            const created = adminDb.setupInitialSuperAdmin(body.name, body.email, body.password);
            const login = adminDb.authenticateAdmin(body.email, body.password, req.headers["user-agent"]);
            if (!login.ok) return sendJson(res, 500, { error: "Admin created but session failed." });
            return sendJson(res, 201, {
                ok: true,
                admin: created,
                token: login.token
            }, {
                "Set-Cookie": buildCookieHeader(req, login.token, 7 * 24 * 60 * 60)
            });
        } catch (err) {
            return sendJson(res, 400, { error: err.message });
        }
    }

    if (req.method === "POST" && pathname === "/api/admin/auth/login") {
        try {
            if (adminDb.needsInitialAdminSetup()) {
                return sendJson(res, 400, { error: "No admin exists yet. Complete initial setup first." });
            }
            const body = await readJsonBody(req);
            const cleanEmail = String(body.email || "").trim().toLowerCase();
            const cleanPw = String(body.password || "");
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
                return sendJson(res, 400, { error: "Please enter a valid administrator email address." });
            }
            if (!cleanPw) {
                return sendJson(res, 400, { error: "Please enter your administrator password." });
            }
            const result = adminDb.authenticateAdmin(cleanEmail, cleanPw, req.headers["user-agent"]);
            if (!result.ok) {
                return sendJson(res, 401, { error: result.error });
            }
            return sendJson(res, 200, {
                ok: true,
                admin: result.admin,
                token: result.token,
                expiresAt: result.expiresAt
            }, {
                "Set-Cookie": buildCookieHeader(req, result.token, 7 * 24 * 60 * 60)
            });
        } catch (err) {
            return sendJson(res, 400, { error: err.message });
        }
    }

    if (req.method === "POST" && pathname === "/api/admin/auth/logout") {
        const token = extractAdminToken(req);
        const admin = adminDb.verifyAdminSession(token);
        if (admin) {
            adminDb.logActivity("admin", admin.id, admin.name, "Admin logout", "admin", admin.id, admin.email);
        }
        adminDb.revokeAdminSession(token);
        return sendJson(res, 200, { ok: true }, {
            "Set-Cookie": buildCookieHeader(req, "", 0)
        });
    }

    if (req.method === "GET" && pathname === "/api/admin/auth/me") {
        const ctx = requireAdmin(req, res, "dashboard:read");
        if (!ctx) return true;
        return sendJson(res, 200, { admin: ctx.admin });
    }

    // ---------- 1. DASHBOARD ----------
    if (req.method === "GET" && pathname === "/api/admin/dashboard") {
        const ctx = requireAdmin(req, res, "dashboard:read");
        if (!ctx) return true;
        return sendJson(res, 200, adminDb.getDashboardSummary(verifiedAlertsCount));
    }

    // ---------- UPLOAD ----------
    if (req.method === "POST" && pathname === "/api/admin/upload") {
        const ctx = requireAdmin(req, res, "upload:write");
        if (!ctx) return true;
        try {
            const body = await readJsonBody(req, 8 * 1024 * 1024);
            const url = adminDb.saveBase64Upload(body.fileName, body.dataUrl);
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Uploaded media asset", "upload", url, body.fileName || url);
            return sendJson(res, 201, { ok: true, url: url });
        } catch (err) {
            return sendJson(res, 400, { error: err.message });
        }
    }

    // ---------- 2. FESTIVALS ----------
    if (pathname === "/api/admin/festivals") {
        if (req.method === "GET") {
            const ctx = requireAdmin(req, res, "dashboard:read");
            if (!ctx) return true;
            const list = db.prepare("SELECT * FROM festivals ORDER BY display_order ASC, name ASC").all().map(adminDb.mapFestivalRow);
            return sendJson(res, 200, { festivals: list });
        }
        if (req.method === "POST") {
            const ctx = requireAdmin(req, res, "festivals:write");
            if (!ctx) return true;
            try {
                const body = await readJsonBody(req);
                const name = String(body.name || "").trim();
                if (!name) return sendJson(res, 400, { error: "Festival name is required." });
                const now = new Date().toISOString();
                const id = "fest-" + adminDb.createSlug(name) + "-" + crypto.randomBytes(2).toString("hex");
                const slug = body.slug ? adminDb.createSlug(body.slug) : adminDb.createSlug(name + "-" + Date.now().toString().slice(-4));
                const communitiesJson = JSON.stringify(adminDb.normalizeCommunities(body.communities));
                db.prepare(`
                    INSERT INTO festivals (id, slug, name, category_key, religion_group, tagline, description, significance, date_label, duration_label, organiser, start_date, end_date, target_iso, timezone, status, verification_status, is_featured, is_popular, image_url, display_order, communities_json, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `).run(
                    id,
                    slug,
                    name,
                    String(body.categoryKey || "other"),
                    String(body.religionGroup || "cultural"),
                    String(body.tagline || ""),
                    String(body.description || ""),
                    String(body.significance || ""),
                    String(body.dateLabel || ""),
                    String(body.durationLabel || ""),
                    String(body.organiser || ""),
                    String(body.startDate || ""),
                    String(body.endDate || ""),
                    String(body.targetIso || ""),
                    String(body.timezone || "Asia/Kolkata"),
                    String(body.status || "upcoming"),
                    String(body.verificationStatus || "verified"),
                    body.isFeatured ? 1 : 0,
                    body.isPopular ? 1 : 0,
                    String(body.imageUrl || ""),
                    Number(body.displayOrder || 99),
                    communitiesJson,
                    now
                );
                adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Created festival", "festival", id, name);
                return sendJson(res, 201, { ok: true, festival: adminDb.mapFestivalRow(db.prepare("SELECT * FROM festivals WHERE id = ?").get(id)) });
            } catch (err) {
                return sendJson(res, 400, { error: err.message });
            }
        }
    }

    if (pathname.startsWith("/api/admin/festivals/")) {
        const festId = decodeURIComponent(pathname.replace("/api/admin/festivals/", ""));
        if (req.method === "PUT" || req.method === "PATCH") {
            const ctx = requireAdmin(req, res, "festivals:write");
            if (!ctx) return true;
            try {
                const existing = db.prepare("SELECT * FROM festivals WHERE id = ?").get(festId);
                if (!existing) return sendJson(res, 404, { error: "Festival not found." });
                const body = await readJsonBody(req);
                const now = new Date().toISOString();
                const nextCommunitiesJson = body.communities !== undefined
                    ? JSON.stringify(adminDb.normalizeCommunities(body.communities))
                    : (existing.communities_json || "[]");
                db.prepare(`
                    UPDATE festivals
                    SET name = ?, category_key = ?, religion_group = ?, tagline = ?, description = ?, significance = ?, date_label = ?, duration_label = ?, organiser = ?, start_date = ?, end_date = ?, target_iso = ?, status = ?, verification_status = ?, is_featured = ?, is_popular = ?, image_url = ?, display_order = ?, communities_json = ?, updated_at = ?
                    WHERE id = ?
                `).run(
                    body.name !== undefined ? String(body.name).trim() : existing.name,
                    body.categoryKey !== undefined ? String(body.categoryKey) : existing.category_key,
                    body.religionGroup !== undefined ? String(body.religionGroup) : (existing.religion_group || "hindu"),
                    body.tagline !== undefined ? String(body.tagline) : existing.tagline,
                    body.description !== undefined ? String(body.description) : existing.description,
                    body.significance !== undefined ? String(body.significance) : (existing.significance || ""),
                    body.dateLabel !== undefined ? String(body.dateLabel) : (existing.date_label || ""),
                    body.durationLabel !== undefined ? String(body.durationLabel) : (existing.duration_label || ""),
                    body.organiser !== undefined ? String(body.organiser) : (existing.organiser || ""),
                    body.startDate !== undefined ? String(body.startDate) : existing.start_date,
                    body.endDate !== undefined ? String(body.endDate) : existing.end_date,
                    body.targetIso !== undefined ? String(body.targetIso) : existing.target_iso,
                    body.status !== undefined ? String(body.status) : existing.status,
                    body.verificationStatus !== undefined ? String(body.verificationStatus) : (existing.verification_status || "verified"),
                    body.isFeatured !== undefined ? (body.isFeatured ? 1 : 0) : existing.is_featured,
                    body.isPopular !== undefined ? (body.isPopular ? 1 : 0) : (existing.is_popular || 0),
                    body.imageUrl !== undefined ? String(body.imageUrl) : existing.image_url,
                    body.displayOrder !== undefined ? Number(body.displayOrder) : existing.display_order,
                    nextCommunitiesJson,
                    now,
                    festId
                );
                adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Updated festival", "festival", festId, body.name || existing.name);
                return sendJson(res, 200, { ok: true, festival: adminDb.mapFestivalRow(db.prepare("SELECT * FROM festivals WHERE id = ?").get(festId)) });
            } catch (err) {
                return sendJson(res, 400, { error: err.message });
            }
        }
        if (req.method === "DELETE") {
            const ctx = requireAdmin(req, res, "festivals:write");
            if (!ctx) return true;
            const existing = db.prepare("SELECT * FROM festivals WHERE id = ?").get(festId);
            if (!existing) return sendJson(res, 404, { error: "Festival not found." });
            db.prepare("DELETE FROM festivals WHERE id = ?").run(festId);
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Deleted festival", "festival", festId, existing.name);
            return sendJson(res, 200, { ok: true });
        }
    }

    // ---------- 3. PUJA LOCATIONS (PANDALS) ----------
    if (pathname === "/api/admin/pandals") {
        if (req.method === "GET") {
            const ctx = requireAdmin(req, res, "dashboard:read");
            if (!ctx) return true;
            const q = (reqUrl.searchParams.get("q") || "").trim().toLowerCase();
            const district = reqUrl.searchParams.get("district") || "all";
            const type = reqUrl.searchParams.get("type") || "all";
            let rows = adminDb.getAllPandals();
            if (district !== "all") rows = rows.filter(function (p) { return p.district === district; });
            if (type !== "all") rows = rows.filter(function (p) { return p.type === type; });
            if (q) {
                rows = rows.filter(function (p) {
                    return (p.name + " " + p.locality + " " + p.address + " " + p.districtLabel).toLowerCase().includes(q);
                });
            }
            return sendJson(res, 200, { pandals: rows, total: rows.length });
        }
        if (req.method === "POST") {
            const ctx = requireAdmin(req, res, "pandals:write");
            if (!ctx) return true;
            try {
                const body = await readJsonBody(req);
                const name = String(body.name || "").trim();
                const lat = Number(body.lat);
                const lng = Number(body.lng);
                if (!name) return sendJson(res, 400, { error: "Puja location name is required." });
                if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
                    return sendJson(res, 400, { error: "Valid GPS latitude and longitude are required." });
                }
                const now = new Date().toISOString();
                const districtKey = String(body.district || "west-tripura");
                const districtLabels = {
                    "west-tripura": "West Tripura",
                    "gomati": "Gomati",
                    "sepahijala": "Sepahijala",
                    "south-tripura": "South Tripura",
                    "khowai": "Khowai",
                    "dhalai": "Dhalai",
                    "unakoti": "Unakoti",
                    "north-tripura": "North Tripura"
                };
                const typeKey = String(body.type || "durga");
                const catRow = db.prepare("SELECT * FROM categories WHERE key = ?").get(typeKey);
                const id = adminDb.createSlug(districtKey + "-" + name) + "-" + crypto.randomBytes(2).toString("hex");
                const mapsUrl = body.googleMapsUrl || ("https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(lat + "," + lng));

                const communitiesJson = JSON.stringify(adminDb.normalizeCommunities(body.communities));

                db.prepare(`
                    INSERT INTO pandals (
                        id, name, region, region_label, district, district_label, locality, pin_code,
                        type, religion_group, category_label, category_icon, opening_info, date_label, duration_label,
                        significance, organiser, loc, address, map_query,
                        lat, lng, google_maps_url, contact_number, contact_note, description, photo_url,
                        verification_status, is_featured, is_popular, communities_json, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `).run(
                    id,
                    name,
                    String(body.region || "agartala"),
                    String(body.regionLabel || body.locality || districtLabels[districtKey] || "Tripura"),
                    districtKey,
                    String(body.districtLabel || districtLabels[districtKey] || "West Tripura"),
                    String(body.locality || ""),
                    body.pinCode ? String(body.pinCode) : null,
                    typeKey,
                    String(body.religionGroup || "cultural"),
                    (catRow && catRow.label) || String(body.categoryLabel || "Festival Event"),
                    (catRow && catRow.icon) || String(body.categoryIcon || "🎊"),
                    String(body.openingInfo || "Celebration Schedule: Open to visitors"),
                    String(body.dateLabel || ""),
                    String(body.durationLabel || ""),
                    String(body.significance || ""),
                    String(body.organiser || ""),
                    String(body.loc || ((body.locality ? body.locality + ", " : "") + (districtLabels[districtKey] || "Tripura"))),
                    String(body.address || (name + ", Tripura")),
                    String(body.mapQuery || (name + ", Tripura")),
                    lat,
                    lng,
                    mapsUrl,
                    body.contactNumber ? String(body.contactNumber) : null,
                    body.contactNote ? String(body.contactNote) : null,
                    String(body.description || ""),
                    String(body.photoUrl || ""),
                    body.verificationStatus === "pending" ? "pending" : "verified",
                    body.isFeatured ? 1 : 0,
                    body.isPopular ? 1 : 0,
                    communitiesJson,
                    now,
                    now
                );
                adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Added Puja location", "pandal", id, name);
                return sendJson(res, 201, { ok: true, pandal: adminDb.mapPandalRow(db.prepare("SELECT * FROM pandals WHERE id = ?").get(id)) });
            } catch (err) {
                return sendJson(res, 400, { error: err.message });
            }
        }
    }

    if (pathname.startsWith("/api/admin/pandals/")) {
        const pandalId = decodeURIComponent(pathname.replace("/api/admin/pandals/", ""));
        if (req.method === "PUT" || req.method === "PATCH") {
            const ctx = requireAdmin(req, res, "pandals:write");
            if (!ctx) return true;
            try {
                const existing = db.prepare("SELECT * FROM pandals WHERE id = ?").get(pandalId);
                if (!existing) return sendJson(res, 404, { error: "Puja location not found." });
                const body = await readJsonBody(req);
                const now = new Date().toISOString();
                const districtKey = body.district !== undefined ? String(body.district) : existing.district;
                const districtLabels = {
                    "west-tripura": "West Tripura", "gomati": "Gomati", "sepahijala": "Sepahijala",
                    "south-tripura": "South Tripura", "khowai": "Khowai", "dhalai": "Dhalai",
                    "unakoti": "Unakoti", "north-tripura": "North Tripura"
                };
                const typeKey = body.type !== undefined ? String(body.type) : existing.type;
                const catRow = db.prepare("SELECT * FROM categories WHERE key = ?").get(typeKey);
                const lat = body.lat !== undefined ? Number(body.lat) : existing.lat;
                const lng = body.lng !== undefined ? Number(body.lng) : existing.lng;
                if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
                    return sendJson(res, 400, { error: "Valid GPS latitude and longitude are required." });
                }

                const nextCommunitiesJson = body.communities !== undefined
                    ? JSON.stringify(adminDb.normalizeCommunities(body.communities))
                    : (existing.communities_json || "[]");

                db.prepare(`
                    UPDATE pandals
                    SET name = ?, district = ?, district_label = ?, locality = ?, pin_code = ?,
                        type = ?, religion_group = ?, category_label = ?, category_icon = ?, opening_info = ?,
                        date_label = ?, duration_label = ?, significance = ?, organiser = ?, loc = ?,
                        address = ?, lat = ?, lng = ?, google_maps_url = ?, contact_number = ?,
                        description = ?, photo_url = ?, verification_status = ?, is_featured = ?, is_popular = ?, communities_json = ?, updated_at = ?
                    WHERE id = ?
                `).run(
                    body.name !== undefined ? String(body.name).trim() : existing.name,
                    districtKey,
                    districtLabels[districtKey] || existing.district_label,
                    body.locality !== undefined ? String(body.locality) : existing.locality,
                    body.pinCode !== undefined ? (body.pinCode ? String(body.pinCode) : null) : existing.pin_code,
                    typeKey,
                    body.religionGroup !== undefined ? String(body.religionGroup) : (existing.religion_group || "hindu"),
                    (catRow && catRow.label) || existing.category_label,
                    (catRow && catRow.icon) || existing.category_icon,
                    body.openingInfo !== undefined ? String(body.openingInfo) : existing.opening_info,
                    body.dateLabel !== undefined ? String(body.dateLabel) : (existing.date_label || ""),
                    body.durationLabel !== undefined ? String(body.durationLabel) : (existing.duration_label || ""),
                    body.significance !== undefined ? String(body.significance) : (existing.significance || ""),
                    body.organiser !== undefined ? String(body.organiser) : (existing.organiser || ""),
                    body.loc !== undefined ? String(body.loc) : existing.loc,
                    body.address !== undefined ? String(body.address) : existing.address,
                    lat,
                    lng,
                    body.googleMapsUrl !== undefined ? String(body.googleMapsUrl) : ("https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(lat + "," + lng)),
                    body.contactNumber !== undefined ? (body.contactNumber ? String(body.contactNumber) : null) : existing.contact_number,
                    body.description !== undefined ? String(body.description) : existing.description,
                    body.photoUrl !== undefined ? String(body.photoUrl) : existing.photo_url,
                    body.verificationStatus !== undefined ? String(body.verificationStatus) : existing.verification_status,
                    body.isFeatured !== undefined ? (body.isFeatured ? 1 : 0) : existing.is_featured,
                    body.isPopular !== undefined ? (body.isPopular ? 1 : 0) : (existing.is_popular || 0),
                    nextCommunitiesJson,
                    now,
                    pandalId
                );
                adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Updated Puja location", "pandal", pandalId, body.name || existing.name);
                return sendJson(res, 200, { ok: true, pandal: adminDb.mapPandalRow(db.prepare("SELECT * FROM pandals WHERE id = ?").get(pandalId)) });
            } catch (err) {
                return sendJson(res, 400, { error: err.message });
            }
        }
        if (req.method === "DELETE") {
            const ctx = requireAdmin(req, res, "pandals:write");
            if (!ctx) return true;
            const existing = db.prepare("SELECT * FROM pandals WHERE id = ?").get(pandalId);
            if (!existing) return sendJson(res, 404, { error: "Puja location not found." });
            db.prepare("DELETE FROM pandals WHERE id = ?").run(pandalId);
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Deleted Puja location", "pandal", pandalId, existing.name);
            return sendJson(res, 200, { ok: true });
        }
    }

    // ---------- 4. USER MANAGEMENT ----------
    if (pathname === "/api/admin/users") {
        if (req.method === "GET") {
            const ctx = requireAdmin(req, res, "dashboard:read");
            if (!ctx) return true;
            const q = (reqUrl.searchParams.get("q") || "").trim().toLowerCase();
            let rows = db.prepare("SELECT * FROM users ORDER BY last_seen_at DESC").all();
            if (q) {
                rows = rows.filter(function (u) {
                    return (u.name + " " + u.email + " " + u.phone + " " + u.uid).toLowerCase().includes(q);
                });
            }
            return sendJson(res, 200, { users: rows });
        }
    }

    if (pathname.startsWith("/api/admin/users/")) {
        const uid = decodeURIComponent(pathname.replace("/api/admin/users/", ""));
        if (req.method === "PATCH") {
            const ctx = requireAdmin(req, res, "users:write");
            if (!ctx) return true;
            try {
                const existing = db.prepare("SELECT * FROM users WHERE uid = ?").get(uid);
                if (!existing) return sendJson(res, 404, { error: "User not found." });
                const body = await readJsonBody(req);
                const nextStatus = body.status === "suspended" ? "suspended" : "active";
                const nextName = body.name !== undefined ? String(body.name).trim() : existing.name;
                db.prepare("UPDATE users SET status = ?, name = ? WHERE uid = ?").run(nextStatus, nextName, uid);
                adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Updated user account (" + nextStatus + ")", "user", uid, existing.email || existing.name);
                return sendJson(res, 200, { ok: true, user: db.prepare("SELECT * FROM users WHERE uid = ?").get(uid) });
            } catch (err) {
                return sendJson(res, 400, { error: err.message });
            }
        }
        if (req.method === "DELETE") {
            const ctx = requireAdmin(req, res, "users:write");
            if (!ctx) return true;
            const existing = db.prepare("SELECT * FROM users WHERE uid = ?").get(uid);
            if (!existing) return sendJson(res, 404, { error: "User not found." });
            db.prepare("DELETE FROM users WHERE uid = ?").run(uid);
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Removed user telemetry record", "user", uid, existing.email || existing.name);
            return sendJson(res, 200, { ok: true });
        }
    }

    // ---------- 5. CONTENT MANAGEMENT (CMS & ANNOUNCEMENTS) ----------
    if (pathname === "/api/admin/cms") {
        if (req.method === "GET") {
            const ctx = requireAdmin(req, res, "dashboard:read");
            if (!ctx) return true;
            const rows = db.prepare("SELECT * FROM cms_settings").all();
            const out = {};
            rows.forEach(function (r) {
                try { out[r.key] = JSON.parse(r.value_json); } catch (e) { out[r.key] = {}; }
            });
            return sendJson(res, 200, { cms: out });
        }
        if (req.method === "PATCH" || req.method === "PUT") {
            const ctx = requireAdmin(req, res, "cms:write");
            if (!ctx) return true;
            try {
                const body = await readJsonBody(req);
                const now = new Date().toISOString();
                const upsert = db.prepare(`
                    INSERT INTO cms_settings (key, value_json, updated_at) VALUES (?, ?, ?)
                    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
                `);
                Object.keys(body).forEach(function (sectionKey) {
                    if (body[sectionKey] && typeof body[sectionKey] === "object") {
                        upsert.run(sectionKey, JSON.stringify(body[sectionKey]), now);
                    }
                });
                adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Updated CMS homepage & info content", "cms", Object.keys(body).join(","), "");
                return sendJson(res, 200, { ok: true });
            } catch (err) {
                return sendJson(res, 400, { error: err.message });
            }
        }
    }

    if (pathname === "/api/admin/announcements") {
        if (req.method === "GET") {
            const ctx = requireAdmin(req, res, "dashboard:read");
            if (!ctx) return true;
            return sendJson(res, 200, { announcements: db.prepare("SELECT * FROM announcements ORDER BY created_at DESC").all() });
        }
        if (req.method === "POST") {
            const ctx = requireAdmin(req, res, "cms:write");
            if (!ctx) return true;
            try {
                const body = await readJsonBody(req);
                const title = String(body.title || "").trim();
                const msgBody = String(body.body || "").trim();
                if (!title || !msgBody) return sendJson(res, 400, { error: "Title and message body are required." });
                const now = new Date().toISOString();
                const id = "ann_" + Date.now() + "_" + crypto.randomBytes(2).toString("hex");
                db.prepare(`
                    INSERT INTO announcements (id, title, body, type, priority, is_active, push_notification, target_page, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `).run(
                    id,
                    title,
                    msgBody,
                    String(body.type || "info"),
                    String(body.priority || "normal"),
                    body.isActive !== false ? 1 : 0,
                    body.pushNotification ? 1 : 0,
                    String(body.targetPage || "all"),
                    now,
                    now
                );
                adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Published announcement", "announcement", id, title);
                return sendJson(res, 201, { ok: true, announcement: db.prepare("SELECT * FROM announcements WHERE id = ?").get(id) });
            } catch (err) {
                return sendJson(res, 400, { error: err.message });
            }
        }
    }

    if (pathname.startsWith("/api/admin/announcements/")) {
        const annId = decodeURIComponent(pathname.replace("/api/admin/announcements/", ""));
        if (req.method === "PUT" || req.method === "PATCH") {
            const ctx = requireAdmin(req, res, "cms:write");
            if (!ctx) return true;
            const existing = db.prepare("SELECT * FROM announcements WHERE id = ?").get(annId);
            if (!existing) return sendJson(res, 404, { error: "Announcement not found." });
            const body = await readJsonBody(req);
            const now = new Date().toISOString();
            db.prepare(`
                UPDATE announcements
                SET title = ?, body = ?, type = ?, priority = ?, is_active = ?, push_notification = ?, target_page = ?, updated_at = ?
                WHERE id = ?
            `).run(
                body.title !== undefined ? String(body.title).trim() : existing.title,
                body.body !== undefined ? String(body.body).trim() : existing.body,
                body.type !== undefined ? String(body.type) : existing.type,
                body.priority !== undefined ? String(body.priority) : existing.priority,
                body.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.is_active,
                body.pushNotification !== undefined ? (body.pushNotification ? 1 : 0) : existing.push_notification,
                body.targetPage !== undefined ? String(body.targetPage) : existing.target_page,
                now,
                annId
            );
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Updated announcement", "announcement", annId, body.title || existing.title);
            return sendJson(res, 200, { ok: true, announcement: db.prepare("SELECT * FROM announcements WHERE id = ?").get(annId) });
        }
        if (req.method === "DELETE") {
            const ctx = requireAdmin(req, res, "cms:write");
            if (!ctx) return true;
            const existing = db.prepare("SELECT * FROM announcements WHERE id = ?").get(annId);
            if (!existing) return sendJson(res, 404, { error: "Announcement not found." });
            db.prepare("DELETE FROM announcements WHERE id = ?").run(annId);
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Deleted announcement", "announcement", annId, existing.title);
            return sendJson(res, 200, { ok: true });
        }
    }

    // ---------- 6. ITINERARY MANAGEMENT ----------
    if (pathname === "/api/admin/itineraries" && req.method === "GET") {
        const ctx = requireAdmin(req, res, "dashboard:read");
        if (!ctx) return true;
        const rows = db.prepare("SELECT * FROM itineraries ORDER BY updated_at DESC").all().map(function (r) {
            let stops = [];
            try { stops = JSON.parse(r.stops_json || "[]"); } catch (e) {}
            return Object.assign({}, r, { stops: stops });
        });
        return sendJson(res, 200, { itineraries: rows });
    }

    if (pathname.startsWith("/api/admin/itineraries/")) {
        const tripId = decodeURIComponent(pathname.replace("/api/admin/itineraries/", ""));
        if (req.method === "PATCH") {
            const ctx = requireAdmin(req, res, "itineraries:write");
            if (!ctx) return true;
            const existing = db.prepare("SELECT * FROM itineraries WHERE id = ?").get(tripId);
            if (!existing) return sendJson(res, 404, { error: "Itinerary not found." });
            const body = await readJsonBody(req);
            const now = new Date().toISOString();
            db.prepare("UPDATE itineraries SET status = ?, notes = ?, title = ?, updated_at = ? WHERE id = ?").run(
                body.status !== undefined ? String(body.status) : existing.status,
                body.notes !== undefined ? String(body.notes) : existing.notes,
                body.title !== undefined ? String(body.title) : existing.title,
                now,
                tripId
            );
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Updated itinerary", "itinerary", tripId, existing.title);
            return sendJson(res, 200, { ok: true });
        }
        if (req.method === "DELETE") {
            const ctx = requireAdmin(req, res, "itineraries:write");
            if (!ctx) return true;
            const existing = db.prepare("SELECT * FROM itineraries WHERE id = ?").get(tripId);
            if (!existing) return sendJson(res, 404, { error: "Itinerary not found." });
            db.prepare("DELETE FROM itineraries WHERE id = ?").run(tripId);
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Deleted itinerary", "itinerary", tripId, existing.title);
            return sendJson(res, 200, { ok: true });
        }
    }

    // ---------- 7. APP MANAGEMENT (CATEGORIES, BANNERS, FEEDBACK) ----------
    if (pathname === "/api/admin/categories") {
        if (req.method === "GET") {
            const ctx = requireAdmin(req, res, "dashboard:read");
            if (!ctx) return true;
            return sendJson(res, 200, { categories: db.prepare("SELECT * FROM categories ORDER BY display_order ASC, label ASC").all() });
        }
        if (req.method === "POST") {
            const ctx = requireAdmin(req, res, "app:write");
            if (!ctx) return true;
            const body = await readJsonBody(req);
            const label = String(body.label || "").trim();
            if (!label) return sendJson(res, 400, { error: "Category label is required." });
            const key = adminDb.createSlug(body.key || label);
            const now = new Date().toISOString();
            try {
                db.prepare(`
                    INSERT INTO categories (key, label, icon, description, display_order, is_active, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                `).run(key, label, String(body.icon || "卐"), String(body.description || ""), Number(body.displayOrder || 20), body.isActive !== false ? 1 : 0, now);
                adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Created category", "category", key, label);
                return sendJson(res, 201, { ok: true, category: db.prepare("SELECT * FROM categories WHERE key = ?").get(key) });
            } catch (err) {
                return sendJson(res, 400, { error: err.message });
            }
        }
    }

    if (pathname.startsWith("/api/admin/categories/")) {
        const key = decodeURIComponent(pathname.replace("/api/admin/categories/", ""));
        if (req.method === "PUT" || req.method === "PATCH") {
            const ctx = requireAdmin(req, res, "app:write");
            if (!ctx) return true;
            const existing = db.prepare("SELECT * FROM categories WHERE key = ?").get(key);
            if (!existing) return sendJson(res, 404, { error: "Category not found." });
            const body = await readJsonBody(req);
            const now = new Date().toISOString();
            db.prepare("UPDATE categories SET label = ?, icon = ?, description = ?, display_order = ?, is_active = ?, updated_at = ? WHERE key = ?").run(
                body.label !== undefined ? String(body.label).trim() : existing.label,
                body.icon !== undefined ? String(body.icon) : existing.icon,
                body.description !== undefined ? String(body.description) : existing.description,
                body.displayOrder !== undefined ? Number(body.displayOrder) : existing.display_order,
                body.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.is_active,
                now,
                key
            );
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Updated category", "category", key, body.label || existing.label);
            return sendJson(res, 200, { ok: true });
        }
        if (req.method === "DELETE") {
            const ctx = requireAdmin(req, res, "app:write");
            if (!ctx) return true;
            db.prepare("DELETE FROM categories WHERE key = ?").run(key);
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Deleted category", "category", key, key);
            return sendJson(res, 200, { ok: true });
        }
    }

    if (pathname === "/api/admin/banners") {
        if (req.method === "GET") {
            const ctx = requireAdmin(req, res, "dashboard:read");
            if (!ctx) return true;
            return sendJson(res, 200, { banners: db.prepare("SELECT * FROM banners ORDER BY display_order ASC, created_at DESC").all() });
        }
        if (req.method === "POST") {
            const ctx = requireAdmin(req, res, "app:write");
            if (!ctx) return true;
            const body = await readJsonBody(req);
            const title = String(body.title || "").trim();
            if (!title) return sendJson(res, 400, { error: "Banner title is required." });
            const now = new Date().toISOString();
            const id = "ban_" + Date.now() + "_" + crypto.randomBytes(2).toString("hex");
            db.prepare(`
                INSERT INTO banners (id, title, subtitle, badge_text, cta_label, cta_link, image_url, is_active, display_order, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                id, title, String(body.subtitle || ""), String(body.badgeText || "SMART FEST"),
                String(body.ctaLabel || "Explore Now"), String(body.ctaLink || "explore.html"),
                String(body.imageUrl || ""), body.isActive !== false ? 1 : 0, Number(body.displayOrder || 1), now, now
            );
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Created app banner", "banner", id, title);
            return sendJson(res, 201, { ok: true, banner: db.prepare("SELECT * FROM banners WHERE id = ?").get(id) });
        }
    }

    if (pathname.startsWith("/api/admin/banners/")) {
        const bannerId = decodeURIComponent(pathname.replace("/api/admin/banners/", ""));
        if (req.method === "PUT" || req.method === "PATCH") {
            const ctx = requireAdmin(req, res, "app:write");
            if (!ctx) return true;
            const existing = db.prepare("SELECT * FROM banners WHERE id = ?").get(bannerId);
            if (!existing) return sendJson(res, 404, { error: "Banner not found." });
            const body = await readJsonBody(req);
            const now = new Date().toISOString();
            db.prepare(`
                UPDATE banners SET title = ?, subtitle = ?, badge_text = ?, cta_label = ?, cta_link = ?, image_url = ?, is_active = ?, display_order = ?, updated_at = ?
                WHERE id = ?
            `).run(
                body.title !== undefined ? String(body.title).trim() : existing.title,
                body.subtitle !== undefined ? String(body.subtitle) : existing.subtitle,
                body.badgeText !== undefined ? String(body.badgeText) : existing.badge_text,
                body.ctaLabel !== undefined ? String(body.ctaLabel) : existing.cta_label,
                body.ctaLink !== undefined ? String(body.ctaLink) : existing.cta_link,
                body.imageUrl !== undefined ? String(body.imageUrl) : existing.image_url,
                body.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.is_active,
                body.displayOrder !== undefined ? Number(body.displayOrder) : existing.display_order,
                now,
                bannerId
            );
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Updated app banner", "banner", bannerId, body.title || existing.title);
            return sendJson(res, 200, { ok: true });
        }
        if (req.method === "DELETE") {
            const ctx = requireAdmin(req, res, "app:write");
            if (!ctx) return true;
            db.prepare("DELETE FROM banners WHERE id = ?").run(bannerId);
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Deleted app banner", "banner", bannerId, bannerId);
            return sendJson(res, 200, { ok: true });
        }
    }

    if (pathname === "/api/admin/feedback" && req.method === "GET") {
        const ctx = requireAdmin(req, res, "dashboard:read");
        if (!ctx) return true;
        return sendJson(res, 200, { feedback: db.prepare("SELECT * FROM feedback_reports ORDER BY created_at DESC").all() });
    }

    if (pathname.startsWith("/api/admin/feedback/")) {
        const fbId = decodeURIComponent(pathname.replace("/api/admin/feedback/", ""));
        if (req.method === "PATCH") {
            const ctx = requireAdmin(req, res, "app:write");
            if (!ctx) return true;
            const existing = db.prepare("SELECT * FROM feedback_reports WHERE id = ?").get(fbId);
            if (!existing) return sendJson(res, 404, { error: "Report not found." });
            const body = await readJsonBody(req);
            const now = new Date().toISOString();
            db.prepare("UPDATE feedback_reports SET status = ?, admin_note = ?, updated_at = ? WHERE id = ?").run(
                body.status !== undefined ? String(body.status) : existing.status,
                body.adminNote !== undefined ? String(body.adminNote) : existing.admin_note,
                now,
                fbId
            );
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Reviewed report (" + (body.status || existing.status) + ")", "feedback", fbId, existing.subject);
            return sendJson(res, 200, { ok: true });
        }
        if (req.method === "DELETE") {
            const ctx = requireAdmin(req, res, "app:write");
            if (!ctx) return true;
            db.prepare("DELETE FROM feedback_reports WHERE id = ?").run(fbId);
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Deleted report", "feedback", fbId, fbId);
            return sendJson(res, 200, { ok: true });
        }
    }

    // ---------- EVENT SUBMISSIONS & COMMUNITY STORIES ----------
    if (pathname === "/api/admin/submissions" && req.method === "GET") {
        const ctx = requireAdmin(req, res, "dashboard:read");
        if (!ctx) return true;
        const rows = db.prepare("SELECT * FROM event_submissions ORDER BY created_at DESC").all().map(function (r) {
            let comms = [];
            try { comms = JSON.parse(r.communities_json || "[]"); } catch (e) {}
            return Object.assign({}, r, { communities: comms });
        });
        return sendJson(res, 200, { submissions: rows });
    }

    if (pathname.startsWith("/api/admin/submissions/")) {
        const subId = decodeURIComponent(pathname.replace("/api/admin/submissions/", ""));
        if (req.method === "PATCH") {
            const ctx = requireAdmin(req, res, "app:write");
            if (!ctx) return true;
            const existing = db.prepare("SELECT * FROM event_submissions WHERE id = ?").get(subId);
            if (!existing) return sendJson(res, 404, { error: "Submission not found." });
            const body = await readJsonBody(req);
            const nextStatus = ["approved", "rejected", "pending"].includes(body.status) ? body.status : existing.status;
            const now = new Date().toISOString();
            db.prepare("UPDATE event_submissions SET status = ?, admin_note = ?, reviewed_at = ? WHERE id = ?").run(
                nextStatus,
                body.adminNote !== undefined ? String(body.adminNote) : existing.admin_note,
                now,
                subId
            );

            // If approved for live publishing, add into festivals (non-destructive)
            if (nextStatus === "approved" && body.publish !== false) {
                const festId = "fest-sub-" + adminDb.createSlug(existing.event_name) + "-" + crypto.randomBytes(2).toString("hex");
                db.prepare(`
                    INSERT OR IGNORE INTO festivals (
                        id, slug, name, category_key, religion_group, communities_json, tagline, description, significance,
                        date_label, duration_label, organiser, status, verification_status, is_featured, is_popular, display_order, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'upcoming', 'verified', 0, 0, 50, ?)
                `).run(
                    festId,
                    adminDb.createSlug(existing.event_name + "-" + Date.now().toString().slice(-4)),
                    existing.event_name,
                    existing.category_key || "other",
                    existing.religion_group || "cultural",
                    existing.communities_json || "[]",
                    [existing.venue, existing.locality, existing.district].filter(Boolean).join(" • "),
                    existing.description || "",
                    existing.significance || "",
                    existing.date_label || "Schedule verified by SMART FEST Admin",
                    existing.duration_label || "",
                    existing.organiser || existing.submitted_by_name || "",
                    now
                );
            }
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Reviewed submission (" + nextStatus + ")", "submission", subId, existing.event_name);
            return sendJson(res, 200, { ok: true });
        }
        if (req.method === "DELETE") {
            const ctx = requireAdmin(req, res, "app:write");
            if (!ctx) return true;
            db.prepare("DELETE FROM event_submissions WHERE id = ?").run(subId);
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Deleted event submission", "submission", subId, subId);
            return sendJson(res, 200, { ok: true });
        }
    }

    if (pathname === "/api/admin/stories") {
        if (req.method === "GET") {
            const ctx = requireAdmin(req, res, "dashboard:read");
            if (!ctx) return true;
            return sendJson(res, 200, { stories: db.prepare("SELECT * FROM community_stories ORDER BY display_order ASC, created_at DESC").all() });
        }
        if (req.method === "POST") {
            const ctx = requireAdmin(req, res, "cms:write");
            if (!ctx) return true;
            const body = await readJsonBody(req);
            const title = String(body.title || "").trim();
            const msgBody = String(body.body || "").trim();
            if (!title || !msgBody) return sendJson(res, 400, { error: "Story title and content are required." });
            const now = new Date().toISOString();
            const id = "story-" + adminDb.createSlug(title) + "-" + crypto.randomBytes(2).toString("hex");
            db.prepare(`
                INSERT INTO community_stories (id, title, community_key, community_label, religion_group, summary, body, heritage_period, district_label, verified, display_order, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                id, title, String(body.communityKey || "other-communities"),
                String(body.communityLabel || "Tripura Community"),
                String(body.religionGroup || "cultural"),
                String(body.summary || ""), msgBody,
                String(body.heritagePeriod || ""), String(body.districtLabel || "Tripura"),
                body.verified !== false ? 1 : 0, Number(body.displayOrder || 20), now, now
            );
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Published community story", "story", id, title);
            return sendJson(res, 201, { ok: true });
        }
    }

    if (pathname.startsWith("/api/admin/stories/")) {
        const storyId = decodeURIComponent(pathname.replace("/api/admin/stories/", ""));
        if (req.method === "DELETE") {
            const ctx = requireAdmin(req, res, "cms:write");
            if (!ctx) return true;
            db.prepare("DELETE FROM community_stories WHERE id = ?").run(storyId);
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Deleted community story", "story", storyId, storyId);
            return sendJson(res, 200, { ok: true });
        }
    }

    // ---------- 8. ADMIN SETTINGS & ROLES ----------
    if (pathname === "/api/admin/settings/profile" && req.method === "PATCH") {
        const ctx = requireAdmin(req, res, "dashboard:read");
        if (!ctx) return true;
        try {
            const body = await readJsonBody(req);
            const nextName = String(body.name || "").trim();
            const nextEmail = String(body.email || "").trim().toLowerCase();
            if (nextName.length < 2) return sendJson(res, 400, { error: "Name must be at least 2 characters." });
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) return sendJson(res, 400, { error: "Valid email is required." });

            db.prepare("UPDATE admins SET name = ?, email = ? WHERE id = ?").run(nextName, nextEmail, ctx.admin.id);
            adminDb.logActivity("admin", ctx.admin.id, nextName, "Updated own admin profile", "admin", ctx.admin.id, nextEmail);
            return sendJson(res, 200, { ok: true, admin: adminDb.sanitizeAdmin(db.prepare("SELECT * FROM admins WHERE id = ?").get(ctx.admin.id)) });
        } catch (err) {
            return sendJson(res, 400, { error: err.message });
        }
    }

    if (pathname === "/api/admin/settings/password" && req.method === "POST") {
        const ctx = requireAdmin(req, res, "dashboard:read");
        if (!ctx) return true;
        try {
            const body = await readJsonBody(req);
            const row = db.prepare("SELECT * FROM admins WHERE id = ?").get(ctx.admin.id);
            if (!row || !adminDb.verifyPassword(body.currentPassword, row.password_salt, row.password_hash)) {
                return sendJson(res, 400, { error: "Current password is incorrect." });
            }
            const nextPw = String(body.newPassword || "");
            if (nextPw.length < 8) return sendJson(res, 400, { error: "New password must be at least 8 characters." });
            const { salt, hash } = adminDb.hashPassword(nextPw);
            db.prepare("UPDATE admins SET password_salt = ?, password_hash = ? WHERE id = ?").run(salt, hash, ctx.admin.id);
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Changed admin password", "admin", ctx.admin.id, "");
            return sendJson(res, 200, { ok: true, message: "Password updated successfully." });
        } catch (err) {
            return sendJson(res, 400, { error: err.message });
        }
    }

    if (pathname === "/api/admin/settings/admins") {
        if (req.method === "GET") {
            const ctx = requireAdmin(req, res, "settings:manage_admins");
            if (!ctx) return true;
            const list = db.prepare("SELECT * FROM admins ORDER BY created_at ASC").all().map(adminDb.sanitizeAdmin);
            return sendJson(res, 200, { admins: list, roles: adminDb.ROLE_PERMISSIONS });
        }
        if (req.method === "POST") {
            const ctx = requireAdmin(req, res, "settings:manage_admins");
            if (!ctx) return true;
            try {
                const body = await readJsonBody(req);
                const name = String(body.name || "").trim();
                const email = String(body.email || "").trim().toLowerCase();
                const role = adminDb.ROLE_PERMISSIONS[body.role] ? body.role : "editor";
                const pw = String(body.password || "");
                if (name.length < 2) return sendJson(res, 400, { error: "Name must be at least 2 characters." });
                if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return sendJson(res, 400, { error: "Valid email is required." });
                if (pw.length < 8) return sendJson(res, 400, { error: "Password must be at least 8 characters." });
                const { salt, hash } = adminDb.hashPassword(pw);
                const id = "adm_" + Date.now() + "_" + crypto.randomBytes(2).toString("hex");
                const now = new Date().toISOString();
                db.prepare("INSERT INTO admins (id, email, name, role, password_salt, password_hash, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?)").run(id, email, name, role, salt, hash, now);
                adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Added admin user (" + role + ")", "admin", id, email);
                return sendJson(res, 201, { ok: true, admin: adminDb.sanitizeAdmin(db.prepare("SELECT * FROM admins WHERE id = ?").get(id)) });
            } catch (err) {
                return sendJson(res, 400, { error: err.message });
            }
        }
    }

    if (pathname.startsWith("/api/admin/settings/admins/")) {
        const targetId = decodeURIComponent(pathname.replace("/api/admin/settings/admins/", ""));
        if (req.method === "PATCH") {
            const ctx = requireAdmin(req, res, "settings:manage_admins");
            if (!ctx) return true;
            const existing = db.prepare("SELECT * FROM admins WHERE id = ?").get(targetId);
            if (!existing) return sendJson(res, 404, { error: "Admin account not found." });
            const body = await readJsonBody(req);
            const nextRole = body.role && adminDb.ROLE_PERMISSIONS[body.role] ? body.role : existing.role;
            const nextStatus = body.status === "disabled" && targetId !== ctx.admin.id ? "disabled" : (body.status === "active" ? "active" : existing.status);
            db.prepare("UPDATE admins SET role = ?, status = ? WHERE id = ?").run(nextRole, nextStatus, targetId);
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Updated admin role/status", "admin", targetId, nextRole + " / " + nextStatus);
            return sendJson(res, 200, { ok: true });
        }
        if (req.method === "DELETE") {
            const ctx = requireAdmin(req, res, "settings:manage_admins");
            if (!ctx) return true;
            if (targetId === ctx.admin.id) return sendJson(res, 400, { error: "You cannot delete your own active account." });
            db.prepare("DELETE FROM admins WHERE id = ?").run(targetId);
            adminDb.logActivity("admin", ctx.admin.id, ctx.admin.name, "Deleted admin user", "admin", targetId, targetId);
            return sendJson(res, 200, { ok: true });
        }
    }

    return false;
}

module.exports = {
    handlePublicAndTelemetry: handlePublicAndTelemetry,
    handleAdminRoutes: handleAdminRoutes
};
