/* ==========================================================================
   P2P Terminal · QvaPay
   App vanilla JS sin dependencias. Datos reales de api.qvapay.com/p2p/averages
   Todas las horas se muestran en UTC-5 fijo.
   ========================================================================== */
(function () {
  "use strict";

  const API_URL = "https://api.qvapay.com/p2p/averages";
  const HISTORY_URL = "./data/history.json";
  const LS_KEY = "qvapay_p2p_history_v1";
  const REFRESH_SECONDS = 60;
  const ERROR_RETRY_SECONDS = 15;
  const LOCAL_RETENTION_DAYS = 30;
  const MAX_LOCAL_SNAPSHOTS = 3000;
  const UTC_OFFSET_MINUTES = -300; // UTC-5 fijo
  const UTC_OFFSET_MS = UTC_OFFSET_MINUTES * 60 * 1000;

  const RANGE_MS = {
    "24h": 24 * 60 * 60 * 1000,
    "7d": 7 * 24 * 60 * 60 * 1000,
    "30d": 30 * 24 * 60 * 60 * 1000,
    all: Infinity,
  };
  const RANGE_LABEL = { "24h": "24 horas", "7d": "7 días", "30d": "30 días", all: "todo el histórico" };

  const COIN_META = {
    BANK_CUP: { label: "CUP Transferencia", short: "CUP", icon: "CUP", quote: "CUP" },
    BANK_MLC: { label: "MLC", short: "MLC", icon: "MLC", quote: "MLC" },
    CLASICA: { label: "Tarjeta Clásica", short: "Clásica", icon: "CL" },
    BANDECPREPAGO: { label: "Tropical (Bandec Prepago)", short: "Tropical", icon: "TR" },
    ETECSA: { label: "Saldo ETECSA", short: "ETECSA", icon: "ET" },
    ZELLE: { label: "Zelle", short: "Zelle", icon: "ZE" },
    TROPIPAY: { label: "TropiPay", short: "TropiPay", icon: "TP" },
    BOLSATM: { label: "Bolsa TM", short: "Bolsa TM", icon: "TM" },
    CUPCASH: { label: "CUP Cash", short: "CUP Cash", icon: "CC" },
  };

  const state = {
    raw: null,
    coins: {},
    selected: "BANK_CUP",
    range: "all",
    sort: { key: "n", dir: "desc" },
    search: "",
    history: [],
    lastFetch: null,
    lastDataTime: null,
    error: null,
    loading: false,
    countdown: REFRESH_SECONDS,
    convMode: "sell",
    animCoin: null,
    lastPrice: {},
    tickerSig: "",
    priceFlashTimer: null,
  };

  /* ------------------------------ Utilidades ------------------------------ */

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function fmtNum(value, minDec = 2, maxDec = 2) {
    if (value == null || !Number.isFinite(Number(value))) return "—";
    return Number(value).toLocaleString("en-US", {
      minimumFractionDigits: minDec,
      maximumFractionDigits: maxDec,
    });
  }

  function decimalsFor(v) {
    const abs = Math.abs(v);
    if (abs >= 10) return 2;
    if (abs >= 1) return 4;
    return 6;
  }

  function fmtRate(value) {
    if (value == null || !Number.isFinite(Number(value))) return "—";
    const v = Number(value);
    const d = decimalsFor(v);
    return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: d });
  }

  function fmtSpread(value) {
    if (value == null || !Number.isFinite(Number(value))) return "—";
    const v = Number(value);
    const d = Math.abs(v) < 1 ? 4 : 2;
    return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: d });
  }

  function fmtSigned(value, digits = 2) {
    if (value == null || !Number.isFinite(Number(value))) return "—";
    const v = Number(value);
    const sign = v > 0 ? "+" : v < 0 ? "−" : "";
    return sign + fmtNum(Math.abs(v), digits, digits);
  }

  function fmtInt(value) {
    if (value == null || !Number.isFinite(Number(value))) return "—";
    return Math.round(Number(value)).toLocaleString("en-US");
  }

  /* ------------------------------ Hora UTC-5 ------------------------------ */

  function makeFormatter(options) {
    const base = Object.assign({ timeZone: "UTC" }, options);
    try {
      return new Intl.DateTimeFormat("es-ES", base);
    } catch (e) {
      try {
        return new Intl.DateTimeFormat("en-US", base);
      } catch (e2) {
        return new Intl.DateTimeFormat(undefined, base);
      }
    }
  }

  const fmtClock = makeFormatter({ hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, hourCycle: "h23" });
  const fmtFull = makeFormatter({ day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, hourCycle: "h23" });
  const fmtShort = makeFormatter({ day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, hourCycle: "h23" });
  const fmtDay = makeFormatter({ day: "2-digit", month: "short" });
  const fmtHour = makeFormatter({ hour: "2-digit", minute: "2-digit", hour12: false, hourCycle: "h23" });

  function shiftedDate(ts) {
    return new Date(ts + UTC_OFFSET_MS);
  }

  function fmtLocal(ts, style) {
    const d = new Date(ts);
    if (!Number.isFinite(d.getTime())) return "—";
    const f = style === "full" ? fmtFull : style === "day" ? fmtDay : style === "hour" ? fmtHour : fmtShort;
    return f.format(shiftedDate(d.getTime())).replace(/,/g, "");
  }

  function relTime(ts) {
    if (!ts) return "—";
    const diff = Math.max(0, Date.now() - ts);
    const sec = Math.floor(diff / 1000);
    if (sec < 60) return "hace " + sec + " s";
    const min = Math.floor(sec / 60);
    if (min < 60) return "hace " + min + " min";
    const h = Math.floor(min / 60);
    if (h < 24) return "hace " + h + " h";
    return "hace " + Math.floor(h / 24) + " d";
  }

  function coinLabel(key) {
    if (COIN_META[key]) return COIN_META[key].label;
    const c = state.coins[key];
    return (c && c.name) || key;
  }

  function coinShort(key) {
    if (COIN_META[key]) return COIN_META[key].short;
    const c = state.coins[key];
    return (c && (c.name || c.key)) || key;
  }

  function coinQuote(key) {
    if (COIN_META[key] && COIN_META[key].quote) return COIN_META[key].quote;
    return coinShort(key).toUpperCase();
  }

  function coinIcon(key) {
    if (COIN_META[key]) return COIN_META[key].icon;
    return coinShort(key).slice(0, 2).toUpperCase();
  }

  /* ------------------------------ Animación de cifras ------------------------------ */

  function animateNumber(el, target, formatter, opts) {
    if (!el) return;
    const options = opts || {};
    const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!Number.isFinite(target)) {
      if (el._raf) cancelAnimationFrame(el._raf);
      el.textContent = formatter(0);
      el._animVal = null;
      return;
    }
    const prev = options.reset ? 0 : (typeof el._animVal === "number" ? el._animVal : target);
    if (reduce || prev === target) {
      if (el._raf) cancelAnimationFrame(el._raf);
      el.textContent = formatter(target);
      el._animVal = target;
      return;
    }
    if (el._raf) cancelAnimationFrame(el._raf);
    const start = performance.now();
    const duration = options.duration || 700;
    const step = (now) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      const v = prev + (target - prev) * eased;
      el.textContent = formatter(v);
      if (p < 1) {
        el._raf = requestAnimationFrame(step);
      } else {
        el.textContent = formatter(target);
        el._animVal = target;
        el._raf = null;
      }
    };
    el._raf = requestAnimationFrame(step);
  }

  /* ------------------------------ Datos ------------------------------ */

  function parseCoinsFromRaw(raw) {
    const coins = {};
    for (const [key, v] of Object.entries(raw)) {
      if (!v || typeof v !== "object") continue;
      const n = Number(v.count) || 0;
      const m = Number(v.median) || 0;
      if (n <= 0 || m <= 0) continue;
      const b = Number(v.median_buy) || m;
      const s = Number(v.median_sell) || m;
      coins[key] = {
        key,
        name: v.name || key,
        m,
        b,
        s,
        a: Number(v.average) || m,
        n,
        cb: Number.isFinite(Number(v.count_buy)) ? Number(v.count_buy) : null,
        cs: Number.isFinite(Number(v.count_sell)) ? Number(v.count_sell) : null,
        window: Number(v.window_hours) || null,
        updatedAt: v.updated_at || null,
      };
    }
    return coins;
  }

  function snapshotFromRaw(raw) {
    const coins = {};
    let updatedAt = null;
    for (const [key, v] of Object.entries(raw)) {
      if (!v || typeof v !== "object") continue;
      const n = Number(v.count) || 0;
      const m = Number(v.median) || 0;
      if (n <= 0 || m <= 0) continue;
      coins[key] = {
        m: round6(m),
        b: round6(Number(v.median_buy) || m),
        s: round6(Number(v.median_sell) || m),
        a: round6(Number(v.average) || m),
        n,
      };
      if (v.updated_at && (!updatedAt || v.updated_at > updatedAt)) updatedAt = v.updated_at;
    }
    if (!Object.keys(coins).length) return null;
    return { updated_at: updatedAt || new Date().toISOString(), coins };
  }

  function round6(x) {
    return Math.round(x * 1e6) / 1e6;
  }

  function normalizeHistoryPayload(parsed) {
    if (!parsed) return [];
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed.snapshots)) return parsed.snapshots;
    if (parsed.updated_at && parsed.coins) return [parsed];
    return [];
  }

  function sanitizeSnapshots(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const s of list) {
      if (!s || typeof s !== "object") continue;
      if (typeof s.updated_at !== "string" || !Number.isFinite(Date.parse(s.updated_at))) continue;
      if (!s.coins || typeof s.coins !== "object" || Array.isArray(s.coins)) continue;
      const cleanCoins = {};
      for (const [key, v] of Object.entries(s.coins)) {
        if (!v || typeof v !== "object") continue;
        const m = Number(v.m);
        if (!Number.isFinite(m) || m <= 0) continue;
        const b = Number(v.b);
        const sell = Number(v.s);
        const a = Number(v.a);
        const n = Number(v.n);
        cleanCoins[key] = {
          m,
          b: Number.isFinite(b) && b > 0 ? b : m,
          s: Number.isFinite(sell) && sell > 0 ? sell : m,
          a: Number.isFinite(a) && a > 0 ? a : m,
          n: Number.isFinite(n) && n >= 0 ? n : 0,
        };
      }
      if (!Object.keys(cleanCoins).length) continue;
      out.push({ updated_at: s.updated_at, coins: cleanCoins });
    }
    return out;
  }

  function mergeSnapshots(incoming) {
    const map = new Map();
    for (const s of sanitizeSnapshots(state.history)) map.set(s.updated_at, s);
    for (const s of sanitizeSnapshots(incoming)) {
      if (!map.has(s.updated_at)) map.set(s.updated_at, s);
    }
    state.history = Array.from(map.values()).sort(
      (a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at)
    );
  }

  function loadLocalHistory() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return [];
      return normalizeHistoryPayload(JSON.parse(raw));
    } catch (e) {
      return [];
    }
  }

  function persistLocalHistory() {
    try {
      const cutoff = Date.now() - LOCAL_RETENTION_DAYS * 24 * 60 * 60 * 1000;
      let list = sanitizeSnapshots(state.history).filter((s) => Date.parse(s.updated_at) >= cutoff);
      if (list.length > MAX_LOCAL_SNAPSHOTS) list = list.slice(list.length - MAX_LOCAL_SNAPSHOTS);
      localStorage.setItem(LS_KEY, JSON.stringify({ version: 1, snapshots: list }));
    } catch (e) {
      /* cuota llena o almacenamiento no disponible: se ignora */
    }
  }

  async function loadHistoryFile() {
    try {
      const res = await fetch(HISTORY_URL, { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const json = await res.json();
      mergeSnapshots(normalizeHistoryPayload(json));
    } catch (e) {
      console.warn("No se pudo cargar data/history.json:", e.message);
    }
  }

  function hydrateCoinsFromHistory() {
    if (Object.keys(state.coins).length) return;
    const last = state.history[state.history.length - 1];
    if (!last) return;
    const coins = {};
    for (const [key, v] of Object.entries(last.coins)) {
      if (!v || !v.m) continue;
      coins[key] = {
        key,
        name: key,
        m: Number(v.m) || 0,
        b: Number(v.b) || Number(v.m) || 0,
        s: Number(v.s) || Number(v.m) || 0,
        a: Number(v.a) || Number(v.m) || 0,
        n: Number(v.n) || 0,
        cb: null,
        cs: null,
        window: null,
        updatedAt: last.updated_at,
      };
    }
    if (!Object.keys(coins).length) return;
    state.coins = coins;
    if (!state.coins[state.selected]) {
      state.selected = state.coins.BANK_CUP ? "BANK_CUP" : Object.keys(state.coins)[0];
    }
    state.lastDataTime = Date.parse(last.updated_at) || Date.now();
  }

  async function fetchLive() {
    if (state.loading) return;
    state.loading = true;
    state.error = null;
    updateStatus();
    const btn = $("refresh-btn");
    if (btn) btn.classList.add("is-loading");

    try {
      const res = await fetch(API_URL, {
        cache: "no-store",
        headers: { accept: "application/json" },
      });
      if (!res.ok) throw new Error("HTTP " + res.status + " " + res.statusText);
      const data = await res.json();
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new Error("Respuesta inesperada de la API");
      }
      const coins = parseCoinsFromRaw(data);
      if (!Object.keys(coins).length) {
        throw new Error("La API no devolvió monedas con operaciones");
      }
      state.raw = data;
      state.coins = coins;
      if (!state.coins[state.selected]) {
        state.selected = state.coins.BANK_CUP ? "BANK_CUP" : Object.keys(state.coins)[0];
      }
      const snap = snapshotFromRaw(data);
      if (snap) mergeSnapshots([snap]);
      persistLocalHistory();
      state.lastFetch = Date.now();
      state.lastDataTime = snap ? Date.parse(snap.updated_at) || Date.now() : Date.now();
      state.error = null;
      state.countdown = REFRESH_SECONDS;
      hideError();
      updateStatus();
      renderAll();
    } catch (err) {
      state.error = err instanceof TypeError ? "No se pudo conectar con api.qvapay.com" : (err && err.message ? err.message : "Error de red");
      state.countdown = ERROR_RETRY_SECONDS;
      showError(state.error);
      updateStatus();
      if (Object.keys(state.coins).length === 0 && state.history.length) {
        hydrateCoinsFromHistory();
      }
      renderAll();
    } finally {
      state.loading = false;
      if (btn) btn.classList.remove("is-loading");
      updateStatus();
    }
  }

  /* ------------------------------ Estado / errores ------------------------------ */

  function updateStatus() {
    const pill = $("status-pill");
    const text = $("status-text");
    if (!pill || !text) return;
    let st = "loading";
    let label = "Conectando…";
    if (state.loading && !state.raw && !Object.keys(state.coins).length) {
      st = "loading";
      label = "Conectando…";
    } else if (state.error) {
      st = state.raw || Object.keys(state.coins).length ? "stale" : "error";
      label = st === "stale" ? "Sin conexión · datos en caché" : "Sin conexión";
    } else if (state.raw) {
      st = "live";
      label = "En vivo";
    } else if (Object.keys(state.coins).length) {
      st = "stale";
      label = "Histórico local";
    }
    pill.dataset.state = st;
    text.textContent = label;
  }

  function showError(detail) {
    const banner = $("error-banner");
    const el = $("error-detail");
    if (!banner || !el) return;
    el.textContent =
      (detail ? "Detalle: " + detail + ". " : "") +
      "Se reintentará automáticamente en " +
      ERROR_RETRY_SECONDS +
      " s. Se muestran los últimos datos recibidos; no se inventan valores.";
    banner.hidden = false;
  }

  function hideError() {
    const banner = $("error-banner");
    if (banner) banner.hidden = true;
  }

  /* ------------------------------ Render principal ------------------------------ */

  function renderAll() {
    renderHero();
    renderTable();
    renderTicker();
    renderCharts();
    renderConverter();
    renderAnalysis();
    updateSelectedLabels();
  }

  function updateSelectedLabels() {
    const key = state.selected;
    const label = "USD / " + coinQuote(key);
    const el = $("selected-coin-label");
    if (el) el.textContent = label + " · " + coinLabel(key);
    const lc = $("line-chart-coin");
    if (lc) lc.textContent = label;
    const pair = $("converter-pair");
    if (pair) pair.textContent = "USD ↔ " + coinQuote(key) + " · tasa P2P actual";
  }

  function currentCoin() {
    return state.coins[state.selected] || null;
  }

  function selectedPoints() {
    const key = state.selected;
    const cutoff = state.range === "all" ? -Infinity : Date.now() - RANGE_MS[state.range];
    const out = [];
    for (const s of state.history) {
      const t = Date.parse(s.updated_at);
      if (!Number.isFinite(t) || t < cutoff) continue;
      const c = s.coins && s.coins[key];
      if (!c || !Number.isFinite(Number(c.m))) continue;
      out.push({
        t,
        updated_at: s.updated_at,
        m: Number(c.m),
        a: Number(c.a) || Number(c.m),
        b: Number(c.b) || Number(c.m),
        s: Number(c.s) || Number(c.m),
        n: Number(c.n) || 0,
      });
    }
    return out;
  }

  function previousSnapshotFor(key) {
    const snaps = state.history;
    if (snaps.length < 2) return null;
    let lastIdx = -1;
    for (let i = snaps.length - 1; i >= 0; i--) {
      const c = snaps[i].coins && snaps[i].coins[key];
      if (c && Number.isFinite(Number(c.m))) {
        lastIdx = i;
        break;
      }
    }
    if (lastIdx <= 0) return null;
    for (let i = lastIdx - 1; i >= 0; i--) {
      const c = snaps[i].coins && snaps[i].coins[key];
      if (c && Number.isFinite(Number(c.m))) {
        return { snapshot: snaps[i], coin: c };
      }
    }
    return null;
  }

  function renderHero() {
    const c = currentCoin();
    const skeletonIds = ["main-price", "stat-average", "stat-buy", "stat-sell", "stat-spread", "stat-count", "stat-window"];

    if (!c) {
      skeletonIds.forEach((id) => {
        const el = $(id);
        if (el) el.classList.remove("skeleton");
      });
      const title = $("hero-title");
      if (title) title.innerHTML = 'USD / CUP <span class="hero-tag" id="hero-code">—</span>';
      const badge = $("hero-badge");
      if (badge) badge.textContent = "USD";
      const sub = $("hero-sub");
      if (sub) sub.textContent = state.error ? "Sin datos disponibles: no se pudo conectar con la API" : "Esperando datos del mercado P2P…";
      const updEl = $("last-updated");
      if (updEl) updEl.textContent = "—";
      const updRel = $("last-updated-rel");
      if (updRel) updRel.textContent = "—";
      const mainPrice = $("main-price");
      if (mainPrice) mainPrice.textContent = "—";
      const mainUnit = $("main-unit");
      if (mainUnit) mainUnit.textContent = "CUP";
      const pill = $("delta-pill");
      if (pill) { pill.className = "delta-pill"; pill.textContent = "—"; }
      const note = $("delta-note");
      if (note) note.textContent = state.error ? "No hay datos para comparar" : "Sin histórico previo";
      const trend = $("trend-indicator");
      if (trend) trend.dataset.trend = "flat";
      ["stat-average", "stat-buy", "stat-sell", "stat-spread", "stat-spread-pct", "stat-count", "stat-count-split", "stat-window", "stat-liquidity"].forEach((id) => {
        const el = $(id);
        if (el) el.textContent = "—";
      });
      return;
    }

    skeletonIds.forEach((id) => {
      const el = $(id);
      if (el) el.classList.remove("skeleton");
    });

    const quote = coinQuote(c.key);
    const reset = state.animCoin !== c.key;
    state.animCoin = c.key;

    const title = $("hero-title");
    if (title) {
      title.innerHTML =
        "USD / " + escapeHtml(quote) + ' <span class="hero-tag" id="hero-code">' + escapeHtml(c.key) + "</span>";
    }
    const badge = $("hero-badge");
    if (badge) badge.textContent = coinIcon(c.key);
    const sub = $("hero-sub");
    if (sub) {
      sub.textContent =
        "Mediana de operaciones completadas en el P2P" +
        (c.window ? " · ventana " + c.window + "h" : "");
    }
    const upd = c.updatedAt || (state.lastDataTime ? new Date(state.lastDataTime).toISOString() : null);
    const updTs = upd ? Date.parse(upd) : NaN;
    const updEl = $("last-updated");
    if (updEl) updEl.textContent = Number.isFinite(updTs) ? fmtLocal(updTs, "full") + " UTC-5" : "—";
    const updRel = $("last-updated-rel");
    if (updRel) updRel.textContent = Number.isFinite(updTs) ? relTime(updTs) : "—";

    const mainPrice = $("main-price");
    const prevPrice = state.lastPrice[c.key];
    if (mainPrice && !reset && Number.isFinite(prevPrice) && Math.abs(prevPrice - c.m) > 1e-9) {
      const flashCls = c.m > prevPrice ? "flash-up" : "flash-down";
      mainPrice.classList.remove("flash-up", "flash-down");
      // Forzar reinicio de la animación
      void mainPrice.offsetWidth;
      mainPrice.classList.add(flashCls);
      clearTimeout(state.priceFlashTimer);
      state.priceFlashTimer = setTimeout(() => mainPrice.classList.remove(flashCls), 1200);
    }
    state.lastPrice[c.key] = c.m;
    animateNumber(mainPrice, c.m, fmtRate, { reset });
    const mainUnit = $("main-unit");
    if (mainUnit) mainUnit.textContent = quote;

    // Variación vs snapshot anterior
    const prev = previousSnapshotFor(c.key);
    const pill = $("delta-pill");
    const note = $("delta-note");
    const trend = $("trend-indicator");
    if (prev) {
      const prevM = Number(prev.coin.m);
      const diff = c.m - prevM;
      const pct = prevM ? (diff / prevM) * 100 : 0;
      let cls = "is-flat";
      let arrow = "→";
      let trendDir = "flat";
      if (diff > 0) {
        cls = "is-up";
        arrow = "▲";
        trendDir = "up";
      } else if (diff < 0) {
        cls = "is-down";
        arrow = "▼";
        trendDir = "down";
      }
      if (pill) {
        pill.className = "delta-pill " + cls;
        pill.textContent = arrow + " " + fmtSigned(diff) + " (" + fmtSigned(pct) + "%)";
      }
      if (note) note.textContent = "vs snapshot anterior · " + fmtLocal(Date.parse(prev.snapshot.updated_at), "short") + " UTC-5";
      if (trend) trend.dataset.trend = trendDir;
    } else {
      if (pill) {
        pill.className = "delta-pill";
        pill.textContent = "— sin variación";
      }
      if (note) note.textContent = "Sin histórico previo para comparar";
      if (trend) trend.dataset.trend = "flat";
    }

    animateNumber($("stat-average"), c.a, fmtRate, { reset });
    animateNumber($("stat-buy"), c.b, fmtRate, { reset });
    animateNumber($("stat-sell"), c.s, fmtRate, { reset });
    const sp = spreadInfo(c);
    animateNumber($("stat-spread"), sp.abs, (v) => fmtSpread(v) + " " + quote, { reset });
    const spreadPctEl = $("stat-spread-pct");
    if (spreadPctEl) spreadPctEl.textContent = fmtNum(sp.pct, 2, 2) + "%" + (sp.inverted ? " · invertido" : "");
    animateNumber($("stat-count"), c.n, fmtInt, { reset });
    const countSplit = $("stat-count-split");
    if (countSplit) {
      countSplit.textContent =
        c.cb != null && c.cs != null ? fmtInt(c.cb) + " compras · " + fmtInt(c.cs) + " ventas" : "—";
    }
    const winEl = $("stat-window");
    if (winEl) winEl.textContent = c.window ? c.window + "h" : "—";
    const liqEl = $("stat-liquidity");
    if (liqEl) liqEl.textContent = liquidityLabel(c.n);
  }

  function liquidityLabel(n) {
    if (n >= 200) return "Liquidez alta";
    if (n >= 50) return "Liquidez media";
    if (n >= 10) return "Liquidez baja";
    return "Liquidez muy baja";
  }

  /* ------------------------------ Tabla ------------------------------ */

  function spreadInfo(c) {
    const signed = c.s - c.b;
    const abs = Math.abs(signed);
    const pct = c.m ? (abs / c.m) * 100 : 0;
    return { abs, pct, signed, inverted: signed < -1e-9 };
  }

  function sortedFilteredCoins() {
    const q = state.search.trim().toLowerCase();
    const list = Object.values(state.coins).filter((c) => {
      if (!q) return true;
      return (
        c.key.toLowerCase().includes(q) ||
        coinLabel(c.key).toLowerCase().includes(q) ||
        coinShort(c.key).toLowerCase().includes(q) ||
        String(c.name || "").toLowerCase().includes(q)
      );
    });
    const { key, dir } = state.sort;
    const mul = dir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      let va, vb;
      if (key === "name") {
        va = coinLabel(a.key).toLowerCase();
        vb = coinLabel(b.key).toLowerCase();
        return va < vb ? -1 * mul : va > vb ? 1 * mul : 0;
      }
      if (key === "spread") {
        va = spreadInfo(a).pct;
        vb = spreadInfo(b).pct;
      } else if (key === "window") {
        va = a.window || 0;
        vb = b.window || 0;
      } else {
        va = Number(a[key]) || 0;
        vb = Number(b[key]) || 0;
      }
      return (va - vb) * mul;
    });
    return list;
  }

  function buildSparkSeries() {
    const map = {};
    for (const s of state.history) {
      const t = Date.parse(s.updated_at);
      if (!Number.isFinite(t) || !s.coins) continue;
      for (const [key, c] of Object.entries(s.coins)) {
        const m = Number(c && c.m);
        if (!Number.isFinite(m)) continue;
        if (!map[key]) map[key] = [];
        map[key].push({ t, m });
      }
    }
    for (const key of Object.keys(map)) {
      map[key].sort((a, b) => a.t - b.t);
      if (map[key].length > 24) map[key] = map[key].slice(-24);
    }
    return map;
  }

  function sparklineSvg(points) {
    const W = 88, H = 26, pad = 3;
    if (!points || !points.length) {
      return '<svg class="sparkline is-flat" viewBox="0 0 ' + W + ' ' + H + '" aria-hidden="true"><line x1="' + pad + '" y1="' + (H / 2) + '" x2="' + (W - pad) + '" y2="' + (H / 2) + '" class="spark-base"/></svg>';
    }
    let vals = points.map((p) => p.m);
    if (vals.length === 1) vals = [vals[0], vals[0]];
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min || 1;
    const n = vals.length;
    const coords = vals.map((v, i) => {
      const x = pad + (i / (n - 1)) * (W - pad * 2);
      const y = H - pad - ((v - min) / span) * (H - pad * 2);
      return [x, y];
    });
    const line = coords.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
    const area = line + " L" + (W - pad) + " " + (H - pad) + " L" + pad + " " + (H - pad) + " Z";
    const dir = vals[n - 1] > vals[0] ? "is-up" : vals[n - 1] < vals[0] ? "is-down" : "is-flat";
    const last = coords[n - 1];
    return (
      '<svg class="sparkline ' + dir + '" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">' +
      '<path d="' + area + '" class="spark-area"/>' +
      '<path d="' + line + '" class="spark-line"/>' +
      '<circle cx="' + last[0].toFixed(1) + '" cy="' + last[1].toFixed(1) + '" r="1.9" class="spark-dot"/>' +
      "</svg>"
    );
  }

  function renderTicker() {
    const track = $("coin-ticker");
    if (!track) return;
    const list = Object.values(state.coins).sort((a, b) => (Number(b.n) || 0) - (Number(a.n) || 0));
    if (!list.length) return;
    const sig = list.map((c) => c.key + ":" + c.m + ":" + c.b + ":" + c.s + ":" + c.n).join("|");
    if (sig === state.tickerSig) return;
    state.tickerSig = sig;
    const build = (c) => {
      const sp = spreadInfo(c);
      const dir = sp.signed > 0 ? "up" : sp.signed < 0 ? "down" : "flat";
      return (
        '<span class="ticker-item">' +
        '<span class="ticker-icon">' + escapeHtml(coinIcon(c.key)) + "</span>" +
        '<span class="ticker-name">' + escapeHtml(coinShort(c.key)) + "</span>" +
        '<span class="ticker-price mono">' + fmtRate(c.m) + "</span>" +
        '<span class="ticker-quote">' + escapeHtml(coinQuote(c.key)) + "</span>" +
        '<span class="ticker-delta ' + dir + '">' + fmtSigned(sp.pct) + "%</span>" +
        "</span>"
      );
    };
    const items = list.map(build).join("");
    track.innerHTML = '<div class="ticker-group">' + items + '</div><div class="ticker-group" aria-hidden="true">' + items + "</div>";
  }

  function renderTable() {
    const tbody = $("coins-tbody");
    if (!tbody) return;
    const list = sortedFilteredCoins();
    const sparks = buildSparkSeries();
    if (!list.length) {
      let msg;
      if (Object.keys(state.coins).length) {
        msg = "Ninguna moneda coincide con la búsqueda.";
      } else if (state.error) {
        msg = "No se pudieron cargar los datos del mercado. Se reintentará automáticamente.";
      } else {
        msg = "Cargando datos del mercado…";
      }
      tbody.innerHTML = '<tr><td colspan="8" class="empty-cell">' + escapeHtml(msg) + "</td></tr>";
    } else {
      tbody.innerHTML = list
        .map((c) => {
          const sp = spreadInfo(c);
          const selected = c.key === state.selected ? "is-selected" : "";
          return (
            '<tr data-key="' + escapeHtml(c.key) + '" class="' + selected + '" tabindex="0" aria-label="' + escapeHtml(coinLabel(c.key)) + '">' +
            '<td><div class="coin-cell"><span class="coin-avatar">' + escapeHtml(coinIcon(c.key)) + "</span>" +
            '<span class="coin-meta"><strong>' + escapeHtml(coinLabel(c.key)) + "</strong><small>" + escapeHtml(c.key) + "</small></span></div></td>" +
            '<td class="num mono">' + fmtRate(c.m) + "</td>" +
            '<td class="num mono up">' + fmtRate(c.b) + "</td>" +
            '<td class="num mono down">' + fmtRate(c.s) + "</td>" +
            '<td class="num spread-cell">' + fmtSigned(sp.pct) + "%<small>" + fmtSpread(sp.abs) + " " + escapeHtml(coinQuote(c.key)) + "</small></td>" +
            '<td class="num mono">' + fmtInt(c.n) + "</td>" +
            '<td class="num"><span class="win-badge">' + (c.window ? c.window + "h" : "—") + "</span></td>" +
            '<td class="spark-col">' + sparklineSvg(sparks[c.key]) + "</td>" +
            "</tr>"
          );
        })
        .join("");

      tbody.querySelectorAll("tr[data-key]").forEach((tr) => {
        const activate = () => selectCoin(tr.dataset.key);
        tr.addEventListener("click", activate);
        tr.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            activate();
          }
        });
      });
    }

    // Cabeceras de orden
    document.querySelectorAll("#coins-table th.sortable").forEach((th) => {
      th.classList.remove("sort-asc", "sort-desc");
      if (th.dataset.sort === state.sort.key) {
        th.classList.add(state.sort.dir === "asc" ? "sort-asc" : "sort-desc");
      }
    });
  }

  function selectCoin(key) {
    if (!state.coins[key] || state.selected === key) return;
    state.selected = key;
    renderAll();
    const hero = document.querySelector(".hero-card");
    if (hero && !(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches)) {
      hero.classList.remove("coin-switch");
      void hero.offsetWidth;
      hero.classList.add("coin-switch");
    }
  }

  /* ------------------------------ Gráficas SVG ------------------------------ */

  function niceDecimalsForSpan(span) {
    if (span < 0.1) return 4;
    if (span < 100) return 2;
    return 0;
  }

  function svgGridAndAxes(width, height, pad, yMin, yMax, xEntries, decimals) {
    const plotW = width - pad.l - pad.r;
    const plotH = height - pad.t - pad.b;
    let out = "";
    const ticks = 4;
    for (let i = 0; i < ticks; i++) {
      const frac = i / (ticks - 1);
      const val = yMin + frac * (yMax - yMin);
      const y = pad.t + plotH - frac * plotH;
      out += '<line class="grid-line" x1="' + pad.l + '" y1="' + y.toFixed(2) + '" x2="' + (width - pad.r) + '" y2="' + y.toFixed(2) + '"/>';
      out += '<text class="axis-label y" x="' + (pad.l - 7) + '" y="' + (y + 3.5).toFixed(2) + '">' +
        escapeHtml(val.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })) + "</text>";
    }
    const n = xEntries.length;
    xEntries.forEach((entry, i) => {
      const anchor = entry.anchor || (n === 1 ? "middle" : i === 0 ? "start" : i === n - 1 ? "end" : "middle");
      out += '<text class="axis-label x" style="text-anchor:' + anchor + '" x="' + entry.x.toFixed(2) + '" y="' + (height - 7) + '">' + escapeHtml(entry.label) + "</text>";
    });
    return out;
  }

  function pickXLabelIndices(n, maxLabels) {
    if (n <= maxLabels) return Array.from({ length: n }, (_, i) => i);
    const idx = new Set([0, n - 1]);
    for (let i = 1; i < maxLabels - 1; i++) {
      idx.add(Math.round((i / (maxLabels - 1)) * (n - 1)));
    }
    return Array.from(idx).sort((a, b) => a - b);
  }

  function xLabelFor(ts, range) {
    if (range === "24h") return fmtLocal(ts, "hour");
    if (range === "7d") return fmtLocal(ts, "short");
    return fmtLocal(ts, "day");
  }

  function renderLineChart(opts) {
    const wrap = $(opts.wrapId);
    const svg = $(opts.svgId);
    const tooltip = $(opts.tooltipId);
    const empty = $(opts.emptyId);
    if (!wrap || !svg || !tooltip || !empty) return;

    svg.onmousemove = null;
    svg.onmouseleave = null;
    svg.ontouchmove = null;

    const points = opts.points;
    const hasData = points.length >= 2;
    empty.hidden = hasData;
    if (!hasData) {
      svg.innerHTML = "";
      tooltip.hidden = true;
      return;
    }

    const width = Math.max(280, wrap.clientWidth || 600);
    const height = Math.max(160, wrap.clientHeight || 230);
    const pad = { l: 58, r: 16, t: 14, b: 26 };
    const plotW = width - pad.l - pad.r;
    const plotH = height - pad.t - pad.b;

    let min = Infinity;
    let max = -Infinity;
    for (const p of points) {
      for (const s of opts.series) {
        const v = Number(p[s.key]);
        if (Number.isFinite(v)) {
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return;
    if (min === max) {
      const d = Math.abs(min) * 0.005 || 1;
      min -= d;
      max += d;
    }
    const span = max - min;
    const yMin = min - span * 0.08;
    const yMax = max + span * 0.08;
    const x = (i) => pad.l + (i / (points.length - 1)) * plotW;
    const y = (v) => pad.t + plotH - ((v - yMin) / (yMax - yMin)) * plotH;

    const maxLabels = width < 420 ? 3 : 5;
    const labelIdx = pickXLabelIndices(points.length, maxLabels);
    const xEntries = labelIdx.map((idx) => ({
      x: x(idx),
      label: xLabelFor(points[idx].t, state.range),
      anchor: idx === 0 ? "start" : idx === points.length - 1 ? "end" : "middle",
    }));
    const decimals = niceDecimalsForSpan(span);

    let defs = "";
    const first = opts.series[0];
    const gradId = opts.svgId + "-grad";
    defs +=
      '<linearGradient id="' + gradId + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="' + first.color + '" stop-opacity="0.42"/>' +
      '<stop offset="55%" stop-color="' + first.color + '" stop-opacity="0.12"/>' +
      '<stop offset="100%" stop-color="' + first.color + '" stop-opacity="0"/>' +
      "</linearGradient>";
    opts.series.forEach((s) => {
      defs +=
        '<filter id="' + opts.svgId + "-glow-" + s.key + '" x="-20%" y="-30%" width="140%" height="160%">' +
        '<feDropShadow dx="0" dy="0" stdDeviation="4" flood-color="' + s.color + '" flood-opacity="0.55"/>' +
        "</filter>";
    });

    let inner = "<defs>" + defs + "</defs>";
    inner += svgGridAndAxes(width, height, pad, yMin, yMax, xEntries, decimals);

    const firstPath = points.map((p, i) => (i === 0 ? "M" : "L") + x(i).toFixed(2) + " " + y(Number(p[first.key])).toFixed(2)).join(" ");
    const areaPath =
      firstPath +
      " L" + x(points.length - 1).toFixed(2) + " " + (pad.t + plotH).toFixed(2) +
      " L" + x(0).toFixed(2) + " " + (pad.t + plotH).toFixed(2) + " Z";
    inner += '<path class="series-area" d="' + areaPath + '" fill="url(#' + gradId + ')"/>';

    opts.series.forEach((s) => {
      const path = points
        .map((p, i) => (i === 0 ? "M" : "L") + x(i).toFixed(2) + " " + y(Number(p[s.key])).toFixed(2))
        .join(" ");
      inner += '<path class="series-line" pathLength="1" d="' + path + '" stroke="' + s.color + '" filter="url(#' + opts.svgId + "-glow-" + s.key + ')"/>';
      if (points.length <= 48) {
        points.forEach((p, i) => {
          inner += '<circle class="series-dot" style="animation-delay:' + Math.min(i * 0.012, 0.35).toFixed(2) + 's" cx="' + x(i).toFixed(2) + '" cy="' + y(Number(p[s.key])).toFixed(2) + '" r="3" fill="' + s.color + '"/>';
        });
      }
    });

    inner += '<line class="hover-line" id="' + opts.svgId + '-hover" x1="0" y1="' + pad.t + '" x2="0" y2="' + (pad.t + plotH) + '" visibility="hidden"/>';
    inner += '<rect id="' + opts.svgId + '-hit" x="' + pad.l + '" y="' + pad.t + '" width="' + plotW + '" height="' + plotH + '" fill="transparent"/>';
    svg.setAttribute("viewBox", "0 0 " + width + " " + height);
    svg.innerHTML = inner;

    const hoverLine = svg.querySelector("#" + opts.svgId + "-hover");
    const hit = svg.querySelector("#" + opts.svgId + "-hit");

    const onMove = (evt) => {
      const rect = svg.getBoundingClientRect();
      if (!rect.width) return;
      const sx = ((evt.clientX - rect.left) / rect.width) * width;
      let best = 0;
      let bestDist = Infinity;
      for (let i = 0; i < points.length; i++) {
        const d = Math.abs(x(i) - sx);
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      }
      const p = points[best];
      hoverLine.setAttribute("x1", x(best));
      hoverLine.setAttribute("x2", x(best));
      hoverLine.setAttribute("visibility", "visible");

      const rows = opts.series
        .map(
          (s) =>
            '<div class="tt-row"><span><i class="tt-dot" style="background:' + s.color + '"></i>' +
            escapeHtml(s.label) + '</span><span>' + escapeHtml(s.format(Number(p[s.key]))) + "</span></div>"
        )
        .join("");
      const extra = opts.extraRow ? opts.extraRow(p) : "";
      tooltip.innerHTML =
        '<div class="tt-title">' + escapeHtml(fmtLocal(p.t, "short")) + " · UTC-5</div>" + rows + extra;
      tooltip.hidden = false;
      const wrapW = wrap.clientWidth;
      const wrapH = wrap.clientHeight;
      const tw = tooltip.offsetWidth || 140;
      const th = tooltip.offsetHeight || 60;
      let left = (x(best) / width) * wrapW;
      left = Math.max(tw / 2 + 8, Math.min(wrapW - tw / 2 - 8, left));
      let top = (y(Number(p[first.key])) / height) * wrapH - 10;
      top = Math.max(th + 10, top);
      tooltip.style.left = left + "px";
      tooltip.style.top = top + "px";
    };

    hit.addEventListener("mousemove", onMove);
    hit.addEventListener("mouseleave", () => {
      hoverLine.setAttribute("visibility", "hidden");
      tooltip.hidden = true;
    });
    hit.addEventListener("touchstart", (e) => {
      if (e.touches && e.touches[0]) onMove(e.touches[0]);
    }, { passive: true });
    hit.addEventListener("touchmove", (e) => {
      if (e.touches && e.touches[0]) onMove(e.touches[0]);
    }, { passive: true });
    hit.addEventListener("touchend", () => {
      hoverLine.setAttribute("visibility", "hidden");
      tooltip.hidden = true;
    }, { passive: true });
  }

  function renderVolumeChart(points) {
    const wrap = $("volume-chart-wrap");
    const svg = $("volume-chart");
    const tooltip = $("volume-tooltip");
    const empty = $("volume-chart-empty");
    if (!wrap || !svg || !tooltip || !empty) return;

    svg.onmousemove = null;
    svg.onmouseleave = null;
    svg.ontouchmove = null;
    svg.ontouchend = null;

    const hasData = points.length >= 2;
    empty.hidden = hasData;
    if (!hasData) {
      svg.innerHTML = "";
      tooltip.hidden = true;
      return;
    }

    const width = Math.max(280, wrap.clientWidth || 500);
    const height = Math.max(160, wrap.clientHeight || 230);
    const pad = { l: 50, r: 14, t: 14, b: 26 };
    const plotW = width - pad.l - pad.r;
    const plotH = height - pad.t - pad.b;

    let max = 0;
    for (const p of points) if (p.n > max) max = p.n;
    if (max <= 0) max = 1;
    const yMax = max * 1.12;
    const slot = plotW / points.length;
    const barW = Math.max(2, Math.min(18, slot * 0.62));
    const maxLabels = width < 420 ? 3 : 5;
    const labelIdx = pickXLabelIndices(points.length, maxLabels);

    let inner = "";
    const ticks = 4;
    for (let i = 0; i < ticks; i++) {
      const frac = i / (ticks - 1);
      const val = frac * yMax;
      const y = pad.t + plotH - frac * plotH;
      inner += '<line class="grid-line" x1="' + pad.l + '" y1="' + y.toFixed(2) + '" x2="' + (width - pad.r) + '" y2="' + y.toFixed(2) + '"/>';
      inner += '<text class="axis-label y" x="' + (pad.l - 7) + '" y="' + (y + 3.5).toFixed(2) + '">' + escapeHtml(fmtInt(val)) + "</text>";
    }
    labelIdx.forEach((idx) => {
      const cx = pad.l + (idx + 0.5) * slot;
      const anchor = idx === 0 && points.length > 2 ? "start" : idx === points.length - 1 && points.length > 2 ? "end" : "middle";
      inner += '<text class="axis-label x" style="text-anchor:' + anchor + '" x="' + cx.toFixed(2) + '" y="' + (height - 7) + '">' + escapeHtml(xLabelFor(points[idx].t, state.range)) + "</text>";
    });

    points.forEach((p, i) => {
      const h = Math.max(1, (p.n / yMax) * plotH);
      const bx = pad.l + i * slot + (slot - barW) / 2;
      const by = pad.t + plotH - h;
      const delay = Math.min(i * 0.015, 0.4).toFixed(2);
      inner += '<rect class="bar" data-idx="' + i + '" style="animation-delay:' + delay + 's" x="' + bx.toFixed(2) + '" y="' + by.toFixed(2) + '" width="' + barW.toFixed(2) + '" height="' + h.toFixed(2) + '" rx="2" fill="#a78bfa"/>';
    });

    svg.setAttribute("viewBox", "0 0 " + width + " " + height);
    svg.innerHTML = inner;

    const showTip = (idx) => {
      const p = points[idx];
      if (!p) return;
      tooltip.innerHTML =
        '<div class="tt-title">' + escapeHtml(fmtLocal(p.t, "short")) + " · UTC-5</div>" +
        '<div class="tt-row"><span><i class="tt-dot" style="background:#a78bfa"></i>Operaciones</span><span>' + escapeHtml(fmtInt(p.n)) + "</span></div>" +
        '<div class="tt-row"><span>Mediana</span><span>' + escapeHtml(fmtRate(p.m)) + "</span></div>";
      tooltip.hidden = false;
      const wrapW = wrap.clientWidth;
      const wrapH = wrap.clientHeight;
      const tw = tooltip.offsetWidth || 140;
      const th = tooltip.offsetHeight || 60;
      const cx = pad.l + (idx + 0.5) * slot;
      let left = (cx / width) * wrapW;
      left = Math.max(tw / 2 + 8, Math.min(wrapW - tw / 2 - 8, left));
      let top = ((pad.t + plotH - (p.n / yMax) * plotH) / height) * wrapH - 10;
      top = Math.max(th + 10, top);
      tooltip.style.left = left + "px";
      tooltip.style.top = top + "px";
    };

    const indexFromEvent = (clientX) => {
      const rect = svg.getBoundingClientRect();
      if (!rect.width) return -1;
      const sx = ((clientX - rect.left) / rect.width) * width;
      return Math.floor((sx - pad.l) / slot);
    };

    svg.querySelectorAll("rect.bar").forEach((rect) => {
      rect.addEventListener("mouseenter", () => showTip(Number(rect.dataset.idx)));
      rect.addEventListener("mouseleave", () => { tooltip.hidden = true; });
    });
    svg.onmousemove = (evt) => {
      const idx = indexFromEvent(evt.clientX);
      if (idx >= 0 && idx < points.length) showTip(idx);
      else tooltip.hidden = true;
    };
    svg.onmouseleave = () => { tooltip.hidden = true; };
    svg.ontouchmove = (evt) => {
      if (evt.touches && evt.touches[0]) {
        const idx = indexFromEvent(evt.touches[0].clientX);
        if (idx >= 0 && idx < points.length) showTip(idx);
        else tooltip.hidden = true;
      }
    };
    svg.ontouchend = () => { tooltip.hidden = true; };
  }

  function renderCharts() {
    const points = selectedPoints();
    const ptsEl = $("history-points");
    if (ptsEl) {
      ptsEl.textContent =
        points.length + (points.length === 1 ? " punto" : " puntos") + " · " + RANGE_LABEL[state.range];
    }

    renderLineChart({
      wrapId: "line-chart-wrap",
      svgId: "line-chart",
      tooltipId: "line-tooltip",
      emptyId: "line-chart-empty",
      points,
      series: [
        { key: "m", label: "Mediana", color: "#2de2a6", format: fmtRate },
        { key: "a", label: "Promedio", color: "#38bdf8", format: fmtRate },
      ],
    });

    renderLineChart({
      wrapId: "spread-chart-wrap",
      svgId: "spread-chart",
      tooltipId: "spread-tooltip",
      emptyId: "spread-chart-empty",
      points,
      series: [
        { key: "b", label: "Compra", color: "#2de2a6", format: fmtRate },
        { key: "s", label: "Venta", color: "#ff5d73", format: fmtRate },
      ],
      extraRow: (p) =>
        '<div class="tt-row"><span>Spread</span><span>' +
        escapeHtml(fmtSpread(Math.abs(p.s - p.b)) + " (" + fmtNum(p.m ? (Math.abs(p.s - p.b) / p.m) * 100 : 0, 2, 2) + "%)") +
        "</span></div>",
    });

    renderVolumeChart(points);
  }

  /* ------------------------------ Convertidor ------------------------------ */

  function renderConverter() {
    const c = currentCoin();
    const inputLabel = $("conv-input-label");
    const inputSuffix = $("conv-input-suffix");
    const resultLabel = $("conv-result-label");
    const output = $("conv-output");
    const rateNote = $("conv-rate-note");
    const altLabel = $("conv-alt-label");
    const altOutput = $("conv-alt-output");
    const spreadEl = $("conv-spread");

    if (!c) {
      if (output) output.textContent = "—";
      if (rateNote) rateNote.textContent = state.error ? "Sin datos disponibles" : "Esperando datos…";
      if (altOutput) altOutput.textContent = "—";
      if (spreadEl) spreadEl.textContent = "—";
      return;
    }

    const quote = coinQuote(c.key);
    const buy = c.b;
    const sell = c.s;
    const amountEl = $("conv-amount");
    const rawAmount = amountEl ? amountEl.value : "";
    const num = Number(rawAmount);
    const invalid = rawAmount !== "" && (!Number.isFinite(num) || num < 0);
    const amount = invalid ? NaN : Math.max(0, Number.isFinite(num) ? num : 0);
    const isSell = state.convMode === "sell";

    if (isSell) {
      if (inputLabel) inputLabel.textContent = "Monto en USD (QUSD) a vender";
      if (inputSuffix) inputSuffix.textContent = "USD";
      if (resultLabel) resultLabel.textContent = "Recibes al vender QUSD";
      if (output) output.textContent = Number.isFinite(amount) ? fmtNum(amount * buy, 2, 2) + " " + quote : "—";
      if (rateNote) rateNote.textContent = "Tasa de compra P2P: " + fmtRate(buy) + " " + quote + " por USD";
      if (altLabel) altLabel.textContent = "Pagas al comprar";
      if (altOutput) altOutput.textContent = Number.isFinite(amount) ? fmtNum(amount * sell, 2, 2) + " " + quote : "—";
    } else {
      if (inputLabel) inputLabel.textContent = "Monto en " + quote;
      if (inputSuffix) inputSuffix.textContent = quote;
      if (resultLabel) resultLabel.textContent = "Recibes al comprar QUSD";
      const usd = sell > 0 ? amount / sell : 0;
      if (output) output.textContent = Number.isFinite(amount) ? fmtNum(usd, 2, 4) + " USD" : "—";
      if (rateNote) rateNote.textContent = "Tasa de venta P2P: " + fmtRate(sell) + " " + quote + " por USD";
      if (altLabel) altLabel.textContent = "Recibes al vender";
      if (altOutput) altOutput.textContent = Number.isFinite(amount) ? fmtNum(usd * buy, 2, 2) + " " + quote : "—";
    }
    const sp = spreadInfo(c);
    if (spreadEl) {
      spreadEl.textContent = fmtSpread(sp.abs) + " " + quote + " · " + fmtNum(sp.pct, 2, 2) + "%" + (sp.inverted ? " · invertido" : "");
    }
  }

  /* ------------------------------ Análisis ------------------------------ */

  function setAnalysis(id, value, detail, cls) {
    const el = $(id);
    if (el) {
      el.textContent = value;
      el.className = cls || "";
    }
    const d = $(id + "-detail");
    if (d) d.textContent = detail;
  }

  function renderAnalysis() {
    const c = currentCoin();
    if (!c) {
      setAnalysis("an-trend", "Sin datos", "Esperando datos del mercado", "an-neutral");
      setAnalysis("an-vol", "Sin datos", "Esperando datos del mercado", "an-neutral");
      setAnalysis("an-pressure", "Sin datos", "Esperando datos del mercado", "an-neutral");
      setAnalysis("an-liquidity", "Sin datos", "Esperando datos del mercado", "an-neutral");
      setAnalysis("an-spread", "Sin datos", "Esperando datos del mercado", "an-neutral");
      setAnalysis("an-activity", "Sin datos", "Esperando datos del mercado", "an-neutral");
      const summary = $("analysis-summary");
      if (summary) {
        summary.textContent = state.error
          ? "No se pudieron cargar los datos del mercado. Se reintentará automáticamente; no se inventan valores."
          : "Esperando datos…";
      }
      return;
    }

    const quote = coinQuote(c.key);
    const points = selectedPoints();
    const rangeTxt = RANGE_LABEL[state.range];

    // Tendencia
    let trendText = "Sin datos suficientes";
    let trendDetail = "Se necesitan al menos 2 snapshots";
    let trendCls = "an-neutral";
    let trendPct = null;
    if (points.length >= 2) {
      const first = points[0].m;
      const last = points[points.length - 1].m;
      trendPct = first ? ((last - first) / first) * 100 : 0;
      if (trendPct > 1) {
        trendText = "Alcista";
        trendCls = "an-bull";
      } else if (trendPct < -1) {
        trendText = "Bajista";
        trendCls = "an-bear";
      } else {
        trendText = "Estable";
        trendCls = "an-flat";
      }
      trendDetail = fmtSigned(trendPct) + "% en " + rangeTxt + " (" + points.length + " pts)";
    }
    setAnalysis("an-trend", trendText, trendDetail, trendCls);

    // Volatilidad
    let volText = "Sin datos suficientes";
    let volDetail = "Se necesitan al menos 2 snapshots";
    let volCls = "an-neutral";
    if (points.length >= 2) {
      const returns = [];
      for (let i = 1; i < points.length; i++) {
        if (points[i - 1].m) returns.push(((points[i].m - points[i - 1].m) / points[i - 1].m) * 100);
      }
      let vol;
      if (returns.length >= 2) {
        const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
        const variance = returns.reduce((a, b) => a + (b - mean) * (b - mean), 0) / returns.length;
        vol = Math.sqrt(variance);
      } else {
        vol = Math.abs(returns[0] || 0);
      }
      if (vol < 0.5) {
        volText = "Baja";
        volCls = "an-bull";
      } else if (vol < 1.5) {
        volText = "Media";
        volCls = "an-flat";
      } else {
        volText = "Alta";
        volCls = "an-bear";
      }
      volDetail = "Desv. de cambios: " + fmtNum(vol, 2, 3) + "%";
    }
    setAnalysis("an-vol", volText, volDetail, volCls);

    // Presión de compra/venta
    let pText = "Sin desglose";
    let pDetail = "La API no informa count_buy / count_sell";
    let pCls = "an-neutral";
    if (c.cb != null && c.cs != null && c.cb + c.cs > 0) {
      const total = c.cb + c.cs;
      const buyPct = (c.cb / total) * 100;
      const sellPct = 100 - buyPct;
      if (buyPct > 55) {
        pText = "Presión de compra";
        pCls = "an-bull";
      } else if (buyPct < 45) {
        pText = "Presión de venta";
        pCls = "an-bear";
      } else {
        pText = "Equilibrada";
        pCls = "an-flat";
      }
      pDetail = fmtInt(c.cb) + " compras (" + fmtNum(buyPct, 0, 1) + "%) · " + fmtInt(c.cs) + " ventas (" + fmtNum(sellPct, 0, 1) + "%)";
    }
    setAnalysis("an-pressure", pText, pDetail, pCls);

    // Liquidez
    let liqText = "Muy baja";
    let liqCls = "an-bear";
    if (c.n >= 200) {
      liqText = "Alta";
      liqCls = "an-bull";
    } else if (c.n >= 50) {
      liqText = "Media";
      liqCls = "an-flat";
    } else if (c.n >= 10) {
      liqText = "Baja";
      liqCls = "an-flat";
    }
    setAnalysis("an-liquidity", liqText, fmtInt(c.n) + " operaciones en ventana" + (c.window ? " de " + c.window + "h" : ""), liqCls);

    // Spread
    const sp = spreadInfo(c);
    let spText = "Muy ajustado";
    let spCls = "an-bull";
    if (sp.inverted) {
      spText = "Invertido";
      spCls = "an-bear";
    } else if (sp.pct >= 3) {
      spText = "Muy amplio";
      spCls = "an-bear";
    } else if (sp.pct >= 1) {
      spText = "Amplio";
      spCls = "an-flat";
    } else if (sp.pct >= 0.3) {
      spText = "Moderado";
      spCls = "an-flat";
    }
    setAnalysis(
      "an-spread",
      spText,
      (sp.inverted ? "Compra > venta · " : "") + fmtSpread(sp.abs) + " " + quote + " · " + fmtNum(sp.pct, 2, 2) + "% sobre la mediana",
      spCls
    );

    // Actividad
    let actText = "Baja";
    let actCls = "an-flat";
    let actDetail = fmtInt(c.n) + " ops en la ventana";
    if (c.window) {
      const perHour = c.n / c.window;
      actDetail = fmtNum(perHour, 1, 2) + " ops/h · ventana " + c.window + "h";
      if (perHour >= 10) {
        actText = "Alta";
        actCls = "an-bull";
      } else if (perHour >= 2) {
        actText = "Media";
        actCls = "an-flat";
      } else {
        actText = "Baja";
        actCls = "an-bear";
      }
    }
    setAnalysis("an-activity", actText, actDetail, actCls);

    // Resumen determinista
    const summary = $("analysis-summary");
    if (summary) {
      const parts = [];
      parts.push(
        "USD/" + quote + " cotiza a " + fmtRate(c.m) + " " + quote + " (mediana P2P" +
          (c.window ? ", ventana " + c.window + "h" : "") + "), con spread de " +
          fmtSpread(sp.abs) + " " + quote + " (" + fmtNum(sp.pct, 2, 2) + "%)" +
          (sp.inverted ? " e inversión entre compra y venta" : "") + "."
      );
      if (points.length >= 2) {
        parts.push(
          "En " + rangeTxt + " la tendencia es " + trendText.toLowerCase() + " (" + fmtSigned(trendPct) + ") con volatilidad " + volText.toLowerCase() + "."
        );
      } else {
        parts.push("Aún no hay histórico suficiente para calcular tendencia; se necesitan al menos 2 snapshots.");
      }
      if (c.cb != null && c.cs != null && c.cb + c.cs > 0) {
        parts.push(pText + " (" + pDetail + ").");
      }
      parts.push("Liquidez " + liqText.toLowerCase() + " con " + fmtInt(c.n) + " operaciones completadas.");
      summary.textContent = parts.join(" ");
    }
  }

  /* ------------------------------ Reloj / countdown ------------------------------ */

  function tickClock() {
    const el = $("local-clock");
    if (el) el.textContent = fmtClock.format(shiftedDate(Date.now()));
  }

  function tickCountdown() {
    const el = $("countdown");
    if (state.loading) {
      if (el) el.textContent = "…";
      return;
    }
    if (state.countdown <= 0) {
      state.countdown = REFRESH_SECONDS;
      fetchLive();
      return;
    }
    if (el) el.textContent = state.countdown + "s";
    state.countdown -= 1;
  }

  /* ------------------------------ Eventos ------------------------------ */

  function setRange(range) {
    if (!RANGE_MS.hasOwnProperty(range)) return;
    state.range = range;
    document.querySelectorAll(".range-tab").forEach((b) => {
      const active = b.dataset.range === range;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
    });
    renderCharts();
    renderAnalysis();
  }

  function bindEvents() {
    $("refresh-btn").addEventListener("click", () => {
      state.countdown = REFRESH_SECONDS;
      fetchLive();
    });
    $("retry-btn").addEventListener("click", () => {
      state.countdown = REFRESH_SECONDS;
      fetchLive();
    });

    document.querySelectorAll(".range-tab").forEach((btn) => {
      btn.addEventListener("click", () => setRange(btn.dataset.range));
    });

    document.querySelectorAll(".conv-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.convMode = btn.dataset.conv;
        document.querySelectorAll(".conv-tab").forEach((b) => {
          const active = b === btn;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-selected", active ? "true" : "false");
        });
        const amountEl = $("conv-amount");
        // Al cambiar de dirección, un monto razonable por defecto
        if (state.convMode === "buy" && Number(amountEl.value) <= 1000) {
          const c = currentCoin();
          if (c && c.s) amountEl.value = Math.round(c.s * 100);
        } else if (state.convMode === "sell" && Number(amountEl.value) > 1000) {
          amountEl.value = 100;
        }
        renderConverter();
      });
    });

    $("conv-amount").addEventListener("input", renderConverter);

    document.querySelectorAll("#coins-table th.sortable").forEach((th) => {
      th.addEventListener("click", () => {
        const key = th.dataset.sort;
        if (state.sort.key === key) {
          state.sort.dir = state.sort.dir === "asc" ? "desc" : "asc";
        } else {
          state.sort.key = key;
          state.sort.dir = key === "name" ? "asc" : "desc";
        }
        renderTable();
      });
    });

    const search = $("coin-search");
    search.addEventListener("input", () => {
      state.search = search.value;
      renderTable();
    });

    document.addEventListener("keydown", (e) => {
      const tag = (e.target && e.target.tagName) || "";
      const isTyping = tag === "INPUT" || tag === "TEXTAREA" || (e.target && e.target.isContentEditable);
      if (isTyping) {
        if (e.key === "Escape" && e.target === search) {
          search.value = "";
          state.search = "";
          renderTable();
          search.blur();
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "r") {
        state.countdown = REFRESH_SECONDS;
        fetchLive();
      } else if (k === "/") {
        e.preventDefault();
        search.focus();
      } else if (k === "c") {
        $("conv-amount").focus();
        $("conv-amount").select();
      } else if (["1", "2", "3", "4"].includes(k)) {
        const ranges = ["24h", "7d", "30d", "all"];
        setRange(ranges[Number(k) - 1]);
      }
    });

    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(renderCharts, 160);
    });
  }

  /* ------------------------------ Efectos visuales ------------------------------ */

  function initParticles() {
    const canvas = $("bg-particles");
    if (!canvas || !canvas.getContext) return;
    const ctx = canvas.getContext("2d");
    const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0, h = 0, dpr = 1, particles = [], raf = null, t = 0;

    function resize() {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.max(24, Math.min(78, Math.round((w * h) / 26000)));
      particles = [];
      for (let i = 0; i < count; i++) {
        particles.push({
          x: Math.random() * w,
          y: Math.random() * h,
          r: 0.5 + Math.random() * 1.5,
          vx: (Math.random() - 0.5) * 0.14,
          vy: -0.05 - Math.random() * 0.16,
          a: 0.18 + Math.random() * 0.5,
          ph: Math.random() * Math.PI * 2,
          hue: Math.random() < 0.7 ? "45,226,166" : Math.random() < 0.5 ? "56,189,248" : "167,139,250",
        });
      }
    }

    function draw(animate) {
      ctx.clearRect(0, 0, w, h);
      for (const p of particles) {
        if (animate) {
          p.x += p.vx;
          p.y += p.vy;
          if (p.y < -6) { p.y = h + 6; p.x = Math.random() * w; }
          if (p.x < -6) p.x = w + 6;
          if (p.x > w + 6) p.x = -6;
        }
        const tw = animate ? 0.65 + 0.35 * Math.sin(t * 0.02 + p.ph) : 0.8;
        ctx.beginPath();
        ctx.fillStyle = "rgba(" + p.hue + "," + (p.a * tw).toFixed(3) + ")";
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
        if (p.r > 1.35) {
          ctx.beginPath();
          ctx.fillStyle = "rgba(" + p.hue + "," + (p.a * 0.12 * tw).toFixed(3) + ")";
          ctx.arc(p.x, p.y, p.r * 4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    function loop() {
      if (document.hidden) { raf = null; return; }
      t += 1;
      draw(true);
      raf = requestAnimationFrame(loop);
    }

    function start() {
      if (raf || reduce || document.hidden) return;
      raf = requestAnimationFrame(loop);
    }
    function stop() {
      if (raf) { cancelAnimationFrame(raf); raf = null; }
    }

    resize();
    draw(false);
    if (!reduce) start();
    window.addEventListener("resize", () => { resize(); draw(false); });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) stop();
      else if (!reduce) start();
    });
  }

  function initPointerFX() {
    const fine = window.matchMedia && window.matchMedia("(pointer: fine)").matches;
    const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const spot = $("cursor-spot");
    const hero = document.querySelector(".hero-card");
    const heroSpot = $("hero-spot");
    if (!fine || reduce) {
      if (spot) spot.style.display = "none";
      return;
    }
    let mx = window.innerWidth / 2, my = window.innerHeight / 2;
    let sx = mx, sy = my;
    let raf = null;
    let heroRect = null;

    const tick = () => {
      sx += (mx - sx) * 0.16;
      sy += (my - sy) * 0.16;
      document.documentElement.style.setProperty("--mx", sx.toFixed(1) + "px");
      document.documentElement.style.setProperty("--my", sy.toFixed(1) + "px");
      if (Math.abs(mx - sx) > 0.4 || Math.abs(my - sy) > 0.4) {
        raf = requestAnimationFrame(tick);
      } else {
        raf = null;
      }
    };
    const queue = () => { if (!raf) raf = requestAnimationFrame(tick); };

    window.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      mx = e.clientX;
      my = e.clientY;
      queue();
      if (hero && heroSpot) {
        const r = hero.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
          heroSpot.style.setProperty("--hx", (e.clientX - r.left).toFixed(1) + "px");
          heroSpot.style.setProperty("--hy", (e.clientY - r.top).toFixed(1) + "px");
          heroSpot.style.opacity = "1";
          const px = (e.clientX - r.left) / r.width - 0.5;
          const py = (e.clientY - r.top) / r.height - 0.5;
          hero.style.transform = "perspective(1100px) rotateX(" + (-py * 2.6).toFixed(2) + "deg) rotateY(" + (px * 3.2).toFixed(2) + "deg) translateY(0)";
        } else {
          heroSpot.style.opacity = "0";
          if (hero) hero.style.transform = "";
        }
      }
    }, { passive: true });

    document.addEventListener("pointerleave", () => {
      if (spot) spot.style.opacity = "0";
      if (hero) hero.style.transform = "";
      if (heroSpot) heroSpot.style.opacity = "0";
    });
    document.addEventListener("pointerenter", () => { if (spot) spot.style.opacity = "1"; });

    if (hero) {
      hero.addEventListener("pointerleave", () => {
        hero.style.transform = "";
        if (heroSpot) heroSpot.style.opacity = "0";
      });
      hero.addEventListener("animationend", () => hero.classList.add("settled"));
    }
  }

  /* ------------------------------ Inicio ------------------------------ */

  async function init() {
    bindEvents();
    initParticles();
    initPointerFX();
    tickClock();
    setInterval(tickClock, 1000);

    // 1) Histórico local primero (para pintar algo inmediato si existe)
    mergeSnapshots(normalizeHistoryPayload(loadLocalHistory()));
    hydrateCoinsFromHistory();
    renderAll();
    updateStatus();

    // 2) Histórico del repo + dato en vivo
    await loadHistoryFile();
    hydrateCoinsFromHistory();
    renderAll();

    await fetchLive();

    // 3) Auto-refresh con cuenta atrás
    setInterval(tickCountdown, 1000);

    // Refresco relativo de "hace X min" cada 30 s
    setInterval(() => {
      const c = currentCoin();
      if (!c) return;
      const upd = c.updatedAt || (state.lastDataTime ? new Date(state.lastDataTime).toISOString() : null);
      if (upd) {
        const el = $("last-updated-rel");
        if (el) el.textContent = relTime(Date.parse(upd));
      }
    }, 30000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
