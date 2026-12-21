# P2P Terminal · QvaPay

Web estática (HTML + CSS + JS, **sin build step** y sin dependencias externas en tiempo de ejecución) para consultar y analizar la tasa del dólar y demás monedas del mercado P2P de **QvaPay**.

> ⚠️ Herramienta **informativa no oficial**, sin afiliación con QvaPay. Las tasas son **medianas de operaciones completadas** en el P2P (no tasas oficiales ni cotizaciones garantizadas). No constituye asesoría financiera.

## Qué incluye

- **Tarjeta principal USD/CUP**: mediana actual, promedio, compra, venta, spread (en CUP y %), número de operaciones, ventana, variación frente al snapshot anterior, última actualización (hora local **UTC-6**) y estado de conexión.
- **Auto-refresh cada 60 s** con cuenta atrás y botón de actualizar. Si falla la red se muestra un aviso claro, se reintenta y se conservan los últimos datos reales recibidos (nunca se inventan valores).
- **Gráficas SVG propias** (sin CDN): histórico de la tasa (mediana y promedio), compra vs venta y volumen de operaciones por snapshot. Selector de rango **24h / 7d / 30d / Todo**. Si aún no hay suficientes snapshots se muestra un estado vacío honesto (*«Acumulando histórico…»*).
- **Tabla de monedas** (solo las que tienen operaciones): ordenable por columna, con buscador y clic para cambiar la moneda analizada en las gráficas, la tarjeta y el análisis.
- **Convertidor** USD ↔ CUP (o la moneda seleccionada): cuánto recibes al vender QUSD (tasa de compra) y cuánto pagas al comprar (tasa de venta).
- **Análisis del mercado** generado localmente con reglas deterministas: tendencia, volatilidad, presión de compra/venta, liquidez, spread y actividad.
- **Histórico**: `data/history.json` (semilla + snapshots del workflow) fusionado en el navegador con la caché local (`localStorage`, últimos 30 días) y con el valor en vivo.
- **Diseño**: terminal oscura premium con auroras animadas, glassmorphism, glow, animaciones de entrada, contadores animados, gráficas con trazado animado, skeletons de carga, responsive y `prefers-reduced-motion`.
- **PWA básica**: manifest, favicon SVG inline, meta tags Open Graph, atajos de teclado (`R` actualizar, `1`–`4` rangos, `/` buscar, `C` convertidor).

## Zona horaria

Todas las horas visibles (reloj, última actualización, ejes de gráficas y tooltips) se muestran en **UTC-6 fijo**, una hora por detrás de la hora de referencia anterior. No se usa ninguna zona horaria dependiente del navegador ni horario de verano.

## Fuente de datos

- Endpoint público oficial (sin autenticación, CORS `*`, caché ~60 s):
  `GET https://api.qvapay.com/p2p/averages`
- Documentación: <https://www.qvapay.com/docs/p2p/averages>
- El endpoint devuelve ~103 monedas; solo se muestran las que tienen `count > 0` y valores válidos (`BANK_CUP`, `BANK_MLC`, `CLASICA`, `BANDECPREPAGO` («Tropical»), `ETECSA`, `ZELLE`, `TROPIPAY`, `BOLSATM`, `CUPCASH`).
- **No** se usa el listado de ofertas `/p2p` (requiere token).

## Estructura del proyecto

```
.
├── index.html
├── favicon.svg
├── manifest.webmanifest
├── assets/
│   ├── css/styles.css
│   └── js/app.js
├── data/
│   └── history.json            # snapshots compactos {updated_at, coins:{...}}
├── scripts/
│   └── update-history.mjs      # script Node 20 sin dependencias
├── .github/
│   └── workflows/
│       └── update-history.yml  # cron cada 15 min + workflow_dispatch
└── README.md
```

## Cómo funciona el histórico

La API de QvaPay solo entrega el valor **actual**. Para construir la curva hay dos mecanismos complementarios:

1. **En el navegador**: al cargar se lee `data/history.json`, se fusiona con los snapshots guardados en `localStorage` (máximo 30 días) y con el valor en vivo, y se guarda de nuevo la caché local. Así cada visitante ve crecer su propia curva aunque el repositorio no tenga el Action activo.
2. **En GitHub Actions**: `.github/workflows/update-history.yml` se ejecuta cada 15 minutos (`cron: '*/15 * * * *'`) y también a mano (`workflow_dispatch`). Ejecuta `node scripts/update-history.mjs`, que:
   - consulta `https://api.qvapay.com/p2p/averages` (con reintentos);
   - construye un snapshot compacto `{ updated_at, coins: { BANK_CUP: { m, b, s, a, n }, ... } }` solo con monedas que tienen datos (`m` = mediana, `b` = mediana compra, `s` = mediana venta, `a` = promedio, `n` = operaciones);
   - **deduplica** si el `updated_at` de la API no cambió;
   - conserva ~60 días de snapshots y guarda el JSON de forma atómica;
   - hace `git commit` y `git push` si hubo cambios (permisos `contents: write`).

El formato de `data/history.json` es:

```json
{
  "version": 1,
  "snapshots": [
    {
      "updated_at": "2026-12-21T13:35:31.342Z",
      "coins": {
        "BANK_CUP": { "m": 1135, "b": 1132, "s": 1137, "a": 1135.6303, "n": 503 }
      }
    }
  ]
}
```

La semilla incluida contiene el snapshot real capturado al construir el proyecto. No se encontró un histórico público fiable de la tasa P2P de QvaPay (el endpoint oficial solo expone el promedio/mediana actual y el listado de ofertas requiere token; sitios de terceros como terminalp2p.com no ofrecen una API pública documentada), por lo que no se rellenaron datos retroactivos: el histórico se acumula con el Action y las visitas.

## Probar en local

```bash
# Desde la raíz del proyecto
python3 -m http.server 8080
# Abrir http://localhost:8080
```

Para probar el script de histórico sin tocar la semilla:

```bash
HISTORY_PATH=/tmp/history-test.json node scripts/update-history.mjs
```

(Requiere Node 20 o superior por `fetch` nativo.)

## Desplegar en GitHub Pages

1. Crea un repositorio en GitHub y sube **el contenido de esta carpeta** a la rama `main` (de modo que `index.html` quede en la raíz del repo).
2. En el repositorio: **Settings → Pages**.
3. En *Build and deployment* elige **Deploy from a branch**, rama `main`, carpeta `/ (root)` y guarda.
4. En unos minutos la web estará disponible en `https://<usuario>.github.io/<repo>/`.
5. El workflow de histórico se ejecutará automáticamente cada 15 minutos. Para lanzarlo una vez sin esperar: pestaña **Actions → Actualizar histórico P2P → Run workflow**. Si GitHub no permite el push del bot, revisa **Settings → Actions → General → Workflow permissions** y activa *Read and write permissions* (el workflow ya declara `permissions: contents: write`).

No requiere secretos ni credenciales: la API de QvaPay es pública y el commit usa el `GITHUB_TOKEN` automático de Actions.

## Atajos de teclado

| Tecla | Acción |
|---|---|
| `R` | Actualizar datos ahora |
| `1` `2` `3` `4` | Rango 24h / 7d / 30d / Todo |
| `/` | Enfocar el buscador de monedas |
| `C` | Enfocar el convertidor |
| `Esc` | Limpiar el buscador |

## Limitaciones

- La API solo da el valor actual; la variación y las gráficas dependen de cuántos snapshots se hayan acumulado.
- Las monedas con pocas operaciones (p. ej. Zelle, TropiPay) pueden tener medianas poco representativas y ventanas de 72h.
- Las tasas no incluyen comisiones de QvaPay ni de las pasarelas de pago.
- El convertidor es una referencia matemática sobre la mediana de compra/venta, no una cotización en firme.
- La zona horaria mostrada es un offset fijo UTC-6, no una zona horaria con horario de verano.
