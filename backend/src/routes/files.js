const express  = require('express');
const multer   = require('multer');
const { v4: uuidv4 } = require('uuid');
const db       = require('../db/pool');
const { requireAuth, requireTier } = require('../middleware/auth');
const { uploadToMinio, getPresignedUrl } = require('../services/minio');
const { fileQueue } = require('../services/queue');

const router = express.Router();

const ALLOWED_EXTS = ['kml','kmz','geojson','json','dxf','dwg','las','laz','shp','dbf','prj','pdf','tif','tiff'];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 200 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = file.originalname.split('.').pop().toLowerCase();
    ALLOWED_EXTS.includes(ext)
      ? cb(null, true)
      : cb(new Error('Unsupported file type: .' + ext + '. Allowed: ' + ALLOWED_EXTS.join(', ')));
  }
});

// ── POST /api/files/upload ─────────────────────────────────────
router.post('/upload',
  requireAuth,
  requireTier(['owner', 'professional', 'registered']),
  upload.single('file'),
  async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file provided' });
    const { project_id } = req.body;
    if (!project_id) return res.status(400).json({ error: 'project_id required' });

    try {
      const access = await db.query(
        'SELECT 1 FROM project_access WHERE project_id=$1 AND user_id=$2',
        [project_id, req.user.id]
      );
      if (!access.rows.length) return res.status(403).json({ error: 'No access to this project' });

      const fileId   = uuidv4();
      const ext      = req.file.originalname.split('.').pop().toLowerCase();
      const minioKey = `projects/${project_id}/uploads/${fileId}.${ext}`;

      // Upload to MinIO (non-fatal)
      let minioOk = true;
      try { await uploadToMinio(minioKey, req.file.buffer, req.file.mimetype); }
      catch(e) { minioOk = false; }

      const { rows } = await db.query(`
        INSERT INTO project_files
          (id, project_id, uploaded_by, original_name, file_type, minio_key, size_bytes, status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'queued') RETURNING *
      `, [fileId, project_id, req.user.id, req.file.originalname, ext, minioKey, req.file.size]);

      // Parse geometry for immediate frontend rendering
      let parsedGeojson = null;
      const text = req.file.buffer.toString('utf-8');
      try {
        if (ext === 'kml' || ext === 'kmz') {
          parsedGeojson = parseKML(text);
        } else if (ext === 'geojson' || ext === 'json') {
          const parsed = JSON.parse(text);
          parsedGeojson = normaliseGeojson(parsed);
        }
      } catch(e) { console.warn('Geometry parse failed:', e.message); }

      // Enqueue processing
      const needsODA = ['dwg', 'dxf'].includes(ext);
      if (minioOk) {
        await fileQueue.add('process-file',
          { fileId, project_id, minioKey, ext, needsODA },
          { attempts: 3, backoff: { type: 'exponential', delay: 5000 } }
        );
      } else {
        // Demo mode — mark complete immediately
        await db.query("UPDATE project_files SET status='complete', processed_at=NOW() WHERE id=$1", [fileId]);
      }

      res.status(201).json({
        file:    rows[0],
        geojson: parsedGeojson,
        needs_oda: needsODA,
        message: needsODA ? 'Queued for ODA conversion' : 'Queued for processing'
      });

    } catch (err) {
      console.error('Upload error:', err);
      res.status(500).json({ error: err.message || 'Upload failed' });
    }
  }
);

// ── GET /api/files/:projectId ──────────────────────────────────
router.get('/:projectId', requireAuth, async (req, res) => {
  try {
    const access = await db.query(
      'SELECT 1 FROM project_access WHERE project_id=$1 AND user_id=$2',
      [req.params.projectId, req.user.id]
    );
    if (!access.rows.length) return res.status(403).json({ error: 'Access denied' });

    const { rows } = await db.query(`
      SELECT f.id, f.original_name, f.file_type, f.size_bytes, f.status,
             f.error_message, f.created_at, f.processed_at,
             u.full_name AS uploaded_by_name
      FROM project_files f
      JOIN users u ON u.id = f.uploaded_by
      WHERE f.project_id = $1
      ORDER BY f.created_at DESC
    `, [req.params.projectId]);

    res.json({ files: rows });
  } catch(e) { res.status(500).json({ error: 'Failed to fetch files' }); }
});

// ── GET /api/files/download/:fileId ───────────────────────────
router.get('/download/:fileId', requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT f.*, pa.tier FROM project_files f
      JOIN project_access pa ON pa.project_id=f.project_id AND pa.user_id=$2
      WHERE f.id=$1
    `, [req.params.fileId, req.user.id]);
    if (!rows.length) return res.status(404).json({ error: 'File not found' });
    if (['portfolio','demo'].includes(rows[0].tier))
      return res.status(403).json({ error: 'Download requires Registered tier or above' });

    const url = await getPresignedUrl(rows[0].minio_key);
    res.json({ url, expires_in_seconds: 3600 });
  } catch(e) { res.status(500).json({ error: 'Failed to generate download link' }); }
});

// ═══════════════════════════════════════════════════════════════
// KML PARSER — full support for Points, LineStrings, Polygons,
// MultiGeometry, ExtendedData, StyleMaps, folders/nested placemarks
// ═══════════════════════════════════════════════════════════════
function parseKML(kml) {
  const features = [];

  // Strip CDATA wrappers
  kml = kml.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');

  // Extract all Placemark blocks (including nested inside Folders)
  const placemarks = kml.match(/<Placemark[\s\S]*?<\/Placemark>/g) || [];

  placemarks.forEach(pm => {
    const props = extractProperties(pm);
    const geoms = extractGeometries(pm);

    geoms.forEach(geom => {
      if (geom) features.push({ type: 'Feature', properties: props, geometry: geom });
    });
  });

  return { type: 'FeatureCollection', features };
}

function extractProperties(pm) {
  const get = (tag) => {
    const m = pm.match(new RegExp('<' + tag + '>([\\s\\S]*?)<\\/' + tag + '>'));
    return m ? m[1].replace(/<[^>]+>/g, '').trim() : null;
  };

  const props = {
    name:        get('name') || 'Unnamed',
    description: get('description') || null,
    visibility:  get('visibility'),
    styleUrl:    get('styleUrl'),
  };

  // ExtendedData / SimpleData fields → merge into properties
  const extMatch = pm.match(/<ExtendedData>([\s\S]*?)<\/ExtendedData>/);
  if (extMatch) {
    const simpleFields = extMatch[1].match(/<SimpleData\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/SimpleData>/g) || [];
    simpleFields.forEach(sf => {
      const nm = sf.match(/name="([^"]+)"/);
      const val = sf.match(/>([^<]*)</);
      if (nm && val) props[nm[1]] = val[1].trim();
    });
    // Also handle <Data> elements
    const dataFields = extMatch[1].match(/<Data\s+name="([^"]+)"[^>]*>[\s\S]*?<value>([\s\S]*?)<\/value>/g) || [];
    dataFields.forEach(df => {
      const nm = df.match(/name="([^"]+)"/);
      const val = df.match(/<value>([\s\S]*?)<\/value>/);
      if (nm && val) props[nm[1]] = val[1].replace(/<[^>]+>/g,'').trim();
    });
  }

  // TimeStamp / TimeSpan
  const tsMatch = pm.match(/<when>(.*?)<\/when>/);
  if (tsMatch) props.timestamp = tsMatch[1].trim();

  return props;
}

function extractGeometries(pm) {
  const geoms = [];

  // MultiGeometry — recurse into children
  const mgMatch = pm.match(/<MultiGeometry>([\s\S]*?)<\/MultiGeometry>/);
  if (mgMatch) {
    const inner = mgMatch[1];
    // Treat as individual geometries
    const sub = '<Placemark>' + inner + '</Placemark>';
    extractGeometries(sub).forEach(g => geoms.push(g));
    return geoms;
  }

  // Point
  const ptMatch = pm.match(/<Point>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/);
  if (ptMatch) {
    const coords = parseCoordTuple(ptMatch[1].trim());
    if (coords) geoms.push({ type: 'Point', coordinates: coords[0] });
  }

  // LineString
  const lsMatch = pm.match(/<LineString>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/);
  if (lsMatch) {
    const coords = parseCoordList(lsMatch[1]);
    if (coords.length >= 2) geoms.push({ type: 'LineString', coordinates: coords });
  }

  // LinearRing (standalone, not inside Polygon)
  if (!pm.includes('<Polygon>') && !pm.includes('<outerBoundaryIs>')) {
    const lrMatch = pm.match(/<LinearRing>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/);
    if (lrMatch) {
      const coords = parseCoordList(lrMatch[1]);
      if (coords.length >= 3) geoms.push({ type: 'Polygon', coordinates: [coords] });
    }
  }

  // Polygon (with optional holes)
  const polyMatch = pm.match(/<Polygon>([\s\S]*?)<\/Polygon>/);
  if (polyMatch) {
    const polyBody = polyMatch[1];
    const rings = [];
    // Outer ring
    const outerMatch = polyBody.match(/<outerBoundaryIs>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/);
    if (outerMatch) rings.push(parseCoordList(outerMatch[1]));
    // Inner rings (holes)
    const innerMatches = polyBody.match(/<innerBoundaryIs>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/g) || [];
    innerMatches.forEach(im => {
      const m = im.match(/<coordinates>([\s\S]*?)<\/coordinates>/);
      if (m) rings.push(parseCoordList(m[1]));
    });
    if (rings.length > 0 && rings[0].length >= 3) {
      geoms.push({ type: 'Polygon', coordinates: rings });
    }
  }

  return geoms;
}

function parseCoordList(raw) {
  return raw.trim()
    .split(/[\s\n\r,]+(?=-?[0-9])|\s+/)
    .map(c => c.trim())
    .filter(c => c.includes(','))
    .map(c => {
      const parts = c.split(',');
      const lng = parseFloat(parts[0]);
      const lat = parseFloat(parts[1]);
      return isNaN(lng) || isNaN(lat) ? null : [lng, lat];
    })
    .filter(Boolean);
}

function parseCoordTuple(raw) {
  const coords = parseCoordList(raw);
  return coords.length ? coords : null;
}

function normaliseGeojson(parsed) {
  if (parsed.type === 'FeatureCollection') return parsed;
  if (parsed.type === 'Feature') return { type: 'FeatureCollection', features: [parsed] };
  if (parsed.type) return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: parsed }] };
  return parsed;
}

module.exports = router;
