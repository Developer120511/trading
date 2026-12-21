#!/usr/bin/env node
/**
 * Actualiza data/history.json con un snapshot compacto de las tasas P2P de QvaPay.
 * Sin dependencias externas: usa fetch nativo de Node 20+.
 *
 * Uso: node scripts/update-history.mjs
 * Variables opcionales:
 *   HISTORY_PATH  ruta al archivo de histórico (por defecto data/history.json)
 *   API_URL       endpoint de QvaPay (por defecto https://api.qvapay.com/p2p/averages)
 */

import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const API_URL = process.env.API_URL || "https://api.qvapay.com/p2p/averages";
const HISTORY_PATH = resolve(process.env.HISTORY_PATH || "data/history.json");
const RETENTION_DAYS = 60;
const MAX_SNAPSHOTS = 6000; // ~62 días a 15 min, cota de seguridad

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

async function fetchWithRetry(url, attempts = 3) {
  let lastError;
  for (let i = 1; i <= attempts; i++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);
      const res = await fetch(url, {
        headers: { accept: "application/json", "user-agent": "qvapay-p2p-history-bot/1.0" },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      const data = await res.json();
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new Error("Respuesta JSON inesperada");
      }
      return data;
    } catch (err) {
      lastError = err;
      log(`Intento ${i}/${attempts} falló: ${err.message}`);
      if (i < attempts) await new Promise((r) => setTimeout(r, 2000 * i));
    }
  }
  throw lastError;
}

function buildSnapshot(raw) {
  const coins = {};
  let updatedAt = null;
  for (const [key, v] of Object.entries(raw)) {
    if (!v || typeof v !== "object") continue;
    const n = Number(v.count) || 0;
    const m = Number(v.median) || 0;
    if (n <= 0 || m <= 0) continue; // solo monedas con datos reales
    const b = Number(v.median_buy) || m;
    const s = Number(v.median_sell) || m;
    const a = Number(v.average) || m;
    coins[key] = {
      m: round(m, 6),
      b: round(b, 6),
      s: round(s, 6),
      a: round(a, 6),
      n,
    };
    if (v.updated_at && (!updatedAt || v.updated_at > updatedAt)) updatedAt = v.updated_at;
  }
  return {
    updated_at: updatedAt || new Date().toISOString(),
    coins,
  };
}

function round(x, digits = 6) {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}

function normalizeHistory(parsed) {
  if (Array.isArray(parsed)) return { version: 1, snapshots: parsed };
  if (parsed && Array.isArray(parsed.snapshots)) return { version: 1, snapshots: parsed.snapshots };
  if (parsed && parsed.updated_at && parsed.coins) {
    return { version: 1, snapshots: [parsed] };
  }
  return { version: 1, snapshots: [] };
}

function prune(snapshots, nowMs) {
  const cutoff = nowMs - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  let list = snapshots
    .filter((s) => s && typeof s.updated_at === "string" && s.coins && typeof s.coins === "object")
    .filter((s) => {
      const t = Date.parse(s.updated_at);
      return Number.isFinite(t) && t >= cutoff;
    })
    .sort((a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at));
  if (list.length > MAX_SNAPSHOTS) list = list.slice(list.length - MAX_SNAPSHOTS);
  return list;
}

async function main() {
  log("Consultando", API_URL);
  const raw = await fetchWithRetry(API_URL);
  const snap = buildSnapshot(raw);
  const coinCount = Object.keys(snap.coins).length;
  if (coinCount === 0) {
    log("La API no devolvió monedas con datos; no se modifica el histórico.");
    return;
  }

  let history = { version: 1, snapshots: [] };
  try {
    const txt = await readFile(HISTORY_PATH, "utf8");
    history = normalizeHistory(JSON.parse(txt));
  } catch (err) {
    if (err.code !== "ENOENT") {
      log(`No se pudo leer ${HISTORY_PATH} (${err.message}); se creará de nuevo.`);
    }
  }

  const snapshots = prune(history.snapshots, Date.now());
  const last = snapshots[snapshots.length - 1];

  if (last && last.updated_at === snap.updated_at) {
    log(`Sin cambios: updated_at ${snap.updated_at} ya está registrado (${coinCount} monedas).`);
    // Aun así, persiste la poda si el archivo cambió de tamaño/forma.
    if (snapshots.length !== history.snapshots.length) {
      await save({ version: 1, snapshots });
    }
    return;
  }

  snapshots.push(snap);
  const pruned = prune(snapshots, Date.now());
  await save({ version: 1, snapshots: pruned });
  log(`Snapshot añadido: ${snap.updated_at} (${coinCount} monedas, ${pruned.length} snapshots en total).`);
}

async function save(history) {
  await mkdir(dirname(HISTORY_PATH), { recursive: true });
  const json = JSON.stringify(history, null, 2) + "\n";
  const tmp = `${HISTORY_PATH}.tmp-${process.pid}`;
  await writeFile(tmp, json, "utf8");
  await rename(tmp, HISTORY_PATH);
}

main().catch((err) => {
  console.error("Error actualizando el histórico:", err.message || err);
  process.exit(1);
});
