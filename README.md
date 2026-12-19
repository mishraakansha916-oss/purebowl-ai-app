# PureBowl AI

**Know What's Inside. Choose What's Safe.**

PureBowl AI is a full-stack packaged food ingredient safety scanner designed for Indian parents, pet owners, and caregivers. It provides strictly separated analysis workflows for **Infant Foods** (human pediatric nutrition standards) and **Pet Foods** (veterinary nutrition standards).

## Features

- **Dual Isolated Scanners**: Separate profiles and evaluation logic for Infant foods (0–6m, 6–12m, 1–2y, 2+ years) and Pet foods (Dogs & Cats; Puppy/Kitten, Adult, Senior; optional breed and dietary sensitivities).
- **Barcode Scanning & Lookup**: Live camera scanning (EAN-13, EAN-8, UPC-A, UPC-E via `@zxing/browser`) plus manual barcode entry backed by Open Food Facts.
- **Packaging OCR**: Upload JPEG, PNG, or WebP packaging photographs (up to 6 MB) for Gemini Vision ingredient and nutrition extraction without inventing missing values.
- **AI-Powered Ingredient Safety Reports**: Detailed 10-criteria analysis with transparent 0–100 scoring, factor breakdown, filterable ingredient-by-ingredient table, declared vs estimated vs unavailable nutrition table, risks, and practical recommendations.
- **Standards Benchmarking**: References FSSAI, WHO, Codex Alimentarius (infants) and FSSAI/BIS, AAFCO, FEDIAF (pets), clearly distinguishing legal requirements from voluntary guidelines.
- **Same-Category Comparison**: Compare 2–4 infant products or 2–4 pet products side by side with charts and an AI comparison summary (cross-species comparisons are blocked).
- **Scan History, Favourites & Dashboard**: Persistent server-side scan history (`GET/POST/PATCH/DELETE /api/history`), KPI overview, Recharts visualizations, and downloadable PDF reports (`jsPDF` + `jspdf-autotable`).
- **Demonstration Mode**: Clearly labelled synthetic sample products so users can explore the scanner without mixing demo data with real scans.

## Architecture

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Recharts, ZXing (`@zxing/browser`), jsPDF.
- **Backend**: Node.js + Express (`server.ts`, `server/*.ts`) with Zod validation, magic-byte upload checks, SSRF-safe barcode lookup, request timeouts, and retry logic.
- **AI**: Official Google GenAI SDK (`@google/genai`) called exclusively server-side using the Interactions API (`ai.interactions.create`).
- **Storage**: Atomic, path-confined server-side JSON persistence in `./data/purebowl-db.json` (configurable via `PUREBOWL_DATA_DIR`).

## Environment Variables

Copy `.env.example` to `.env` and configure:

```env
GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
APP_URL="http://localhost:3000"
PORT=3000
PUREBOWL_DATA_DIR="./data"
```

> Never commit `.env` or expose `GEMINI_API_KEY` in frontend code. In AI Studio, configure it in **Settings → Secrets**.

## Local Development

```bash
npm install
npm run dev
```

The Express server with Vite middleware starts at `http://localhost:3000`.

## Build & Production

```bash
npm run build
npm run lint
NODE_ENV=production npm start
```

## API Endpoints

- `GET /api/health` — Server status and configuration check
- `POST /api/scan` — Open Food Facts barcode lookup (`mode: "barcode"`) or Gemini Vision OCR (`mode: "image"`)
- `POST /api/analyze` — Structured ingredient safety assessment (`infant` or `pet`)
- `POST /api/compare` — AI comparison summary for 2–4 same-category products
- `GET /api/history` — Retrieve saved scan history
- `POST /api/history` — Save an analysis report to history
- `PATCH /api/history/:id` — Toggle favourite status
- `DELETE /api/history/:id` — Remove a scan from history

## Deployment (Vercel)

A `vercel.json` configuration is included for static Vite output (`dist`) and `/api/*` routing. Ensure `GEMINI_API_KEY` is added as an encrypted server-side environment variable in your hosting provider's dashboard. Note that serverless platforms have ephemeral local filesystems; for multi-user cloud persistence in production, configure an external database adapter in `server/store.ts`.

## Food-Safety Disclaimer

PureBowl AI provides educational, AI-assisted ingredient reviews based only on provided, OCR-extracted, or Open Food Facts data. Scores are not official regulatory certifications and never guarantee complete product safety. Always inspect physical packaging and consult a qualified pediatrician or veterinarian.
