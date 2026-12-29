(function (global) {
    "use strict";

    const LANG_KEY = "smartFestLang";

    const DICT = {
        en: {
            code: "en",
            label: "English",
            app_tagline: "Every Community. Every Culture. Every Celebration.",
            platform_sub: "Tripura's All-in-One Festival & Cultural Discovery Platform",
            hero_welcome: "WELCOME TO TRIPURA",
            hero_title_1: "Discover",
            hero_title_accent: "Tripura's",
            hero_title_2: "Festivals",
            hero_desc: "Explore religious celebrations, indigenous tribal traditions, cultural fairs, music gatherings and community events across all 8 districts of Tripura.",
            nav_home: "Home",
            nav_explore: "Explore",
            nav_ai: "AI Trip",
            nav_map: "Live Map",
            nav_trips: "My Trips",
            explore_heading: "Explore All Festivals & Celebrations",
            explore_sub: "Discover the rich cultural diversity of Tripura! Explore religious festivals, traditional celebrations, indigenous tribal festivals, cultural events and local community gatherings across all 8 districts.",
            cat_title: "Festivals & Communities",
            stories_title: "Community Stories & Heritage",
            calendar_title: "Festival Calendar",
            submit_title: "Submit Community Event",
            reminders_title: "My Festival Reminders"
        },
        bn: {
            code: "bn",
            label: "বাংলা (Bengali)",
            app_tagline: "প্রতিটি সমাজ। প্রতিটি সংস্কৃতি। প্রতিটি উৎসব।",
            platform_sub: "ত্রিপুরার সর্বজনীন উৎসব ও সংস্কৃতি অনুসন্ধান প্ল্যাটফর্ম",
            hero_welcome: "ত্রিপুরায় স্বাগতম",
            hero_title_1: "আবিষ্কার করুন",
            hero_title_accent: "ত্রিপুরার",
            hero_title_2: "সব উৎসব",
            hero_desc: "ত্রিপুরার ৮টি জেলার সকল ধর্মীয় উৎসব, জনজাতি ঐতিহ্য, সাংস্কৃতিক মেলা ও সামাজিক অনুষ্ঠান সহজে খুঁজুন।",
            nav_home: "হোম",
            nav_explore: "অন্বেষণ",
            nav_ai: "এআই ট্রিপ",
            nav_map: "লাইভ ম্যাপ",
            nav_trips: "আমার ট্রিপ",
            explore_heading: "সকল উৎসব ও অনুষ্ঠান অন্বেষণ করুন",
            explore_sub: "ত্রিপুরার ৮টি জেলার ধর্মীয় উৎসব, আদিবাসী-জনজাতি ঐতিহ্য, সাংস্কৃতিক অনুষ্ঠান এবং স্থানীয় সামাজিক মিলনমেলা খুঁজুন।",
            cat_title: "উৎসব ও সম্প্রদায়",
            stories_title: "সম্প্রদায়ের গল্প ও ঐতিহ্য",
            calendar_title: "উৎসবের ক্যালেন্ডার",
            submit_title: "অনুষ্ঠান জমা দিন",
            reminders_title: "উৎসবের রিমাইন্ডার"
        },
        trp: {
            code: "trp",
            label: "Kokborok",
            app_tagline: "Bophang Dopha. Bophang Hukumu. Bophang Ter.",
            platform_sub: "Tripura ni Joto Dopha ni Ter tei Hukumu Naima App",
            hero_welcome: "TRIPURA O PHAIDI",
            hero_title_1: "Naiwi Naidi",
            hero_title_accent: "Tripura ni",
            hero_title_2: "Ter Rwk",
            hero_desc: "Tripura ni 8 district o tongnai joto dopharwk ni ter, hukumu, mela tei kothoma rwngna bagwi naisingdi.",
            nav_home: "Nok",
            nav_explore: "Naiwi Naidi",
            nav_ai: "AI Lama",
            nav_map: "Live Map",
            nav_trips: "Ani Lama",
            explore_heading: "Joto Ter tei Hukumu Rwk Naisingdi",
            explore_sub: "Tripura ni 8 district o joto dopharwk ni ter, indigenous celebration, church & Eid festival tei mela rwk naisingdi.",
            cat_title: "Ter tei Dopharwk",
            stories_title: "Dopharwk ni Kothoma",
            calendar_title: "Ter Calendar",
            submit_title: "Ter Kothoma Rwdi",
            reminders_title: "Ter Reminder Rwk"
        }
    };

    function getLanguage() {
        try {
            const saved = localStorage.getItem(LANG_KEY);
            if (saved && DICT[saved]) return saved;
        } catch (e) {}
        return "en";
    }

    function setLanguage(code) {
        const clean = DICT[code] ? code : "en";
        try {
            localStorage.setItem(LANG_KEY, clean);
        } catch (e) {}
        applyTranslations(clean);
        try {
            global.dispatchEvent(new CustomEvent("smartfest:lang", { detail: { lang: clean } }));
        } catch (e) {}
        return clean;
    }

    function t(key, fallback) {
        const lang = getLanguage();
        return (DICT[lang] && DICT[lang][key]) || DICT.en[key] || fallback || key;
    }

    function applyTranslations(langCode) {
        const lang = DICT[langCode || getLanguage()] || DICT.en;
        document.documentElement.lang = lang.code === "bn" ? "bn" : "en";
        document.querySelectorAll("[data-i18n]").forEach(function (el) {
            const k = el.getAttribute("data-i18n");
            if (k && lang[k]) {
                el.textContent = lang[k];
            }
        });
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", function () { applyTranslations(); });
    } else {
        applyTranslations();
    }

    global.SMART_FEST_I18N = {
        LANGUAGES: Object.keys(DICT).map(function (k) { return { code: k, label: DICT[k].label }; }),
        getLanguage: getLanguage,
        setLanguage: setLanguage,
        t: t,
        applyTranslations: applyTranslations
    };
})(window);
