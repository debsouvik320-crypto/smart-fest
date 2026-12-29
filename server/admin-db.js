const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");

const PANDAL_BUNDLE = require("../www/js/pandal-data.js");

const DATA_DIR = process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : path.join(__dirname, "data");
const DB_PATH = path.join(DATA_DIR, "smartfest.db");
const SECRET_PATH = path.join(DATA_DIR, ".session-secret");
const UPLOADS_DIR = process.env.UPLOADS_DIR
    ? path.resolve(process.env.UPLOADS_DIR)
    : path.join(__dirname, "..", "www", "uploads");

const ROLE_PERMISSIONS = {
    super_admin: {
        label: "Super Admin",
        capabilities: [
            "dashboard:read",
            "festivals:write",
            "pandals:write",
            "users:write",
            "cms:write",
            "itineraries:write",
            "app:write",
            "settings:manage_admins",
            "upload:write"
        ]
    },
    moderator: {
        label: "Moderator",
        capabilities: [
            "dashboard:read",
            "festivals:write",
            "pandals:write",
            "users:write",
            "cms:write",
            "itineraries:write",
            "app:write",
            "upload:write"
        ]
    },
    editor: {
        label: "Content Editor",
        capabilities: [
            "dashboard:read",
            "festivals:write",
            "pandals:write",
            "cms:write",
            "app:write",
            "upload:write"
        ]
    }
};

let dbInstance = null;
let sessionSecretCache = null;

function ensureDirectories() {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

function getSessionSecret() {
    if (sessionSecretCache) return sessionSecretCache;
    if (process.env.ADMIN_SESSION_SECRET && process.env.ADMIN_SESSION_SECRET.length >= 16) {
        sessionSecretCache = process.env.ADMIN_SESSION_SECRET;
        return sessionSecretCache;
    }
    ensureDirectories();
    if (fs.existsSync(SECRET_PATH)) {
        const saved = fs.readFileSync(SECRET_PATH, "utf8").trim();
        if (saved.length >= 32) {
            sessionSecretCache = saved;
            return sessionSecretCache;
        }
    }
    const generated = crypto.randomBytes(48).toString("hex");
    fs.writeFileSync(SECRET_PATH, generated, { encoding: "utf8", mode: 0o600 });
    sessionSecretCache = generated;
    return sessionSecretCache;
}

function hashPassword(password, saltHex) {
    const salt = saltHex || crypto.randomBytes(16).toString("hex");
    const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
    return { salt: salt, hash: derived };
}

function verifyPassword(password, saltHex, expectedHashHex) {
    try {
        const derived = crypto.scryptSync(String(password), saltHex, 64);
        const expected = Buffer.from(expectedHashHex, "hex");
        if (derived.length !== expected.length) return false;
        return crypto.timingSafeEqual(derived, expected);
    } catch (e) {
        return false;
    }
}

function signToken(rawToken) {
    return crypto
        .createHmac("sha256", getSessionSecret())
        .update(rawToken)
        .digest("hex");
}

function hashToken(rawToken) {
    return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function getDb() {
    if (dbInstance) return dbInstance;
    ensureDirectories();
    const db = new DatabaseSync(DB_PATH);
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA foreign_keys = ON;");
    initSchema(db);
    migrateSchema(db);
    seedInitialData(db);
    backfillVerifiedCommunities(db);
    dbInstance = db;
    return db;
}

function normalizeCommunities(input) {
    const valid = (PANDAL_BUNDLE && PANDAL_BUNDLE.COMMUNITY_MAP) || {};
    const rawList = Array.isArray(input) ? input : [];
    const out = [];
    rawList.forEach(function (item) {
        const key = String(item || "").trim().toLowerCase();
        if (key && valid[key] && out.indexOf(key) < 0) out.push(key);
    });
    return out;
}

function parseCommunitiesJson(raw) {
    try {
        const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
        return normalizeCommunities(parsed);
    } catch (e) {
        return [];
    }
}

function labelsForCommunities(keys) {
    const map = (PANDAL_BUNDLE && PANDAL_BUNDLE.COMMUNITY_MAP) || {};
    return (keys || []).map(function (k) {
        return map[k] ? map[k].label : k;
    });
}

function ensureColumn(db, tableName, colName, colDef) {
    const cols = db.prepare("PRAGMA table_info(" + tableName + ")").all();
    const hasCol = cols.some(function (c) { return c.name === colName; });
    if (!hasCol) {
        db.exec("ALTER TABLE " + tableName + " ADD COLUMN " + colName + " " + colDef);
    }
}

function migrateSchema(db) {
    ensureColumn(db, "festivals", "communities_json", "TEXT NOT NULL DEFAULT '[]'");
    ensureColumn(db, "festivals", "religion_group", "TEXT NOT NULL DEFAULT 'hindu'");
    ensureColumn(db, "festivals", "date_label", "TEXT DEFAULT ''");
    ensureColumn(db, "festivals", "duration_label", "TEXT DEFAULT ''");
    ensureColumn(db, "festivals", "significance", "TEXT DEFAULT ''");
    ensureColumn(db, "festivals", "organiser", "TEXT DEFAULT ''");
    ensureColumn(db, "festivals", "is_popular", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn(db, "festivals", "verification_status", "TEXT NOT NULL DEFAULT 'verified'");

    ensureColumn(db, "pandals", "communities_json", "TEXT NOT NULL DEFAULT '[]'");
    ensureColumn(db, "pandals", "religion_group", "TEXT NOT NULL DEFAULT 'hindu'");
    ensureColumn(db, "pandals", "date_label", "TEXT DEFAULT ''");
    ensureColumn(db, "pandals", "duration_label", "TEXT DEFAULT ''");
    ensureColumn(db, "pandals", "significance", "TEXT DEFAULT ''");
    ensureColumn(db, "pandals", "organiser", "TEXT DEFAULT ''");
    ensureColumn(db, "pandals", "is_popular", "INTEGER NOT NULL DEFAULT 0");
}

function backfillVerifiedCommunities(db) {
    // Non-destructively map verified seed events whose communities_json is empty
    const fests = db.prepare("SELECT id, category_key, communities_json, religion_group FROM festivals").all();
    const updFest = db.prepare("UPDATE festivals SET communities_json = ?, religion_group = ? WHERE id = ?");
    const hinduFestCats = new Set(["durga", "kali", "jagadhatri", "saraswati", "lakshmi", "vishwakarma", "ganesh", "kartik"]);
    fests.forEach(function (f) {
        if (f.communities_json && f.communities_json !== "[]") return;
        if (hinduFestCats.has(f.category_key)) {
            updFest.run(JSON.stringify(["hindu"]), "hindu", f.id);
        }
    });

    if (PANDAL_BUNDLE && Array.isArray(PANDAL_BUNDLE.SMART_FEST_PANDALS)) {
        const seedById = {};
        PANDAL_BUNDLE.SMART_FEST_PANDALS.forEach(function (p) {
            seedById[p.id] = p;
        });
        const pandalRows = db.prepare("SELECT id, communities_json, religion_group FROM pandals").all();
        const updPandal = db.prepare("UPDATE pandals SET communities_json = ?, religion_group = ?, significance = COALESCE(NULLIF(significance,''), ?), is_popular = CASE WHEN is_popular = 0 THEN ? ELSE is_popular END WHERE id = ?");
        pandalRows.forEach(function (row) {
            const seed = seedById[row.id];
            if (!seed) return;
            const nextCommJson = (row.communities_json && row.communities_json !== "[]")
                ? row.communities_json
                : (Array.isArray(seed.communities) ? JSON.stringify(seed.communities) : "[]");
            updPandal.run(nextCommJson, seed.religionGroup || row.religion_group || "hindu", seed.significance || "", seed.isPopular ? 1 : 0, row.id);
        });
    }
}

function initSchema(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS admins (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'super_admin',
            password_salt TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'active',
            created_at TEXT NOT NULL,
            last_login_at TEXT
        );

        CREATE TABLE IF NOT EXISTS admin_sessions (
            token_hash TEXT PRIMARY KEY,
            admin_id TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            created_at TEXT NOT NULL,
            user_agent TEXT,
            FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS categories (
            key TEXT PRIMARY KEY,
            label TEXT NOT NULL,
            icon TEXT NOT NULL DEFAULT '卐',
            description TEXT DEFAULT '',
            display_order INTEGER NOT NULL DEFAULT 0,
            is_active INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS festivals (
            id TEXT PRIMARY KEY,
            slug TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            category_key TEXT NOT NULL DEFAULT 'other',
            tagline TEXT DEFAULT '',
            description TEXT DEFAULT '',
            start_date TEXT DEFAULT '',
            end_date TEXT DEFAULT '',
            target_iso TEXT DEFAULT '',
            timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
            status TEXT NOT NULL DEFAULT 'upcoming',
            is_featured INTEGER NOT NULL DEFAULT 0,
            image_url TEXT DEFAULT '',
            display_order INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS pandals (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            region TEXT NOT NULL DEFAULT 'agartala',
            region_label TEXT NOT NULL DEFAULT 'Agartala',
            district TEXT NOT NULL DEFAULT 'west-tripura',
            district_label TEXT NOT NULL DEFAULT 'West Tripura',
            locality TEXT DEFAULT '',
            pin_code TEXT,
            type TEXT NOT NULL DEFAULT 'durga',
            category_label TEXT NOT NULL DEFAULT 'Durga Puja',
            category_icon TEXT NOT NULL DEFAULT '卐',
            opening_info TEXT DEFAULT '',
            loc TEXT NOT NULL DEFAULT '',
            address TEXT NOT NULL DEFAULT '',
            map_query TEXT DEFAULT '',
            lat REAL NOT NULL,
            lng REAL NOT NULL,
            google_maps_url TEXT DEFAULT '',
            contact_number TEXT,
            contact_note TEXT,
            description TEXT DEFAULT '',
            photo_url TEXT DEFAULT '',
            verification_status TEXT NOT NULL DEFAULT 'verified',
            is_featured INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS users (
            uid TEXT PRIMARY KEY,
            name TEXT NOT NULL DEFAULT 'SMART FEST Explorer',
            email TEXT DEFAULT '',
            phone TEXT DEFAULT '',
            auth_provider TEXT NOT NULL DEFAULT 'email-password',
            is_guest INTEGER NOT NULL DEFAULT 0,
            email_verified INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'active',
            saved_address TEXT DEFAULT '',
            login_count INTEGER NOT NULL DEFAULT 1,
            trip_count INTEGER NOT NULL DEFAULT 0,
            last_seen_at TEXT NOT NULL,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS itineraries (
            id TEXT PRIMARY KEY,
            user_uid TEXT DEFAULT '',
            user_name TEXT DEFAULT 'Explorer',
            user_email TEXT DEFAULT '',
            is_guest INTEGER NOT NULL DEFAULT 0,
            title TEXT NOT NULL,
            travel_mode TEXT NOT NULL DEFAULT 'DRIVE',
            origin_label TEXT DEFAULT '',
            stops_json TEXT NOT NULL DEFAULT '[]',
            stop_count INTEGER NOT NULL DEFAULT 0,
            total_distance_km REAL NOT NULL DEFAULT 0,
            total_duration_min REAL NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'active',
            notes TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS cms_settings (
            key TEXT PRIMARY KEY,
            value_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS announcements (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            body TEXT NOT NULL,
            type TEXT NOT NULL DEFAULT 'info',
            priority TEXT NOT NULL DEFAULT 'normal',
            is_active INTEGER NOT NULL DEFAULT 1,
            push_notification INTEGER NOT NULL DEFAULT 0,
            target_page TEXT NOT NULL DEFAULT 'all',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS banners (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            subtitle TEXT DEFAULT '',
            badge_text TEXT DEFAULT 'SMART FEST',
            cta_label TEXT DEFAULT 'Explore Now',
            cta_link TEXT DEFAULT 'explore.html',
            image_url TEXT DEFAULT '',
            is_active INTEGER NOT NULL DEFAULT 1,
            display_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS feedback_reports (
            id TEXT PRIMARY KEY,
            user_uid TEXT DEFAULT '',
            user_name TEXT DEFAULT 'Visitor',
            user_email TEXT DEFAULT '',
            category TEXT NOT NULL DEFAULT 'feedback',
            subject TEXT NOT NULL,
            message TEXT NOT NULL,
            pandal_id TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'open',
            admin_note TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS activity_logs (
            id TEXT PRIMARY KEY,
            actor_type TEXT NOT NULL DEFAULT 'system',
            actor_id TEXT DEFAULT '',
            actor_name TEXT NOT NULL DEFAULT 'System',
            action TEXT NOT NULL,
            target_type TEXT DEFAULT '',
            target_id TEXT DEFAULT '',
            details TEXT DEFAULT '',
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS community_stories (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            community_key TEXT NOT NULL DEFAULT 'other-communities',
            community_label TEXT NOT NULL DEFAULT 'Tripura Heritage',
            religion_group TEXT NOT NULL DEFAULT 'cultural',
            summary TEXT DEFAULT '',
            body TEXT NOT NULL,
            heritage_period TEXT DEFAULT '',
            district_label TEXT DEFAULT 'Across Tripura',
            verified INTEGER NOT NULL DEFAULT 1,
            display_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS event_submissions (
            id TEXT PRIMARY KEY,
            submitted_by_uid TEXT DEFAULT '',
            submitted_by_name TEXT DEFAULT 'Community Contributor',
            submitted_by_email TEXT DEFAULT '',
            event_name TEXT NOT NULL,
            religion_group TEXT NOT NULL DEFAULT 'cultural',
            category_key TEXT NOT NULL DEFAULT 'other',
            communities_json TEXT NOT NULL DEFAULT '[]',
            district TEXT NOT NULL DEFAULT 'west-tripura',
            locality TEXT DEFAULT '',
            venue TEXT DEFAULT '',
            address TEXT DEFAULT '',
            date_label TEXT DEFAULT '',
            duration_label TEXT DEFAULT '',
            description TEXT DEFAULT '',
            significance TEXT DEFAULT '',
            organiser TEXT DEFAULT '',
            contact_info TEXT DEFAULT '',
            google_maps_url TEXT DEFAULT '',
            lat REAL,
            lng REAL,
            status TEXT NOT NULL DEFAULT 'pending',
            admin_note TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            reviewed_at TEXT
        );
    `);
}

function logActivity(actorType, actorId, actorName, action, targetType, targetId, details) {
    try {
        const db = getDb();
        const id = "act_" + Date.now() + "_" + crypto.randomBytes(4).toString("hex");
        db.prepare(`
            INSERT INTO activity_logs (id, actor_type, actor_id, actor_name, action, target_type, target_id, details, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            id,
            actorType || "system",
            actorId || "",
            actorName || "System",
            action,
            targetType || "",
            targetId || "",
            details ? String(details).slice(0, 500) : "",
            new Date().toISOString()
        );
    } catch (e) {
        // Non-fatal logging
    }
}

function seedInitialData(db) {
    const now = new Date().toISOString();

    // Seed optional bootstrap admin from .env only when zero admins exist
    const adminCount = db.prepare("SELECT COUNT(*) AS cnt FROM admins").get().cnt;
    if (adminCount === 0 && process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
        const email = String(process.env.ADMIN_EMAIL).trim().toLowerCase();
        const pw = String(process.env.ADMIN_PASSWORD);
        if (email && pw.length >= 6) {
            const { salt, hash } = hashPassword(pw);
            db.prepare(`
                INSERT INTO admins (id, email, name, role, password_salt, password_hash, status, created_at)
                VALUES (?, ?, ?, 'super_admin', ?, ?, 'active', ?)
            `).run("adm_root", email, process.env.ADMIN_NAME || "SMART FEST Super Admin", salt, hash, now);
        }
    }

    // Seed inclusive categories non-destructively from pandal-data.js
    const sourceCats = (PANDAL_BUNDLE && (PANDAL_BUNDLE.EVENT_CATEGORIES || PANDAL_BUNDLE.PUJA_CATEGORIES)) || {};
    const insertCat = db.prepare(`
        INSERT OR IGNORE INTO categories (key, label, icon, description, display_order, is_active, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, ?)
    `);
    Object.keys(sourceCats).forEach(function (key, idx) {
        const meta = sourceCats[key];
        insertCat.run(
            key,
            meta.label || key,
            key === "durga" ? "卐" : (meta.icon || "🎊"),
            "Inclusive " + (meta.label || key) + " celebrations across Tripura",
            idx + 1,
            now
        );
    });

    // Seed festivals non-destructively (matching existing countdowns & main Tripura festivals)
    const festCount = db.prepare("SELECT COUNT(*) AS cnt FROM festivals").get().cnt;
    if (festCount === 0) {
        const defaults = [
            {
                id: "fest-durga-puja",
                slug: "durga-puja-2026",
                name: "Durga Puja 2026",
                category_key: "durga",
                tagline: "Tripura's Grandest Sharadotsav Celebration",
                description: "Explore major Agartala and district-wide community Durga Puja pandals with live routes and darshan timings.",
                start_date: "2026-10-17",
                end_date: "2026-10-21",
                target_iso: "2026-10-17T06:00:00+05:30",
                status: "active",
                is_featured: 1,
                display_order: 1
            },
            {
                id: "fest-kali-puja-2027",
                slug: "kali-puja-2027",
                name: "Kali Puja 2027",
                category_key: "kali",
                tagline: "28 October 2027 • 11:39 PM IST",
                description: "Shyama Puja and Deepavali night festival featuring Tripurasundari Temple, Udaipur, and Agartala mandaps.",
                start_date: "2027-10-28",
                end_date: "2027-10-29",
                target_iso: "2027-10-28T23:39:00+05:30",
                status: "upcoming",
                is_featured: 1,
                display_order: 2
            },
            {
                id: "fest-jagadhatri-puja",
                slug: "jagadhatri-puja",
                name: "Jagadhatri Puja",
                category_key: "jagadhatri",
                tagline: "Traditional Autumn Worship Across Tripura",
                description: "Community Jagadhatri Puja pandals across West Tripura, Unakoti, and North Tripura.",
                start_date: "2026-11-18",
                end_date: "2026-11-20",
                target_iso: "2026-11-18T08:00:00+05:30",
                status: "upcoming",
                is_featured: 1,
                display_order: 3
            },
            {
                id: "fest-saraswati-puja",
                slug: "saraswati-puja",
                name: "Saraswati Puja",
                category_key: "saraswati",
                tagline: "Vasant Panchami Knowledge & Arts Festival",
                description: "Educational campuses, clubs, and neighborhood Vasant Panchami Saraswati Puja celebrations.",
                start_date: "2027-02-11",
                end_date: "2027-02-12",
                target_iso: "2027-02-11T08:00:00+05:30",
                status: "upcoming",
                is_featured: 0,
                display_order: 4
            },
            {
                id: "fest-lakshmi-puja",
                slug: "lakshmi-puja",
                name: "Kojagari Lakshmi Puja",
                category_key: "lakshmi",
                tagline: "Prosperity & Traditional Alpana Night",
                description: "Full moon Kojagari Lakshmi Puja across Tripura communities and temples.",
                start_date: "2026-10-25",
                end_date: "2026-10-26",
                target_iso: "2026-10-25T18:30:00+05:30",
                status: "upcoming",
                is_featured: 0,
                display_order: 5
            }
        ];
        const insertFest = db.prepare(`
            INSERT INTO festivals (id, slug, name, category_key, tagline, description, start_date, end_date, target_iso, timezone, status, is_featured, image_url, display_order, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Asia/Kolkata', ?, ?, '', ?, ?)
        `);
        defaults.forEach(function (f) {
            insertFest.run(f.id, f.slug, f.name, f.category_key, f.tagline, f.description, f.start_date, f.end_date, f.target_iso, f.status, f.is_featured, f.display_order, now);
        });
    }

    // Non-destructively ensure multi-community, indigenous & cultural festivals exist alongside Hindu Puja festivals
    const multiCommunityFestivals = [
        {
            id: "fest-kharchi-puja",
            slug: "kharchi-puja",
            name: "Kharchi Puja (Chaturdasha Devata)",
            category_key: "kharchi-puja",
            religion_group: "indigenous",
            communities: ["hindu", "tripuri"],
            tagline: "Traditional Week-Long Heritage Festival at Old Agartala",
            description: "Historic royal and Tripuri traditional worship of the Fourteen Deities at Chaturdasha Devata Bari, Puran Habeli, Old Agartala.",
            significance: "Celebrates Tripura's royal spiritual heritage with state fairs, cultural performances, and devotees across communities.",
            date_label: "Annual • Ashadha Shukla Ashtami (July seasonal window)",
            duration_label: "7 Days",
            organiser: "Chaturdasha Devata Bari & State Heritage Precinct, Old Agartala",
            status: "upcoming",
            is_featured: 1,
            is_popular: 1,
            verification_status: "verified",
            display_order: 6
        },
        {
            id: "fest-garia-puja",
            slug: "garia-puja",
            name: "Garia Puja",
            category_key: "garia-puja",
            religion_group: "indigenous",
            communities: ["tripuri", "jamatia", "reang-bru", "noatia"],
            tagline: "Traditional Spring Harvest & Bamboo Shrine Celebration",
            description: "Sacred seven-day traditional celebration of Baba Garia welcoming harvest prosperity, music, and community bonding.",
            significance: "Observed primarily by Tripuri, Jamatia, Reang/Bru, and Noatia communities with traditional Garia dance and bamboo symbolism.",
            date_label: "Chaitra Sankranti to 7th Baisakh (Mid-April)",
            duration_label: "7 Days",
            organiser: "Indigenous Community Committees across Tripura",
            status: "upcoming",
            is_featured: 1,
            is_popular: 1,
            verification_status: "verified",
            display_order: 7
        },
        {
            id: "fest-ker-puja",
            slug: "ker-puja",
            name: "Ker Puja",
            category_key: "ker-puja",
            religion_group: "indigenous",
            communities: ["tripuri", "hindu"],
            tagline: "Traditional Protective Heritage Ritual Following Kharchi Puja",
            description: "Observed two weeks after Kharchi Puja within Agartala's traditional palace precinct for wellbeing and protection.",
            significance: "An enduring Tripuri state ritual led by traditional priests (Chantai) preserving ancient royal custom.",
            date_label: "Two weeks after Kharchi Puja (Late July / August)",
            duration_label: "1 Day",
            organiser: "Ujjayanta / Chaturdasha Traditional Priests",
            status: "upcoming",
            is_featured: 0,
            is_popular: 1,
            verification_status: "verified",
            display_order: 8
        },
        {
            id: "fest-bizu",
            slug: "chakma-bizu-festival",
            name: "Bizu Festival",
            category_key: "bizu",
            religion_group: "indigenous",
            communities: ["chakma", "buddhist"],
            tagline: "Chakma Traditional New Year & Phul Bizu",
            description: "Joyous Chakma new-year celebration comprising Phul Bizu (flower offerings by rivers), Mul Bizu, and Gojzepojze.",
            significance: "Celebrates harmony with nature, elders' blessings, traditional Pazan cuisine, and cultural gatherings.",
            date_label: "Mid-April (Chaitra Sankranti / Bengali New Year)",
            duration_label: "3 Days",
            organiser: "Chakma Cultural Committees (Unakoti, Dhalai & North Tripura)",
            status: "upcoming",
            is_featured: 1,
            is_popular: 1,
            verification_status: "verified",
            display_order: 9
        },
        {
            id: "fest-sangrai",
            slug: "mog-sangrai-festival",
            name: "Sangrai Festival",
            category_key: "sangrai",
            religion_group: "indigenous",
            communities: ["mog", "buddhist"],
            tagline: "Mog Traditional Water Festival & Cultural Procession",
            description: "Vibrant New Year celebration of the Mog community in South Tripura featuring ceremonial water sprinkling and folk dances.",
            significance: "Symbolizes purification, goodwill, and community unity across Sabroom, Santirbazar, and Manubankul.",
            date_label: "April 13 – 15 (Chaitra Sankranti Cycle)",
            duration_label: "3 Days",
            organiser: "Mog Community Cultural Forums, South Tripura",
            status: "upcoming",
            is_featured: 1,
            is_popular: 1,
            verification_status: "verified",
            display_order: 10
        },
        {
            id: "fest-hojagiri",
            slug: "hojagiri-celebration",
            name: "Hojagiri Cultural Celebration",
            category_key: "hojagiri",
            religion_group: "indigenous",
            communities: ["reang-bru"],
            tagline: "Reang / Bru Folk Dance & Harvest Tradition",
            description: "Renowned acrobatic balancing folk tradition performed during post-harvest festivals, weddings, and state cultural showcases.",
            significance: "Showcases the artistic heritage of the Reang (Bru) community with bamboo, sumui flute, and khamb percussion.",
            date_label: "Autumn Harvest & Tripura Cultural Events (Pending local venue dates)",
            duration_label: "Seasonal",
            organiser: "Reang / Bru Cultural Troupes & District Stage Events",
            status: "upcoming",
            is_featured: 0,
            is_popular: 1,
            verification_status: "sample_pending",
            display_order: 11
        },
        {
            id: "fest-buddha-purnima",
            slug: "buddha-purnima-tripura",
            name: "Buddha Purnima (Vesak)",
            category_key: "buddha-purnima",
            religion_group: "buddhist",
            communities: ["buddhist", "chakma", "mog"],
            tagline: "Vihara Prayers, Lantern Processions & Peace Gatherings",
            description: "Sacred commemoration of Lord Buddha's birth, enlightenment, and Mahaparinirvana at Venuban Vihara and district monasteries.",
            significance: "Brings together Buddhist devotees, Chakma and Mog communities across Kunjaban (Agartala) and South/North Tripura.",
            date_label: "Vaisakha Full Moon (May • Date varies by lunar calendar)",
            duration_label: "1 Day",
            organiser: "Buddhist Viharas & Monastery Committees",
            status: "upcoming",
            is_featured: 1,
            is_popular: 1,
            verification_status: "sample_pending",
            display_order: 12
        },
        {
            id: "fest-eid-ul-fitr",
            slug: "eid-ul-fitr-tripura",
            name: "Eid-ul-Fitr",
            category_key: "eid-ul-fitr",
            religion_group: "muslim",
            communities: ["muslim"],
            tagline: "Festival of Joy, Eidgah Prayers & Community Feasts",
            description: "Celebrated across Agartala, Sonamura, Udaipur, Dharmanagar, and Kailashahar marking the culmination of Ramadan.",
            significance: "Morning congregational prayers, charity (Zakat-ul-Fitr), hospitality, and visiting friends and neighbors.",
            date_label: "Lunar Hijri Calendar (Shawwal 1 • Local moon-sighting date pending)",
            duration_label: "1–3 Days",
            organiser: "Local Mosque & Eidgah Committees",
            status: "upcoming",
            is_featured: 1,
            is_popular: 1,
            verification_status: "sample_pending",
            display_order: 13
        },
        {
            id: "fest-eid-ul-adha",
            slug: "eid-ul-adha-tripura",
            name: "Eid-ul-Adha",
            category_key: "eid-ul-adha",
            religion_group: "muslim",
            communities: ["muslim"],
            tagline: "Community Prayers, Sharing & Devotion",
            description: "Observed by Muslim communities across all 8 districts of Tripura with Eidgah prayers and charitable sharing.",
            significance: "Honors devotion, generosity, and neighborhood solidarity.",
            date_label: "Lunar Hijri Calendar (Dhul Hijjah 10 • Local moon-sighting date pending)",
            duration_label: "3 Days",
            organiser: "Local Mosque & Eidgah Committees",
            status: "upcoming",
            is_featured: 0,
            is_popular: 0,
            verification_status: "sample_pending",
            display_order: 14
        },
        {
            id: "fest-christmas",
            slug: "christmas-tripura",
            name: "Christmas & Carol Celebrations",
            category_key: "christmas",
            religion_group: "christian",
            communities: ["christian", "mizo", "kuki", "garo", "khasi", "halam"],
            tagline: "Midnight Services, Choir Carols & Illuminated Churches",
            description: "Celebrated warmly across Mariamnagar (Agartala), Jampui Hills, Longtharai Valley, and churches statewide.",
            significance: "Marks peace, community carol singing, charity, and illuminated church gatherings.",
            date_label: "25 December (Annual Fixed Date • Christmas Eve 24 Dec)",
            duration_label: "2 Days",
            organiser: "Local Church Parishes & Christian Fellowships",
            status: "upcoming",
            is_featured: 1,
            is_popular: 1,
            verification_status: "verified",
            display_order: 15
        },
        {
            id: "fest-easter",
            slug: "easter-tripura",
            name: "Easter & Good Friday Observances",
            category_key: "easter",
            religion_group: "christian",
            communities: ["christian"],
            tagline: "Spring Church Services & Easter Sunrise Gatherings",
            description: "Community worship, choir hymns, and Easter morning services hosted by Christian parishes across Tripura.",
            significance: "Central Christian celebration of hope, renewal, and fellowship.",
            date_label: "Annual Spring Sunday (March/April • Date varies yearly)",
            duration_label: "3 Days (Good Friday – Easter)",
            organiser: "Local Churches Across Tripura",
            status: "upcoming",
            is_featured: 0,
            is_popular: 0,
            verification_status: "sample_pending",
            display_order: 16
        },
        {
            id: "fest-neermahal-cultural",
            slug: "neermahal-cultural-festival",
            name: "Neermahal Water Palace Festival",
            category_key: "tourism-festival",
            religion_group: "cultural",
            communities: [],
            tagline: "Rudrasagar Boat Races, Folk Arts & Cultural Showcase",
            description: "Public cultural tourism festival at Rudrasagar Lake featuring boat races, folk dance, and local craft stalls.",
            significance: "Open public celebration uniting artists, visitors, and communities across Sepahijala and Tripura.",
            date_label: "Seasonal Tourism Schedule (Local confirmation pending)",
            duration_label: "2–3 Days",
            organiser: "Tripura Tourism & Local Fair Committees",
            status: "upcoming",
            is_featured: 0,
            is_popular: 1,
            verification_status: "sample_pending",
            display_order: 17
        }
    ];

    const upsertMultiFest = db.prepare(`
        INSERT OR IGNORE INTO festivals (
            id, slug, name, category_key, religion_group, communities_json, tagline, description, significance,
            date_label, duration_label, organiser, status, is_featured, is_popular, verification_status, display_order, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    multiCommunityFestivals.forEach(function (mf) {
        upsertMultiFest.run(
            mf.id, mf.slug, mf.name, mf.category_key, mf.religion_group,
            JSON.stringify(mf.communities || []), mf.tagline, mf.description, mf.significance,
            mf.date_label, mf.duration_label, mf.organiser, mf.status,
            mf.is_featured, mf.is_popular, mf.verification_status, mf.display_order, now
        );
    });

    // Seed verified Community Stories if empty
    const storyCount = db.prepare("SELECT COUNT(*) AS cnt FROM community_stories").get().cnt;
    if (storyCount === 0) {
        const defaultStories = [
            {
                id: "story-kharchi-puja",
                title: "Kharchi Puja & The Fourteen Deities",
                community_key: "tripuri",
                community_label: "Tripuri & Hindu",
                religion_group: "indigenous",
                summary: "Centuries-old Tripuri and Hindu royal tradition in Old Agartala celebrating renewal and community harmony.",
                body: "Kharchi Puja, observed at the Chaturdasha Devata Temple in Old Agartala (Puran Habeli), honours fourteen revered deities led by traditional Chantai priests. Devotees from Tripuri, Hindu, and neighbouring communities gather for week-long rituals, cultural performances, and bustling craft fairs.",
                heritage_period: "Ashadha (July)",
                district_label: "West Tripura",
                display_order: 1
            },
            {
                id: "story-garia-puja",
                title: "Garia Puja — Harvest Blessing & Unity",
                community_key: "tripuri",
                community_label: "Tripuri, Jamatia, Reang/Bru & Noatia",
                religion_group: "indigenous",
                summary: "Indigenous seven-day spring festival offering bamboo tributes, folk music, and dances for prosperous harvests.",
                body: "Celebrated across Tripura from Chaitra Sankranti into Baisakh, Garia Puja revolves around the sacred bamboo emblem symbolizing Baba Garia. Families and village youth gather with traditional drum rhythms and folk dances, welcoming wellbeing and abundance before the monsoon sowing season.",
                heritage_period: "Mid-April",
                district_label: "Across Tripura",
                display_order: 2
            },
            {
                id: "story-hojagiri",
                title: "Hojagiri Heritage of the Reang (Bru) Community",
                community_key: "reang-bru",
                community_label: "Reang / Bru",
                religion_group: "indigenous",
                summary: "Iconic balancing folk art accompanied by bamboo flute and khamb drums celebrating harvest gratitude.",
                body: "Hojagiri is a celebrated folk tradition of Tripura's Reang (Bru) community. Dancers perform poised movements balanced atop earthen pitchers while musicians play traditional sumui flutes and cymbals, expressing gratitude after the jhum harvest.",
                heritage_period: "Autumn & Cultural Festivals",
                district_label: "Dhalai & North Tripura",
                display_order: 3
            },
            {
                id: "story-bizu-sangrai",
                title: "Bizu & Sangrai — Spring New Year in Tripura",
                community_key: "chakma",
                community_label: "Chakma & Mog",
                religion_group: "indigenous",
                summary: "Floral river offerings during Chakma Bizu and joyous water blessings during Mog Sangrai.",
                body: "Every mid-April, Tripura's Chakma community welcomes the New Year with Phul Bizu flower offerings, community feasts featuring multi-herb Pazan, and elders' blessings, while the Mog community celebrates Sangrai with ceremonial water sprinkling, Buddhist vihara prayers, and cultural processions.",
                heritage_period: "April 13 – 15",
                district_label: "Unakoti, Dhalai & South Tripura",
                display_order: 4
            },
            {
                id: "story-buddhist-pilak",
                title: "Pilak & Venuban Vihara Buddhist Legacy",
                community_key: "buddhist",
                community_label: "Buddhist & Hindu",
                religion_group: "buddhist",
                summary: "Ancient 8th–12th century terracotta archaeology at Pilak and peaceful Buddha Purnima prayers at Agartala.",
                body: "South Tripura's Pilak preserves remarkable 8th–12th century stone and terracotta sculptures reflecting centuries of Buddhist and Hindu coexistence. In Agartala, Kunjaban's Venuban Vihara remains a serene gathering point for Buddha Purnima lamps and prayers.",
                heritage_period: "Vaisakha (May)",
                district_label: "South & West Tripura",
                display_order: 5
            },
            {
                id: "story-eid-christmas",
                title: "Eid, Christmas & Shared Civic Celebrations",
                community_key: "christian",
                community_label: "Muslim & Christian Communities",
                religion_group: "cultural",
                summary: "Carols across Jampui Hills & Mariamnagar and Eid-ul-Fitr hospitality across Tripura's towns.",
                body: "From historic Mariamnagar church carols and Mizo/Kuki/Garo/Khasi choir evenings in December to Eidgah congregational gatherings and neighborhood vermicelli hospitality across Sonamura, Udaipur, Kailashahar, and Agartala, Tripura's religious calendar brings neighbours together year-round.",
                heritage_period: "Year-Round",
                district_label: "All 8 Districts",
                display_order: 6
            }
        ];
        const insertStory = db.prepare(`
            INSERT OR IGNORE INTO community_stories (id, title, community_key, community_label, religion_group, summary, body, heritage_period, district_label, verified, display_order, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
        `);
        defaultStories.forEach(function (st) {
            insertStory.run(st.id, st.title, st.community_key, st.community_label, st.religion_group, st.summary, st.body, st.heritage_period, st.district_label, st.display_order, now, now);
        });
    }

    // Seed all verified + district pandals from existing pandal-data.js without removing anything
    const pandalCount = db.prepare("SELECT COUNT(*) AS cnt FROM pandals").get().cnt;
    if (pandalCount === 0 && PANDAL_BUNDLE && Array.isArray(PANDAL_BUNDLE.SMART_FEST_PANDALS)) {
        const featuredIds = new Set(["agartala-bharat-club", "kumarghat-subhas-sangha", "kumarghat-youth-club", "agartala-netaji-play-forum"]);
        const insertPandal = db.prepare(`
            INSERT OR IGNORE INTO pandals (
                id, name, region, region_label, district, district_label, locality, pin_code,
                type, category_label, category_icon, opening_info, loc, address, map_query,
                lat, lng, google_maps_url, contact_number, contact_note, description, photo_url,
                verification_status, is_featured, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        PANDAL_BUNDLE.SMART_FEST_PANDALS.forEach(function (p) {
            insertPandal.run(
                p.id,
                p.name,
                p.region || "agartala",
                p.regionLabel || "Agartala",
                p.district || "west-tripura",
                p.districtLabel || "West Tripura",
                p.locality || "",
                p.pinCode || null,
                p.type || "durga",
                p.categoryLabel || "Durga Puja",
                p.categoryIcon || "卐",
                p.openingInfo || "",
                p.loc || "",
                p.address || "",
                p.mapQuery || "",
                Number(p.lat),
                Number(p.lng),
                p.googleMapsUrl || "",
                p.contactNumber || null,
                p.contactNote || null,
                p.description || "",
                p.photoUrl || "",
                p.verificationStatus || "verified",
                featuredIds.has(p.id) ? 1 : 0,
                now,
                now
            );
        });
    }

    // Seed default CMS content preserving existing homepage branding
    const cmsCount = db.prepare("SELECT COUNT(*) AS cnt FROM cms_settings").get().cnt;
    if (cmsCount === 0) {
        const insertCms = db.prepare("INSERT OR IGNORE INTO cms_settings (key, value_json, updated_at) VALUES (?, ?, ?)");
        insertCms.run("homepage", JSON.stringify({
            brandSubtitle: "Smart Puja Guide • Festigo",
            heroBannerTitle: "Tripura Puja Discovery & Smart Traffic Guide",
            heroBannerText: "Discover verified Durga Puja, Kali Puja, and festival mandaps across all 8 districts of Tripura.",
            featuredSectionTitle: "Featured Pujas",
            visitorNoticeTitle: "Visitor & Traffic Advisory",
            visitorNoticeBody: "Follow district police parking zones and pedestrian routes during peak evening darshan hours.",
            traditionTitle: "Tradition • Devotion • Festivity",
            traditionSubtitle: "Celebrating Tripura Puja Heritage with SMART FEST"
        }), now);
        insertCms.run("important_info", JSON.stringify({
            emergencyHelpline: "112",
            policeNumber: "100",
            ambulanceNumber: "108",
            fireNumber: "101",
            womenHelpline: "1091",
            darshanAdvisory: "Evening peak rush typically runs 6:30 PM – 10:30 PM. Use SMART FEST Multi-Route to bypass congested zones."
        }), now);
    }

    // Seed initial helpful announcement if table is completely empty
    const annCount = db.prepare("SELECT COUNT(*) AS cnt FROM announcements").get().cnt;
    if (annCount === 0) {
        db.prepare(`
            INSERT INTO announcements (id, title, body, type, priority, is_active, push_notification, target_page, created_at, updated_at)
            VALUES (?, ?, ?, 'festival', 'normal', 1, 0, 'index', ?, ?)
        `).run(
            "ann_welcome_tripura",
            "All 8 Tripura Districts Live on SMART FEST",
            "Explore 80+ Puja mandaps with live GPS, smart multi-route comparison, and AI Trip optimization.",
            now,
            now
        );
    }
}

function getCapabilitiesForRole(role) {
    const def = ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS.editor;
    return def.capabilities.slice();
}

function hasCapability(adminRow, capability) {
    if (!adminRow || adminRow.status !== "active") return false;
    return getCapabilitiesForRole(adminRow.role).includes(capability);
}

function sanitizeAdmin(row) {
    if (!row) return null;
    return {
        id: row.id,
        email: row.email,
        name: row.name,
        role: row.role,
        roleLabel: (ROLE_PERMISSIONS[row.role] && ROLE_PERMISSIONS[row.role].label) || row.role,
        capabilities: getCapabilitiesForRole(row.role),
        status: row.status,
        createdAt: row.created_at,
        lastLoginAt: row.last_login_at
    };
}

function needsInitialAdminSetup() {
    const db = getDb();
    const row = db.prepare("SELECT COUNT(*) AS cnt FROM admins").get();
    return Number(row.cnt) === 0;
}

function setupInitialSuperAdmin(name, email, password) {
    const db = getDb();
    if (!needsInitialAdminSetup()) {
        throw new Error("Admin account already initialized. Please sign in.");
    }
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanName = String(name || "").trim();
    const cleanPw = String(password || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) throw new Error("Valid email address is required.");
    if (cleanName.length < 2) throw new Error("Full name must be at least 2 characters.");
    if (cleanPw.length < 8) throw new Error("Password must be at least 8 characters.");

    const now = new Date().toISOString();
    const id = "adm_" + Date.now();
    const { salt, hash } = hashPassword(cleanPw);
    db.prepare(`
        INSERT INTO admins (id, email, name, role, password_salt, password_hash, status, created_at)
        VALUES (?, ?, ?, 'super_admin', ?, ?, 'active', ?)
    `).run(id, cleanEmail, cleanName, salt, hash, now);

    logActivity("admin", id, cleanName, "Initial Super Admin created", "admin", id, cleanEmail);
    return sanitizeAdmin(db.prepare("SELECT * FROM admins WHERE id = ?").get(id));
}

function authenticateAdmin(email, password, userAgent) {
    const db = getDb();
    const cleanEmail = String(email || "").trim().toLowerCase();
    const admin = db.prepare("SELECT * FROM admins WHERE email = ?").get(cleanEmail);
    if (!admin) return { ok: false, error: "Invalid administrator email or password." };
    if (admin.status !== "active") return { ok: false, error: "This administrator account is disabled." };
    if (!verifyPassword(password, admin.password_salt, admin.password_hash)) {
        return { ok: false, error: "Invalid administrator email or password." };
    }

    const now = new Date();
    const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const rawToken = crypto.randomBytes(32).toString("hex");
    const sig = signToken(rawToken);
    const cookieToken = rawToken + "." + sig;
    const tokenHash = hashToken(rawToken);

    db.prepare("DELETE FROM admin_sessions WHERE expires_at <= ?").run(now.toISOString());
    db.prepare(`
        INSERT INTO admin_sessions (token_hash, admin_id, expires_at, created_at, user_agent)
        VALUES (?, ?, ?, ?, ?)
    `).run(tokenHash, admin.id, expires.toISOString(), now.toISOString(), String(userAgent || "").slice(0, 200));

    db.prepare("UPDATE admins SET last_login_at = ? WHERE id = ?").run(now.toISOString(), admin.id);
    logActivity("admin", admin.id, admin.name, "Admin login", "admin", admin.id, cleanEmail);

    return {
        ok: true,
        token: cookieToken,
        expiresAt: expires.toISOString(),
        admin: sanitizeAdmin(db.prepare("SELECT * FROM admins WHERE id = ?").get(admin.id))
    };
}

function verifyAdminSession(tokenString) {
    if (!tokenString || typeof tokenString !== "string" || !tokenString.includes(".")) return null;
    const parts = tokenString.split(".");
    if (parts.length !== 2) return null;
    const rawToken = parts[0];
    const providedSig = parts[1];
    const expectedSig = signToken(rawToken);
    try {
        if (!crypto.timingSafeEqual(Buffer.from(providedSig, "hex"), Buffer.from(expectedSig, "hex"))) {
            return null;
        }
    } catch (e) {
        return null;
    }

    const db = getDb();
    const nowIso = new Date().toISOString();
    const session = db.prepare(`
        SELECT s.token_hash, s.expires_at, a.*
        FROM admin_sessions s
        JOIN admins a ON a.id = s.admin_id
        WHERE s.token_hash = ? AND s.expires_at > ? AND a.status = 'active'
    `).get(hashToken(rawToken), nowIso);

    if (!session) return null;
    return sanitizeAdmin(session);
}

function revokeAdminSession(tokenString) {
    if (!tokenString || !tokenString.includes(".")) return;
    const rawToken = tokenString.split(".")[0];
    const db = getDb();
    db.prepare("DELETE FROM admin_sessions WHERE token_hash = ?").run(hashToken(rawToken));
}

function createSlug(text) {
    return String(text || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 64) || ("item-" + Date.now());
}

function mapFestivalRow(f) {
    if (!f) return null;
    const communities = parseCommunitiesJson(f.communities_json);
    return {
        id: f.id,
        slug: f.slug,
        name: f.name,
        category_key: f.category_key,
        categoryKey: f.category_key,
        religion_group: f.religion_group || "hindu",
        religionGroup: f.religion_group || "hindu",
        tagline: f.tagline,
        description: f.description,
        significance: f.significance || "",
        date_label: f.date_label || "",
        dateLabel: f.date_label || "",
        duration_label: f.duration_label || "",
        durationLabel: f.duration_label || "",
        organiser: f.organiser || "",
        start_date: f.start_date,
        startDate: f.start_date,
        end_date: f.end_date,
        endDate: f.end_date,
        target_iso: f.target_iso,
        targetIso: f.target_iso,
        timezone: f.timezone,
        status: f.status,
        verification_status: f.verification_status || "verified",
        verificationStatus: f.verification_status || "verified",
        is_featured: f.is_featured,
        isFeatured: Boolean(f.is_featured),
        is_popular: f.is_popular,
        isPopular: Boolean(f.is_popular),
        image_url: f.image_url || "",
        imageUrl: f.image_url || "",
        display_order: f.display_order,
        displayOrder: f.display_order,
        communities: communities,
        communityLabels: labelsForCommunities(communities),
        updated_at: f.updated_at
    };
}

function mapPandalRow(row) {
    if (!row) return null;
    const communities = parseCommunitiesJson(row.communities_json);
    return {
        id: row.id,
        name: row.name,
        region: row.region,
        regionLabel: row.region_label,
        district: row.district,
        districtLabel: row.district_label,
        locality: row.locality,
        pinCode: row.pin_code,
        type: row.type,
        religionGroup: row.religion_group || "hindu",
        categoryLabel: row.category_label,
        categoryIcon: row.category_icon,
        communities: communities,
        communityLabels: labelsForCommunities(communities),
        openingInfo: row.opening_info,
        dateLabel: row.date_label || "Annual Festival Schedule (Dates vary by calendar)",
        durationLabel: row.duration_label || "Multi-day community celebration",
        significance: row.significance || "",
        organiser: row.organiser || "Local Festival / Community Committee",
        isPopular: Boolean(row.is_popular),
        loc: row.loc,
        address: row.address,
        mapQuery: row.map_query,
        lat: Number(row.lat),
        lng: Number(row.lng),
        googleMapsUrl: row.google_maps_url || ("https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(row.lat + "," + row.lng)),
        contactNumber: row.contact_number,
        contactNote: row.contact_note,
        description: row.description,
        photoUrl: row.photo_url || null,
        photoLabel: row.photo_url ? row.name : "SMART FEST Cultural Emblem",
        verificationStatus: row.verification_status,
        isFeatured: Boolean(row.is_featured),
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

function getAllPandals() {
    const db = getDb();
    return db.prepare("SELECT * FROM pandals ORDER BY is_featured DESC, name ASC").all().map(mapPandalRow);
}

function getPublicBootstrap() {
    const db = getDb();
    const categoriesRows = db.prepare("SELECT * FROM categories WHERE is_active = 1 ORDER BY display_order ASC, label ASC").all();
    const categoriesMap = {};
    categoriesRows.forEach(function (c) {
        categoriesMap[c.key] = {
            key: c.key,
            label: c.label,
            icon: c.icon,
            description: c.description
        };
    });

    const festivals = db.prepare("SELECT * FROM festivals ORDER BY display_order ASC, name ASC").all().map(mapFestivalRow);

    const pandals = getAllPandals();
    const announcements = db.prepare("SELECT * FROM announcements WHERE is_active = 1 ORDER BY created_at DESC LIMIT 10").all().map(function (a) {
        return {
            id: a.id,
            title: a.title,
            body: a.body,
            type: a.type,
            priority: a.priority,
            pushNotification: Boolean(a.push_notification),
            targetPage: a.target_page,
            createdAt: a.created_at
        };
    });

    const banners = db.prepare("SELECT * FROM banners WHERE is_active = 1 ORDER BY display_order ASC, created_at DESC").all().map(function (b) {
        return {
            id: b.id,
            title: b.title,
            subtitle: b.subtitle,
            badgeText: b.badge_text,
            ctaLabel: b.cta_label,
            ctaLink: b.cta_link,
            imageUrl: b.image_url || "",
            displayOrder: b.display_order
        };
    });

    const cmsRows = db.prepare("SELECT * FROM cms_settings").all();
    const cms = {};
    cmsRows.forEach(function (r) {
        try {
            cms[r.key] = JSON.parse(r.value_json);
        } catch (e) {
            cms[r.key] = {};
        }
    });

    const stories = db.prepare("SELECT * FROM community_stories ORDER BY display_order ASC, created_at DESC").all().map(function (s) {
        return {
            id: s.id,
            title: s.title,
            communityKey: s.community_key,
            communityLabel: s.community_label,
            religionGroup: s.religion_group,
            summary: s.summary,
            body: s.body,
            heritagePeriod: s.heritage_period,
            districtLabel: s.district_label,
            verified: Boolean(s.verified)
        };
    });

    return {
        categories: categoriesMap,
        eventCategories: (PANDAL_BUNDLE && PANDAL_BUNDLE.EVENT_CATEGORIES) || {},
        religionGroups: (PANDAL_BUNDLE && PANDAL_BUNDLE.RELIGION_GROUPS) || [],
        categoriesList: categoriesRows.map(function (c) {
            return {
                key: c.key,
                label: c.label,
                icon: c.icon,
                description: c.description,
                displayOrder: c.display_order
            };
        }),
        communityCategories: (PANDAL_BUNDLE && PANDAL_BUNDLE.COMMUNITY_CATEGORIES) || [],
        festivals: festivals,
        pandals: pandals,
        stories: stories,
        announcements: announcements,
        banners: banners,
        cms: cms
    };
}

function getDashboardSummary(verifiedAlertsCount) {
    const db = getDb();
    const totalUsers = db.prepare("SELECT COUNT(*) AS cnt FROM users").get().cnt;
    const registeredUsers = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE is_guest = 0").get().cnt;
    const guestUsers = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE is_guest = 1").get().cnt;
    const totalFestivals = db.prepare("SELECT COUNT(*) AS cnt FROM festivals").get().cnt;
    const activeFestivals = db.prepare("SELECT COUNT(*) AS cnt FROM festivals WHERE status = 'active' OR status = 'upcoming'").get().cnt;
    const totalPandals = db.prepare("SELECT COUNT(*) AS cnt FROM pandals").get().cnt;
    const verifiedPandals = db.prepare("SELECT COUNT(*) AS cnt FROM pandals WHERE verification_status = 'verified'").get().cnt;
    const featuredPandals = db.prepare("SELECT COUNT(*) AS cnt FROM pandals WHERE is_featured = 1").get().cnt;
    const totalItineraries = db.prepare("SELECT COUNT(*) AS cnt FROM itineraries").get().cnt;
    const openFeedback = db.prepare("SELECT COUNT(*) AS cnt FROM feedback_reports WHERE status = 'open' OR status = 'in_review'").get().cnt;
    const activeAnnouncements = db.prepare("SELECT COUNT(*) AS cnt FROM announcements WHERE is_active = 1").get().cnt;
    const activeBanners = db.prepare("SELECT COUNT(*) AS cnt FROM banners WHERE is_active = 1").get().cnt;
    const totalCategories = db.prepare("SELECT COUNT(*) AS cnt FROM categories").get().cnt;
    const pendingSubmissions = db.prepare("SELECT COUNT(*) AS cnt FROM event_submissions WHERE status = 'pending'").get().cnt;

    const districtBreakdown = db.prepare(`
        SELECT district_label AS label, COUNT(*) AS count
        FROM pandals
        GROUP BY district_label
        ORDER BY count DESC
    `).all();

    const categoryBreakdown = db.prepare(`
        SELECT category_label AS label, COUNT(*) AS count
        FROM pandals
        GROUP BY category_label
        ORDER BY count DESC
    `).all();

    const recentActivities = db.prepare(`
        SELECT * FROM activity_logs
        ORDER BY created_at DESC
        LIMIT 20
    `).all();

    return {
        stats: {
            totalUsers: totalUsers,
            registeredUsers: registeredUsers,
            guestUsers: guestUsers,
            totalFestivals: totalFestivals,
            activeFestivals: activeFestivals,
            totalPandals: totalPandals,
            verifiedPandals: verifiedPandals,
            pendingPandals: totalPandals - verifiedPandals,
            featuredPandals: featuredPandals,
            totalItineraries: totalItineraries,
            openFeedback: openFeedback,
            activeAnnouncements: activeAnnouncements,
            activeBanners: activeBanners,
            totalCategories: totalCategories,
            pendingSubmissions: pendingSubmissions,
            verifiedTrafficAlerts: verifiedAlertsCount || 0
        },
        districtBreakdown: districtBreakdown,
        categoryBreakdown: categoryBreakdown,
        recentActivities: recentActivities
    };
}

function saveBase64Upload(fileName, dataUrl) {
    ensureDirectories();
    const match = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i.exec(String(dataUrl || ""));
    if (!match) {
        throw new Error("Only valid base64 PNG, JPG, JPEG, WEBP, or GIF images are allowed.");
    }
    const ext = match[1].toLowerCase() === "jpeg" ? "jpg" : match[1].toLowerCase();
    const buf = Buffer.from(match[2], "base64");
    if (buf.length > 5 * 1024 * 1024) {
        throw new Error("Image file exceeds 5 MB upload limit.");
    }
    const base = createSlug(path.basename(String(fileName || "image"), path.extname(String(fileName || "")))).slice(0, 32);
    const storedName = base + "-" + Date.now() + "-" + crypto.randomBytes(3).toString("hex") + "." + ext;
    const outPath = path.join(UPLOADS_DIR, storedName);
    fs.writeFileSync(outPath, buf);
    return "/uploads/" + storedName;
}

module.exports = {
    DATA_DIR: DATA_DIR,
    UPLOADS_DIR: UPLOADS_DIR,
    ROLE_PERMISSIONS: ROLE_PERMISSIONS,
    getDb: getDb,
    hashPassword: hashPassword,
    verifyPassword: verifyPassword,
    hasCapability: hasCapability,
    sanitizeAdmin: sanitizeAdmin,
    needsInitialAdminSetup: needsInitialAdminSetup,
    setupInitialSuperAdmin: setupInitialSuperAdmin,
    authenticateAdmin: authenticateAdmin,
    verifyAdminSession: verifyAdminSession,
    revokeAdminSession: revokeAdminSession,
    createSlug: createSlug,
    logActivity: logActivity,
    mapPandalRow: mapPandalRow,
    mapFestivalRow: mapFestivalRow,
    normalizeCommunities: normalizeCommunities,
    getAllPandals: getAllPandals,
    getPublicBootstrap: getPublicBootstrap,
    getDashboardSummary: getDashboardSummary,
    saveBase64Upload: saveBase64Upload
};
