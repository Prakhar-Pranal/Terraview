const express = require('express');
const db      = require('../db/pool');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// ──────────────────────────────────────────────
// GET /api/markers/:markerId/comments
// ──────────────────────────────────────────────
router.get('/:markerId/comments', requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT
        c.id, c.body, c.created_at, c.updated_at,
        u.full_name, u.initials, u.avatar_color, u.tier
      FROM comments c
      JOIN users u ON u.id = c.user_id
      WHERE c.marker_id = $1
      ORDER BY c.created_at ASC
    `, [req.params.markerId]);

    res.json({ comments: rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch comments' });
  }
});

// ──────────────────────────────────────────────
// POST /api/markers
// Create a new spatial marker
// Body: { project_id, label, marker_type, lat, lng, elevation, metadata }
// ──────────────────────────────────────────────
router.post('/', requireAuth, async (req, res) => {
  const { project_id, label, marker_type, lat, lng, elevation, metadata } = req.body;

  if (!project_id || !label || lat == null || lng == null) {
    return res.status(400).json({ error: 'project_id, label, lat and lng are required' });
  }

  // Demo & portfolio users cannot place markers
  if (['demo', 'portfolio'].includes(req.user.tier)) {
    return res.status(403).json({ error: 'Your access tier cannot place markers' });
  }

  try {
    // Verify project access
    const access = await db.query(
      'SELECT tier FROM project_access WHERE project_id = $1 AND user_id = $2',
      [project_id, req.user.id]
    );
    if (!access.rows.length) {
      return res.status(403).json({ error: 'No access to this project' });
    }

    // Validate coordinates are inside project boundary
    const boundaryCheck = await db.query(`
      SELECT ST_Contains(boundary, ST_SetSRID(ST_MakePoint($2, $3), 4326)) AS inside
      FROM projects WHERE id = $1
    `, [project_id, lng, lat]);

    const inside = boundaryCheck.rows[0]?.inside;
    // Soft warning — we still allow it but flag it
    const outsideBoundary = inside === false;

    const { rows } = await db.query(`
      INSERT INTO markers (project_id, user_id, label, marker_type, location, lat, lng, elevation, metadata)
      VALUES ($1, $2, $3, $4::marker_type, ST_SetSRID(ST_MakePoint($6, $5), 4326), $5, $6, $7, $8)
      RETURNING id, label, marker_type, lat, lng, elevation, metadata, created_at
    `, [
      project_id,
      req.user.id,
      label,
      marker_type || 'custom',
      parseFloat(lat),
      parseFloat(lng),
      elevation ? parseFloat(elevation) : null,
      metadata ? JSON.stringify(metadata) : '{}'
    ]);

    const marker = {
      ...rows[0],
      created_by:   req.user.full_name,
      initials:     req.user.initials,
      avatar_color: req.user.avatar_color,
      outside_boundary: outsideBoundary
    };

    res.status(201).json({ marker });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to create marker' });
  }
});

// ──────────────────────────────────────────────
// POST /api/markers/:markerId/comments
// Add a comment to a marker
// ──────────────────────────────────────────────
router.post('/:markerId/comments', requireAuth, async (req, res) => {
  const { body } = req.body;
  if (!body?.trim()) return res.status(400).json({ error: 'Comment body required' });

  if (req.user.tier === 'demo') {
    return res.status(403).json({ error: 'Demo users cannot comment' });
  }

  try {
    // Get project_id from marker
    const markerResult = await db.query(
      'SELECT project_id FROM markers WHERE id = $1',
      [req.params.markerId]
    );
    if (!markerResult.rows.length) return res.status(404).json({ error: 'Marker not found' });

    const project_id = markerResult.rows[0].project_id;

    // Check project access
    const access = await db.query(
      'SELECT 1 FROM project_access WHERE project_id = $1 AND user_id = $2',
      [project_id, req.user.id]
    );
    if (!access.rows.length) return res.status(403).json({ error: 'Access denied' });

    const { rows } = await db.query(`
      INSERT INTO comments (marker_id, project_id, user_id, body)
      VALUES ($1, $2, $3, $4)
      RETURNING id, body, created_at, updated_at
    `, [req.params.markerId, project_id, req.user.id, body.trim()]);

    res.status(201).json({
      comment: {
        ...rows[0],
        full_name:    req.user.full_name,
        initials:     req.user.initials,
        avatar_color: req.user.avatar_color,
        tier:         req.user.tier
      }
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to post comment' });
  }
});

// ──────────────────────────────────────────────
// DELETE /api/markers/:markerId
// Owner/Pro only
// ──────────────────────────────────────────────
router.delete('/:markerId', requireAuth, async (req, res) => {
  if (!['owner', 'professional'].includes(req.user.tier)) {
    return res.status(403).json({ error: 'Insufficient permissions' });
  }

  try {
    const result = await db.query(
      'DELETE FROM markers WHERE id = $1 AND user_id = $2 RETURNING id',
      [req.params.markerId, req.user.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Marker not found or not yours' });
    res.json({ deleted: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete marker' });
  }
});

module.exports = router;
