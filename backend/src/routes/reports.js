const express = require('express');
const db      = require('../db/pool');
const { requireAuth, requireTier } = require('../middleware/auth');
const { generateAIReport }         = require('../services/gemini');
const { getPresignedUrl }          = require('../services/minio');

const router = express.Router();

// POST /api/reports/generate
router.post('/generate', requireAuth, requireTier(['owner', 'professional']), async (req, res) => {
  const { project_id, sections = [] } = req.body;
  if (!project_id) return res.status(400).json({ error: 'project_id required' });

  try {
    const { rows: projects } = await db.query(`
      SELECT p.*, ST_AsGeoJSON(p.boundary)::json AS boundary_geojson
      FROM projects p
      JOIN project_access pa ON pa.project_id=p.id AND pa.user_id=$2
      WHERE p.id=$1
    `, [project_id, req.user.id]);
    if (!projects.length) return res.status(404).json({ error: 'Project not found' });

    const project = projects[0];
    const { rows: markers } = await db.query(`
      SELECT m.label, m.marker_type, m.lat, m.lng, m.elevation, m.metadata, m.created_at,
             u.full_name AS surveyor
      FROM markers m JOIN users u ON u.id=m.user_id WHERE m.project_id=$1
    `, [project_id]);

    const { rows: reportRows } = await db.query(`
      INSERT INTO reports (project_id, created_by, title, status)
      VALUES ($1,$2,$3,'pending') RETURNING id, created_at
    `, [project_id, req.user.id, project.name + ' — Survey Report']);

    const reportId = reportRows[0].id;
    res.json({ report_id: reportId, status: 'pending' });

    generateAIReport({ project, markers, sections, reportId, requestedBy: req.user })
      .catch(err => console.error('Report error:', err));

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to start report' });
  }
});

// GET /api/reports/project/:projectId  — MUST be before /:reportId
router.get('/project/:projectId', requireAuth, async (req, res) => {
  try {
    const access = await db.query(
      'SELECT 1 FROM project_access WHERE project_id=$1 AND user_id=$2',
      [req.params.projectId, req.user.id]
    );
    if (!access.rows.length) return res.status(403).json({ error: 'Access denied' });

    const { rows } = await db.query(`
      SELECT r.id, r.title, r.status, r.ai_summary, r.minio_key, r.created_at,
             u.full_name AS created_by_name
      FROM reports r JOIN users u ON u.id=r.created_by
      WHERE r.project_id=$1 ORDER BY r.created_at DESC
    `, [req.params.projectId]);
    res.json({ reports: rows });
  } catch(e) { res.status(500).json({ error: 'Failed to fetch reports' }); }
});

// GET /api/reports/download/:reportId  — MUST be before /:reportId
router.get('/download/:reportId', requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT r.*, pa.tier FROM reports r
      JOIN project_access pa ON pa.project_id=r.project_id AND pa.user_id=$2
      WHERE r.id=$1
    `, [req.params.reportId, req.user.id]);
    if (!rows.length) return res.status(404).json({ error: 'Report not found' });

    const rpt = rows[0];
    if (rpt.status !== 'complete') return res.status(400).json({ error: 'Report not ready yet' });

    if (!rpt.minio_key) {
      return res.json({ text_only: true, ai_summary: rpt.ai_summary });
    }

    try {
      const url = await getPresignedUrl(rpt.minio_key, 7 * 24 * 60 * 60);
      res.json({ url, expires_in_seconds: 7 * 24 * 60 * 60 });
    } catch(minioErr) {
      // MinIO unavailable — return text
      res.json({ text_only: true, ai_summary: rpt.ai_summary });
    }
  } catch(e) {
    console.error(e);
    res.status(500).json({ error: 'Download failed' });
  }
});

// GET /api/reports/:reportId  — LAST, after specific routes
router.get('/:reportId', requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT r.*, u.full_name AS created_by_name FROM reports r
      JOIN users u ON u.id=r.created_by WHERE r.id=$1
    `, [req.params.reportId]);
    if (!rows.length) return res.status(404).json({ error: 'Report not found' });
    res.json({ report: rows[0] });
  } catch(e) { res.status(500).json({ error: 'Failed to fetch report' }); }
});

module.exports = router;
