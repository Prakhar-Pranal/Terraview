# TerraView Pro — Windows Quick Fix Guide

## What went wrong

Two issues were visible in your screenshot:

1. **Port 8080 conflict** — EDB Postgres (from VS Code's PostgreSQL extension) was already using port 8080,
   so nginx served EDB's "Server is up and running" page instead of TerraView.
   → **Fixed**: Frontend now runs on port **3000**.

2. **Backend stuck waiting** — The backend volume mount `./backend:/app` overwrote the container's
   `node_modules` folder (which only existed inside Docker, not on your host).
   → **Fixed**: Removed the volume mount. `npm install` now runs inside the Docker image at build time.

---

## Clean start (run these in Git Bash, from inside `terraview/`)

```bash
# 1. Wipe everything — containers, volumes, images
docker compose down -v
docker rmi terraview_backend 2>/dev/null || true

# 2. Rebuild from scratch and start
bash setup.sh
```

The script will now:
- Build the backend image (npm install runs inside Docker, ~2-3 min first time)
- Start postgres, redis, minio, backend, nginx
- Wait for the backend to respond
- Tell you exactly what's wrong if anything fails

---

## After setup, open:

| URL | What |
|-----|------|
| **http://localhost:3000** | TerraView login page |
| http://localhost:3001/api/health | Should return `{"status":"ok","db":"connected"}` |
| http://localhost:9001 | MinIO console (terraview / terraview_minio_secret) |

---

## If backend keeps failing — check logs

```bash
docker compose logs backend
```

Look for these specific errors:

| Error in logs | Fix |
|---|---|
| `Cannot find module 'bcrypt'` | Rebuild: `docker compose build --no-cache backend` |
| `connect ECONNREFUSED postgres` | DB not ready: `docker compose restart backend` |
| `port is already allocated` | Change the port in `docker-compose.yml` |
| `password authentication failed` | DB has stale data: `docker compose down -v && bash setup.sh` |

---

## If port 3000 is also taken

Edit `docker-compose.yml`, find this line near the bottom:
```yaml
      - "3000:80"
```
Change `3000` to any free port, e.g. `4000:80`, then run `bash setup.sh` again.

---

## Verify DB is seeded (run in Git Bash)

```bash
docker compose exec postgres psql -U terraview -d terraview -c "SELECT email, tier FROM users;"
```

Expected output:
```
             email              |     tier
--------------------------------+--------------
 owner@terraview.io             | owner
 pro@terraview.io               | professional
 registered@terraview.io        | registered
 portfolio@terraview.io         | portfolio
 demo@terraview.io              | demo
```

If the table is empty, the SQL init didn't run. Fix:
```bash
docker compose down -v   # wipe volumes
docker compose up -d     # fresh init — SQL runs automatically on first postgres start
```
