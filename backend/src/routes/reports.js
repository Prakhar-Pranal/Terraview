const express = require('express');
const db      = require('../db/pool');
const { requireAuth, requireTier } = require('../middleware/auth');
const { generateAIReport }         = require('../services/gemini');
const { getPresignedUrl }          = require('../services/minio');
const { getReportPDFBuffer }       = require('../services/pdf');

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

// GET /api/reports/download-pdf/:reportId
// Direct PDF generation and streaming (bypasses MinIO storage)
router.get('/download-pdf/:reportId', requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT r.*, p.name as project_name, p.area_acres, p.apn, u.full_name as creator_name
      FROM reports r
      JOIN projects p ON p.id = r.project_id
      JOIN users u ON u.id = r.created_by
      WHERE r.id = $1
    `, [req.params.reportId]);

    if (!rows.length) return res.status(404).json({ error: 'Report not found' });
    const rpt = rows[0];

    // Check project access
    const access = await db.query(
      'SELECT 1 FROM project_access WHERE project_id=$1 AND user_id=$2',
      [rpt.project_id, req.user.id]
    );
    if (!access.rows.length) return res.status(403).json({ error: 'Access denied' });

    // Fetch markers for the project to include in the PDF
    const { rows: markers } = await db.query(`
      SELECT m.label, m.marker_type, m.lat, m.lng, m.elevation, m.metadata, m.created_at,
             u.full_name AS surveyor
      FROM markers m JOIN users u ON u.id=m.user_id WHERE m.project_id=$1
    `, [rpt.project_id]);

    const pdfBuffer = await getReportPDFBuffer({
      project: { id: rpt.project_id, name: rpt.project_name, area_acres: rpt.area_acres, apn: rpt.apn },
      markers,
      aiSummary: rpt.ai_summary,
      createdBy: rpt.creator_name
    });

    const safeTitle = rpt.title.replace(/[^a-z0-9]/gi, '_').replace(/_+/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Report_${safeTitle}.pdf"`);
    res.send(pdfBuffer);
  } catch (e) {
    console.error('[Reports] Direct PDF download failed:', e);
    res.status(500).json({ error: 'Failed to generate PDF directly' });
  }
});

// GET /api/reports/download-text/:reportId
// Direct AI summary download as text file
router.get('/download-text/:reportId', requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT r.title, r.ai_summary, r.project_id FROM reports r
      WHERE r.id = $1
    `, [req.params.reportId]);
    if (!rows.length) return res.status(404).json({ error: 'Report not found' });
    
    const rpt = rows[0];

    // Check project access
    const access = await db.query(
      'SELECT 1 FROM project_access WHERE project_id=$1 AND user_id=$2',
      [rpt.project_id, req.user.id]
    );
    if (!access.rows.length) return res.status(403).json({ error: 'Access denied' });

    res.setHeader('Content-Type', 'text/plain');
    res.setHeader('Content-Disposition', `attachment; filename="Summary_${rpt.title.replace(/\s+/g, '_')}.txt"`);
    res.send(rpt.ai_summary || 'No summary available');
  } catch (e) {
    res.status(500).json({ error: 'Failed to download text' });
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

// GET /api/reports/download/:reportId
// Primary direct PDF generation and streaming
router.get('/download/:reportId', requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT r.*, p.name as project_name, p.area_acres, p.apn, u.full_name as creator_name
      FROM reports r
      JOIN projects p ON p.id = r.project_id
      JOIN users u ON u.id = r.created_by
      WHERE r.id = $1
    `, [req.params.reportId]);

    if (!rows.length) return res.status(404).json({ error: 'Report not found' });
    const rpt = rows[0];

    // Check project access
    const access = await db.query(
      'SELECT 1 FROM project_access WHERE project_id=$1 AND user_id=$2',
      [rpt.project_id, req.user.id]
    );
    if (!access.rows.length) return res.status(403).json({ error: 'Access denied' });

    if (rpt.status !== 'complete') return res.status(400).json({ error: 'Report not ready yet' });

    // Fetch markers for the project to include in the PDF
    const { rows: markers } = await db.query(`
      SELECT m.label, m.marker_type, m.lat, m.lng, m.elevation, m.metadata, m.created_at,
             u.full_name AS surveyor
      FROM markers m JOIN users u ON u.id=m.user_id WHERE m.project_id=$1
    `, [rpt.project_id]);

    const pdfBuffer = await getReportPDFBuffer({
      project: { id: rpt.project_id, name: rpt.project_name, area_acres: rpt.area_acres, apn: rpt.apn },
      markers,
      aiSummary: rpt.ai_summary,
      createdBy: rpt.creator_name
    });

    const safeTitle = rpt.title.replace(/[^a-z0-9]/gi, '_').replace(/_+/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Report_${safeTitle}.pdf"`);
    res.send(pdfBuffer);
  } catch (e) {
    console.error('[Reports] Direct download failed:', e);
    res.status(500).json({ error: 'Failed to generate report' });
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
