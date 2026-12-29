(function (global) {
    "use strict";

    const ADMIN_TOKEN_KEY = "festigoAdminToken";

    const state = {
        apiBase: "",
        admin: null,
        activeTab: "dashboard",
        activeSubtab: "banners",
        categories: [],
        festivals: [],
        pandals: [],
        users: [],
        announcements: [],
        itineraries: [],
        banners: [],
        feedback: [],
        subAdmins: [],
        cms: { homepage: {}, important_info: {} },
        confirmResolver: null
    };

    function esc(str) {
        return String(str === undefined || str === null ? "" : str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function fmtDate(iso) {
        if (!iso) return "—";
        try {
            return new Date(iso).toLocaleString("en-IN", {
                day: "2-digit", month: "short", year: "numeric",
                hour: "2-digit", minute: "2-digit"
            });
        } catch (e) {
            return iso;
        }
    }

    function showToast(msg) {
        const el = document.getElementById("adminToast");
        el.textContent = msg;
        el.style.display = "block";
        clearTimeout(el._timer);
        el._timer = setTimeout(function () { el.style.display = "none"; }, 2800);
    }

    function showAuthAlert(msg, type) {
        const el = document.getElementById("authAlert");
        el.textContent = msg || "";
        el.className = "alert-banner " + (msg ? (type || "error") : "");
    }

    function getStoredAdminToken() {
        try { return sessionStorage.getItem(ADMIN_TOKEN_KEY) || ""; } catch (e) { return ""; }
    }

    function setStoredAdminToken(token) {
        try {
            if (token) sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
            else sessionStorage.removeItem(ADMIN_TOKEN_KEY);
        } catch (e) {}
    }

    async function probeAuthStatus(baseUrl) {
        const token = getStoredAdminToken();
        const headers = token ? { Authorization: "Bearer " + token } : {};
        const resp = await fetch(baseUrl + "/api/admin/auth/status", {
            credentials: baseUrl ? "omit" : "same-origin",
            headers: headers,
            cache: "no-store"
        });
        const ct = (resp.headers.get("content-type") || "").toLowerCase();
        if (!resp.ok || !ct.includes("application/json")) {
            throw new Error("Non-JSON or error status (" + resp.status + ")");
        }
        return resp.json();
    }

    async function detectBackendAndStatus() {
        const isStaticOrAltLocal = global.location.protocol === "file:" ||
            (["localhost", "127.0.0.1"].includes(global.location.hostname) && global.location.port !== "3000");

        if (global.location.protocol !== "file:") {
            try {
                const status = await probeAuthStatus("");
                state.apiBase = "";
                return status;
            } catch (e) {
                if (!isStaticOrAltLocal) throw e;
            }
        }

        const localNodeStatus = await probeAuthStatus("http://localhost:3000");
        state.apiBase = "http://localhost:3000";
        return localNodeStatus;
    }

    async function api(url, options) {
        const opts = Object.assign({
            credentials: state.apiBase ? "omit" : "same-origin",
            headers: {}
        }, options || {});
        const token = getStoredAdminToken();
        if (token && !opts.headers.Authorization) {
            opts.headers.Authorization = "Bearer " + token;
        }
        if (opts.body && typeof opts.body === "object" && !(opts.body instanceof FormData)) {
            opts.headers["Content-Type"] = "application/json";
            opts.body = JSON.stringify(opts.body);
        }
        const fullUrl = state.apiBase + url;
        const resp = await fetch(fullUrl, opts);
        let data = {};
        try { data = await resp.json(); } catch (e) {}
        if (!resp.ok) {
            if (resp.status === 401 && url.indexOf("/api/admin/auth/") < 0) {
                setStoredAdminToken("");
                enterAuthScreen(false);
            }
            if (resp.status === 405) {
                throw new Error("HTTP 405: This static host does not support Admin API requests. Run 'npm start' and open http://localhost:3000/admin.html (or deploy via Node.js hosting such as Render).");
            }
            throw new Error(data.error || ("Request failed (" + resp.status + ")"));
        }
        return data;
    }

    function askConfirm(title, message, btnLabel) {
        return new Promise(function (resolve) {
            state.confirmResolver = resolve;
            document.getElementById("confirmTitle").textContent = title || "Confirm Action";
            document.getElementById("confirmMessage").textContent = message || "Are you sure?";
            document.getElementById("confirmProceedBtn").textContent = btnLabel || "Confirm";
            document.getElementById("confirmModal").classList.add("open");
        });
    }

    function resolveConfirm(ok) {
        document.getElementById("confirmModal").classList.remove("open");
        const r = state.confirmResolver;
        state.confirmResolver = null;
        if (r) r(Boolean(ok));
    }

    function openModal(title, html) {
        document.getElementById("modalTitle").textContent = title;
        document.getElementById("modalBody").innerHTML = html;
        document.getElementById("adminModal").classList.add("open");
    }

    function closeModal() {
        document.getElementById("adminModal").classList.remove("open");
        document.getElementById("modalBody").innerHTML = "";
    }

    async function uploadImageFile(fileInputEl, targetUrlInputId, previewImgId) {
        const file = fileInputEl.files && fileInputEl.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async function () {
            try {
                showToast("Uploading image...");
                const res = await api("/api/admin/upload", {
                    method: "POST",
                    body: { fileName: file.name, dataUrl: reader.result }
                });
                const urlInput = document.getElementById(targetUrlInputId);
                if (urlInput) urlInput.value = res.url;
                const prev = document.getElementById(previewImgId);
                if (prev) {
                    prev.src = res.url;
                    prev.style.display = "block";
                }
                showToast("Image uploaded");
            } catch (err) {
                showToast(err.message);
            }
        };
        reader.readAsDataURL(file);
    }

    function openDrawer() {
        document.getElementById("mobileDrawer").classList.add("open");
        document.getElementById("drawerBackdrop").classList.add("open");
    }

    function closeDrawer() {
        document.getElementById("mobileDrawer").classList.remove("open");
        document.getElementById("drawerBackdrop").classList.remove("open");
    }

    function toggleDrawer() {
        const drawer = document.getElementById("mobileDrawer");
        if (drawer && drawer.classList.contains("open")) closeDrawer();
        else openDrawer();
    }

    function enterAuthScreen(needsSetup) {
        state.admin = null;
        closeDrawer();
        document.body.classList.remove("is-admin-authed");
        const shell = document.getElementById("adminShell");
        shell.classList.remove("wide-ready");
        shell.classList.add("auth-mode");
        document.getElementById("authView").classList.remove("hidden");
        document.getElementById("workspaceShell").classList.add("hidden");
        document.getElementById("moduleTabs").classList.add("hidden");
        document.getElementById("adminBottomNav").classList.add("hidden");
        document.getElementById("adminHeaderControls").classList.add("hidden");
        document.getElementById("hamburgerBtn").classList.add("hidden");
        document.getElementById("adminHeaderSub").textContent = "Protected Access Gate";

        if (needsSetup) {
            document.getElementById("authTitle").textContent = "First-Time Admin Setup";
            document.getElementById("authSubtitle").textContent = "Create your SMART FEST Super Administrator account.";
            document.getElementById("setupForm").classList.remove("hidden");
            document.getElementById("loginForm").classList.add("hidden");
        } else {
            document.getElementById("authTitle").textContent = "Protected Admin Access";
            document.getElementById("authSubtitle").textContent = "Sign in with your administrator credentials.";
            document.getElementById("setupForm").classList.add("hidden");
            document.getElementById("loginForm").classList.remove("hidden");
        }
    }

    function enterWorkspace(admin) {
        state.admin = admin;
        showAuthAlert("");
        document.body.classList.add("is-admin-authed");
        const shell = document.getElementById("adminShell");
        shell.classList.remove("auth-mode");
        shell.classList.add("wide-ready");
        document.getElementById("authView").classList.add("hidden");
        document.getElementById("workspaceShell").classList.remove("hidden");
        document.getElementById("moduleTabs").classList.remove("hidden");
        document.getElementById("adminBottomNav").classList.remove("hidden");
        document.getElementById("adminHeaderControls").classList.remove("hidden");
        document.getElementById("hamburgerBtn").classList.remove("hidden");
        document.getElementById("adminRoleBadge").textContent = admin.roleLabel || admin.role;
        document.getElementById("adminHeaderSub").textContent = admin.name + " • " + admin.email;
        document.getElementById("drawerAdminName").textContent = admin.name;
        document.getElementById("drawerAdminMeta").textContent = (admin.roleLabel || admin.role) + " • " + admin.email;
        switchTab("dashboard");
    }

    function switchTab(tabName) {
        if (!tabName) return;
        closeDrawer();
        state.activeTab = tabName;
        document.querySelectorAll(".tab-panel").forEach(function (el) { el.classList.add("hidden"); });
        const target = document.getElementById("tab-" + tabName);
        if (target) target.classList.remove("hidden");

        document.querySelectorAll(".module-tab, .side-nav-btn").forEach(function (btn) {
            btn.classList.toggle("active", btn.dataset.tab === tabName);
        });
        document.querySelectorAll("#adminBottomNav .nav-item").forEach(function (btn) {
            btn.classList.toggle("active", Boolean(btn.dataset.tab) && btn.dataset.tab === tabName);
        });

        if (tabName === "dashboard") loadDashboard();
        else if (tabName === "festivals") loadFestivals();
        else if (tabName === "pandals") loadPandals();
        else if (tabName === "users") loadUsers();
        else if (tabName === "content") loadContent();
        else if (tabName === "itineraries") loadItineraries();
        else if (tabName === "app") loadAppManager();
        else if (tabName === "settings") loadSettings();
    }

    // 1. DASHBOARD
    async function loadDashboard() {
        try {
            const data = await api("/api/admin/dashboard");
            const s = data.stats || {};
            const cards = [
                { label: "Total Users", val: s.totalUsers || 0, sub: (s.registeredUsers || 0) + " registered • " + (s.guestUsers || 0) + " guest", icon: "👥" },
                { label: "Festivals", val: s.totalFestivals || 0, sub: (s.activeFestivals || 0) + " active/upcoming • " + (s.pendingSubmissions || 0) + " submissions", icon: "🎉" },
                { label: "Event Venues", val: s.totalPandals || 0, sub: (s.verifiedPandals || 0) + " verified • " + (s.featuredPandals || 0) + " featured", icon: "📍" },
                { label: "Saved Trips", val: s.totalItineraries || 0, sub: (s.openFeedback || 0) + " open reports • " + (s.activeAnnouncements || 0) + " notices", icon: "🧭" }
            ];
            document.getElementById("dashboardStatsGrid").innerHTML = cards.map(function (c) {
                return "<div class='stat-card'>" +
                    "<div class='stat-top'><span>" + esc(c.label) + "</span><span>" + c.icon + "</span></div>" +
                    "<div class='stat-val'>" + esc(c.val) + "</div>" +
                    "<div class='stat-sub'>" + esc(c.sub) + "</div>" +
                "</div>";
            }).join("");

            const maxDist = Math.max(1, ...(data.districtBreakdown || []).map(function (d) { return d.count; }));
            document.getElementById("districtBreakdown").innerHTML = (data.districtBreakdown || []).map(function (d) {
                const pct = Math.round((d.count / maxDist) * 100);
                return "<div style='font-size:12px;'>" +
                    "<div style='display:flex;justify-content:space-between;'><span>" + esc(d.label) + "</span><strong style='color:#f4ca70;'>" + d.count + "</strong></div>" +
                    "<div class='bar-track'><div class='bar-fill' style='width:" + pct + "%'></div></div>" +
                "</div>";
            }).join("") || "<p class='item-sub'>No district data.</p>";

            document.getElementById("recentActivityList").innerHTML = (data.recentActivities || []).map(function (a) {
                return "<div class='activity-item'>" +
                    "<div class='activity-head'>" +
                        "<div class='item-title' style='font-size:13px;'>" + esc(a.action) + "</div>" +
                        "<span class='activity-time'>" + esc(fmtDate(a.created_at)) + "</span>" +
                    "</div>" +
                    "<div class='item-sub' style='margin-top:0;'>" + esc(a.actor_name) + (a.details ? " — " + esc(a.details) : "") + "</div>" +
                "</div>";
            }).join("") || "<p class='item-sub'>No activity logged yet. User sign-ins, trip saves, and admin updates will appear here.</p>";
        } catch (err) {
            showToast(err.message);
        }
    }

    function renderCommunityFieldset(selectedList, groupName) {
        const list = (global.SMART_FEST_DATA && global.SMART_FEST_DATA.COMMUNITY_CATEGORIES) || [];
        const active = Array.isArray(selectedList) ? selectedList : [];
        const groups = ["Religion", "Indigenous / Tribal Communities"];
        return "<div class='field'><label>Verified Communities (Leave unchecked if unverified)</label>" +
            groups.map(function (grp) {
                const items = list.filter(function (c) { return c.group === grp; });
                return "<div style='margin:6px 0 4px;font-size:10px;font-weight:800;color:#b79c6d;text-transform:uppercase;'>" + esc(grp) + "</div>" +
                    "<div style='display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;'>" +
                    items.map(function (c) {
                        const checked = active.indexOf(c.key) >= 0 ? "checked" : "";
                        return "<label class='check-row' style='padding:5px 8px;background:#0e0b08;border:1px solid rgba(255,255,255,0.08);border-radius:9px;font-size:12px;'>" +
                            "<input type='checkbox' name='" + esc(groupName) + "' value='" + esc(c.key) + "' " + checked + "> <span>" + esc(c.label) + "</span>" +
                        "</label>";
                    }).join("") +
                    "</div>";
            }).join("") +
        "</div>";
    }

    function readCheckedCommunities(groupName) {
        return Array.from(document.querySelectorAll("input[name='" + groupName + "']:checked"))
            .map(function (el) { return el.value; });
    }

    // 2. FESTIVALS
    async function loadFestivals() {
        try {
            const [festRes, catRes] = await Promise.all([api("/api/admin/festivals"), api("/api/admin/categories")]);
            state.festivals = festRes.festivals || [];
            state.categories = catRes.categories || [];
            const el = document.getElementById("festivalsList");
            if (!state.festivals.length) {
                el.innerHTML = "<p class='item-sub'>No festivals added yet.</p>";
                return;
            }
            el.innerHTML = state.festivals.map(function (f) {
                return "<div class='item-row'>" +
                    "<div class='item-top'>" +
                        "<div style='display:flex;gap:10px;align-items:center;'>" +
                            (f.image_url ? "<img class='thumb-preview' src='" + esc(f.image_url) + "' alt='Festival'>" : "") +
                            "<div>" +
                                "<div class='item-title'>卐 " + esc(f.name) + "</div>" +
                                "<div class='item-sub'>" + esc(f.tagline || f.description) + "</div>" +
                            "</div>" +
                        "</div>" +
                        "<span class='pill " + (f.status === "active" ? "green" : "gold") + "'>" + esc(f.status) + "</span>" +
                    "</div>" +
                    "<div class='item-meta-row'>" +
                        "<span class='pill'>Category: " + esc(f.category_key) + "</span>" +
                        (Array.isArray(f.communityLabels) && f.communityLabels.length ? "<span class='pill'>🤝 " + esc(f.communityLabels.join(", ")) + "</span>" : "") +
                        (f.start_date ? "<span class='pill'>Dates: " + esc(f.start_date) + (f.end_date ? " → " + esc(f.end_date) : "") + "</span>" : "") +
                        (f.target_iso ? "<span class='pill'>Countdown: " + esc(f.target_iso) + "</span>" : "") +
                        (f.is_featured ? "<span class='pill gold'>Featured</span>" : "") +
                    "</div>" +
                    "<div class='item-actions'>" +
                        "<button type='button' class='btn-outline' onclick=\"adminApp.openFestivalModal('" + esc(f.id) + "')\">✏️ Edit</button>" +
                        "<button type='button' class='btn-danger' onclick=\"adminApp.deleteFestival('" + esc(f.id) + "')\">🗑️ Delete</button>" +
                    "</div>" +
                "</div>";
            }).join("");
        } catch (err) {
            showToast(err.message);
        }
    }

    function renderReligionGroupOptions(selected) {
        const groups = (global.SMART_FEST_DATA && global.SMART_FEST_DATA.RELIGION_GROUPS) || [
            { key: "hindu", label: "Hindu Festivals" },
            { key: "muslim", label: "Muslim Festivals" },
            { key: "christian", label: "Christian Festivals" },
            { key: "buddhist", label: "Buddhist Festivals" },
            { key: "indigenous", label: "Indigenous & Tribal Festivals" },
            { key: "cultural", label: "Cultural Events & Public Fairs" }
        ];
        return groups.map(function (g) {
            return "<option value='" + esc(g.key) + "' " + ((selected || "cultural") === g.key ? "selected" : "") + ">" + esc(g.label) + "</option>";
        }).join("");
    }

    function openFestivalModal(festId) {
        const existing = festId ? state.festivals.find(function (f) { return f.id === festId; }) : null;
        const catOpts = (state.categories || []).map(function (c) {
            const sel = (existing ? existing.category_key : "durga") === c.key ? "selected" : "";
            return "<option value='" + esc(c.key) + "' " + sel + ">" + esc(c.label) + "</option>";
        }).join("");

        openModal(existing ? "Edit Festival" : "Add New Festival",
            "<form id='festForm' class='field-grid'>" +
                "<div class='field'><label>Festival Name</label><input id='fName' required value='" + esc(existing ? existing.name : "") + "'></div>" +
                "<div class='field-grid cols-2'>" +
                    "<div class='field'><label>Religion / Stream</label><select id='fReligion'>" + renderReligionGroupOptions(existing ? existing.religionGroup : "cultural") + "</select></div>" +
                    "<div class='field'><label>Category</label><select id='fCategory'>" + catOpts + "</select></div>" +
                "</div>" +
                "<div class='field-grid cols-2'>" +
                    "<div class='field'><label>Event Status</label><select id='fStatus'>" +
                        ["active", "upcoming", "completed"].map(function (st) {
                            return "<option value='" + st + "' " + ((existing && existing.status === st) ? "selected" : "") + ">" + st + "</option>";
                        }).join("") +
                    "</select></div>" +
                    "<div class='field'><label>Verification</label><select id='fVerify'>" +
                        "<option value='verified' " + (!existing || existing.verificationStatus === "verified" ? "selected" : "") + ">Verified</option>" +
                        "<option value='sample_pending' " + (existing && existing.verificationStatus !== "verified" ? "selected" : "") + ">Pending Confirmation</option>" +
                    "</select></div>" +
                "</div>" +
                "<div class='field'><label>Tagline / Subtitle</label><input id='fTagline' value='" + esc(existing ? existing.tagline : "") + "'></div>" +
                "<div class='field-grid cols-2'>" +
                    "<div class='field'><label>Date / Schedule Label</label><input id='fDateLabel' placeholder='e.g. April 13–15 or Lunar Calendar' value='" + esc(existing ? (existing.dateLabel || "") : "") + "'></div>" +
                    "<div class='field'><label>Duration</label><input id='fDuration' placeholder='e.g. 3 Days' value='" + esc(existing ? (existing.durationLabel || "") : "") + "'></div>" +
                "</div>" +
                "<div class='field-grid cols-2'>" +
                    "<div class='field'><label>Start Date</label><input id='fStart' type='date' value='" + esc(existing ? existing.start_date : "") + "'></div>" +
                    "<div class='field'><label>End Date</label><input id='fEnd' type='date' value='" + esc(existing ? existing.end_date : "") + "'></div>" +
                "</div>" +
                "<div class='field'><label>Organiser Information</label><input id='fOrganiser' value='" + esc(existing ? (existing.organiser || "") : "") + "'></div>" +
                "<div class='field'><label>Live Countdown Target (ISO with +05:30 IST)</label><input id='fTargetIso' placeholder='2027-10-28T23:39:00+05:30' value='" + esc(existing ? existing.target_iso : "") + "'></div>" +
                "<div class='field'><label>Short Description</label><textarea id='fDesc'>" + esc(existing ? existing.description : "") + "</textarea></div>" +
                "<div class='field'><label>Cultural Significance</label><textarea id='fSignificance'>" + esc(existing ? (existing.significance || "") : "") + "</textarea></div>" +
                renderCommunityFieldset(existing ? existing.communities : [], "festCommunity") +
                "<div class='field'><label>Festival Image URL or Upload</label>" +
                    "<input id='fImageUrl' value='" + esc(existing ? existing.image_url : "") + "' placeholder='/uploads/...'>" +
                    "<input type='file' accept='image/*' style='margin-top:6px;' onchange=\"adminApp.uploadImageFile(this,'fImageUrl','fImgPrev')\">" +
                    "<img id='fImgPrev' src='" + esc(existing && existing.image_url ? existing.image_url : "") + "' style='margin-top:8px;max-height:110px;border-radius:10px;display:" + (existing && existing.image_url ? "block" : "none") + ";'>" +
                "</div>" +
                "<label class='check-row'><input type='checkbox' id='fFeatured' " + (!existing || existing.is_featured ? "checked" : "") + "> Feature on Home &amp; Highlighted Festival Lists</label>" +
                "<label class='check-row'><input type='checkbox' id='fPopular' " + (existing && existing.isPopular ? "checked" : "") + "> Mark as Popular Celebration</label>" +
                "<button type='submit' class='btn-gold'>" + (existing ? "Save Festival Changes" : "Create Festival") + "</button>" +
            "</form>"
        );

        document.getElementById("festForm").addEventListener("submit", async function (e) {
            e.preventDefault();
            const payload = {
                name: document.getElementById("fName").value.trim(),
                religionGroup: document.getElementById("fReligion").value,
                categoryKey: document.getElementById("fCategory").value,
                status: document.getElementById("fStatus").value,
                verificationStatus: document.getElementById("fVerify").value,
                tagline: document.getElementById("fTagline").value.trim(),
                dateLabel: document.getElementById("fDateLabel").value.trim(),
                durationLabel: document.getElementById("fDuration").value.trim(),
                organiser: document.getElementById("fOrganiser").value.trim(),
                startDate: document.getElementById("fStart").value,
                endDate: document.getElementById("fEnd").value,
                targetIso: document.getElementById("fTargetIso").value.trim(),
                description: document.getElementById("fDesc").value.trim(),
                significance: document.getElementById("fSignificance").value.trim(),
                imageUrl: document.getElementById("fImageUrl").value.trim(),
                isFeatured: document.getElementById("fFeatured").checked,
                isPopular: document.getElementById("fPopular").checked,
                communities: readCheckedCommunities("festCommunity")
            };
            try {
                if (existing) {
                    await api("/api/admin/festivals/" + encodeURIComponent(existing.id), { method: "PUT", body: payload });
                    showToast("Festival updated");
                } else {
                    await api("/api/admin/festivals", { method: "POST", body: payload });
                    showToast("Festival created");
                }
                closeModal();
                loadFestivals();
            } catch (err) {
                showToast(err.message);
            }
        });
    }

    async function deleteFestival(festId) {
        const fest = state.festivals.find(function (f) { return f.id === festId; });
        const ok = await askConfirm("Delete Festival", "Delete festival \"" + (fest ? fest.name : festId) + "\" from SMART FEST database?", "Delete Festival");
        if (!ok) return;
        try {
            await api("/api/admin/festivals/" + encodeURIComponent(festId), { method: "DELETE" });
            showToast("Festival deleted");
            loadFestivals();
        } catch (err) {
            showToast(err.message);
        }
    }

    // 3. PUJA LOCATIONS
    async function loadPandals() {
        try {
            if (!state.categories.length) {
                const catRes = await api("/api/admin/categories");
                state.categories = catRes.categories || [];
                const sel = document.getElementById("pandalTypeFilter");
                sel.innerHTML = "<option value='all'>All Categories</option>" + state.categories.map(function (c) {
                    return "<option value='" + esc(c.key) + "'>" + esc(c.label) + "</option>";
                }).join("");
            }
            const q = encodeURIComponent(document.getElementById("pandalSearchInput").value || "");
            const d = encodeURIComponent(document.getElementById("pandalDistrictFilter").value || "all");
            const t = encodeURIComponent(document.getElementById("pandalTypeFilter").value || "all");
            const data = await api("/api/admin/pandals?q=" + q + "&district=" + d + "&type=" + t);
            state.pandals = data.pandals || [];
            document.getElementById("pandalsCountInfo").textContent = "Showing " + state.pandals.length + " Puja location(s)";

            const el = document.getElementById("pandalsList");
            if (!state.pandals.length) {
                el.innerHTML = "<p class='item-sub'>No Puja locations match your filter.</p>";
                return;
            }
            el.innerHTML = state.pandals.map(function (p) {
                return "<div class='item-row'>" +
                    "<div class='item-top'>" +
                        "<div style='display:flex;gap:10px;align-items:center;'>" +
                            (p.photoUrl ? "<img class='thumb-preview' src='" + esc(p.photoUrl) + "' alt='Pandal'>" : "") +
                            "<div>" +
                                "<div class='item-title'>" + esc(p.categoryIcon || "卐") + " " + esc(p.name) + "</div>" +
                                "<div class='item-sub'>" + esc(p.address) + "</div>" +
                            "</div>" +
                        "</div>" +
                        "<span class='pill " + (p.verificationStatus === "verified" ? "green" : "gold") + "'>" + esc(p.verificationStatus) + "</span>" +
                    "</div>" +
                    "<div class='item-meta-row'>" +
                        "<span class='pill'>" + esc(p.categoryLabel) + "</span>" +
                        "<span class='pill'>" + esc(p.districtLabel) + "</span>" +
                        (Array.isArray(p.communityLabels) && p.communityLabels.length ? "<span class='pill'>🤝 " + esc(p.communityLabels.join(", ")) + "</span>" : "") +
                        "<span class='pill'>GPS: " + Number(p.lat).toFixed(4) + ", " + Number(p.lng).toFixed(4) + "</span>" +
                        (p.isFeatured ? "<span class='pill gold'>Featured</span>" : "") +
                    "</div>" +
                    "<div class='item-actions'>" +
                        "<button type='button' class='btn-outline' onclick=\"adminApp.openPandalModal('" + esc(p.id) + "')\">✏️ Edit</button>" +
                        "<a class='btn-outline' href='map.html?pandal=" + encodeURIComponent(p.id) + "&directions=1'>📍 In-App Directions</a>" +
                        "<a class='btn-outline' href='map.html?pandal=" + encodeURIComponent(p.id) + "'>🧭 Route Preview</a>" +
                        "<button type='button' class='btn-danger' onclick=\"adminApp.deletePandal('" + esc(p.id) + "')\">🗑️</button>" +
                    "</div>" +
                "</div>";
            }).join("");
        } catch (err) {
            showToast(err.message);
        }
    }

    function openPandalModal(pandalId) {
        const existing = pandalId ? state.pandals.find(function (p) { return p.id === pandalId; }) : null;
        const districts = [
            ["west-tripura", "West Tripura"], ["gomati", "Gomati"], ["sepahijala", "Sepahijala"],
            ["south-tripura", "South Tripura"], ["khowai", "Khowai"], ["dhalai", "Dhalai"],
            ["unakoti", "Unakoti"], ["north-tripura", "North Tripura"]
        ];
        openModal(existing ? "Edit Puja Location" : "Add Puja Location",
            "<form id='pandalForm' class='field-grid'>" +
                "<div class='field'><label>Puja / Mandap Name</label><input id='pName' required value='" + esc(existing ? existing.name : "") + "'></div>" +
                "<div class='field-grid cols-2'>" +
                    "<div class='field'><label>Religion / Stream</label><select id='pReligion'>" + renderReligionGroupOptions(existing ? existing.religionGroup : "hindu") + "</select></div>" +
                    "<div class='field'><label>Category</label><select id='pType'>" +
                        (state.categories || []).map(function (c) {
                            return "<option value='" + esc(c.key) + "' " + ((existing ? existing.type : "durga") === c.key ? "selected" : "") + ">" + esc(c.label) + "</option>";
                        }).join("") +
                    "</select></div>" +
                "</div>" +
                "<div class='field'><label>District</label><select id='pDistrict'>" +
                    districts.map(function (d) {
                        return "<option value='" + d[0] + "' " + ((existing ? existing.district : "west-tripura") === d[0] ? "selected" : "") + ">" + d[1] + "</option>";
                    }).join("") +
                "</select></div>" +
                "<div class='field-grid cols-2'>" +
                    "<div class='field'><label>Locality / Area</label><input id='pLocality' value='" + esc(existing ? existing.locality : "") + "'></div>" +
                    "<div class='field'><label>PIN Code</label><input id='pPin' value='" + esc(existing && existing.pinCode ? existing.pinCode : "") + "'></div>" +
                "</div>" +
                "<div class='field'><label>Full Address</label><input id='pAddress' required value='" + esc(existing ? existing.address : "") + "'></div>" +
                "<div class='field-grid cols-2'>" +
                    "<div class='field'><label>Latitude</label><input id='pLat' type='number' step='any' required value='" + esc(existing ? existing.lat : "23.8315") + "'></div>" +
                    "<div class='field'><label>Longitude</label><input id='pLng' type='number' step='any' required value='" + esc(existing ? existing.lng : "91.2868") + "'></div>" +
                "</div>" +
                "<div class='field-grid cols-2'>" +
                    "<div class='field'><label>Contact Number (Optional)</label><input id='pContact' value='" + esc(existing && existing.contactNumber ? existing.contactNumber : "") + "'></div>" +
                    "<div class='field'><label>Verification</label><select id='pVerify'>" +
                        "<option value='verified' " + (!existing || existing.verificationStatus === "verified" ? "selected" : "") + ">Verified</option>" +
                        "<option value='pending' " + (existing && existing.verificationStatus === "pending" ? "selected" : "") + ">Pending</option>" +
                    "</select></div>" +
                "</div>" +
                "<div class='field'><label>Opening &amp; Darshan Timings</label><input id='pOpening' value='" + esc(existing ? existing.openingInfo : "Festival Darshan: Morning 6:00 AM – 11:30 PM") + "'></div>" +
                "<div class='field'><label>Description</label><textarea id='pDesc'>" + esc(existing ? existing.description : "") + "</textarea></div>" +
                renderCommunityFieldset(existing ? existing.communities : [], "pandalCommunity") +
                "<div class='field'><label>Location Image URL or Upload</label>" +
                    "<input id='pPhotoUrl' value='" + esc(existing && existing.photoUrl ? existing.photoUrl : "") + "' placeholder='/uploads/...'>" +
                    "<input type='file' accept='image/*' style='margin-top:6px;' onchange=\"adminApp.uploadImageFile(this,'pPhotoUrl','pImgPrev')\">" +
                    "<img id='pImgPrev' src='" + esc(existing && existing.photoUrl ? existing.photoUrl : "") + "' style='margin-top:8px;max-height:110px;border-radius:10px;display:" + (existing && existing.photoUrl ? "block" : "none") + ";'>" +
                "</div>" +
                "<label class='check-row'><input type='checkbox' id='pFeatured' " + (existing && existing.isFeatured ? "checked" : "") + "> Feature in Home &amp; Priority Directory</label>" +
                "<button type='submit' class='btn-gold'>" + (existing ? "Update Puja Location" : "Save Puja Location") + "</button>" +
            "</form>"
        );

        document.getElementById("pandalForm").addEventListener("submit", async function (e) {
            e.preventDefault();
            const payload = {
                name: document.getElementById("pName").value.trim(),
                type: document.getElementById("pType").value,
                religionGroup: document.getElementById("pReligion").value,
                district: document.getElementById("pDistrict").value,
                locality: document.getElementById("pLocality").value.trim(),
                pinCode: document.getElementById("pPin").value.trim(),
                address: document.getElementById("pAddress").value.trim(),
                lat: Number(document.getElementById("pLat").value),
                lng: Number(document.getElementById("pLng").value),
                contactNumber: document.getElementById("pContact").value.trim(),
                verificationStatus: document.getElementById("pVerify").value,
                openingInfo: document.getElementById("pOpening").value.trim(),
                description: document.getElementById("pDesc").value.trim(),
                photoUrl: document.getElementById("pPhotoUrl").value.trim(),
                isFeatured: document.getElementById("pFeatured").checked,
                communities: readCheckedCommunities("pandalCommunity")
            };
            try {
                if (existing) {
                    await api("/api/admin/pandals/" + encodeURIComponent(existing.id), { method: "PUT", body: payload });
                    showToast("Puja location updated");
                } else {
                    await api("/api/admin/pandals", { method: "POST", body: payload });
                    showToast("Puja location added");
                }
                closeModal();
                loadPandals();
            } catch (err) {
                showToast(err.message);
            }
        });
    }

    async function deletePandal(pandalId) {
        const p = state.pandals.find(function (x) { return x.id === pandalId; });
        const ok = await askConfirm("Delete Puja Location", "Remove \"" + (p ? p.name : pandalId) + "\" from the live directory?", "Delete Location");
        if (!ok) return;
        try {
            await api("/api/admin/pandals/" + encodeURIComponent(pandalId), { method: "DELETE" });
            showToast("Puja location deleted");
            loadPandals();
        } catch (err) {
            showToast(err.message);
        }
    }

    // 4. USERS
    async function loadUsers() {
        try {
            const q = encodeURIComponent(document.getElementById("userSearchInput").value || "");
            const data = await api("/api/admin/users?q=" + q);
            state.users = data.users || [];
            const el = document.getElementById("usersList");
            if (!state.users.length) {
                el.innerHTML = "<p class='item-sub'>No user activity synced yet. Users appear automatically when signing in or exploring the app.</p>";
                return;
            }
            el.innerHTML = state.users.map(function (u) {
                const isSus = u.status === "suspended";
                return "<div class='item-row'>" +
                    "<div class='item-top'>" +
                        "<div>" +
                            "<div class='item-title'>" + esc(u.name) + "</div>" +
                            "<div class='item-sub'>" + esc(u.email || u.phone || u.uid) + (u.saved_address ? " • " + esc(u.saved_address) : "") + "</div>" +
                        "</div>" +
                        "<span class='pill " + (isSus ? "red" : (u.is_guest ? "gold" : "green")) + "'>" + (isSus ? "suspended" : (u.is_guest ? "guest" : "registered")) + "</span>" +
                    "</div>" +
                    "<div class='item-meta-row'>" +
                        "<span class='pill'>Logins: " + u.login_count + "</span>" +
                        "<span class='pill'>Trips: " + u.trip_count + "</span>" +
                        "<span class='pill'>Last seen: " + esc(fmtDate(u.last_seen_at)) + "</span>" +
                    "</div>" +
                    "<div class='item-actions'>" +
                        "<button type='button' class='btn-outline' onclick=\"adminApp.toggleUserStatus('" + esc(u.uid) + "','" + (isSus ? "active" : "suspended") + "')\">" + (isSus ? "✓ Reactivate" : "⏸ Suspend") + "</button>" +
                        "<button type='button' class='btn-danger' onclick=\"adminApp.deleteUserRecord('" + esc(u.uid) + "')\">🗑 Remove</button>" +
                    "</div>" +
                "</div>";
            }).join("");
        } catch (err) {
            showToast(err.message);
        }
    }

    async function toggleUserStatus(uid, nextStatus) {
        try {
            await api("/api/admin/users/" + encodeURIComponent(uid), { method: "PATCH", body: { status: nextStatus } });
            showToast("User status set to " + nextStatus);
            loadUsers();
        } catch (err) {
            showToast(err.message);
        }
    }

    async function deleteUserRecord(uid) {
        const ok = await askConfirm("Remove User Record", "Remove synced user record " + uid + " from server database?", "Remove User");
        if (!ok) return;
        try {
            await api("/api/admin/users/" + encodeURIComponent(uid), { method: "DELETE" });
            showToast("User record removed");
            loadUsers();
        } catch (err) {
            showToast(err.message);
        }
    }

    // 5. CONTENT & ANNOUNCEMENTS
    async function loadContent() {
        try {
            const [cmsRes, annRes] = await Promise.all([api("/api/admin/cms"), api("/api/admin/announcements")]);
            state.cms = cmsRes.cms || { homepage: {}, important_info: {} };
            state.announcements = annRes.announcements || [];
            const hp = state.cms.homepage || {};
            const info = state.cms.important_info || {};

            document.getElementById("cmsBrandSubtitle").value = hp.brandSubtitle || "";
            document.getElementById("cmsVisitorTitle").value = hp.visitorNoticeTitle || "";
            document.getElementById("cmsVisitorBody").value = hp.visitorNoticeBody || "";
            document.getElementById("cmsFeaturedTitle").value = hp.featuredSectionTitle || "";
            document.getElementById("cmsTraditionTitle").value = hp.traditionTitle || "";
            document.getElementById("cmsDarshanAdvisory").value = info.darshanAdvisory || "";

            const el = document.getElementById("announcementsList");
            if (!state.announcements.length) {
                el.innerHTML = "<p class='item-sub'>No announcements published.</p>";
                return;
            }
            el.innerHTML = state.announcements.map(function (a) {
                return "<div class='item-row'>" +
                    "<div class='item-top'>" +
                        "<div><div class='item-title'>" + esc(a.title) + "</div><div class='item-sub'>" + esc(a.body) + "</div></div>" +
                        "<span class='pill " + (a.is_active ? "green" : "") + "'>" + (a.is_active ? "active" : "hidden") + "</span>" +
                    "</div>" +
                    "<div class='item-meta-row'>" +
                        "<span class='pill gold'>" + esc(a.type) + "</span>" +
                        (a.push_notification ? "<span class='pill'>🔔 Notification Highlight</span>" : "") +
                    "</div>" +
                    "<div class='item-actions'>" +
                        "<button type='button' class='btn-outline' onclick=\"adminApp.openAnnouncementModal('" + esc(a.id) + "')\">✏️ Edit</button>" +
                        "<button type='button' class='btn-danger' onclick=\"adminApp.deleteAnnouncement('" + esc(a.id) + "')\">🗑️</button>" +
                    "</div>" +
                "</div>";
            }).join("");
        } catch (err) {
            showToast(err.message);
        }
    }

    function openAnnouncementModal(annId) {
        const existing = annId ? state.announcements.find(function (a) { return a.id === annId; }) : null;
        openModal(existing ? "Edit Announcement" : "Publish Announcement / Notice",
            "<form id='annForm' class='field-grid'>" +
                "<div class='field'><label>Title</label><input id='aTitle' required value='" + esc(existing ? existing.title : "") + "'></div>" +
                "<div class='field'><label>Message</label><textarea id='aBody' required>" + esc(existing ? existing.body : "") + "</textarea></div>" +
                "<div class='field-grid cols-2'>" +
                    "<div class='field'><label>Type</label><select id='aType'>" +
                        ["festival", "info", "warning", "emergency"].map(function (t) {
                            return "<option value='" + t + "' " + (existing && existing.type === t ? "selected" : "") + ">" + t + "</option>";
                        }).join("") +
                    "</select></div>" +
                    "<div class='field'><label>Target Page</label><select id='aTarget'>" +
                        ["all", "index", "explore", "map"].map(function (p) {
                            return "<option value='" + p + "' " + (existing && existing.target_page === p ? "selected" : "") + ">" + p + "</option>";
                        }).join("") +
                    "</select></div>" +
                "</div>" +
                "<label class='check-row'><input type='checkbox' id='aActive' " + (!existing || existing.is_active ? "checked" : "") + "> Active / Visible in App</label>" +
                "<label class='check-row'><input type='checkbox' id='aPush' " + (existing && existing.push_notification ? "checked" : "") + "> Show as Top Notification Banner</label>" +
                "<button type='submit' class='btn-gold'>" + (existing ? "Update Notice" : "Publish Notice") + "</button>" +
            "</form>"
        );
        document.getElementById("annForm").addEventListener("submit", async function (e) {
            e.preventDefault();
            const payload = {
                title: document.getElementById("aTitle").value.trim(),
                body: document.getElementById("aBody").value.trim(),
                type: document.getElementById("aType").value,
                targetPage: document.getElementById("aTarget").value,
                isActive: document.getElementById("aActive").checked,
                pushNotification: document.getElementById("aPush").checked
            };
            try {
                if (existing) await api("/api/admin/announcements/" + encodeURIComponent(existing.id), { method: "PUT", body: payload });
                else await api("/api/admin/announcements", { method: "POST", body: payload });
                showToast("Announcement saved");
                closeModal();
                loadContent();
            } catch (err) {
                showToast(err.message);
            }
        });
    }

    async function deleteAnnouncement(annId) {
        const ok = await askConfirm("Delete Announcement", "Delete this announcement from live display?", "Delete");
        if (!ok) return;
        try {
            await api("/api/admin/announcements/" + encodeURIComponent(annId), { method: "DELETE" });
            showToast("Announcement deleted");
            loadContent();
        } catch (err) {
            showToast(err.message);
        }
    }

    // 6. ITINERARIES
    async function loadItineraries() {
        try {
            const data = await api("/api/admin/itineraries");
            state.itineraries = data.itineraries || [];
            const el = document.getElementById("itinerariesList");
            if (!state.itineraries.length) {
                el.innerHTML = "<p class='item-sub'>No saved trip itineraries recorded yet. Generated/saved user trips appear here automatically.</p>";
                return;
            }
            el.innerHTML = state.itineraries.map(function (t) {
                const mins = Math.max(1, Math.round(Number(t.total_duration_min || 0)));
                const stopNames = (t.stops || []).map(function (s) { return s.name || s; }).slice(0, 5).join(" → ");
                return "<div class='item-row'>" +
                    "<div class='item-top'>" +
                        "<div><div class='item-title'>🧭 " + esc(t.title) + "</div>" +
                        "<div class='item-sub'>By " + esc(t.user_name) + (t.user_email ? " (" + esc(t.user_email) + ")" : "") + (stopNames ? " • " + esc(stopNames) : "") + "</div></div>" +
                        "<span class='pill " + (t.status === "flagged" ? "red" : "green") + "'>" + esc(t.status) + "</span>" +
                    "</div>" +
                    "<div class='item-meta-row'>" +
                        "<span class='pill'>" + esc(t.stop_count) + " stops</span>" +
                        "<span class='pill'>" + Number(t.total_distance_km || 0).toFixed(1) + " km</span>" +
                        "<span class='pill gold'>" + mins + "+ min (" + esc(t.travel_mode) + ")</span>" +
                    "</div>" +
                    "<div class='item-actions'>" +
                        "<button type='button' class='btn-outline' onclick=\"adminApp.openItineraryModal('" + esc(t.id) + "')\">📝 Note / Status</button>" +
                        "<button type='button' class='btn-danger' onclick=\"adminApp.deleteItinerary('" + esc(t.id) + "')\">🗑 Delete</button>" +
                    "</div>" +
                "</div>";
            }).join("");
        } catch (err) {
            showToast(err.message);
        }
    }

    function openItineraryModal(tripId) {
        const trip = state.itineraries.find(function (t) { return t.id === tripId; });
        if (!trip) return;
        openModal("Manage Saved Itinerary",
            "<form id='itinForm' class='field-grid'>" +
                "<div class='field'><label>Trip Title</label><input id='iTitle' value='" + esc(trip.title) + "'></div>" +
                "<div class='field'><label>Status</label><select id='iStatus'>" +
                    ["active", "reviewed", "flagged"].map(function (st) {
                        return "<option value='" + st + "' " + (trip.status === st ? "selected" : "") + ">" + st + "</option>";
                    }).join("") +
                "</select></div>" +
                "<div class='field'><label>Admin Moderation Note</label><textarea id='iNotes'>" + esc(trip.notes || "") + "</textarea></div>" +
                "<button type='submit' class='btn-gold'>Save Trip Update</button>" +
            "</form>"
        );
        document.getElementById("itinForm").addEventListener("submit", async function (e) {
            e.preventDefault();
            try {
                await api("/api/admin/itineraries/" + encodeURIComponent(tripId), {
                    method: "PATCH",
                    body: {
                        title: document.getElementById("iTitle").value.trim(),
                        status: document.getElementById("iStatus").value,
                        notes: document.getElementById("iNotes").value.trim()
                    }
                });
                showToast("Itinerary updated");
                closeModal();
                loadItineraries();
            } catch (err) {
                showToast(err.message);
            }
        });
    }

    async function deleteItinerary(tripId) {
        const ok = await askConfirm("Delete Saved Itinerary", "Delete this itinerary record from server storage?", "Delete Trip");
        if (!ok) return;
        try {
            await api("/api/admin/itineraries/" + encodeURIComponent(tripId), { method: "DELETE" });
            showToast("Itinerary deleted");
            loadItineraries();
        } catch (err) {
            showToast(err.message);
        }
    }

    // 7. APP MANAGER (Banners, Categories, Submissions, Stories, Feedback)
    async function loadAppManager() {
        try {
            const [banRes, catRes, subRes, storyRes, fbRes] = await Promise.all([
                api("/api/admin/banners"),
                api("/api/admin/categories"),
                api("/api/admin/submissions"),
                api("/api/admin/stories"),
                api("/api/admin/feedback")
            ]);
            state.banners = banRes.banners || [];
            state.categories = catRes.categories || [];
            state.submissions = subRes.submissions || [];
            state.stories = storyRes.stories || [];
            state.feedback = fbRes.feedback || [];

            document.getElementById("submissionsList").innerHTML = state.submissions.map(function (s) {
                return "<div class='item-row'>" +
                    "<div class='item-top'>" +
                        "<div><div class='item-title'>📋 " + esc(s.event_name) + "</div>" +
                        "<div class='item-sub'>Submitted by " + esc(s.submitted_by_name) + " • " + esc(s.district) + (s.locality ? " / " + esc(s.locality) : "") + (s.date_label ? " • " + esc(s.date_label) : "") + "</div></div>" +
                        "<span class='pill " + (s.status === "approved" ? "green" : (s.status === "rejected" ? "red" : "gold")) + "'>" + esc(s.status) + "</span>" +
                    "</div>" +
                    "<div class='item-sub'>" + esc(s.description || "No description provided.") + "</div>" +
                    "<div class='item-actions'>" +
                        "<button type='button' class='btn-outline' onclick=\"adminApp.reviewSubmission('" + esc(s.id) + "','approved')\">✓ Approve &amp; Publish</button>" +
                        "<button type='button' class='btn-outline' onclick=\"adminApp.reviewSubmission('" + esc(s.id) + "','rejected')\">✕ Reject</button>" +
                        "<button type='button' class='btn-danger' onclick=\"adminApp.deleteSubmission('" + esc(s.id) + "')\">🗑️</button>" +
                    "</div>" +
                "</div>";
            }).join("") || "<p class='item-sub'>No community event submissions yet. Residents can submit events from Culture &amp; Calendar.</p>";

            document.getElementById("storiesList").innerHTML = state.stories.map(function (st) {
                return "<div class='item-row'>" +
                    "<div class='item-top'>" +
                        "<div><div class='item-title'>📖 " + esc(st.title) + "</div>" +
                        "<div class='item-sub'>" + esc(st.community_label) + " • " + esc(st.district_label) + " • " + esc(st.summary) + "</div></div>" +
                        "<span class='pill green'>" + esc(st.heritage_period || "Verified") + "</span>" +
                    "</div>" +
                    "<div class='item-actions'>" +
                        "<button type='button' class='btn-danger' onclick=\"adminApp.deleteStory('" + esc(st.id) + "')\">🗑️ Remove</button>" +
                    "</div>" +
                "</div>";
            }).join("") || "<p class='item-sub'>No cultural stories added yet.</p>";

            document.getElementById("bannersList").innerHTML = state.banners.map(function (b) {
                return "<div class='item-row'>" +
                    "<div class='item-top'>" +
                        "<div style='display:flex;gap:10px;align-items:center;'>" +
                            (b.image_url ? "<img class='thumb-preview' src='" + esc(b.image_url) + "' alt='Banner'>" : "") +
                            "<div><div class='item-title'>" + esc(b.title) + "</div><div class='item-sub'>" + esc(b.subtitle) + " • CTA: " + esc(b.cta_label) + " (" + esc(b.cta_link) + ")</div></div>" +
                        "</div>" +
                        "<span class='pill " + (b.is_active ? "green" : "") + "'>" + (b.is_active ? "active" : "hidden") + "</span>" +
                    "</div>" +
                    "<div class='item-actions'>" +
                        "<button type='button' class='btn-outline' onclick=\"adminApp.openBannerModal('" + esc(b.id) + "')\">✏️ Edit</button>" +
                        "<button type='button' class='btn-danger' onclick=\"adminApp.deleteBanner('" + esc(b.id) + "')\">🗑️</button>" +
                    "</div>" +
                "</div>";
            }).join("") || "<p class='item-sub'>No promotional banners added yet. Add a banner to feature special pujas or advisories on Home.</p>";

            document.getElementById("categoriesList").innerHTML = state.categories.map(function (c) {
                return "<div class='item-row'>" +
                    "<div class='item-top'>" +
                        "<div><div class='item-title'>" + esc(c.icon) + " " + esc(c.label) + " <small style='color:#8e847b;'>(" + esc(c.key) + ")</small></div>" +
                        "<div class='item-sub'>" + esc(c.description) + "</div></div>" +
                        "<span class='pill " + (c.is_active ? "green" : "") + "'>" + (c.is_active ? "active" : "hidden") + "</span>" +
                    "</div>" +
                    "<div class='item-actions'>" +
                        "<button type='button' class='btn-outline' onclick=\"adminApp.openCategoryModal('" + esc(c.key) + "')\">✏️ Edit</button>" +
                        "<button type='button' class='btn-danger' onclick=\"adminApp.deleteCategory('" + esc(c.key) + "')\">🗑️</button>" +
                    "</div>" +
                "</div>";
            }).join("");

            document.getElementById("feedbackList").innerHTML = state.feedback.map(function (fb) {
                return "<div class='item-row'>" +
                    "<div class='item-top'>" +
                        "<div><div class='item-title'>" + esc(fb.subject) + "</div>" +
                        "<div class='item-sub'>" + esc(fb.user_name) + (fb.user_email ? " (" + esc(fb.user_email) + ")" : "") + " • " + esc(fb.message) + "</div></div>" +
                        "<span class='pill " + (fb.status === "resolved" ? "green" : "gold") + "'>" + esc(fb.status) + "</span>" +
                    "</div>" +
                    "<div class='item-meta-row'><span class='pill'>" + esc(fb.category) + "</span><span class='pill'>" + esc(fmtDate(fb.created_at)) + "</span></div>" +
                    "<div class='item-actions'>" +
                        "<button type='button' class='btn-outline' onclick=\"adminApp.openFeedbackModal('" + esc(fb.id) + "')\">✓ Review / Note</button>" +
                        "<button type='button' class='btn-danger' onclick=\"adminApp.deleteFeedback('" + esc(fb.id) + "')\">🗑️</button>" +
                    "</div>" +
                "</div>";
            }).join("") || "<p class='item-sub'>No user feedback or reports received yet. Users can submit feedback from Profile.</p>";
        } catch (err) {
            showToast(err.message);
        }
    }

    function openBannerModal(bannerId) {
        const existing = bannerId ? state.banners.find(function (b) { return b.id === bannerId; }) : null;
        openModal(existing ? "Edit App Banner" : "Add App Banner",
            "<form id='bannerForm' class='field-grid'>" +
                "<div class='field'><label>Banner Title</label><input id='bTitle' required value='" + esc(existing ? existing.title : "") + "'></div>" +
                "<div class='field'><label>Subtitle</label><input id='bSub' value='" + esc(existing ? existing.subtitle : "") + "'></div>" +
                "<div class='field-grid cols-2'>" +
                    "<div class='field'><label>Badge Label</label><input id='bBadge' value='" + esc(existing ? existing.badge_text : "FEATURED") + "'></div>" +
                    "<div class='field'><label>CTA Button Text</label><input id='bCta' value='" + esc(existing ? existing.cta_label : "Explore Now") + "'></div>" +
                "</div>" +
                "<div class='field'><label>Target Page / Link</label><input id='bLink' value='" + esc(existing ? existing.cta_link : "explore.html") + "'></div>" +
                "<div class='field'><label>Banner Image URL or Upload</label>" +
                    "<input id='bImg' value='" + esc(existing ? existing.image_url : "") + "'>" +
                    "<input type='file' accept='image/*' style='margin-top:6px;' onchange=\"adminApp.uploadImageFile(this,'bImg','bImgPrev')\">" +
                    "<img id='bImgPrev' src='" + esc(existing && existing.image_url ? existing.image_url : "") + "' style='margin-top:8px;max-height:110px;border-radius:10px;display:" + (existing && existing.image_url ? "block" : "none") + ";'>" +
                "</div>" +
                "<label class='check-row'><input type='checkbox' id='bActive' " + (!existing || existing.is_active ? "checked" : "") + "> Active on Home</label>" +
                "<button type='submit' class='btn-gold'>" + (existing ? "Update Banner" : "Create Banner") + "</button>" +
            "</form>"
        );
        document.getElementById("bannerForm").addEventListener("submit", async function (e) {
            e.preventDefault();
            const payload = {
                title: document.getElementById("bTitle").value.trim(),
                subtitle: document.getElementById("bSub").value.trim(),
                badgeText: document.getElementById("bBadge").value.trim(),
                ctaLabel: document.getElementById("bCta").value.trim(),
                ctaLink: document.getElementById("bLink").value.trim(),
                imageUrl: document.getElementById("bImg").value.trim(),
                isActive: document.getElementById("bActive").checked
            };
            try {
                if (existing) await api("/api/admin/banners/" + encodeURIComponent(existing.id), { method: "PUT", body: payload });
                else await api("/api/admin/banners", { method: "POST", body: payload });
                showToast("Banner saved");
                closeModal();
                loadAppManager();
            } catch (err) {
                showToast(err.message);
            }
        });
    }

    async function deleteBanner(id) {
        if (!(await askConfirm("Delete Banner", "Delete this banner?", "Delete"))) return;
        await api("/api/admin/banners/" + encodeURIComponent(id), { method: "DELETE" });
        showToast("Banner deleted");
        loadAppManager();
    }

    function openCategoryModal(key) {
        const existing = key ? state.categories.find(function (c) { return c.key === key; }) : null;
        openModal(existing ? "Edit Category" : "Add Puja Category",
            "<form id='catForm' class='field-grid'>" +
                (!existing ? "<div class='field'><label>Key (slug)</label><input id='cKey' required placeholder='e.g. basanti'></div>" : "") +
                "<div class='field'><label>Label</label><input id='cLabel' required value='" + esc(existing ? existing.label : "") + "'></div>" +
                "<div class='field'><label>Icon / Symbol</label><input id='cIcon' value='" + esc(existing ? existing.icon : "卐") + "'></div>" +
                "<div class='field'><label>Description</label><textarea id='cDesc'>" + esc(existing ? existing.description : "") + "</textarea></div>" +
                "<label class='check-row'><input type='checkbox' id='cActive' " + (!existing || existing.is_active ? "checked" : "") + "> Active Category</label>" +
                "<button type='submit' class='btn-gold'>" + (existing ? "Update Category" : "Create Category") + "</button>" +
            "</form>"
        );
        document.getElementById("catForm").addEventListener("submit", async function (e) {
            e.preventDefault();
            const payload = {
                key: existing ? existing.key : document.getElementById("cKey").value.trim(),
                label: document.getElementById("cLabel").value.trim(),
                icon: document.getElementById("cIcon").value.trim(),
                description: document.getElementById("cDesc").value.trim(),
                isActive: document.getElementById("cActive").checked
            };
            try {
                if (existing) await api("/api/admin/categories/" + encodeURIComponent(existing.key), { method: "PUT", body: payload });
                else await api("/api/admin/categories", { method: "POST", body: payload });
                showToast("Category saved");
                closeModal();
                loadAppManager();
            } catch (err) {
                showToast(err.message);
            }
        });
    }

    async function deleteCategory(key) {
        if (!(await askConfirm("Delete Category", "Delete category \"" + key + "\"?", "Delete"))) return;
        await api("/api/admin/categories/" + encodeURIComponent(key), { method: "DELETE" });
        showToast("Category deleted");
        loadAppManager();
    }

    function openFeedbackModal(fbId) {
        const fb = state.feedback.find(function (x) { return x.id === fbId; });
        if (!fb) return;
        openModal("Review Feedback / Report",
            "<form id='fbForm' class='field-grid'>" +
                "<p class='item-sub'>" + esc(fb.message) + "</p>" +
                "<div class='field'><label>Status</label><select id='fbStatus'>" +
                    ["open", "in_review", "resolved", "dismissed"].map(function (st) {
                        return "<option value='" + st + "' " + (fb.status === st ? "selected" : "") + ">" + st + "</option>";
                    }).join("") +
                "</select></div>" +
                "<div class='field'><label>Admin Response / Note</label><textarea id='fbNote'>" + esc(fb.admin_note || "") + "</textarea></div>" +
                "<button type='submit' class='btn-gold'>Save Review</button>" +
            "</form>"
        );
        document.getElementById("fbForm").addEventListener("submit", async function (e) {
            e.preventDefault();
            await api("/api/admin/feedback/" + encodeURIComponent(fbId), {
                method: "PATCH",
                body: { status: document.getElementById("fbStatus").value, adminNote: document.getElementById("fbNote").value.trim() }
            });
            showToast("Report updated");
            closeModal();
            loadAppManager();
        });
    }

    async function deleteFeedback(fbId) {
        if (!(await askConfirm("Delete Report", "Delete this feedback report?", "Delete"))) return;
        await api("/api/admin/feedback/" + encodeURIComponent(fbId), { method: "DELETE" });
        showToast("Report deleted");
        loadAppManager();
    }

    async function reviewSubmission(subId, status) {
        await api("/api/admin/submissions/" + encodeURIComponent(subId), {
            method: "PATCH",
            body: { status: status, publish: status === "approved" }
        });
        showToast(status === "approved" ? "Submission approved & published!" : "Submission marked " + status);
        loadAppManager();
    }

    async function deleteSubmission(subId) {
        if (!(await askConfirm("Delete Submission", "Delete this community submission?", "Delete"))) return;
        await api("/api/admin/submissions/" + encodeURIComponent(subId), { method: "DELETE" });
        showToast("Submission deleted");
        loadAppManager();
    }

    function openStoryModal() {
        openModal("Add Cultural Heritage Story",
            "<form id='storyForm' class='field-grid'>" +
                "<div class='field'><label>Story Title</label><input id='sTitle' required placeholder='e.g. Garia Puja Heritage'></div>" +
                "<div class='field-grid cols-2'>" +
                    "<div class='field'><label>Community Label</label><input id='sCommLabel' required placeholder='e.g. Tripuri, Chakma'></div>" +
                    "<div class='field'><label>Season / Period</label><input id='sPeriod' placeholder='e.g. Mid-April'></div>" +
                "</div>" +
                "<div class='field'><label>District</label><input id='sDistrict' value='Across Tripura'></div>" +
                "<div class='field'><label>Short Summary</label><input id='sSummary' required></div>" +
                "<div class='field'><label>Full Cultural Story</label><textarea id='sBody' required></textarea></div>" +
                "<button type='submit' class='btn-gold'>Publish Cultural Story</button>" +
            "</form>"
        );
        document.getElementById("storyForm").addEventListener("submit", async function (e) {
            e.preventDefault();
            await api("/api/admin/stories", {
                method: "POST",
                body: {
                    title: document.getElementById("sTitle").value.trim(),
                    communityLabel: document.getElementById("sCommLabel").value.trim(),
                    heritagePeriod: document.getElementById("sPeriod").value.trim(),
                    districtLabel: document.getElementById("sDistrict").value.trim(),
                    summary: document.getElementById("sSummary").value.trim(),
                    body: document.getElementById("sBody").value.trim()
                }
            });
            showToast("Cultural story published");
            closeModal();
            loadAppManager();
        });
    }

    async function deleteStory(storyId) {
        if (!(await askConfirm("Remove Story", "Remove this community story?", "Remove"))) return;
        await api("/api/admin/stories/" + encodeURIComponent(storyId), { method: "DELETE" });
        showToast("Story removed");
        loadAppManager();
    }

    // 8. ADMIN SETTINGS & ROLES
    async function loadSettings() {
        const me = state.admin;
        if (!me) return;
        document.getElementById("settingsName").value = me.name;
        document.getElementById("settingsEmail").value = me.email;
        document.getElementById("settingsRole").value = (me.roleLabel || me.role) + " (" + (me.capabilities || []).length + " permissions)";

        const roleCard = document.getElementById("roleManagementCard");
        if (me.role === "super_admin") {
            roleCard.classList.remove("hidden");
            try {
                const res = await api("/api/admin/settings/admins");
                state.subAdmins = res.admins || [];
                document.getElementById("subAdminsList").innerHTML = state.subAdmins.map(function (a) {
                    const isSelf = a.id === me.id;
                    return "<div class='item-row'>" +
                        "<div class='item-top'>" +
                            "<div><div class='item-title'>" + esc(a.name) + (isSelf ? " (You)" : "") + "</div>" +
                            "<div class='item-sub'>" + esc(a.email) + " • " + esc(a.roleLabel) + "</div></div>" +
                            "<span class='pill " + (a.status === "active" ? "green" : "red") + "'>" + esc(a.status) + "</span>" +
                        "</div>" +
                        (!isSelf ? "<div class='item-actions'>" +
                            "<select aria-label='Change admin role' onchange=\"adminApp.changeSubAdminRole('" + esc(a.id) + "',this.value)\" style='min-height:40px;padding:7px 10px;border-radius:10px;border:1px solid rgba(228,173,76,0.34);background:#0b0907;color:#f4ca70;font-size:12px;font-weight:700;'>" +
                                ["super_admin", "moderator", "editor"].map(function (r) {
                                    return "<option value='" + r + "' " + (a.role === r ? "selected" : "") + ">" + r + "</option>";
                                }).join("") +
                            "</select>" +
                            "<button type='button' class='btn-outline' onclick=\"adminApp.cycleSubAdminStatus('" + esc(a.id) + "','" + (a.status === "active" ? "disabled" : "active") + "')\">" + (a.status === "active" ? "Disable" : "Enable") + "</button>" +
                            "<button type='button' class='btn-danger' onclick=\"adminApp.deleteSubAdmin('" + esc(a.id) + "')\">🗑️ Remove</button>" +
                        "</div>" : "") +
                    "</div>";
                }).join("");
            } catch (err) {
                showToast(err.message);
            }
        } else {
            roleCard.classList.add("hidden");
        }
    }

    function openSubAdminModal() {
        openModal("Add Role-Based Admin",
            "<form id='subAdminForm' class='field-grid'>" +
                "<div class='field'><label>Full Name</label><input id='saName' required minlength='2'></div>" +
                "<div class='field'><label>Email</label><input id='saEmail' type='email' required></div>" +
                "<div class='field'><label>Role</label><select id='saRole'>" +
                    "<option value='moderator'>Moderator (Users, Trips, Locations, Content)</option>" +
                    "<option value='editor'>Content Editor (Festivals, Locations, CMS, Banners)</option>" +
                    "<option value='super_admin'>Super Admin (Full Control &amp; Admin Roles)</option>" +
                "</select></div>" +
                "<div class='field'><label>Initial Password (min 8 chars)</label><input id='saPassword' type='password' required minlength='8'></div>" +
                "<button type='submit' class='btn-gold'>Create Admin Account</button>" +
            "</form>"
        );
        document.getElementById("subAdminForm").addEventListener("submit", async function (e) {
            e.preventDefault();
            try {
                await api("/api/admin/settings/admins", {
                    method: "POST",
                    body: {
                        name: document.getElementById("saName").value.trim(),
                        email: document.getElementById("saEmail").value.trim(),
                        role: document.getElementById("saRole").value,
                        password: document.getElementById("saPassword").value
                    }
                });
                showToast("Sub-admin created");
                closeModal();
                loadSettings();
            } catch (err) {
                showToast(err.message);
            }
        });
    }

    async function cycleSubAdminStatus(id, status) {
        await api("/api/admin/settings/admins/" + encodeURIComponent(id), { method: "PATCH", body: { status: status } });
        showToast("Admin status updated");
        loadSettings();
    }

    async function changeSubAdminRole(id, role) {
        await api("/api/admin/settings/admins/" + encodeURIComponent(id), { method: "PATCH", body: { role: role } });
        showToast("Admin role updated to " + role);
        loadSettings();
    }

    async function deleteSubAdmin(id) {
        if (!(await askConfirm("Remove Admin", "Delete this administrator account permanently?", "Delete Admin"))) return;
        await api("/api/admin/settings/admins/" + encodeURIComponent(id), { method: "DELETE" });
        showToast("Admin removed");
        loadSettings();
    }

    async function logout() {
        try {
            await api("/api/admin/auth/logout", { method: "POST" });
        } catch (e) {}
        setStoredAdminToken("");
        enterAuthScreen(false);
        showToast("Signed out securely");
    }

    function continueAsGuest() {
        const guestBtn = document.getElementById("guestLoginBtn");
        if (guestBtn) {
            guestBtn.disabled = true;
            guestBtn.innerHTML = "<span class='spin-dot'></span><span>Entering Guest Mode...</span>";
        }
        setStoredAdminToken("");
        if (global.FESTIGO_AUTH && typeof global.FESTIGO_AUTH.saveLocalSession === "function") {
            global.FESTIGO_AUTH.saveLocalSession({
                name: "Guest Explorer",
                email: "",
                uid: "guest_local",
                emailVerified: false,
                loginMethod: "guest",
                isGuest: true
            });
        } else {
            try {
                localStorage.setItem("tripuraLoggedIn", "true");
                localStorage.setItem("tripuraGuest", "true");
                localStorage.setItem("tripuraUser", "Guest Explorer");
            } catch (e) {}
        }
        global.location.replace("index.html");
    }

    // INIT & EVENT LISTENERS
    document.addEventListener("DOMContentLoaded", async function () {
        document.querySelectorAll(".pw-toggle").forEach(function (btn) {
            btn.addEventListener("click", function () {
                const input = document.getElementById(btn.dataset.pwTarget);
                if (!input) return;
                const reveal = input.type === "password";
                input.type = reveal ? "text" : "password";
                btn.textContent = reveal ? "Hide" : "Show";
            });
        });

        document.querySelectorAll(".module-tab, .side-nav-btn, #adminBottomNav .nav-item[data-tab]").forEach(function (btn) {
            btn.addEventListener("click", function () { switchTab(btn.dataset.tab); });
        });

        document.querySelectorAll(".subtab").forEach(function (btn) {
            btn.addEventListener("click", function () {
                const sub = btn.dataset.subtab;
                document.querySelectorAll(".subtab").forEach(function (x) { x.classList.toggle("active", x.dataset.subtab === sub); });
                ["banners", "categories", "submissions", "stories", "feedback"].forEach(function (k) {
                    const sec = document.getElementById("subtab-" + k);
                    if (sec) sec.classList.toggle("hidden", k !== sub);
                });
            });
        });

        document.getElementById("setupForm").addEventListener("submit", async function (e) {
            e.preventDefault();
            showAuthAlert("");
            const pw = document.getElementById("setupPassword").value;
            const conf = document.getElementById("setupConfirm").value;
            if (pw !== conf) return showAuthAlert("Passwords do not match.", "error");
            const btn = document.getElementById("setupSubmitBtn");
            if (btn) {
                btn.disabled = true;
                btn.innerHTML = "<span class='spin-dot'></span> Creating Super Admin...";
            }
            try {
                const res = await api("/api/admin/auth/setup", {
                    method: "POST",
                    body: {
                        name: document.getElementById("setupName").value.trim(),
                        email: document.getElementById("setupEmail").value.trim(),
                        password: pw
                    }
                });
                if (res.token) setStoredAdminToken(res.token);
                enterWorkspace(res.admin);
            } catch (err) {
                showAuthAlert(err.message, "error");
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = "🛡️ Create Super Admin &amp; Enter Panel";
                }
            }
        });

        document.getElementById("loginForm").addEventListener("submit", async function (e) {
            e.preventDefault();
            showAuthAlert("");
            const email = document.getElementById("loginEmail").value.trim();
            const password = document.getElementById("loginPassword").value;
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                return showAuthAlert("Please enter a valid administrator email address.", "error");
            }
            if (!password) {
                return showAuthAlert("Please enter your administrator password.", "error");
            }
            const btn = document.getElementById("loginBtn");
            if (btn) {
                btn.disabled = true;
                btn.innerHTML = "<span class='spin-dot'></span> Signing In...";
            }
            try {
                const res = await api("/api/admin/auth/login", {
                    method: "POST",
                    body: {
                        email: email,
                        password: password
                    }
                });
                if (res.token) setStoredAdminToken(res.token);
                enterWorkspace(res.admin);
            } catch (err) {
                showAuthAlert(err.message, "error");
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = "🔐 Sign In to Admin Panel";
                }
            }
        });

        document.getElementById("cmsForm").addEventListener("submit", async function (e) {
            e.preventDefault();
            try {
                const nextHomepage = Object.assign({}, state.cms.homepage || {}, {
                    brandSubtitle: document.getElementById("cmsBrandSubtitle").value.trim(),
                    visitorNoticeTitle: document.getElementById("cmsVisitorTitle").value.trim(),
                    visitorNoticeBody: document.getElementById("cmsVisitorBody").value.trim(),
                    featuredSectionTitle: document.getElementById("cmsFeaturedTitle").value.trim(),
                    traditionTitle: document.getElementById("cmsTraditionTitle").value.trim()
                });
                const nextInfo = Object.assign({}, state.cms.important_info || {}, {
                    darshanAdvisory: document.getElementById("cmsDarshanAdvisory").value.trim()
                });
                await api("/api/admin/cms", {
                    method: "PATCH",
                    body: { homepage: nextHomepage, important_info: nextInfo }
                });
                showToast("Content settings saved live");
            } catch (err) {
                showToast(err.message);
            }
        });

        document.getElementById("adminProfileForm").addEventListener("submit", async function (e) {
            e.preventDefault();
            try {
                const res = await api("/api/admin/settings/profile", {
                    method: "PATCH",
                    body: {
                        name: document.getElementById("settingsName").value.trim(),
                        email: document.getElementById("settingsEmail").value.trim()
                    }
                });
                state.admin = res.admin;
                document.getElementById("adminHeaderSub").textContent = res.admin.name + " • " + res.admin.email;
                showToast("Admin profile updated");
            } catch (err) {
                showToast(err.message);
            }
        });

        document.getElementById("adminPasswordForm").addEventListener("submit", async function (e) {
            e.preventDefault();
            const npw = document.getElementById("pwNew").value;
            const cpw = document.getElementById("pwConfirm").value;
            if (npw !== cpw) return showToast("New passwords do not match");
            try {
                await api("/api/admin/settings/password", {
                    method: "POST",
                    body: { currentPassword: document.getElementById("pwCurrent").value, newPassword: npw }
                });
                document.getElementById("adminPasswordForm").reset();
                showToast("Password updated securely");
            } catch (err) {
                showToast(err.message);
            }
        });

        ["pandalSearchInput", "pandalDistrictFilter", "pandalTypeFilter"].forEach(function (id) {
            const el = document.getElementById(id);
            el.addEventListener(id === "pandalSearchInput" ? "input" : "change", loadPandals);
        });
        document.getElementById("userSearchInput").addEventListener("input", loadUsers);

        try {
            const status = await detectBackendAndStatus();
            if (status.authenticated && status.admin) {
                enterWorkspace(status.admin);
            } else {
                enterAuthScreen(Boolean(status.needsSetup));
            }
        } catch (err) {
            enterAuthScreen(false);
            showAuthAlert("Admin backend server not reachable. Start 'npm start' and open http://localhost:3000/admin.html (or use Continue as Guest to browse SMART FEST).", "error");
        }
    });

    global.adminApp = {
        continueAsGuest: continueAsGuest,
        loadDashboard: loadDashboard,
        openFestivalModal: openFestivalModal,
        deleteFestival: deleteFestival,
        openPandalModal: openPandalModal,
        deletePandal: deletePandal,
        toggleUserStatus: toggleUserStatus,
        deleteUserRecord: deleteUserRecord,
        openAnnouncementModal: openAnnouncementModal,
        deleteAnnouncement: deleteAnnouncement,
        loadItineraries: loadItineraries,
        openItineraryModal: openItineraryModal,
        deleteItinerary: deleteItinerary,
        openBannerModal: openBannerModal,
        deleteBanner: deleteBanner,
        openCategoryModal: openCategoryModal,
        deleteCategory: deleteCategory,
        openFeedbackModal: openFeedbackModal,
        deleteFeedback: deleteFeedback,
        reviewSubmission: reviewSubmission,
        deleteSubmission: deleteSubmission,
        openStoryModal: openStoryModal,
        deleteStory: deleteStory,
        openSubAdminModal: openSubAdminModal,
        cycleSubAdminStatus: cycleSubAdminStatus,
        changeSubAdminRole: changeSubAdminRole,
        deleteSubAdmin: deleteSubAdmin,
        toggleDrawer: toggleDrawer,
        closeDrawer: closeDrawer,
        uploadImageFile: uploadImageFile,
        closeModal: closeModal,
        resolveConfirm: resolveConfirm,
        logout: logout
    };
})(window);
