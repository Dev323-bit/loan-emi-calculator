(() => {
    "use strict";

    const STORAGE_KEY = "aura_loan_emi_v1";
    const CIRCUMFERENCE = 2 * Math.PI * 68;

    const CURRENCIES = {
        INR: { locale: "en-IN", symbol: "₹" },
        USD: { locale: "en-US", symbol: "$" },
        EUR: { locale: "en-IE", symbol: "€" },
        GBP: { locale: "en-GB", symbol: "£" }
    };

    const PRESETS = {
        home: { principal: 5000000, rate: 8.5, tenure: 20, unit: "years", feePct: 0.25 },
        education: { principal: 1200000, rate: 9.25, tenure: 10, unit: "years", feePct: 0 },
        car: { principal: 800000, rate: 8.9, tenure: 5, unit: "years", feePct: 0.5 },
        personal: { principal: 300000, rate: 12.5, tenure: 3, unit: "years", feePct: 1.5 },
        gadget: { principal: 120000, rate: 0, tenure: 12, unit: "months", feePct: 0 }
    };

    const $ = (id) => document.getElementById(id);

    function currentMonthIso() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    }

    function defaultState() {
        return {
            theme: "light",
            currency: "INR",
            principal: 5000000,
            rate: 8.5,
            tenure: 20,
            unit: "years",
            startMonth: currentMonthIso(),
            feePct: 0,
            extraMonthly: 0,
            lumpSum: 0,
            lumpMonth: 12,
            viewMode: "yearly",
            compareOpen: false,
            offerBName: "Bank B",
            offerBRate: 9.1,
            offerBMonths: 240,
            offerBFee: 0.5,
            activePreset: "home"
        };
    }

    let state = loadState();
    let lastSchedule = [];
    let toastTimer = null;

    function loadState() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return defaultState();
            return { ...defaultState(), ...JSON.parse(raw) };
        } catch {
            return defaultState();
        }
    }

    function saveState() {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
    }

    function showToast(msg) {
        const el = $("toast");
        el.textContent = msg;
        el.hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
    }

    function fmt(amount, decimals = 0) {
        const c = CURRENCIES[state.currency] || CURRENCIES.INR;
        return new Intl.NumberFormat(c.locale, {
            style: "currency",
            currency: state.currency,
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals
        }).format(amount);
    }

    function fmtCompact(amount) {
        const sym = (CURRENCIES[state.currency] || CURRENCIES.INR).symbol;
        if (state.currency === "INR") {
            if (amount >= 1e7) return `${sym}${(amount / 1e7).toFixed(2)}Cr`;
            if (amount >= 1e5) return `${sym}${(amount / 1e5).toFixed(1)}L`;
            if (amount >= 1e3) return `${sym}${(amount / 1e3).toFixed(0)}K`;
            return `${sym}${Math.round(amount)}`;
        }
        if (amount >= 1e6) return `${sym}${(amount / 1e6).toFixed(2)}M`;
        if (amount >= 1e3) return `${sym}${(amount / 1e3).toFixed(0)}K`;
        return `${sym}${Math.round(amount)}`;
    }

    function addMonthsLabel(ym, offset) {
        const [y, m] = (ym || currentMonthIso()).split("-").map(Number);
        const d = new Date(y, m - 1 + offset, 1);
        return d.toLocaleDateString("en-IN", { month: "short", year: "numeric" });
    }

    function tenureMonths() {
        const t = Math.max(1, Math.round(Number(state.tenure) || 1));
        return state.unit === "years" ? t * 12 : t;
    }

    // ---- CORE REDUCING-BALANCE EMI ENGINE ----
    function calcEmi(principal, annualRate, months) {
        if (months <= 0 || principal <= 0) return 0;
        if (annualRate === 0) return principal / months;
        const r = annualRate / 12 / 100;
        const factor = Math.pow(1 + r, months);
        return (principal * r * factor) / (factor - 1);
    }

    function simulateLoan(principal, annualRate, months, extraMonthly = 0, lumpSum = 0, lumpMonth = 1, feePct = 0) {
        const emi = calcEmi(principal, annualRate, months);
        const r = annualRate / 12 / 100;
        const fee = (principal * Math.max(0, feePct)) / 100;
        let bal = principal;
        let totalInterest = 0;
        let totalPaid = 0;
        let totalExtra = 0;
        const monthlyRows = [];

        for (let m = 1; m <= months; m++) {
            if (bal <= 0.005) break;
            const opening = bal;
            const interest = bal * r;
            const schedPrincipal = emi - interest;
            const extraReq = Math.max(0, extraMonthly) + (m === lumpMonth ? Math.max(0, lumpSum) : 0);
            let principalPaid = schedPrincipal + extraReq;
            let extraActual = extraReq;

            if (principalPaid > bal) {
                principalPaid = bal;
                extraActual = Math.max(0, bal - Math.max(0, schedPrincipal));
            }

            const payment = interest + principalPaid;
            bal = Math.max(0, bal - principalPaid);
            totalInterest += interest;
            totalPaid += payment;
            totalExtra += extraActual;

            monthlyRows.push({
                month: m,
                label: addMonthsLabel(state.startMonth, m - 1),
                opening,
                principal: principalPaid,
                interest,
                extra: extraActual,
                total: payment,
                closing: bal,
                paidPct: principal > 0 ? ((principal - bal) / principal) * 100 : 100
            });
        }

        return {
            emi,
            fee,
            months: monthlyRows.length,
            totalInterest,
            totalPaid,
            totalExtra,
            totalWithFee: totalPaid + fee,
            monthlyRows
        };
    }

    function aggregateYearly(monthlyRows) {
        const years = [];
        for (let i = 0; i < monthlyRows.length; i += 12) {
            const chunk = monthlyRows.slice(i, i + 12);
            const last = chunk[chunk.length - 1];
            years.push({
                year: Math.floor(i / 12) + 1,
                label: `Year ${Math.floor(i / 12) + 1}`,
                opening: chunk[0].opening,
                principal: chunk.reduce((s, x) => s + x.principal, 0),
                interest: chunk.reduce((s, x) => s + x.interest, 0),
                extra: chunk.reduce((s, x) => s + x.extra, 0),
                total: chunk.reduce((s, x) => s + x.total, 0),
                closing: last.closing,
                paidPct: last.paidPct
            });
        }
        return years;
    }

    // ---- SVG CHARTS ----
    function renderDonut(principal, interest) {
        const sum = principal + interest;
        const pFrac = sum > 0 ? principal / sum : 1;
        const iFrac = sum > 0 ? interest / sum : 0;
        const pLen = pFrac * CIRCUMFERENCE;
        const iLen = iFrac * CIRCUMFERENCE;

        $("donutPrincipal").setAttribute("stroke-dasharray", `${pLen} ${CIRCUMFERENCE}`);
        $("donutPrincipal").setAttribute("stroke-dashoffset", "0");
        $("donutInterest").setAttribute("stroke-dasharray", `${iLen} ${CIRCUMFERENCE}`);
        $("donutInterest").setAttribute("stroke-dashoffset", String(-pLen));
        $("donutCenterVal").textContent = fmtCompact(sum);
    }

    function svgEl(tag, attrs = {}) {
        const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
        for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
        return el;
    }

    function renderBalanceCurve(base, accel, principal) {
        const svg = $("balanceChart");
        while (svg.firstChild) svg.removeChild(svg.firstChild);

        const W = 460, H = 190;
        const padL = 56, padR = 14, padT = 14, padB = 26;
        const cw = W - padL - padR;
        const ch = H - padT - padB;
        const maxMonths = Math.max(1, base.months);
        const maxY = Math.max(1, principal);

        // Grid lines
        for (let i = 0; i <= 4; i++) {
            const y = padT + (ch * i) / 4;
            const val = maxY * (1 - i / 4);
            svg.appendChild(svgEl("line", {
                x1: padL, y1: y, x2: W - padR, y2: y,
                stroke: "var(--border)", "stroke-width": 1, "stroke-dasharray": i === 4 ? "" : "3 3"
            }));
            const txt = svgEl("text", {
                x: padL - 7, y: y + 3.5, "text-anchor": "end",
                fill: "var(--muted)", "font-size": 9.5
            });
            txt.textContent = fmtCompact(val);
            svg.appendChild(txt);
        }

        // X-axis labels
        const ticks = [0, 0.25, 0.5, 0.75, 1];
        ticks.forEach((t) => {
            const x = padL + cw * t;
            const m = Math.round(maxMonths * t);
            const txt = svgEl("text", {
                x, y: H - 7, "text-anchor": t === 0 ? "start" : t === 1 ? "end" : "middle",
                fill: "var(--muted)", "font-size": 9.5
            });
            txt.textContent = m === 0 ? "Start" : `M${m}`;
            svg.appendChild(txt);
        });

        const buildPath = (rows) => {
            const pts = [[padL, padT]];
            rows.forEach((row) => {
                const x = padL + (row.month / maxMonths) * cw;
                const y = padT + (1 - row.closing / maxY) * ch;
                pts.push([x, y]);
            });
            return pts.map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
        };

        const basePath = buildPath(base.monthlyRows);
        svg.appendChild(svgEl("path", {
            d: basePath, fill: "none", stroke: "var(--accent)", "stroke-width": 2.4, "stroke-linecap": "round"
        }));

        const hasPrepay = accel.months !== base.months || accel.totalExtra > 0.01;
        $("curveAccelLegend").hidden = !hasPrepay;
        if (hasPrepay) {
            svg.appendChild(svgEl("path", {
                d: buildPath(accel.monthlyRows), fill: "none", stroke: "var(--green)",
                "stroke-width": 2.4, "stroke-dasharray": "5 3", "stroke-linecap": "round"
            }));
        }
    }

    // ---- TABLE HELPERS ----
    function makeTd(text, cls = "") {
        const td = document.createElement("td");
        td.textContent = text;
        if (cls) td.className = cls;
        return td;
    }

    function renderSchedule(accel, hasPrepay) {
        const tbody = $("scheduleTbody");
        while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

        $("thPeriod").textContent = state.viewMode === "yearly" ? "Year" : "Month";
        $("thExtraCol").hidden = !hasPrepay;

        const rows = state.viewMode === "yearly" ? aggregateYearly(accel.monthlyRows) : accel.monthlyRows;
        lastSchedule = rows;

        $("scheduleMeta").textContent = state.viewMode === "yearly"
            ? `${rows.length} years · ${accel.months} total monthly installments`
            : `${rows.length} monthly installments`;

        rows.forEach((r) => {
            const tr = document.createElement("tr");
            tr.append(
                makeTd(r.label),
                makeTd(fmt(r.opening, 0), "num"),
                makeTd(fmt(r.principal, 0), "num"),
                makeTd(fmt(r.interest, 0), "num")
            );
            if (hasPrepay) tr.appendChild(makeTd(r.extra > 0.01 ? fmt(r.extra, 0) : "—", "num"));
            tr.append(
                makeTd(fmt(r.total, 0), "num"),
                makeTd(fmt(r.closing, 0), "num")
            );

            const pctTd = document.createElement("td");
            pctTd.className = "num";
            const wrap = document.createElement("span");
            wrap.className = "progress-cell";
            const bar = document.createElement("span");
            bar.className = "mini-bar";
            const fill = document.createElement("span");
            fill.className = "mini-bar-fill";
            fill.style.width = `${Math.min(100, Math.max(0, r.paidPct)).toFixed(1)}%`;
            bar.appendChild(fill);
            const txt = document.createElement("span");
            txt.textContent = `${r.paidPct.toFixed(0)}%`;
            wrap.append(bar, txt);
            pctTd.appendChild(wrap);
            tr.appendChild(pctTd);
            tbody.appendChild(tr);
        });
    }

    function renderComparison(baseA) {
        const show = Boolean(state.compareOpen);
        $("compareCard").hidden = !show;
        $("compareResultsCard").hidden = !show;
        if (!show) return;

        const p = Math.max(0, Number(state.principal) || 0);
        const baseB = simulateLoan(
            p,
            Math.max(0, Number(state.offerBRate) || 0),
            Math.max(1, Math.round(Number(state.offerBMonths) || 1)),
            0, 0, 1,
            Math.max(0, Number(state.offerBFee) || 0)
        );

        $("thOfferB").textContent = state.offerBName || "Offer B";
        const diffCost = baseB.totalWithFee - baseA.totalWithFee;
        const winnerBadge = $("compareWinnerBadge");
        if (Math.abs(diffCost) < 1) {
            winnerBadge.textContent = "Tie";
        } else if (diffCost > 0) {
            winnerBadge.textContent = `Offer A saves ${fmt(diffCost, 0)}`;
        } else {
            winnerBadge.textContent = `${state.offerBName || "Offer B"} saves ${fmt(Math.abs(diffCost), 0)}`;
        }

        const tbody = $("compareTbody");
        while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

        const rows = [
            ["Monthly EMI", baseA.emi, baseB.emi, 2],
            ["Total Interest", baseA.totalInterest, baseB.totalInterest, 0],
            ["Processing Fee", baseA.fee, baseB.fee, 0],
            ["Total Outflow", baseA.totalWithFee, baseB.totalWithFee, 0]
        ];
        rows.forEach(([label, aVal, bVal, dec]) => {
            const diff = bVal - aVal;
            const tr = document.createElement("tr");
            const diffTd = makeTd(`${diff >= 0 ? "+" : "−"}${fmt(Math.abs(diff), dec)}`,
                `num ${diff > 1 ? "diff-good" : diff < -1 ? "diff-bad" : ""}`);
            tr.append(makeTd(label), makeTd(fmt(aVal, dec), "num"), makeTd(fmt(bVal, dec), "num"), diffTd);
            tbody.appendChild(tr);
        });
    }

    // ---- MAIN RENDER ----
    function render() {
        document.documentElement.dataset.theme = state.theme;
        const p = Math.max(0, Number(state.principal) || 0);
        const rate = Math.max(0, Number(state.rate) || 0);
        const months = tenureMonths();
        const feePct = Math.max(0, Number(state.feePct) || 0);
        const extraMo = Math.max(0, Number(state.extraMonthly) || 0);
        const lump = Math.max(0, Number(state.lumpSum) || 0);
        const lumpMo = Math.max(1, Math.round(Number(state.lumpMonth) || 1));

        const base = simulateLoan(p, rate, months, 0, 0, 1, feePct);
        const accel = simulateLoan(p, rate, months, extraMo, lump, lumpMo, feePct);
        const hasPrepay = extraMo > 0 || lump > 0;
        const interestSaved = Math.max(0, base.totalInterest - accel.totalInterest);
        const monthsCut = Math.max(0, base.months - accel.months);

        // KPIs
        $("kpiEmi").textContent = fmt(base.emi, 2);
        $("kpiTenureSub").textContent = `${months} monthly installments (${(months / 12).toFixed(1)} yrs)`;
        $("kpiInterest").textContent = fmt(accel.totalInterest, 0);
        const intShare = accel.totalPaid > 0 ? (accel.totalInterest / accel.totalPaid) * 100 : 0;
        $("kpiInterestPct").textContent = `${intShare.toFixed(1)}% of total payable`;
        $("kpiTotal").textContent = fmt(accel.totalWithFee, 0);
        $("kpiFeeSub").textContent = feePct > 0
            ? `Includes ${fmt(accel.fee, 0)} fee (${feePct}%)`
            : "Principal + Total Interest";
        $("kpiPayoff").textContent = addMonthsLabel(state.startMonth, Math.max(0, accel.months - 1));
        $("kpiActualMonths").textContent = monthsCut > 0
            ? `Closes in ${accel.months} mo (saved ${monthsCut} mo)`
            : "Original schedule";

        $("printSubtitle").textContent =
            `Principal ${fmt(p, 0)} · ${rate}% p.a. · ${months} months · EMI ${fmt(base.emi, 2)}`;

        // Savings banner
        const banner = $("savingsBanner");
        $("prepayStatusBadge").textContent = hasPrepay ? "Active" : "Optional";
        if (hasPrepay && (interestSaved > 1 || monthsCut > 0)) {
            banner.hidden = false;
            $("savingsHeadline").textContent = `Prepayment saves ${fmt(interestSaved, 0)} in interest`;
            const yrs = Math.floor(monthsCut / 12);
            const remMo = monthsCut % 12;
            const cutLabel = [yrs ? `${yrs} yr` : "", remMo ? `${remMo} mo` : ""].filter(Boolean).join(" ") || "0 mo";
            $("savingsDetail").textContent =
                `Loan closes ${cutLabel} earlier (${accel.months} instead of ${base.months} months).`;
        } else {
            banner.hidden = true;
        }

        // Donut & legend
        renderDonut(p, accel.totalInterest);
        $("legPrincipal").textContent = fmt(p, 0);
        $("legInterest").textContent = fmt(accel.totalInterest, 0);
        $("legFeeRow").hidden = accel.fee <= 0;
        $("legFee").textContent = fmt(accel.fee, 0);
        $("ratioHint").textContent = `${(100 - intShare).toFixed(0)}% principal / ${intShare.toFixed(0)}% interest`;

        renderBalanceCurve(base, accel, p);
        renderComparison(base);
        renderSchedule(accel, hasPrepay);

        // Preset highlight
        document.querySelectorAll(".pill").forEach((btn) => {
            btn.classList.toggle("active", btn.dataset.preset === state.activePreset);
        });
    }

    function syncInputs() {
        const sym = (CURRENCIES[state.currency] || CURRENCIES.INR).symbol;
        $("currency").value = state.currency;
        $("principalPrefix").textContent = sym;
        $("principalInput").value = state.principal;
        $("principalRange").value = Math.min(20000000, state.principal);
        $("rateInput").value = state.rate;
        $("rateRange").value = Math.min(24, state.rate);

        const isYr = state.unit === "years";
        $("btnUnitYears").classList.toggle("active", isYr);
        $("btnUnitMonths").classList.toggle("active", !isYr);
        $("tenureRange").max = isYr ? "30" : "360";
        $("minTenureLabel").textContent = isYr ? "1 Yr" : "1 Mo";
        $("maxTenureLabel").textContent = isYr ? "30 Yr" : "360 Mo";
        $("tenureInput").value = state.tenure;
        $("tenureRange").value = Math.min(isYr ? 30 : 360, state.tenure);

        $("minPrincipalLabel").textContent = `${sym}10K`;
        $("maxPrincipalLabel").textContent = state.currency === "INR" ? `${sym}2Cr` : `${sym}20M`;

        $("startMonth").value = state.startMonth;
        $("feePct").value = state.feePct;
        $("extraMonthly").value = state.extraMonthly;
        $("lumpSum").value = state.lumpSum;
        $("lumpMonth").value = state.lumpMonth;
        $("offerBName").value = state.offerBName;
        $("offerBRate").value = state.offerBRate;
        $("offerBMonths").value = state.offerBMonths;
        $("offerBFee").value = state.offerBFee;
        $("btnViewYearly").classList.toggle("active", state.viewMode === "yearly");
        $("btnViewMonthly").classList.toggle("active", state.viewMode === "monthly");
    }

    function exportCsv() {
        const headers = ["Period", "Opening Balance", "Principal", "Interest", "Extra Paid", "Total Paid", "Closing Balance", "Paid %"];
        const lines = [headers.join(",")];
        lastSchedule.forEach((r) => {
            lines.push([
                `"${r.label}"`,
                r.opening.toFixed(2),
                r.principal.toFixed(2),
                r.interest.toFixed(2),
                r.extra.toFixed(2),
                r.total.toFixed(2),
                r.closing.toFixed(2),
                r.paidPct.toFixed(2)
            ].join(","));
        });
        const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `emi-schedule-${state.principal}-${state.rate}pct.csv`;
        a.click();
        URL.revokeObjectURL(url);
        showToast("CSV schedule downloaded.");
    }

    function bindEvents() {
        const update = () => { saveState(); render(); };

        $("currency").addEventListener("change", (e) => {
            state.currency = e.target.value;
            syncInputs();
            update();
        });

        $("principalInput").addEventListener("input", (e) => {
            state.principal = Number(e.target.value) || 0;
            state.activePreset = "";
            $("principalRange").value = Math.min(20000000, state.principal);
            update();
        });
        $("principalRange").addEventListener("input", (e) => {
            state.principal = Number(e.target.value);
            state.activePreset = "";
            $("principalInput").value = state.principal;
            update();
        });

        $("rateInput").addEventListener("input", (e) => {
            state.rate = Number(e.target.value) || 0;
            state.activePreset = "";
            $("rateRange").value = Math.min(24, state.rate);
            update();
        });
        $("rateRange").addEventListener("input", (e) => {
            state.rate = Number(e.target.value);
            state.activePreset = "";
            $("rateInput").value = state.rate;
            update();
        });

        $("tenureInput").addEventListener("input", (e) => {
            state.tenure = Number(e.target.value) || 1;
            state.activePreset = "";
            $("tenureRange").value = Math.min(Number($("tenureRange").max), state.tenure);
            update();
        });
        $("tenureRange").addEventListener("input", (e) => {
            state.tenure = Number(e.target.value);
            state.activePreset = "";
            $("tenureInput").value = state.tenure;
            update();
        });

        $("btnUnitYears").addEventListener("click", () => {
            if (state.unit === "years") return;
            state.tenure = Math.max(1, Math.round(state.tenure / 12));
            state.unit = "years";
            syncInputs();
            update();
        });
        $("btnUnitMonths").addEventListener("click", () => {
            if (state.unit === "months") return;
            state.tenure = Math.max(1, state.tenure * 12);
            state.unit = "months";
            syncInputs();
            update();
        });

        document.querySelectorAll(".pill").forEach((btn) => {
            btn.addEventListener("click", () => {
                const p = PRESETS[btn.dataset.preset];
                if (!p) return;
                state.principal = p.principal;
                state.rate = p.rate;
                state.tenure = p.tenure;
                state.unit = p.unit;
                state.feePct = p.feePct;
                state.activePreset = btn.dataset.preset;
                syncInputs();
                update();
            });
        });

        [
            ["startMonth", "startMonth", (v) => v],
            ["feePct", "feePct", (v) => Number(v) || 0],
            ["extraMonthly", "extraMonthly", (v) => Number(v) || 0],
            ["lumpSum", "lumpSum", (v) => Number(v) || 0],
            ["lumpMonth", "lumpMonth", (v) => Number(v) || 1],
            ["offerBName", "offerBName", (v) => v],
            ["offerBRate", "offerBRate", (v) => Number(v) || 0],
            ["offerBMonths", "offerBMonths", (v) => Number(v) || 1],
            ["offerBFee", "offerBFee", (v) => Number(v) || 0]
        ].forEach(([id, key, parse]) => {
            $(id).addEventListener("input", (e) => {
                state[key] = parse(e.target.value);
                update();
            });
        });

        $("btnQuick5k").addEventListener("click", () => {
            state.extraMonthly = 5000;
            syncInputs();
            update();
        });
        $("btnQuickLump").addEventListener("click", () => {
            state.lumpSum = 200000;
            state.lumpMonth = 12;
            syncInputs();
            update();
        });
        $("btnClearPrepay").addEventListener("click", () => {
            state.extraMonthly = 0;
            state.lumpSum = 0;
            syncInputs();
            update();
        });

        $("btnViewYearly").addEventListener("click", () => {
            state.viewMode = "yearly";
            syncInputs();
            update();
        });
        $("btnViewMonthly").addEventListener("click", () => {
            state.viewMode = "monthly";
            syncInputs();
            update();
        });

        $("btnToggleCompare").addEventListener("click", () => {
            state.compareOpen = !state.compareOpen;
            update();
        });
        $("btnCloseCompare").addEventListener("click", () => {
            state.compareOpen = false;
            update();
        });

        $("btnExportCsv").addEventListener("click", exportCsv);
        $("btnPrintPdf").addEventListener("click", () => window.print());
        $("btnThemeToggle").addEventListener("click", () => {
            state.theme = state.theme === "dark" ? "light" : "dark";
            update();
        });
        $("btnReset").addEventListener("click", () => {
            state = defaultState();
            syncInputs();
            update();
            showToast("Reset to default home loan example.");
        });
    }

    document.addEventListener("DOMContentLoaded", () => {
        syncInputs();
        bindEvents();
        render();
    });
})();
