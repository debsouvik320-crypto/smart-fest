(function (global) {
    "use strict";

    const OLC_ALPHABET = "23456789CFGHJMPQRVWX";
    const PAIR_RESOLUTIONS = [20, 1, 0.05, 0.0025, 0.000125];

    function encodePrefix(lat, lng, length) {
        let clampedLat = Math.min(90, Math.max(-90, lat)) + 90;
        let clampedLng = lng + 180;
        while (clampedLng < 0) clampedLng += 360;
        while (clampedLng >= 360) clampedLng -= 360;

        let code = "";
        for (let i = 0; i < 4 && code.length < length; i++) {
            const res = PAIR_RESOLUTIONS[i];
            const latDigit = Math.min(19, Math.floor(clampedLat / res));
            const lngDigit = Math.min(19, Math.floor(clampedLng / res));
            clampedLat -= latDigit * res;
            clampedLng -= lngDigit * res;
            code += OLC_ALPHABET[latDigit] + OLC_ALPHABET[lngDigit];
        }
        return code.slice(0, length);
    }

    function decodeFullPlusCode(fullCode) {
        const clean = fullCode.toUpperCase().replace(/\+/g, "").replace(/0/g, "");
        let latLo = -90;
        let lngLo = -180;
        let latHeight = 20;
        let lngWidth = 20;

        for (let i = 0; i < Math.min(clean.length, 10); i += 2) {
            const pairIdx = i / 2;
            const res = PAIR_RESOLUTIONS[pairIdx];
            const latVal = OLC_ALPHABET.indexOf(clean[i]);
            const lngVal = OLC_ALPHABET.indexOf(clean[i + 1]);
            if (latVal < 0 || lngVal < 0) return null;
            latLo += latVal * res;
            lngLo += lngVal * res;
            latHeight = res;
            lngWidth = res;
        }

        for (let j = 10; j < clean.length; j++) {
            const idx = OLC_ALPHABET.indexOf(clean[j]);
            if (idx < 0) break;
            const row = Math.floor(idx / 4);
            const col = idx % 4;
            latHeight /= 5;
            lngWidth /= 4;
            latLo += row * latHeight;
            lngLo += col * lngWidth;
        }

        return {
            lat: Number((latLo + latHeight / 2).toFixed(6)),
            lng: Number((lngLo + lngWidth / 2).toFixed(6))
        };
    }

    function recoverPlusCode(shortCode, refLat, refLng) {
        if (!shortCode || typeof shortCode !== "string") return null;
        const trimmed = shortCode.trim().toUpperCase();
        const plusIdx = trimmed.indexOf("+");
        if (plusIdx < 0) return null;
        if (plusIdx >= 8) return decodeFullPlusCode(trimmed);

        const prefixLen = 8 - plusIdx;
        const prefix = encodePrefix(refLat, refLng, prefixLen);
        const recovered = prefix + trimmed;
        const coords = decodeFullPlusCode(recovered);
        if (!coords) return null;

        const blockRes = PAIR_RESOLUTIONS[Math.floor(prefixLen / 2) - 1] || 1;
        let lat = coords.lat;
        let lng = coords.lng;

        if (refLat + blockRes / 2 < lat) lat -= blockRes;
        else if (refLat - blockRes / 2 > lat) lat += blockRes;

        if (refLng + blockRes / 2 < lng) lng -= blockRes;
        else if (refLng - blockRes / 2 > lng) lng += blockRes;

        return {
            lat: Number(lat.toFixed(6)),
            lng: Number(lng.toFixed(6))
        };
    }

    const SWASTIK_SYMBOL = "卐";

    const TRIPURA_DISTRICTS = {
        "west-tripura": { label: "West Tripura", hq: "Agartala", lat: 23.8315, lng: 91.2868 },
        "gomati": { label: "Gomati", hq: "Udaipur", lat: 23.5333, lng: 91.4833 },
        "sepahijala": { label: "Sepahijala", hq: "Bishramganj", lat: 23.6746, lng: 91.2753 },
        "south-tripura": { label: "South Tripura", hq: "Belonia", lat: 23.2512, lng: 91.4547 },
        "khowai": { label: "Khowai", hq: "Khowai", lat: 24.0650, lng: 91.6050 },
        "dhalai": { label: "Dhalai", hq: "Ambassa", lat: 23.9277, lng: 91.8529 },
        "unakoti": { label: "Unakoti", hq: "Kailashahar", lat: 24.3315, lng: 92.0085 },
        "north-tripura": { label: "North Tripura", hq: "Dharmanagar", lat: 24.3765, lng: 92.1645 }
    };

    const TRIPURA_REGIONS = {
        agartala: { label: "Agartala", district: "west-tripura", lat: 23.8315, lng: 91.2868 },
        kumarghat: { label: "Kumarghat", district: "unakoti", lat: 24.1605, lng: 92.0365 },
        dharmanagar: { label: "Dharmanagar", district: "north-tripura", lat: 24.3765, lng: 92.1645 },
        kailashahar: { label: "Kailashahar", district: "unakoti", lat: 24.3315, lng: 92.0085 },
        udaipur: { label: "Udaipur", district: "gomati", lat: 23.5333, lng: 91.4833 },
        belonia: { label: "Belonia", district: "south-tripura", lat: 23.2512, lng: 91.4547 },
        bishalgarh: { label: "Bishalgarh", district: "sepahijala", lat: 23.6746, lng: 91.2753 },
        ranirbazar: { label: "Ranirbazar", district: "west-tripura", lat: 23.8364, lng: 91.3672 },
        jirania: { label: "Jirania", district: "west-tripura", lat: 23.8375, lng: 91.4167 },
        ambassa: { label: "Ambassa", district: "dhalai", lat: 23.9277, lng: 91.8529 },
        khowai: { label: "Khowai", district: "khowai", lat: 24.0650, lng: 91.6050 }
    };

    const PUJA_CATEGORIES = {
        durga: { label: "Durga Puja", icon: "卐", group: "hindu" },
        kali: { label: "Kali Puja", icon: "🔱", group: "hindu" },
        jagadhatri: { label: "Jagadhatri Puja", icon: "🌺", group: "hindu" },
        saraswati: { label: "Saraswati Puja", icon: "🎻", group: "hindu" },
        lakshmi: { label: "Lakshmi Puja", icon: "🪷", group: "hindu" },
        vishwakarma: { label: "Vishwakarma Puja", icon: "⚙️", group: "hindu" },
        ganesh: { label: "Ganesh Puja", icon: "🐘", group: "hindu" },
        kartik: { label: "Kartik Puja", icon: "🦚", group: "hindu" },
        other: { label: "Local & Traditional Festival", icon: "🎊", group: "cultural" }
    };

    const EVENT_CATEGORIES = Object.assign({}, PUJA_CATEGORIES, {
        "rath-yatra": { label: "Jagannath Rath Yatra", icon: "🛕", group: "hindu" },
        holi: { label: "Holi / Dol Yatra", icon: "🎨", group: "hindu" },
        diwali: { label: "Diwali", icon: "✨", group: "hindu" },
        chhath: { label: "Chhath Puja", icon: "☀️", group: "hindu" },
        janmashtami: { label: "Janmashtami", icon: "🦚", group: "hindu" },
        "eid-ul-fitr": { label: "Eid-ul-Fitr", icon: "🌙", group: "muslim" },
        "eid-ul-adha": { label: "Eid-ul-Adha", icon: "🌙", group: "muslim" },
        muharram: { label: "Muharram", icon: "🕌", group: "muslim" },
        "milad-un-nabi": { label: "Milad-un-Nabi", icon: "🕌", group: "muslim" },
        "ramadan-event": { label: "Ramadan Community Event", icon: "🌙", group: "muslim" },
        christmas: { label: "Christmas", icon: "🎄", group: "christian" },
        easter: { label: "Easter", icon: "✝️", group: "christian" },
        "good-friday": { label: "Good Friday", icon: "✝️", group: "christian" },
        "palm-sunday": { label: "Palm Sunday", icon: "🌿", group: "christian" },
        "church-festival": { label: "Church Festival", icon: "⛪", group: "christian" },
        "buddha-purnima": { label: "Buddha Purnima", icon: "☸️", group: "buddhist" },
        "buddha-jayanti": { label: "Buddha Jayanti", icon: "☸️", group: "buddhist" },
        "monastery-event": { label: "Monastery Event", icon: "🏛️", group: "buddhist" },
        "garia-puja": { label: "Garia Puja", icon: "🎍", group: "indigenous" },
        "kharchi-puja": { label: "Kharchi Puja", icon: "🏛️", group: "indigenous" },
        "ker-puja": { label: "Ker Puja", icon: "🌿", group: "indigenous" },
        hojagiri: { label: "Hojagiri Celebration", icon: "🪘", group: "indigenous" },
        bizu: { label: "Bizu Festival", icon: "🌸", group: "indigenous" },
        sangrai: { label: "Sangrai Festival", icon: "💦", group: "indigenous" },
        "mela-fair": { label: "Traditional Fair & Mela", icon: "🎪", group: "cultural" },
        "music-festival": { label: "Music Festival", icon: "🎵", group: "cultural" },
        "dance-festival": { label: "Dance Festival", icon: "💃", group: "cultural" },
        "food-festival": { label: "Food Festival", icon: "🍲", group: "cultural" },
        "cultural-exhibition": { label: "Cultural Exhibition", icon: "🎨", group: "cultural" },
        "tourism-festival": { label: "Tourism & Public Event", icon: "🎉", group: "cultural" },
        "college-festival": { label: "College / Youth Festival", icon: "🎓", group: "cultural" }
    });

    const RELIGION_GROUPS = [
        { key: "hindu", label: "Hindu Festivals", icon: "卐" },
        { key: "muslim", label: "Muslim Festivals", icon: "🌙" },
        { key: "christian", label: "Christian Festivals", icon: "⛪" },
        { key: "buddhist", label: "Buddhist Festivals", icon: "☸️" },
        { key: "indigenous", label: "Indigenous & Tribal Festivals", icon: "🪘" },
        { key: "cultural", label: "Cultural Events & Public Fairs", icon: "🎉" }
    ];

    const COMMUNITY_CATEGORIES = [
        { key: "hindu", label: "Hindu", group: "Religion" },
        { key: "christian", label: "Christian", group: "Religion" },
        { key: "muslim", label: "Muslim", group: "Religion" },
        { key: "buddhist", label: "Buddhist", group: "Religion" },
        { key: "tripuri", label: "Tripuri", group: "Indigenous / Tribal Communities" },
        { key: "chakma", label: "Chakma", group: "Indigenous / Tribal Communities" },
        { key: "mog", label: "Mog", group: "Indigenous / Tribal Communities" },
        { key: "reang-bru", label: "Reang / Bru", group: "Indigenous / Tribal Communities" },
        { key: "jamatia", label: "Jamatia", group: "Indigenous / Tribal Communities" },
        { key: "noatia", label: "Noatia", group: "Indigenous / Tribal Communities" },
        { key: "halam", label: "Halam", group: "Indigenous / Tribal Communities" },
        { key: "kuki", label: "Kuki", group: "Indigenous / Tribal Communities" },
        { key: "mizo", label: "Mizo", group: "Indigenous / Tribal Communities" },
        { key: "garo", label: "Garo", group: "Indigenous / Tribal Communities" },
        { key: "khasi", label: "Khasi", group: "Indigenous / Tribal Communities" },
        { key: "other-communities", label: "Other Communities", group: "Indigenous / Tribal Communities" }
    ];

    const COMMUNITY_MAP = COMMUNITY_CATEGORIES.reduce(function (acc, item) {
        acc[item.key] = item;
        return acc;
    }, {});

    const VERIFIED_HINDU_TYPES = new Set([
        "durga", "kali", "jagadhatri", "saraswati",
        "lakshmi", "vishwakarma", "ganesh", "kartik"
    ]);

    const VERIFIED_ENTRY_COMMUNITIES = {
        "agartala-puja-zone": ["hindu"],
        "agartala-chaturdasha-devata": ["hindu", "tripuri"],
        "agartala-jagannath-bari": ["hindu"],
        "agartala-umamaheshwar": ["hindu"],
        "gomati-chhabimura": ["hindu"],
        "southtripura-pilak-jolaibari": ["hindu", "buddhist"]
    };

    function resolveVerifiedCommunities(pandal) {
        if (Array.isArray(pandal.communities)) {
            return pandal.communities.filter(function (k) { return Boolean(COMMUNITY_MAP[k]); });
        }
        if (VERIFIED_ENTRY_COMMUNITIES[pandal.id]) {
            return VERIFIED_ENTRY_COMMUNITIES[pandal.id].slice();
        }
        if (VERIFIED_HINDU_TYPES.has(pandal.type)) {
            return ["hindu"];
        }
        return [];
    }

    const RAW_PANDALS = [
        // WEST TRIPURA — AGARTALA (Clubs & Historic Temple Pujas)
        {
            id: "agartala-bharat-club", name: "Bharat Club", region: "agartala", district: "west-tripura",
            locality: "Badharghat", type: "durga", loc: "Badharghat, Agartala",
            address: "Badharghat, Agartala, West Tripura, Tripura", pinCode: "799003",
            mapQuery: "Bharat Club Badharghat Agartala", lat: 23.8091, lng: 91.2801,
            description: "Well-known South Agartala community Durga Puja pandal at Badharghat featuring thematic decor and evening illumination."
        },
        {
            id: "agartala-chatra-bandhu", name: "Chatra Bandhu Club", region: "agartala", district: "west-tripura",
            locality: "Dhaleswar / Field Office", type: "durga", loc: "Field Officer's Office, Agartala",
            address: "Near Field Officer's Office, Dhaleswar Central Zone, Agartala, West Tripura", pinCode: "799007",
            mapQuery: "Chatra Bandhu Club Agartala", lat: 23.8294, lng: 91.2898,
            description: "Prominent community club organizing large-scale Sharadotsav Durga Puja pandals and cultural programs in Agartala."
        },
        {
            id: "agartala-netaji-subhash", name: "Netaji Subhash Club", region: "agartala", district: "west-tripura",
            locality: "Netaji Chowmuhani", type: "durga", loc: "Netaji Chowmuhani, Agartala",
            address: "Netaji Chowmuhani, Agartala, West Tripura", pinCode: "799001",
            mapQuery: "Netaji Subhash Club Agartala", lat: 23.8296, lng: 91.2775,
            description: "Central Agartala community Durga Puja near Netaji Chowmuhani attracting evening pandal hoppers."
        },
        {
            id: "agartala-deshapriya-club", name: "Deshapriya Club", region: "agartala", district: "west-tripura",
            locality: "Banamalipur", type: "durga", loc: "Banamalipur, Agartala",
            address: "Banamalipur, Agartala, West Tripura", pinCode: "799001",
            mapQuery: "Deshapriya Club Banamalipur Agartala", lat: 23.8336, lng: 91.2921,
            description: "Historic neighborhood Durga Puja celebration in Banamalipur known for traditional artistry and community feasts."
        },
        {
            id: "agartala-yuba-samaj", name: "Yuba Samaj Club", region: "agartala", district: "west-tripura",
            locality: "Joynagar", type: "durga", loc: "Jaynagar, Agartala",
            address: "R7J9+F5R, Joynagar, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "R7J9+F5R, Jay Nagar, Agartala, Tripura 799001", plusCode: "R7J9+F5R",
            description: "Major Joynagar community Durga Puja organizer featuring illuminated gates and thematic mandap architecture."
        },
        {
            id: "agartala-netaji-play-forum", name: "Netaji Play Forum", region: "agartala", district: "west-tripura",
            locality: "Dhaleswar", type: "durga", loc: "Dhaleswar, Agartala",
            address: "R7GH+H9V, Dhaleswar, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "R7GH+H9V, Dhaleswar, Agartala, Tripura 799001", plusCode: "R7GH+H9V",
            description: "Renowned Agartala Durgotsav club noted for grand architectural pandal replicas and state-level recognition."
        },
        {
            id: "agartala-pole-star", name: "Pole Star Club", region: "agartala", district: "west-tripura",
            locality: "Abhay Nagar", type: "durga", loc: "Astabal Bus Stop, Abhay Nagar, Agartala",
            address: "R7RM+J7Q, Astabal Bus Stop, Abhay Nagar, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "R7RM+J7Q, Astabal Bus Stop, Abhay Nagar, Agartala, Tripura 799001", plusCode: "R7RM+J7Q",
            description: "Popular North-Central Agartala pandal near Swami Vivekananda Maidan (Astabal) drawing festive crowds."
        },
        {
            id: "agartala-aikatan-yuba", name: "Aikatan Yuba Sanstha", region: "agartala", district: "west-tripura",
            locality: "Santipara", type: "durga", loc: "Santipara, Agartala",
            address: "R7HM+VG3, Santipara, Dhaleswar, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "R7HM+VG3, Santipara, Dhaleswar, Agartala, Tripura 799001", plusCode: "R7HM+VG3",
            description: "Santipara youth association organizing detailed cultural themes and decorative lighting during Durga Puja."
        },
        {
            id: "agartala-lal-bahadur", name: "Lal Bahadur Club", region: "agartala", district: "west-tripura",
            locality: "Banamalipur / Indranagar", type: "durga", loc: "Jail Ashram Road, Banamalipur, Agartala",
            address: "Jail Ashram Rd, Banamalipur, Indranagar, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "Jail Ashram Rd, Banamalipur, Indranagar, Agartala, Tripura 799001", lat: 23.8355, lng: 91.2974,
            description: "Long-standing Jail Ashram Road club famous for expansive pandals and heritage Puja ambiance."
        },
        {
            id: "agartala-deshbandhu-cr", name: "Deshbandhu Chittaranjan Club", region: "agartala", district: "west-tripura",
            locality: "Shibnagar / Dhaleswar", type: "durga", loc: "C.R. Road, Shibnagar, Dhaleshwar, Agartala",
            address: "C.R. Road, Shibnagar, Dhaleswar, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "CR Rd, Shibnagar, Dhaleswar, Agartala, Tripura 799001", lat: 23.8292, lng: 91.2976,
            description: "High-footfall Agartala Puja committee celebrated for creative themes, sculpture work, and illuminated corridors."
        },
        {
            id: "agartala-flowers-club", name: "Flowers Club", region: "agartala", district: "west-tripura",
            locality: "Shibnagar / Indranagar", type: "durga", loc: "Shiv Nagar, Indranagar, Agartala",
            address: "R7JR+F45, Shiv Nagar, Indranagar, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "R7JR+F45, Shiv Nagar, Indranagar, Agartala, Tripura 799001", plusCode: "R7JR+F45",
            description: "East Agartala club celebrated for artistic pandal structures and floral devotional motifs."
        },
        {
            id: "agartala-santikami-sangha", name: "Santikami Sangha", region: "agartala", district: "west-tripura",
            locality: "Radhanagar / Buddhamandir", type: "durga", loc: "Buddhamandir, Agartala",
            address: "R7WM+P84, VIP Rd, Radha Nagar, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "R7WM+P84, VIP Rd, Radha Nagar, Agartala, Tripura 799001", plusCode: "R7WM+P84",
            description: "VIP Road / Radhanagar community Puja pandal conveniently located along the northern corridor."
        },
        {
            id: "agartala-bharat-ratna", name: "Bharat Ratna Sangha", region: "agartala", district: "west-tripura",
            locality: "Usha Bazar", type: "durga", loc: "Usha Bazar, Agartala",
            address: "V7M2+HPP, Usha Bazar, Agartala, West Tripura 799009", pinCode: "799009",
            mapQuery: "V7M2+HPP, Usha Bazar, Agartala, Tripura 799009", plusCode: "V7M2+HPP",
            description: "Iconic Usha Bazar pandal near Maharaja Bir Bikram Airport known across Tripura for monumental theme replicas."
        },
        {
            id: "agartala-kunjaban-sporting", name: "Kunjaban Sporting Union", region: "agartala", district: "west-tripura",
            locality: "Kunjaban / Gorkhabasti", type: "durga", loc: "Kunjaban, Agartala",
            address: "V74J+9R4, Gorkhabasti, Nandan Nagar, Agartala, West Tripura 799006", pinCode: "799006",
            mapQuery: "V74J+9R4, Gorkhabasti, Nandan Nagar, Agartala, Tripura 799006", plusCode: "V74J+9R4",
            description: "Kunjaban neighborhood Puja featuring devotional cultural stages and community darshan."
        },
        {
            id: "agartala-sanghati-club", name: "Sanghati Club", region: "agartala", district: "west-tripura",
            locality: "Krishna Nagar", type: "durga", loc: "Main Road, Krishna Nagar, Agartala",
            address: "R7QC+9VP, Main Road, Krishna Nagar, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "R7QC+9VP, Main Road, Krishna Nagar, Agartala, Tripura 799001", plusCode: "R7QC+9VP",
            description: "Krishna Nagar's flagship Durga Puja committee renowned for grand lighting displays and classic Pratima."
        },
        {
            id: "agartala-ram-thakur", name: "Ram Thakur Sangha", region: "agartala", district: "west-tripura",
            locality: "Pratapgarh", type: "durga", loc: "Pratapgarh, Agartala",
            address: "R7FP+R69, Pratapgarh, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "R7FP+R69, Pratapgarh, Agartala, Tripura 799001", plusCode: "R7FP+R69",
            description: "Pratapgarh community Puja mandap hosting Sharadotsav rituals, dhunuchi naach, and evening arati."
        },
        {
            id: "agartala-modern-club", name: "Modern Club", region: "agartala", district: "west-tripura",
            locality: "Bhattapukur / Shibnagar", type: "durga", loc: "Shibnagar, Agartala",
            address: "R7F9+XPX, Sardarpukur Par, Bhattapukur, Agartala, West Tripura 799003", pinCode: "799003",
            mapQuery: "R7F9+XPX, Sardarpukur Par, Bhattapukur, Agartala, Tripura 799003", plusCode: "R7F9+XPX",
            description: "One of Agartala's premier award-winning Durga Puja clubs featuring large-scale art installations."
        },
        {
            id: "agartala-amra-tarun", name: "Amra Tarun Club", region: "agartala", district: "west-tripura",
            locality: "Shibnagar / College Road", type: "durga", loc: "Shiv Nagar, Agartala",
            address: "Old College Rd, Shibnagar, Dhaleswar, Agartala, West Tripura 799004", pinCode: "799004",
            mapQuery: "Old College Rd, Shibnagar, Dhaleswar, Agartala, Tripura 799004", lat: 23.8287, lng: 91.2952,
            description: "Old College Road youth club celebrating community Durga Puja and seasonal social programs."
        },
        {
            id: "agartala-tarun-sangha", name: "Tarun Sangha", region: "agartala", district: "west-tripura",
            locality: "Ramnagar", type: "durga", loc: "Ramnagar, Agartala",
            address: "Ram Nagar, Agartala, West Tripura 799002", pinCode: "799002",
            mapQuery: "Ram Nagar, Agartala, Tripura 799002", lat: 23.8358, lng: 91.2699,
            description: "Popular Ramnagar neighborhood pandal known for illuminated arches and family-friendly ambience."
        },
        {
            id: "agartala-mouchak-club", name: "Mouchak Club", region: "agartala", district: "west-tripura",
            locality: "Bardowali", type: "durga", loc: "Bardowali, Agartala",
            address: "R7CC+9JJ, Bardowali, Agartala, West Tripura 799003", pinCode: "799003",
            mapQuery: "R7CC+9JJ, Bardowali, Agartala, Tripura 799003", plusCode: "R7CC+9JJ",
            description: "Bardowali community Durga Puja club recognized for vibrant pandal craft and evening cultural evenings."
        },
        {
            id: "agartala-durga-bari", name: "Durga Bari Temple (Palace Compound)", region: "agartala", district: "west-tripura",
            locality: "Palace Compound", type: "durga", loc: "Durga Bari Rd, Palace Compound, Agartala",
            address: "Durga Bari Road, Palace Compound, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "Durga Bari Temple Palace Compound Agartala Tripura 799001", lat: 23.8286, lng: 91.2781,
            contactNumber: "+91 381-2325930", contactNote: "Tripura Tourism Helpline",
            photoUrl: "https://commons.wikimedia.org/wiki/Special:FilePath/The%20Ujjayanta%20Palace.jpg?width=640",
            photoLabel: "Ujjayanta Palace Compound Precinct (Wikimedia Commons)",
            description: "Historic royal Durga temple opposite Ujjayanta Palace where centuries-old Manikya royal Durga Puja traditions continue.",
            openingInfo: "Temple Hours: 6:00 AM – 8:30 PM (Extended during Durga Puja)"
        },
        {
            id: "agartala-puja-zone", name: "Agartala Central Puja Zone", region: "agartala", district: "west-tripura",
            locality: "Central Agartala", type: "other", loc: "Agartala Central, Tripura",
            address: "Palace Compound & Central Precinct, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "Agartala, Tripura 799001", lat: 23.8315, lng: 91.2868,
            contactNumber: "+91 381-2325930", contactNote: "Tripura Tourism Helpline",
            description: "Central Agartala festival hub connecting Palace Compound temples and major neighborhood pandal routes."
        },
        {
            id: "agartala-chatra-bandhu-kali", name: "Chatra Bandhu Kali Puja", region: "agartala", district: "west-tripura",
            locality: "Dhaleswar / Field Office", type: "kali", loc: "Field Office, Agartala",
            address: "Near Field Officer's Office, Dhaleswar Central Zone, Agartala, West Tripura", pinCode: "799007",
            mapQuery: "Chatra Bandhu Club Agartala", lat: 23.8294, lng: 91.2898,
            description: "High-footfall Shyama (Kali) Puja celebration with Deepawali illumination and night-long pushpanjali."
        },
        {
            id: "agartala-umesh-chandra", name: "Umesh Chandra Smriti Sangha", region: "agartala", district: "west-tripura",
            locality: "Banamalipur", type: "kali", loc: "Banamalipur, Agartala",
            address: "Banamalipur, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "Umesh Chandra Smriti Sangha Agartala", lat: 23.8342, lng: 91.2908,
            description: "Banamalipur Shyama Puja committee noted for deep lighting decor and community prasad distribution."
        },
        {
            id: "agartala-melarmath-kalibari", name: "Melarmath Kalibari", region: "agartala", district: "west-tripura",
            locality: "Melarmath", type: "kali", loc: "Melarmath, Agartala",
            address: "Melarmath, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "Melarmath Kalibari Agartala Tripura 799001", lat: 23.8297, lng: 91.2739,
            description: "Traditional Kali Mandir in central Melarmath hosting daily worship and grand Deepawali Kali Puja rituals.",
            openingInfo: "Temple Hours: 6:00 AM – 9:00 PM"
        },
        {
            id: "agartala-battala-kalibari", name: "Battala Kalibari", region: "agartala", district: "west-tripura",
            locality: "Battala", type: "kali", loc: "Battala, Agartala",
            address: "Battala, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "Battala Kalibari Agartala Tripura 799001", lat: 23.8284, lng: 91.2671,
            description: "Well-known Battala Maa Kali temple celebrated for continuous puja gatherings and Kali Puja celebrations.",
            openingInfo: "Temple Hours: 6:00 AM – 9:00 PM"
        },
        {
            id: "agartala-rkm-viveknagar", name: "Ramakrishna Mission, Viveknagar (Jagadhatri Puja)", region: "agartala", district: "west-tripura",
            locality: "Viveknagar / Amtali", type: "jagadhatri", loc: "P.O. Viveknagar, Amtali, Agartala",
            address: "P.O. Viveknagar, P.S. Amtali, Agartala, West Tripura 799130", pinCode: "799130",
            mapQuery: "Ramakrishna Mission Viveknagar Amtali Agartala 799130", lat: 23.7790, lng: 91.2790,
            contactNumber: "+91 7005436510", contactNote: "Mission Office",
            description: "Serene monastic campus in Viveknagar known for traditional Jagadhatri Puja, Durga Puja, and bhajan recitals.",
            openingInfo: "Campus Worship: Morning & Evening Arati Schedule"
        },
        {
            id: "agartala-mbb-saraswati", name: "M.B.B. College Campus (Saraswati Puja)", region: "agartala", district: "west-tripura",
            locality: "College Tilla", type: "saraswati", loc: "College Tilla, Agartala",
            address: "Maharaja Bir Bikram College, College Tilla, P.O. Agartala College, West Tripura 799004", pinCode: "799004",
            mapQuery: "Maharaja Bir Bikram College Agartala Tripura 799004", lat: 23.82778, lng: 91.29778,
            description: "Tripura's oldest premier college campus (est. 1947), a major hub for annual student Vasant Panchami Saraswati Puja.",
            openingInfo: "Daytime Campus Celebration on Vasant Panchami"
        },
        {
            id: "agartala-lakshmi-narayan", name: "Lakshmi Narayan Temple", region: "agartala", district: "west-tripura",
            locality: "Palace Compound", type: "lakshmi", loc: "Palace Compound, B.K. Road, Agartala",
            address: "Palace Compound, near B.K. Road, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "Lakshmi Narayan Temple Agartala Tripura 799001", lat: 23.83423, lng: 91.28290,
            description: "Heritage royal shrine built 1909–1923 by Maharaja Birendra Kishore Manikya, famed for Kojagari Lakshmi Puja & daily arati.",
            openingInfo: "Temple Hours: 6:00 AM – 12:30 PM, 4:00 PM – 8:30 PM"
        },
        {
            id: "agartala-chaturdasha-devata", name: "Chaturdasha Devata Temple (Kharchi Puja)", region: "agartala", district: "west-tripura",
            locality: "Old Agartala", type: "other", loc: "Old Agartala (Puran Habeli)",
            address: "Chaturdasha Devata Bari, Old Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "Chaturdasha Devata Temple Old Agartala Tripura", lat: 23.84138, lng: 91.34519,
            contactNumber: "+91 381-2325930", contactNote: "Tripura Tourism Helpline",
            photoUrl: "https://commons.wikimedia.org/wiki/Special:FilePath/CHATURDASH%20DEVTA%20TEMPLE,TRIPURA.jpg?width=640",
            photoLabel: "Chaturdasha Devata Temple (Wikimedia Commons)",
            description: "Temple of the Fourteen Royal Deities (including Shiva, Durga, Lakshmi, Saraswati, Kartik, Ganesh) and home of week-long Kharchi Puja.",
            openingInfo: "Temple Hours: 6:00 AM – 8:00 PM"
        },
        {
            id: "agartala-jagannath-bari", name: "Jagannath Bari Temple", region: "agartala", district: "west-tripura",
            locality: "Palace Compound", type: "other", loc: "Palace Compound, Agartala",
            address: "Palace Compound, near Ujjayanta Palace, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "Jagannath Bari Agartala Tripura 799001", lat: 23.83613, lng: 91.28011,
            description: "19th-century temple with distinctive stepped sikharas hosting Rath Yatra and major annual Vaishnavite pujas.",
            openingInfo: "Temple Hours: 6:00 AM – 8:30 PM"
        },
        {
            id: "agartala-umamaheshwar", name: "Umamaheshwar Temple", region: "agartala", district: "west-tripura",
            locality: "Palace Compound", type: "other", loc: "Palace Compound, Town Hall Rd, Agartala",
            address: "Palace Compound, Town Hall Road, Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "Umamaheshwar Temple Agartala Tripura 799001", lat: 23.83757, lng: 91.28174,
            description: "Historic Shiva-Parvati shrine near Ujjayanta Palace hosting Shivaratri, Durga Puja, and Chaitra celebrations.",
            openingInfo: "Temple Hours: 6:00 AM – 8:00 PM"
        },
        {
            id: "agartala-bodhjungnagar-vishwakarma", name: "Bodhjungnagar Industrial Area (Vishwakarma Puja Hub)", region: "agartala", district: "west-tripura",
            locality: "Bodhjungnagar", type: "vishwakarma", loc: "Bodhjungnagar Industrial Estate, West Tripura",
            address: "Bodhjungnagar Industrial Estate, West Tripura", pinCode: null,
            mapQuery: "Bodhjungnagar Industrial Estate Tripura", lat: 23.8950, lng: 91.3550,
            verificationStatus: "pending",
            description: "Major industrial and workshop belt near Agartala where Vishwakarma Puja is widely celebrated across factories and depots every September 17."
        },
        {
            id: "agartala-kaman-ganesh", name: "Kaman Chowmuhani Ganesh Puja Hub", region: "agartala", district: "west-tripura",
            locality: "Kaman Chowmuhani", type: "ganesh", loc: "Kaman Chowmuhani, Agartala",
            address: "Kaman Chowmuhani, Central Agartala, West Tripura 799001", pinCode: "799001",
            mapQuery: "Kaman Chowmuhani Agartala Tripura 799001", lat: 23.8318, lng: 91.2804,
            verificationStatus: "pending",
            description: "Central market intersection hosting seasonal Ganesh Chaturthi community pandals and evening cultural events."
        },
        {
            id: "agartala-ramnagar-kartik", name: "Ramnagar Community Kartik Puja Hub", region: "agartala", district: "west-tripura",
            locality: "Ramnagar", type: "kartik", loc: "Ramnagar, Agartala",
            address: "Ramnagar Neighborhoods, Agartala, West Tripura 799002", pinCode: "799002",
            mapQuery: "Ramnagar Agartala Tripura 799002", lat: 23.8358, lng: 91.2699,
            verificationStatus: "pending",
            description: "Traditional neighborhood celebration area in Ramnagar observing Kartik Puja with decorative arches and musical programs."
        },

        // WEST TRIPURA — RANIRBAZAR & JIRANIA
        {
            id: "ranirbazar-town-club", name: "Ranirbazar Town Club", region: "ranirbazar", district: "west-tripura",
            locality: "Ranirbazar", type: "durga", loc: "Main Road, Ranirbazar",
            address: "Main Road, Ranirbazar, West Tripura", pinCode: "799035",
            mapQuery: "Ranirbazar Town Club", lat: 23.8364, lng: 91.3672,
            description: "Main town community Durga Puja celebration in Ranirbazar along NH-8 east of Agartala."
        },
        {
            id: "ranirbazar-khayerpur", name: "Khayerpur Sarbajanin", region: "ranirbazar", district: "west-tripura",
            locality: "Khayerpur", type: "durga", loc: "Khayerpur, Ranirbazar",
            address: "Khayerpur, Old Agartala Corridor, West Tripura", pinCode: "799008",
            mapQuery: "Khayerpur Ranirbazar", lat: 23.8371, lng: 91.3342,
            description: "Khayerpur neighborhood Sarbajanin Durga Puja located along the historic Old Agartala corridor."
        },
        {
            id: "jirania-bazar", name: "Jirania Bazar Sarbajanin", region: "jirania", district: "west-tripura",
            locality: "Jirania Bazar", type: "durga", loc: "Jirania Bazar, Tripura",
            address: "Jirania Bazar, Jirania, West Tripura", pinCode: "799045",
            mapQuery: "Jirania Bazar", lat: 23.8375, lng: 91.4167,
            description: "Vibrant sub-divisional market Durga Puja pandal serving Jirania and nearby villages."
        },
        {
            id: "jirania-nit-agartala", name: "NIT Agartala Campus Saraswati & Durga Puja", region: "jirania", district: "west-tripura",
            locality: "Jirania / Barjala", type: "saraswati", loc: "NIT Agartala, Jirania, Tripura",
            address: "NIT Agartala Campus, Barjala, Jirania, West Tripura 799046", pinCode: "799046",
            mapQuery: "NIT Agartala", lat: 23.8409, lng: 91.4214,
            description: "National Institute of Technology Agartala student community organizing Saraswati Puja, Durga Puja, and cultural fests."
        },

        // GOMATI DISTRICT — UDAIPUR, MATABARI, AMARPUR
        {
            id: "gomati-tripureswari-matabari", name: "Tripura Sundari Temple (Matabari)", region: "udaipur", district: "gomati",
            locality: "Matabari", type: "kali", loc: "Matabari, Udaipur, Gomati",
            address: "Tripura Sundari Temple, Matabari, Udaipur, Gomati District, Tripura 799013", pinCode: "799013",
            mapQuery: "Tripura Sundari Temple Matabari Udaipur Tripura 799013", lat: 23.5126, lng: 91.4848,
            contactNumber: "+91 3821-223520", contactNote: "Matabari Temple Office",
            photoUrl: "https://commons.wikimedia.org/wiki/Special:FilePath/Tripureswari%20temple.jpg?width=640",
            photoLabel: "Tripura Sundari Temple, Matabari (Wikimedia Commons)",
            description: "One of the 51 Shakti Peethas (built 1501 by Maharaja Dhanya Manikya), world-famous for its massive Deepawali Kali Puja fair and continuous worship.",
            openingInfo: "Temple Hours: 5:00 AM – 9:00 PM (Open all night on Kali Puja)"
        },
        {
            id: "gomati-bhubaneshwari-temple", name: "Bhubaneswari Temple", region: "udaipur", district: "gomati",
            locality: "Rajnagar", type: "durga", loc: "Rajnagar, Udaipur, Gomati",
            address: "Bhubaneswari Temple, Rajnagar, Udaipur, Gomati District, Tripura 799120", pinCode: "799120",
            mapQuery: "Bhubaneswari Temple Rajnagar Udaipur Gomati Tripura", lat: 23.5290, lng: 91.5050,
            description: "17th-century royal temple beside the Gomati River (immortalized in Tagore's Rajarshi & Bisarjan), revered during Durga Puja & autumn festivals.",
            openingInfo: "Temple Hours: 6:00 AM – 7:00 PM"
        },
        {
            id: "udaipur-jamjuri", name: "Jamjuri Sarbajanin", region: "udaipur", district: "gomati",
            locality: "Matabari Road", type: "durga", loc: "Matabari Road, Udaipur",
            address: "Matabari Road, Udaipur, Gomati District, Tripura 799120", pinCode: "799120",
            mapQuery: "Udaipur Matabari Tripura", lat: 23.5162, lng: 91.4914,
            description: "Popular Udaipur community Durga Puja along Matabari Road welcoming devotees en route to Tripureswari."
        },
        {
            id: "udaipur-rameshwar", name: "Rameshwar Club", region: "udaipur", district: "gomati",
            locality: "Central Udaipur", type: "durga", loc: "Central Road, Udaipur",
            address: "Central Road, Udaipur, Gomati District, Tripura 799120", pinCode: "799120",
            mapQuery: "Rameshwar Club Udaipur", lat: 23.5338, lng: 91.4841,
            description: "Central Udaipur town club famous for grand thematic Durga Puja pandals and street illuminations."
        },
        {
            id: "udaipur-tepania", name: "Tepania Town Club", region: "udaipur", district: "gomati",
            locality: "Tepania", type: "durga", loc: "Tepania, Udaipur",
            address: "Tepania, Udaipur, Gomati District, Tripura 799120", pinCode: "799120",
            mapQuery: "Tepania Udaipur", lat: 23.5419, lng: 91.4718,
            description: "Tepania community celebration near Tepania Eco-Park on the northern approach to Udaipur."
        },
        {
            id: "gomati-chhabimura", name: "Chhabimura (Devtamura) Festival Site", region: "udaipur", district: "gomati",
            locality: "Amarpur", type: "other", loc: "Amarpur, Gomati District",
            address: "Chhabimura, Amarpur, Gomati District, Tripura 799101", pinCode: "799101",
            mapQuery: "Chhabimura Devtamura Amarpur Gomati Tripura", lat: 23.5300, lng: 91.6400,
            description: "15th–16th century rock-cut panels of Mahisasura Mardini, Shiva, Vishnu, and Kartik along the steep Gomati riverbank."
        },

        // SEPAHIJALA DISTRICT — BISHALGARH, KAMALASAGAR, MELAGHAR, SONAMURA
        {
            id: "agartala-kasba-kalibari", name: "Kamalasagar Kasba Kalibari", region: "bishalgarh", district: "sepahijala",
            locality: "Kamalasagar", type: "kali", loc: "Kamalasagar, Sepahijala",
            address: "Kasbeswari Kali Mata Temple, Kamalasagar, Sepahijala District, Tripura 799102", pinCode: "799102",
            mapQuery: "Kasba Kalibari Kamalasagar Sepahijala Tripura 799102", lat: 23.6636, lng: 91.2780,
            photoUrl: "https://commons.wikimedia.org/wiki/Special:FilePath/Kasbeswari%20Kali%20Mata.jpg?width=640",
            photoLabel: "Kasbeswari Kali Mata Temple (Wikimedia Commons)",
            description: "Historic 15th-century hilltop Maa Kali temple overlooking Kamalasagar Lake, a major center for Kali Puja fairs and daily darshan.",
            openingInfo: "Temple Hours: 6:00 AM – 8:30 PM (Extended on Kali Puja)"
        },
        {
            id: "bishalgarh-town-club", name: "Bishalgarh Town Club", region: "bishalgarh", district: "sepahijala",
            locality: "Office Tilla", type: "durga", loc: "Office Tilla, Bishalgarh",
            address: "Office Tilla, Bishalgarh, Sepahijala District, Tripura 799102", pinCode: "799102",
            mapQuery: "Bishalgarh Office Tilla", lat: 23.6746, lng: 91.2753,
            description: "Primary civic Durga Puja club in Bishalgarh drawing devotees from surrounding Sepahijala localities."
        },
        {
            id: "bishalgarh-gakulnagar", name: "Gakulnagar Sarbajanin", region: "bishalgarh", district: "sepahijala",
            locality: "Gakulnagar", type: "durga", loc: "Gakulnagar, Bishalgarh",
            address: "Gakulnagar, Bishalgarh, Sepahijala District, Tripura", pinCode: "799102",
            mapQuery: "Gakulnagar Bishalgarh", lat: 23.6941, lng: 91.2815,
            description: "Gakulnagar community pandal on NH-8 between Agartala and Bishalgarh hosting Durga & Kartik festivities."
        },
        {
            id: "sepahijala-neermahal-melaghar", name: "Neermahal & Melaghar Festival Precinct", region: "bishalgarh", district: "sepahijala",
            locality: "Melaghar", type: "other", loc: "Melaghar, Sepahijala",
            address: "Neermahal Water Palace, Rudrasagar Lake, Melaghar, Sepahijala 799115", pinCode: "799115",
            mapQuery: "Neermahal Melaghar Sepahijala Tripura 799115", lat: 23.4900, lng: 91.3300,
            contactNumber: "+91 381-2325930", contactNote: "Tripura Tourism Helpline",
            description: "Iconic Rudrasagar Lake royal water palace precinct hosting boat races, cultural fairs, and community festive celebrations."
        },
        {
            id: "sepahijala-sonamura-hub", name: "Sonamura Community Puja Hub", region: "bishalgarh", district: "sepahijala",
            locality: "Sonamura", type: "durga", loc: "Sonamura, Sepahijala",
            address: "Sonamura Nagar Panchayat Area, Sepahijala District, Tripura 799131", pinCode: "799131",
            mapQuery: "Sonamura Sepahijala Tripura 799131", lat: 23.4754, lng: 91.2646,
            verificationStatus: "pending",
            description: "Sub-divisional town hub celebrating community Durga Puja and Kali Puja across local Sonamura club committees."
        },

        // SOUTH TRIPURA DISTRICT — BELONIA, SANTIRBAZAR, SABROOM, PILAK
        {
            id: "belonia-town-hall", name: "Belonia Town Hall Sarbajanin", region: "belonia", district: "south-tripura",
            locality: "Town Hall Area", type: "durga", loc: "Town Hall, Belonia",
            address: "Town Hall Area, Belonia, South Tripura District 799155", pinCode: "799155",
            mapQuery: "Belonia Town Hall", lat: 23.2512, lng: 91.4547,
            description: "Belonia's central Sarbajanin Durga Puja celebration near Town Hall hosting cultural programs and evening arati."
        },
        {
            id: "belonia-bidyasagar", name: "Bidyasagar Club", region: "belonia", district: "south-tripura",
            locality: "College Tilla", type: "durga", loc: "College Tilla, Belonia",
            address: "College Tilla, Belonia, South Tripura District 799155", pinCode: "799155",
            mapQuery: "Bidyasagar Club Belonia", lat: 23.2478, lng: 91.4612,
            description: "Prominent College Tilla Durga Puja and Saraswati Puja community committee in Belonia."
        },
        {
            id: "southtripura-pilak-jolaibari", name: "Pilak Heritage Site (Jolaibari)", region: "belonia", district: "south-tripura",
            locality: "Jolaibari", type: "other", loc: "Jolaibari, South Tripura",
            address: "Pilak Archaeological & Cultural Precinct, Jolaibari, South Tripura 799141", pinCode: "799141",
            mapQuery: "Pilak Jolaibari South Tripura 799141", lat: 23.2200, lng: 91.6200,
            description: "Ancient 8th–12th century Hindu-Buddhist heritage site known for historic Surya, Ganesha, and Avalokitesvara sculptures and annual tourism festival."
        },
        {
            id: "southtripura-santirbazar-hub", name: "Santirbazar Town Community Pujas", region: "belonia", district: "south-tripura",
            locality: "Santirbazar", type: "durga", loc: "Santirbazar, South Tripura",
            address: "Santirbazar Municipal Council Area, Bokafa, South Tripura 799144", pinCode: "799144",
            mapQuery: "Santirbazar South Tripura 799144", lat: 23.3062, lng: 91.5576,
            verificationStatus: "pending",
            description: "Commercial town hub in South Tripura hosting multiple neighborhood Sharad Utsav and Deepawali Kali Puja pandals."
        },
        {
            id: "southtripura-sabroom-hub", name: "Sabroom Town Durga & Kali Puja Hub", region: "belonia", district: "south-tripura",
            locality: "Sabroom", type: "kali", loc: "Sabroom, South Tripura",
            address: "Sabroom Town, South Tripura District 799145", pinCode: "799145",
            mapQuery: "Sabroom South Tripura 799145", lat: 23.0038, lng: 91.7287,
            verificationStatus: "pending",
            description: "Southernmost sub-divisional town of Tripura organizing community Durga and Kali Puja celebrations."
        },

        // KHOWAI DISTRICT — KHOWAI, TELIAMURA
        {
            id: "khowai-town-hub", name: "Khowai Town Puja Committees", region: "khowai", district: "khowai",
            locality: "Khowai Puranbazar / Court", type: "durga", loc: "Khowai Town, Khowai District",
            address: "Khowai Puranbazar & Court Area, Khowai District, Tripura 799202", pinCode: "799202",
            mapQuery: "Khowai Town Khowai District Tripura 799202", lat: 24.0650, lng: 91.6050,
            verificationStatus: "pending",
            description: "District headquarters town hub featuring community Durga Puja, Kali Puja, and Saraswati Puja celebrations."
        },
        {
            id: "khowai-teliamura-hub", name: "Teliamura NH-8 Community Puja Hub", region: "khowai", district: "khowai",
            locality: "Teliamura", type: "kali", loc: "Teliamura, Khowai District",
            address: "Teliamura Municipal Area, National Highway 8, Khowai District, Tripura 799205", pinCode: "799205",
            mapQuery: "Teliamura Khowai Tripura 799205", lat: 23.7200, lng: 91.7400,
            verificationStatus: "pending",
            description: "Major NH-8 festive corridor in Khowai district hosting evening-illuminated Durga and Kali Puja community pandals."
        },

        // DHALAI DISTRICT — AMBASSA, KAMALPUR
        {
            id: "ambassa-town-club", name: "Ambassa Town Club", region: "ambassa", district: "dhalai",
            locality: "Ambassa Main Market", type: "durga", loc: "Main Market, Ambassa",
            address: "Main Market Area, Ambassa, Dhalai District, Tripura 799289", pinCode: "799289",
            mapQuery: "Ambassa Main Market", lat: 23.9277, lng: 91.8529,
            description: "Dhalai district headquarters Puja committee hosting central Sharadotsav and Deepawali celebrations."
        },
        {
            id: "ambassa-dalubari", name: "Dalubari Sarbajanin", region: "ambassa", district: "dhalai",
            locality: "Dalubari", type: "durga", loc: "Dalubari, Ambassa",
            address: "Dalubari, Ambassa, Dhalai District, Tripura 799289", pinCode: "799289",
            mapQuery: "Dalubari Ambassa", lat: 23.9312, lng: 91.8448,
            description: "Dalubari neighborhood community Durga Puja celebration welcoming families across Ambassa."
        },
        {
            id: "dhalai-kamalpur-hub", name: "Kamalpur Sub-Division Puja Hub", region: "ambassa", district: "dhalai",
            locality: "Kamalpur", type: "durga", loc: "Kamalpur, Dhalai District",
            address: "Kamalpur Town, Dhalai District, Tripura 799285", pinCode: "799285",
            mapQuery: "Kamalpur Dhalai Tripura 799285", lat: 24.1977, lng: 91.8349,
            verificationStatus: "pending",
            description: "Sub-divisional town hub in northern Dhalai hosting neighborhood Durga, Kali, and Saraswati celebrations."
        },

        // UNAKOTI DISTRICT — KUMARGHAT, KAILASHAHAR, UNAKOTI HERITAGE
        {
            id: "kumarghat-subhas-sangha", name: "Subhas Sangha Club", region: "kumarghat", district: "unakoti",
            locality: "Kumarghat", type: "durga", loc: "Subhas Sangha, Kumarghat",
            address: "Subhas Sangha, Kumarghat, Unakoti District, Tripura 799264", pinCode: "799264",
            mapQuery: "Kumarghat Subhas Sangha Club, Tripura 799264", lat: 24.1608, lng: 92.0372,
            description: "Key community Durga Puja committee in Kumarghat known for festive lighting and cultural evenings."
        },
        {
            id: "kumarghat-deshbandhu", name: "Deshbandhu Chittarangan Club", region: "kumarghat", district: "unakoti",
            locality: "Pabiacherra / Darchawi Rd", type: "durga", loc: "Drachwai Road, Kumarghat",
            address: "525Q+65P, Darchawi Rd, opp. Pabiacherra School Playground, Kumarghat, Unakoti 799264", pinCode: "799264",
            mapQuery: "525Q+65P, Darchawi Rd, opp. Pabiacherra School Playground, Kumarghat, Tripura 799264", plusCode: "525Q+65P",
            description: "Large playground-side community pandal in Pabiacherra, Kumarghat."
        },
        {
            id: "kumarghat-youth-club", name: "Youth Club Kumarghat", region: "kumarghat", district: "unakoti",
            locality: "Bus Stand Road", type: "durga", loc: "Bus Stand Road, Kumarghat",
            address: "527Q+XCX, NH108, Kumarghat, Pabiachhara, Unakoti 799264", pinCode: "799264",
            mapQuery: "527Q+XCX, NH108, Kumarghat, Pabiachhara part, Tripura 799264", plusCode: "527Q+XCX",
            description: "Centrally accessible NH108 Durga Puja committee near Kumarghat Bus Stand."
        },
        {
            id: "kumarghat-nabarag-sangha", name: "Nabarag Sangha", region: "kumarghat", district: "unakoti",
            locality: "Pabiacherra", type: "durga", loc: "Near Bhabatarini Mandir, Kumarghat",
            address: "526R+VPH, Pabiacherra, Kumarghat, Unakoti 799264", pinCode: "799264",
            mapQuery: "526R+VPH, Pabiacherra, Kumarghat, Tripura 799264", plusCode: "526R+VPH",
            description: "Devotional Durga Puja near Bhabatarini Mandir in Pabiacherra, Kumarghat."
        },
        {
            id: "kumarghat-jacobin-club", name: "Jacobin Club", region: "kumarghat", district: "unakoti",
            locality: "Town Hall Area", type: "durga", loc: "Near Town Hall, Kumarghat",
            address: "528W+H4, Near Town Hall, Kumarghat, Unakoti 799264", pinCode: "799264",
            mapQuery: "528W+H4 Kumarghat, Tripura 799264", plusCode: "528W+H4",
            description: "Town Hall locality club celebrating Sarbajanin Durga Puja with music and arati."
        },
        {
            id: "kumarghat-ami-hindhu", name: "Ami Hindhu Durga Puja Committee", region: "kumarghat", district: "unakoti",
            locality: "Fatikroy", type: "durga", loc: "Fatikroy Class 12 School Ground, Kumarghat",
            address: "52H9+6VF, Fatikroy School Ground, Fatikroy, Unakoti 799290", pinCode: "799290",
            mapQuery: "52H9+6VF, Fatikroy, Tripura 799290", plusCode: "52H9+6VF",
            description: "Major Fatikroy ground Durga Puja celebration serving northern Unakoti visitors."
        },
        {
            id: "kumarghat-india-club", name: "India Club Kanchanbari", region: "kumarghat", district: "unakoti",
            locality: "Kanchanbari", type: "durga", loc: "Kanchanbari Market, Unakoti",
            address: "4X5M+QPM, Kanchanbari Market, Unakoti District, Tripura", pinCode: "799288",
            mapQuery: "4X5M+QPM, Kanchanbari, Tripura", plusCode: "4X5M+QPM",
            description: "Kanchanbari Market area community pandal hosting vibrant Sharadotsav gatherings."
        },
        {
            id: "kumarghat-central-road", name: "Central Road Sarbajanin", region: "kumarghat", district: "unakoti",
            locality: "Kumarghat Main Market", type: "durga", loc: "Main Market, Kumarghat",
            address: "Main Market, Central Road, Kumarghat, Unakoti 799264", pinCode: "799264",
            mapQuery: "Kumarghat Main Market", lat: 24.1619, lng: 92.0384,
            description: "Busy commercial heart Durga Puja in Kumarghat Main Market."
        },
        {
            id: "kailashahar-govindapur", name: "Govindapur Sarbajanin", region: "kailashahar", district: "unakoti",
            locality: "Govindapur", type: "durga", loc: "Govindapur, Kailashahar",
            address: "Govindapur, Kailashahar, Unakoti District, Tripura 799277", pinCode: "799277",
            mapQuery: "Govindapur Kailashahar", lat: 24.3274, lng: 92.0048,
            description: "Well-known Kailashahar Sarbajanin Durga Puja in Govindapur."
        },
        {
            id: "kailashahar-paiturbazar", name: "Paiturbazar Jubak Sangha", region: "kailashahar", district: "unakoti",
            locality: "Paiturbazar", type: "durga", loc: "Paiturbazar, Kailashahar",
            address: "Paiturbazar, Kailashahar, Unakoti District, Tripura 799277", pinCode: "799277",
            mapQuery: "Paiturbazar Kailashahar", lat: 24.3358, lng: 92.0124,
            description: "Active Paiturbazar youth club celebrated for thematic Durga and Kali Puja pandals."
        },
        {
            id: "kailashahar-town-hall", name: "Kailashahar Town Hall Club", region: "kailashahar", district: "unakoti",
            locality: "Town Hall Area", type: "durga", loc: "Town Hall Area, Kailashahar",
            address: "Town Hall Area, Kailashahar, Unakoti District, Tripura 799277", pinCode: "799277",
            mapQuery: "Kailashahar Town Hall", lat: 24.3315, lng: 92.0085,
            description: "Central Kailashahar town Durga Puja venue near the district headquarters."
        },
        {
            id: "unakoti-rock-temple", name: "Unakoti Rock-Cut Heritage Precinct", region: "kailashahar", district: "unakoti",
            locality: "Unakoti", type: "ganesh", loc: "Unakoti, Kailashahar",
            address: "Unakoti Heritage Site, Kailashahar, Unakoti District, Tripura 799277", pinCode: "799277",
            mapQuery: "Unakoti Rock Carvings Kailashahar Tripura 799277", lat: 24.3300, lng: 92.0200,
            contactNumber: "+91 381-2325930", contactNote: "Tripura Tourism Helpline",
            photoUrl: "https://commons.wikimedia.org/wiki/Special:FilePath/A%20View%20of%20Unakoti,%20Tripura.jpg?width=640",
            photoLabel: "Unakoti Rock-Cut Sculptures (Wikimedia Commons)",
            description: "7th–9th century Shaivite pilgrimage site famed for colossal rock-cut Shiva, Ganesha, and Durga carvings and Ashokastami / Shivaratri melas."
        },

        // NORTH TRIPURA DISTRICT — DHARMANAGAR, PANISAGAR, KANCHANPUR
        {
            id: "dharmanagar-town-club", name: "Town Club Dharmanagar", region: "dharmanagar", district: "north-tripura",
            locality: "College Road", type: "durga", loc: "College Road, Dharmanagar",
            address: "College Road, Dharmanagar, North Tripura 799250", pinCode: "799250",
            mapQuery: "Town Club Dharmanagar", lat: 24.3742, lng: 92.1642,
            description: "Leading College Road Durga Puja committee in Dharmanagar, North Tripura."
        },
        {
            id: "dharmanagar-vivekananda", name: "Vivekananda Club", region: "dharmanagar", district: "north-tripura",
            locality: "Dighir Par", type: "durga", loc: "Dighir Par, Dharmanagar",
            address: "Dighir Par, Dharmanagar, North Tripura 799250", pinCode: "799250",
            mapQuery: "Vivekananda Club Dharmanagar", lat: 24.3774, lng: 92.1678,
            description: "Scenic lakeside Dighir Par Durga Puja featuring reflective illuminations."
        },
        {
            id: "dharmanagar-padmapur", name: "Padmapur Club", region: "dharmanagar", district: "north-tripura",
            locality: "Padmapur / Jurkalpat", type: "durga", loc: "Padmapur Road, Jurkalpat, Dharmanagar",
            address: "Padmapur Rd, Jurkalpat, Dharmanagar, North Tripura 799253", pinCode: "799253",
            mapQuery: "Padmapur Rd, jurkalpat, Dharmanagar, Tripura 799253", lat: 24.3698, lng: 92.1712,
            description: "Padmapur Road neighborhood community Puja hosting cultural events and traditional arati."
        },
        {
            id: "dharmanagar-club-concensus", name: "Club Concensus", region: "dharmanagar", district: "north-tripura",
            locality: "Algapur / Jail Road", type: "durga", loc: "Jail Road, Algapur, Dharmanagar",
            address: "95F4+Q2J, Jail Road, Algapur, Dharmanagar, Baruakandi, North Tripura 799253", pinCode: "799253",
            mapQuery: "95F4+Q2J, Jail Road, Algapur, Dharmanagar, Baruakandi, Tripura 799253", plusCode: "95F4+Q2J",
            description: "Jail Road creative pandal organizer in Algapur, Dharmanagar."
        },
        {
            id: "dharmanagar-nayapara", name: "NayaPara Club", region: "dharmanagar", district: "north-tripura",
            locality: "Nayapara", type: "durga", loc: "Nayapara, Dharmanagar",
            address: "95P9+65C, Power House Quarter Complex, Dharmanagar, North Tripura 799250", pinCode: "799250",
            mapQuery: "95P9+65C, Power House Quater Complex, Dharmanagar, Tripura 799250", plusCode: "95P9+65C",
            description: "Popular Nayapara community Puja near the Power House Complex in Dharmanagar."
        },
        {
            id: "dharmanagar-apanjan", name: "Apanjan Club", region: "dharmanagar", district: "north-tripura",
            locality: "Chandrapur", type: "durga", loc: "Hospital Road, Chandrapur, Dharmanagar",
            address: "Hospital Road, Chandrapur, Dharmanagar, Baruakandi, North Tripura 799251", pinCode: "799251",
            mapQuery: "Hospital Road, Chandrapur, Dharmanagar, Baruakandi, Tripura 799251", lat: 24.3792, lng: 92.1615,
            description: "Hospital Road Durga Puja celebration known across Chandrapur, Dharmanagar."
        },
        {
            id: "northtripura-panisagar-hub", name: "Panisagar Community Puja Hub", region: "dharmanagar", district: "north-tripura",
            locality: "Panisagar", type: "durga", loc: "Panisagar, North Tripura",
            address: "Panisagar Nagar Panchayat Area, North Tripura District 799260", pinCode: "799260",
            mapQuery: "Panisagar North Tripura 799260", lat: 24.2500, lng: 92.1400,
            verificationStatus: "pending",
            description: "Panisagar sub-divisional town hub hosting local community Durga and Kali Puja pandals."
        },
        {
            id: "northtripura-kanchanpur-hub", name: "Kanchanpur Sub-Division Puja Hub", region: "dharmanagar", district: "north-tripura",
            locality: "Kanchanpur", type: "kali", loc: "Kanchanpur, North Tripura",
            address: "Kanchanpur Town, North Tripura District 799270", pinCode: "799270",
            mapQuery: "Kanchanpur North Tripura 799270", lat: 23.9900, lng: 92.2100,
            verificationStatus: "pending",
            description: "Kanchanpur town area celebrating community Durga Puja, Kali Puja, and local temple festivals."
        }
    ];

    const SMART_FEST_PANDALS = RAW_PANDALS.map(function (pandal) {
        const regionMeta = TRIPURA_REGIONS[pandal.region] || TRIPURA_REGIONS.agartala;
        const districtKey = pandal.district || regionMeta.district || "west-tripura";
        const districtMeta = TRIPURA_DISTRICTS[districtKey] || TRIPURA_DISTRICTS["west-tripura"];
        const categoryMeta = EVENT_CATEGORIES[pandal.type] || PUJA_CATEGORIES[pandal.type] || PUJA_CATEGORIES.other;

        let lat = pandal.lat;
        let lng = pandal.lng;
        if ((typeof lat !== "number" || typeof lng !== "number") && pandal.plusCode) {
            const decoded = recoverPlusCode(pandal.plusCode, regionMeta.lat, regionMeta.lng);
            if (decoded) {
                lat = decoded.lat;
                lng = decoded.lng;
            }
        }

        const hasCoords = typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng);
        const verificationStatus = pandal.verificationStatus === "pending"
            ? "pending"
            : (hasCoords ? "verified" : "pending");

        const openingInfo = pandal.openingInfo || (pandal.type === "kali"
            ? "Festival Darshan: Evening 5:30 PM – Late Night (seasonal schedule)"
            : "Festival Darshan: Morning 6:00 AM – 11:30 PM (Peak: 6:00 PM – 10:30 PM)");

        const finalLat = hasCoords ? lat : regionMeta.lat;
        const finalLng = hasCoords ? lng : regionMeta.lng;
        const inAppMapUrl = "map.html?pandal=" + encodeURIComponent(pandal.id) + "&directions=1";

        const communities = resolveVerifiedCommunities(pandal);
        const communityLabels = communities.map(function (k) {
            return COMMUNITY_MAP[k] ? COMMUNITY_MAP[k].label : k;
        });

        const religionGroup = pandal.religionGroup || categoryMeta.group || (communities.indexOf("hindu") >= 0 ? "hindu" : "cultural");
        const isPopular = Boolean(pandal.isPopular || pandal.isFeatured || pandal.contactNumber || VERIFIED_ENTRY_COMMUNITIES[pandal.id]);

        return {
            id: pandal.id,
            name: pandal.name,
            region: pandal.region,
            regionLabel: regionMeta.label,
            district: districtKey,
            districtLabel: districtMeta.label,
            locality: pandal.locality || regionMeta.label,
            pinCode: pandal.pinCode || null,
            type: pandal.type,
            religionGroup: religionGroup,
            categoryLabel: categoryMeta.label,
            categoryIcon: categoryMeta.icon,
            communities: communities,
            communityLabels: communityLabels,
            openingInfo: openingInfo,
            dateLabel: pandal.dateLabel || "Annual Festival Schedule (Dates vary by calendar)",
            durationLabel: pandal.durationLabel || "Multi-day community celebration",
            significance: pandal.significance || ("Traditional " + categoryMeta.label + " celebration preserving Tripura's living heritage."),
            organiser: pandal.organiser || "Local Festival / Community Committee",
            isPopular: isPopular,
            loc: pandal.loc,
            address: pandal.address || (pandal.loc + ", " + districtMeta.label + ", Tripura" + (pandal.pinCode ? " " + pandal.pinCode : "")),
            mapQuery: pandal.mapQuery,
            lat: finalLat,
            lng: finalLng,
            inAppMapUrl: inAppMapUrl,
            googleMapsUrl: inAppMapUrl,
            contactNumber: pandal.contactNumber || null,
            contactNote: pandal.contactNote || null,
            description: pandal.description || (pandal.name + " celebrates " + categoryMeta.label + " in " + (pandal.locality || regionMeta.label) + ", " + districtMeta.label + "."),
            photoUrl: null,
            photoLabel: "SMART FEST Cultural Emblem",
            verificationStatus: verificationStatus
        };
    });

    function getVerifiedPandals() {
        return SMART_FEST_PANDALS.filter(function (p) {
            return p.verificationStatus === "verified";
        });
    }

    function getPandalArtworkSvg() {
        return (
            "<svg viewBox='0 0 320 100' xmlns='http://www.w3.org/2000/svg' style='width:100%;height:100%;display:block;'>" +
                "<rect width='320' height='100' fill='#14100c'/>" +
                "<text x='50%' y='54%' dominant-baseline='middle' text-anchor='middle' fill='#e4ad4c' font-size='34' font-family='Segoe UI Symbol, Nirmala UI, sans-serif'>卐</text>" +
            "</svg>"
        );
    }

    const exportsObj = {
        SWASTIK_SYMBOL: SWASTIK_SYMBOL,
        TRIPURA_DISTRICTS: TRIPURA_DISTRICTS,
        TRIPURA_REGIONS: TRIPURA_REGIONS,
        PUJA_CATEGORIES: PUJA_CATEGORIES,
        EVENT_CATEGORIES: EVENT_CATEGORIES,
        RELIGION_GROUPS: RELIGION_GROUPS,
        COMMUNITY_CATEGORIES: COMMUNITY_CATEGORIES,
        COMMUNITY_MAP: COMMUNITY_MAP,
        resolveVerifiedCommunities: resolveVerifiedCommunities,
        SMART_FEST_PANDALS: SMART_FEST_PANDALS,
        getVerifiedPandals: getVerifiedPandals,
        recoverPlusCode: recoverPlusCode,
        getPandalArtworkSvg: getPandalArtworkSvg
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = exportsObj;
    } else {
        global.SMART_FEST_DATA = exportsObj;
    }
})(typeof window !== "undefined" ? window : globalThis);
