#!/usr/bin/env bash
# ================================================================
# TerraView Pro — Setup Script (Windows / Mac / Linux)
# Run from inside the terraview/ directory:
#   cd terraview && bash setup.sh
# ================================================================

CYAN='\033[0;36m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

log()  { echo -e "${CYAN}[TerraView]${NC} $1"; }
ok()   { echo -e "${GREEN}  ✅ $1${NC}"; }
warn() { echo -e "${YELLOW}  ⚠  $1${NC}"; }
err()  { echo -e "${RED}  ❌ $1${NC}"; echo ""; exit 1; }

echo ""
echo -e "${CYAN}╔══════════════════════════════════════════╗${NC}"
echo -e "${CYAN}║       TerraView Pro — Starting up        ║${NC}"
echo -e "${CYAN}╚══════════════════════════════════════════╝${NC}"
echo ""

# ── Must be run from terraview/ ───────────────────────────────
if [ ! -f "docker-compose.yml" ]; then
  err "Run this from inside the terraview/ directory:\n  cd terraview && bash setup.sh"
fi

# ── Docker running? ───────────────────────────────────────────
log "Checking Docker..."
if ! docker info > /dev/null 2>&1; then
  err "Docker is not running. Start Docker Desktop first."
fi
ok "Docker is running"

# ── Wipe old containers ───────────────────────────────────────
log "Removing any previous TerraView containers..."
docker compose down -v 2>/dev/null || true
ok "Clean slate"

# ── Build backend image ───────────────────────────────────────
log "Building backend Docker image (first run ~3 min)..."
if ! docker compose build --no-cache backend; then
  err "Docker build failed. Check output above."
fi
ok "Backend image built"

# ── Start services ────────────────────────────────────────────
log "Starting all services..."
docker compose up -d 2>&1 | grep -v "^WARN"
echo ""
docker compose ps
echo ""

# ── Wait for backend on port 13001 ───────────────────────────
log "Waiting for backend on http://localhost:13001/api/health ..."
MAX=50; COUNT=0; BACKEND_UP=false

while [ $COUNT -lt $MAX ]; do
  COUNT=$((COUNT+1))
  if curl -sf "http://localhost:13001/api/health" > /dev/null 2>&1; then
    BACKEND_UP=true
    break
  fi
  if [ $((COUNT % 10)) -eq 0 ]; then
    echo ""
    log "Still waiting ($COUNT/$MAX)... Recent backend logs:"
    docker compose logs --tail=10 backend 2>/dev/null | sed 's/^/    /'
    echo ""
  else
    printf " ."
  fi
  sleep 3
done
echo ""

if [ "$BACKEND_UP" = false ]; then
  echo ""
  warn "Backend did not respond after $((MAX*3)) seconds."
  echo ""
  log "Full backend logs:"
  echo "────────────────────────────────────────"
  docker compose logs backend
  echo "────────────────────────────────────────"
  echo ""
  echo "Common fixes:"
  echo "  • If you see 'port is already allocated' above:"
  echo "    Edit docker-compose.yml and change the conflicting port"
  echo "  • If you see a crash/error:"
  echo "    docker compose down -v && bash setup.sh"
  exit 1
fi

ok "Backend is healthy!"

# ── Verify DB seed ────────────────────────────────────────────
log "Checking database..."
sleep 2
UCOUNT=$(docker compose exec -T postgres \
  psql -U terraview -d terraview -t -c "SELECT COUNT(*) FROM users;" \
  2>/dev/null | tr -d ' \n\r' || echo "?")

if [ "$UCOUNT" = "5" ]; then
  ok "Database seeded: 5 demo users ready"
else
  warn "User count: '${UCOUNT}' (expected 5)."
  warn "The DB may still be initialising. Run after 30s:"
  warn "  docker compose exec postgres psql -U terraview -d terraview -c 'SELECT email,tier FROM users;'"
fi

# ── Quick login test ──────────────────────────────────────────
log "Testing login..."
LOGIN=$(curl -sf -X POST "http://localhost:13001/api/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"owner@terraview.io","password":"Owner123!"}' 2>/dev/null || echo "fail")
if echo "$LOGIN" | grep -q '"token"'; then
  ok "Login working!"
else
  warn "Login test inconclusive. Verify manually at http://localhost:13001/api/health"
fi

# ── Done ──────────────────────────────────────────────────────
echo ""
echo -e "${GREEN}╔══════════════════════════════════════════════════╗${NC}"
echo -e "${GREEN}║   TerraView Pro is running! 🚀                   ║${NC}"
echo -e "${GREEN}╚══════════════════════════════════════════════════╝${NC}"
echo ""
echo -e "  🌐  ${CYAN}Open the app:${NC}  http://localhost:13000"
echo -e "  🔌  ${CYAN}API health:${NC}    http://localhost:13001/api/health"
echo -e "  🗄️   ${CYAN}MinIO:${NC}         http://localhost:19001  (may need to check if running)"
echo ""
echo "  DEMO USERS (click any on the login page to auto-fill):"
echo "  ┌────────────────────────────────┬────────────┬───────────────────────┐"
echo "  │ Email                          │ Password   │ Tier                  │"
echo "  ├────────────────────────────────┼────────────┼───────────────────────┤"
echo "  │ owner@terraview.io             │ Owner123!  │ Owner — full 8dp      │"
echo "  │ pro@terraview.io               │ Pro123!    │ Professional — 8dp    │"
echo "  │ registered@terraview.io        │ Reg123!    │ Registered — 4dp ±11m │"
echo "  │ portfolio@terraview.io         │ Port123!   │ Portfolio — outline   │"
echo "  │ demo@terraview.io              │ Demo123!   │ Demo — redacted       │"
echo "  └────────────────────────────────┴────────────┴───────────────────────┘"
echo ""
echo "  COMMANDS:"
echo "  docker compose logs -f backend     live logs"
echo "  docker compose restart backend     restart if crashed"
echo "  docker compose down -v             wipe all data and start fresh"
echo ""
