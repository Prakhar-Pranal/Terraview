const express = require('express');
const bcrypt  = require('bcrypt');
const jwt     = require('jsonwebtoken');
const db      = require('../db/pool');
const logger  = require('../services/logger');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// ──────────────────────────────────────────────
// POST /api/auth/login
// ──────────────────────────────────────────────
router.post('/login', async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password required' });
  }

  try {
    const { rows } = await db.query(
      'SELECT id, email, password_hash, full_name, initials, tier, avatar_color FROM users WHERE email = $1',
      [email.toLowerCase().trim()]
    );

    const user = rows[0];
    if (!user) {
      // Timing-safe response — don't reveal user existence
      await bcrypt.compare(password, '$2b$10$invalidhashpadding000000000000000000000000000000000000');
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = jwt.sign(
      { sub: user.id, tier: user.tier },
      process.env.JWT_SECRET,
      { expiresIn: '12h' }
    );

    // Audit
    await db.query(
      "INSERT INTO audit_log (user_id, action, detail, ip_address) VALUES ($1, 'login', 'Successful login', $2)",
      [user.id, req.ip]
    );

    logger.info(`Login: ${user.email} [${user.tier}]`);

    res.json({
      token,
      user: {
        id:           user.id,
        email:        user.email,
        full_name:    user.full_name,
        initials:     user.initials,
        tier:         user.tier,
        avatar_color: user.avatar_color
      }
    });

  } catch (err) {
    logger.error('Login error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ──────────────────────────────────────────────
// GET /api/auth/me
// ──────────────────────────────────────────────
router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

// ──────────────────────────────────────────────
// POST /api/auth/logout  (client deletes token,
//  we just audit it server-side)
// ──────────────────────────────────────────────
router.post('/logout', requireAuth, async (req, res) => {
  await db.query(
    "INSERT INTO audit_log (user_id, action, ip_address) VALUES ($1, 'logout', $2)",
    [req.user.id, req.ip]
  ).catch(() => {});
  res.json({ ok: true });
});

module.exports = router;
