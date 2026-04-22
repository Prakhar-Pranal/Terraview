# TerraView Pro — Complete Setup Guide

## Prerequisites

| Tool | Version | Install |
|------|---------|---------|
| Docker Desktop | 4.x+ | https://docs.docker.com/get-docker/ |
| Node.js | 20+ | https://nodejs.org (only needed for local dev outside Docker) |
| Git | any | https://git-scm.com |

---

## Step 1 — Clone / Place files

Put the `terraview/` folder anywhere on your machine. The structure should be:

```
terraview/
├── docker-compose.yml
├── setup.sh
├── .env
├── backend/
│   ├── Dockerfile
│   ├── package.json
│   └── src/
│       ├── index.js
│       ├── db/pool.js
│       ├── middleware/auth.js
│       ├── routes/  (auth, projects, markers, files, reports)
│       └── services/ (logger, minio, queue, gemini, socket)
├── frontend/
│   ├── index.html    ← Login page
│   └── app.html      ← Main TerraView app (your original file, wired to API)
├── nginx/
│   └── default.conf
└── postgres/
    └── init.sql      ← Schema + seed data
```

---

## Step 2 — Configure environment

Open `.env` and add your Gemini key:

```env
GEMINI_API_KEY=AIzaSy...your_key_here
```

Get your free key at: **https://aistudio.google.com/app/apikey**  
Without it, reports will use realistic mock summaries — everything else works fine.

---

## Step 3 — Run the setup script

```bash
cd terraview
chmod +x setup.sh
./setup.sh
```

This will:
1. Install Node.js backend dependencies
2. Build Docker images for backend + nginx
3. Pull postgres/postgis, redis, minio images
4. Start all 5 services
5. Wait for the backend health check
6. Print all URLs and credentials

**Total time: ~3–5 minutes on first run** (image downloads), ~30s on subsequent runs.

---

## Step 4 — Open the app

| URL | Purpose |
|-----|---------|
| **http://localhost:8080** | Main app (login + TerraView) |
| http://localhost:3001/api/health | Backend health check |
| http://localhost:9001 | MinIO file storage console |

---

## Step 5 — Demo walkthrough (multi-tab)

### Demonstrating tier-based access control

Open **5 browser tabs** at http://localhost:8080 and log in as each user:

| Tab | Email | Password | What they see |
|-----|-------|----------|---------------|
| 1 | owner@terraview.io | Owner123! | Full 8dp coordinates, all features, can generate reports |
| 2 | pro@terraview.io | Pro123! | Full precision, can place markers, comment |
| 3 | registered@terraview.io | Reg123! | 4dp coords (±11m), can comment, no file download |
| 4 | portfolio@terraview.io | Port123! | Boundary outline only, no marker coordinates |
| 5 | demo@terraview.io | Demo123! | Fully redacted data, view-only |

**What to show the client:**
1. On the Owner tab → go to Map Viewer → click a marker → show full 8dp coordinates in popup
2. On the Portfolio tab → click the same marker → coordinates are hidden
3. On the Pro tab → place a new marker (Place Marker button) → instantly appears on Owner tab
4. On any tab → open the Collaboration panel → post a comment → others see it in real time
5. On the Owner tab → go to AI Reports → Generate Report → Gemini analyses the survey data

---

## Step 6 — Add your Gemini API key for real AI reports

1. Go to https://aistudio.google.com/app/apikey
2. Click "Create API Key"
3. Open `terraview/.env` and set: `GEMINI_API_KEY=AIzaSy...`
4. Restart the backend: `docker compose restart backend`
5. Log in as Owner or Professional → AI Reports → Generate Report

The backend sends your survey data (markers, coordinates, compliance flags) to Gemini 1.5 Pro
and gets back a professional report narrative. The result is stored in PostgreSQL.

---

## Useful Docker commands

```bash
# View live logs
docker compose logs -f backend
docker compose logs -f postgres

# Restart a single service
docker compose restart backend

# Stop everything (keeps data)
docker compose down

# Stop and wipe all data (fresh start)
docker compose down -v

# Open a PostgreSQL shell
docker compose exec postgres psql -U terraview -d terraview

# Useful SQL queries
# List users:         SELECT email, tier FROM users;
# List markers:       SELECT label, marker_type, lat, lng FROM markers;
# List comments:      SELECT body, created_at FROM comments;
# List audit log:     SELECT action, detail, created_at FROM audit_log ORDER BY created_at DESC;
```

---

## Architecture diagram

```
Browser (multiple tabs, different users)
    │
    ▼
┌─────────────────────────────────────────────────────┐
│  Nginx :8080                                        │
│  ├── /           → frontend/index.html (login)      │
│  ├── /app.html   → frontend/app.html  (TerraView)   │
│  ├── /api/*      → backend:3001                     │
│  └── /socket.io/ → backend:3001 (WebSocket)         │
└─────────────────────────────────────────────────────┘
    │                         │
    ▼                         ▼
┌──────────────┐     ┌────────────────────────────────┐
│  Node/Express│     │  Socket.io                     │
│              │     │  - join_project room            │
│  /auth       │     │  - marker_placed broadcast      │
│  /projects   │     │  - comment_added broadcast      │
│  /markers    │     │  - presence awareness           │
│  /files      │     └────────────────────────────────┘
│  /reports    │
└──────┬───────┘
       │
  ┌────┴────────────────────┐
  │                         │
  ▼                         ▼
┌──────────────┐   ┌───────────────────┐
│ PostgreSQL   │   │ Redis             │
│ + PostGIS    │   │ (BullMQ queues)   │
│              │   └───────────────────┘
│ users        │
│ projects     │   ┌───────────────────┐
│ markers      │   │ MinIO             │
│ comments     │   │ (file storage)    │
│ project_files│   │ S3-compatible     │
│ audit_log    │   └───────────────────┘
│ reports      │
└──────────────┘
       │
       ▼
┌──────────────────┐
│ Gemini 1.5 Pro   │
│ (Google AI API)  │
│ Survey → PDF     │
│ narrative        │
└──────────────────┘
```

---

## Next features to build (Phase 2)

| Feature | What's needed |
|---------|---------------|
| File upload + KML viewer | Wire the Ingest wizard to `/api/files/upload`, parse KML → GeoJSON, render on Leaflet |
| ODA DWG conversion | Install ODA binary in Docker, shell out from queue worker |
| LiDAR (.las) viewer | Use `potree-converter` + Potree.js for 3D point cloud rendering |
| PDF report download | Add `puppeteer` or `pdfkit` to format Gemini output as downloadable PDF |
| 3D terrain (Cesium) | Add CesiumJS with terrain tiles, link to 3D button in Map Viewer |
| PostGIS spatial queries | "Find all markers within Xm of boundary" type queries for compliance checking |

---

## Troubleshooting

**Backend won't start:**
```bash
docker compose logs backend
# Usually: DB not ready yet. Try:
docker compose restart backend
```

**Login fails with "Invalid credentials":**
The bcrypt hashes in init.sql are pre-computed correctly. If you're seeing failures,
the DB might have been initialised before the SQL ran. Fix:
```bash
docker compose down -v   # wipe data
docker compose up -d     # fresh init
```

**MinIO connection error:**
```bash
docker compose logs minio
# If bucket doesn't exist, the backend creates it on startup.
docker compose restart backend
```

**Socket.io not connecting:**
Nginx proxies WebSocket upgrades. Make sure you're opening via http://localhost:8080,
not directly to port 3001.
