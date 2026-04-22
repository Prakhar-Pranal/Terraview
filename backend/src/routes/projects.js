const express = require('express');
const db      = require('../db/pool');
const { requireAuth, redactGeometry } = require('../middleware/auth');

const router = express.Router();

// ──────────────────────────────────────────────
// GET /api/projects
// Returns projects the requesting user has access to
// ──────────────────────────────────────────────
router.get('/', requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT
        p.id,
        p.name,
        p.description,
        p.apn,
        p.area_acres,
        p.status,
        p.created_at,
        p.updated_at,
        ST_AsGeoJSON(p.boundary)::json AS boundary_geojson,
        pa.tier AS viewer_tier,
        u.full_name AS owner_name
      FROM projects p
      JOIN project_access pa ON pa.project_id = p.id AND pa.user_id = $1
      JOIN users u ON u.id = p.owner_id
      ORDER BY p.updated_at DESC
    `, [req.user.id]);

    res.json({ projects: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch projects' });
  }
});

// ──────────────────────────────────────────────
// GET /api/projects/:id
// Returns full project data, redacted by tier
// ──────────────────────────────────────────────
router.get('/:id', requireAuth, async (req, res) => {
  try {
    // Check access
    const accessResult = await db.query(`
      SELECT pa.tier FROM project_access pa
      WHERE pa.project_id = $1 AND pa.user_id = $2
    `, [req.params.id, req.user.id]);

    if (!accessResult.rows.length) {
      return res.status(403).json({ error: 'Access denied to this project' });
    }

    const viewerTier = accessResult.rows[0].tier;

    // Fetch project
    const projectResult = await db.query(`
      SELECT
        p.id, p.name, p.description, p.apn, p.area_acres, p.status,
        p.created_at, p.updated_at,
        ST_AsGeoJSON(p.boundary)::json AS boundary_geojson,
        u.full_name AS owner_name, u.email AS owner_email
      FROM projects p
      JOIN users u ON u.id = p.owner_id
      WHERE p.id = $1
    `, [req.params.id]);

    if (!projectResult.rows.length) {
      return res.status(404).json({ error: 'Project not found' });
    }

    // Fetch markers
    const markersResult = await db.query(`
      SELECT
        m.id, m.label, m.marker_type,
        m.lat, m.lng, m.elevation, m.metadata,
        m.created_at,
        u.full_name AS created_by, u.initials, u.avatar_color,
        COUNT(c.id)::int AS comment_count
      FROM markers m
      JOIN users u ON u.id = m.user_id
      LEFT JOIN comments c ON c.marker_id = m.id
      WHERE m.project_id = $1
      GROUP BY m.id, u.full_name, u.initials, u.avatar_color
      ORDER BY m.created_at DESC
    `, [req.params.id]);

    const raw = {
      ...projectResult.rows[0],
      markers: markersResult.rows
    };

    // Apply tier-based redaction
    const redacted = redactGeometry(raw, viewerTier);

    res.json({
      project:     redacted,
      viewer_tier: viewerTier
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch project' });
  }
});

module.exports = router;

// GET /api/projects/stats/:projectId — dashboard KPIs
router.get('/stats/:projectId', requireAuth, async (req, res) => {
  try {
    const access = await db.query(
      'SELECT tier FROM project_access WHERE project_id=$1 AND user_id=$2',
      [req.params.projectId, req.user.id]
    );
    if (!access.rows.length) return res.status(403).json({ error: 'Access denied' });

    const [markerRes, fileRes, commentRes, reportRes, compRes] = await Promise.all([
      db.query('SELECT COUNT(*) FROM markers WHERE project_id=$1', [req.params.projectId]),
      db.query("SELECT COUNT(*) FROM project_files WHERE project_id=$1 AND status='complete'", [req.params.projectId]),
      db.query('SELECT COUNT(*) FROM comments WHERE project_id=$1', [req.params.projectId]),
      db.query("SELECT COUNT(*) FROM reports WHERE project_id=$1 AND status='complete'", [req.params.projectId]),
      db.query("SELECT COUNT(*) FROM markers WHERE project_id=$1 AND marker_type='compliance'", [req.params.projectId]),
    ]);

    res.json({
      markers:           parseInt(markerRes.rows[0].count),
      files_processed:   parseInt(fileRes.rows[0].count),
      comments:          parseInt(commentRes.rows[0].count),
      reports_generated: parseInt(reportRes.rows[0].count),
      compliance_flags:  parseInt(compRes.rows[0].count),
    });
  } catch(e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});
