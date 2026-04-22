const jwt    = require('jsonwebtoken');
const db     = require('../db/pool');

/**
 * requireAuth — verifies JWT and attaches req.user
 */
async function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided' });
  }

  const token = header.slice(7);
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    // Fresh DB lookup so we always have current tier
    const { rows } = await db.query(
      'SELECT id, email, full_name, initials, tier, avatar_color FROM users WHERE id = $1',
      [payload.sub]
    );
    if (!rows.length) return res.status(401).json({ error: 'User not found' });
    req.user = rows[0];
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

/**
 * requireTier — middleware factory, ensures user tier is in allowed list
 * Usage: requireTier(['owner', 'professional'])
 */
function requireTier(allowed) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Unauthenticated' });
    if (!allowed.includes(req.user.tier)) {
      return res.status(403).json({
        error: 'Access denied',
        required: allowed,
        current: req.user.tier
      });
    }
    next();
  };
}

/**
 * TIER HIERARCHY for precision redaction
 * Higher index = more access
 */
const TIER_RANK = {
  demo:         0,
  portfolio:    1,
  registered:   2,
  professional: 3,
  owner:        4
};

/**
 * redactGeometry — reduces coordinate precision based on viewer's tier.
 *
 * owner / professional  → full 8 decimal places  (~1mm precision)
 * registered            → 4 decimal places        (~11m precision)
 * portfolio             → boundary outline only, no point coords
 * demo                  → no real coordinates at all
 */
function redactGeometry(data, viewerTier) {
  const rank = TIER_RANK[viewerTier] ?? 0;

  if (rank >= 3) {
    // Full precision — no change
    return data;
  }

  if (rank === 2) {
    // Registered: round to 4dp
    return roundCoords(data, 4);
  }

  if (rank === 1) {
    // Portfolio: strip individual markers, return only outline polygon
    return { ...data, markers: [], boundary_only: true };
  }

  // Demo: fully redacted
  return { ...data, markers: [], boundary: null, boundary_only: false, redacted: true };
}

function roundCoords(data, dp) {
  const factor = Math.pow(10, dp);
  const round  = n => Math.round(n * factor) / factor;

  const result = { ...data };
  if (Array.isArray(result.markers)) {
    result.markers = result.markers.map(m => ({
      ...m,
      lat: round(m.lat),
      lng: round(m.lng),
      elevation: m.elevation ? Math.round(m.elevation * 10) / 10 : null
    }));
  }
  return result;
}

module.exports = { requireAuth, requireTier, redactGeometry, TIER_RANK };
