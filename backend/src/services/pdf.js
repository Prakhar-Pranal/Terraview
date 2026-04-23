// services/pdf.js — generates a styled PDF from Gemini AI report data
// Uses Puppeteer with system Chromium (installed in Docker image)

const puppeteer = require('puppeteer');
const { v4: uuidv4 } = require('uuid');
const { uploadToMinio, getPresignedUrl } = require('./minio');
const logger = require('./logger');

/**
 * getReportPDFBuffer
 * Generates the PDF and returns it as a Buffer.
 */
async function getReportPDFBuffer({ project, markers, aiSummary, createdBy }) {
  const html = buildReportHTML({ project, markers, aiSummary, createdBy });

  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/chromium-browser',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--no-first-run',
        '--no-zygote',
        '--single-process'
      ],
      headless: 'new'
    });

    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'networkidle0' });

    const pdfBuffer = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '0', right: '0', bottom: '0', left: '0' }
    });

    await browser.close();
    return Buffer.from(pdfBuffer);
  } catch (err) {
    if (browser) await browser.close().catch(() => {});
    logger.error('[PDF] Buffer generation failed:', err.message);
    throw err;
  }
}

/**
 * generateReportPDF
 * Takes structured report data, produces a PDF, and stores it in MinIO.
 * Returns a presigned download URL (valid 7 days).
 */
async function generateReportPDF({ project, markers, aiSummary, reportId, createdBy }) {
  try {
    const pdfBuffer = await getReportPDFBuffer({ project, markers, aiSummary, createdBy });

    // Upload to MinIO
    const minioKey = 'projects/' + project.id + '/reports/' + reportId + '.pdf';
    await uploadToMinio(minioKey, pdfBuffer, 'application/pdf');

    // Presigned URL valid 7 days
    const url = await getPresignedUrl(minioKey, 7 * 24 * 60 * 60);

    logger.info('[PDF] Generated and uploaded report ' + reportId + ' (' + pdfBuffer.byteLength + ' bytes)');
    return { minioKey, downloadUrl: url };

  } catch (err) {
    logger.error('[PDF] Generation/Upload failed:', err.message);
    throw err;
  }
}

function buildReportHTML({ project, markers, aiSummary, createdBy }) {
  const now = new Date().toLocaleDateString('en-US', {
    year: 'numeric', month: 'long', day: 'numeric'
  });

  const complianceMarkers = markers.filter(m => m.marker_type === 'compliance');
  const surveyPoints      = markers.filter(m => m.marker_type !== 'compliance');

  // Compliance table rows
  const compRows = complianceMarkers.map(m => {
    const meta = m.metadata || {};
    const status = (meta.severity === 'high' || meta.setback_actual_ft < meta.setback_required_ft)
      ? '<span style="color:#ba1a1a;font-weight:700;">&#9888; WARNING</span>'
      : '<span style="color:#0f8a56;font-weight:700;">&#10003; PASS</span>';
    return '<tr><td>' + m.label + '</td><td>' + JSON.stringify(meta).replace(/[{}""]/g, '').replace(/,/g, ', ') + '</td><td>' + status + '</td></tr>';
  }).join('') || '<tr><td colspan="3" style="color:#888;font-style:italic;">No compliance flags recorded</td></tr>';

  // Survey points table rows
  const ptRows = surveyPoints.slice(0, 20).map(m => {
    const meta = m.metadata || {};
    return '<tr>' +
      '<td>' + m.label + '</td>' +
      '<td style="font-family:Courier New,monospace;">' + parseFloat(m.lat).toFixed(6) + '</td>' +
      '<td style="font-family:Courier New,monospace;">' + parseFloat(m.lng).toFixed(6) + '</td>' +
      '<td>' + (m.elevation || '—') + ' m</td>' +
      '<td>' + m.marker_type + '</td>' +
      '<td>' + (meta.temperature ? meta.temperature + '°C' : '—') + '</td>' +
      '</tr>';
  }).join('') || '<tr><td colspan="6" style="color:#888;font-style:italic;">No survey points recorded</td></tr>';

  // Format AI summary: split into paragraphs at double newlines and numbered sections
  const formattedSummary = (aiSummary || 'No AI summary available.')
    .split('\n')
    .map(line => {
      line = line.trim();
      if (!line) return '';
      if (/^\*\*(.+)\*\*$/.test(line)) {
        return '<h3 style="font-size:13px;font-weight:700;margin:16px 0 6px;color:#000;">' + line.replace(/\*\*/g, '') + '</h3>';
      }
      if (/^\d+\./.test(line)) {
        return '<li style="margin-bottom:4px;">' + line.replace(/^\d+\.\s*/, '') + '</li>';
      }
      return '<p style="margin:0 0 8px;">' + line + '</p>';
    })
    .join('');

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8"/>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Helvetica Neue', Arial, sans-serif; font-size: 11px; color: #191c1e; background: white; }

  /* Cover page */
  .cover {
    width: 210mm; height: 297mm;
    background: #000;
    display: flex; flex-direction: column;
    padding: 60px 56px;
    page-break-after: always;
    position: relative; overflow: hidden;
  }
  .cover::before {
    content: '';
    position: absolute; top: -100px; right: -100px;
    width: 400px; height: 400px; border-radius: 50%;
    background: rgba(73,124,255,0.2); filter: blur(80px);
  }
  .cover-logo { display: flex; align-items: center; gap: 12px; margin-bottom: auto; }
  .cover-logo-box {
    width: 40px; height: 40px; border-radius: 8px;
    background: white; display: flex; align-items: center;
    justify-content: center; font-size: 20px;
  }
  .cover-logo-text { color: white; font-size: 18px; font-weight: 800; letter-spacing: -0.03em; }
  .cover-logo-sub { color: rgba(255,255,255,0.4); font-size: 10px; letter-spacing: 0.15em; text-transform: uppercase; }
  .cover-title { font-size: 32px; font-weight: 800; color: white; letter-spacing: -0.02em; line-height: 1.15; margin-bottom: 16px; }
  .cover-title span { color: #6ffbbe; }
  .cover-meta { display: flex; flex-direction: column; gap: 8px; margin-top: 48px; }
  .cover-meta-row { display: flex; gap: 12px; }
  .cover-meta-label { font-size: 9px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: rgba(255,255,255,0.4); width: 100px; flex-shrink: 0; }
  .cover-meta-value { font-size: 11px; color: white; font-weight: 500; }
  .cover-badge {
    display: inline-flex; align-items: center; gap: 6px;
    background: rgba(111,251,190,0.15); border: 1px solid rgba(111,251,190,0.3);
    color: #6ffbbe; padding: 4px 12px; border-radius: 20px;
    font-size: 9px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em;
    margin-bottom: 32px;
  }

  /* Content pages */
  .page { padding: 40px 48px; min-height: 297mm; page-break-before: always; }
  .page-header {
    display: flex; justify-content: space-between; align-items: center;
    padding-bottom: 14px; border-bottom: 2px solid #000;
    margin-bottom: 28px;
  }
  .page-header-title { font-size: 16px; font-weight: 800; letter-spacing: -0.02em; }
  .page-header-meta { font-size: 9px; color: #888; text-align: right; }
  .section { margin-bottom: 28px; }
  .section-title {
    font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em;
    color: #888; margin-bottom: 12px; padding-bottom: 6px;
    border-bottom: 1px solid #eee;
  }
  .ai-box {
    background: #00174b; color: white; border-radius: 8px;
    padding: 20px 24px; font-size: 11px; line-height: 1.7;
  }
  .ai-box h3 { color: #6ffbbe; }
  .ai-box p, .ai-box li { color: rgba(255,255,255,0.85); }
  .ai-box li { margin-left: 16px; }
  table { width: 100%; border-collapse: collapse; font-size: 10px; }
  th { background: #f2f4f6; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em;
       font-size: 8px; color: #666; padding: 8px 10px; text-align: left; }
  td { padding: 8px 10px; border-bottom: 1px solid #f0f0f0; vertical-align: top; }
  tr:hover td { background: #fafafa; }
  .kpi-row { display: flex; gap: 16px; margin-bottom: 24px; }
  .kpi { flex: 1; background: #f2f4f6; border-radius: 8px; padding: 16px; }
  .kpi-label { font-size: 8px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #888; margin-bottom: 4px; }
  .kpi-value { font-size: 20px; font-weight: 800; letter-spacing: -0.02em; }
  .kpi-unit { font-size: 11px; font-weight: 400; color: #888; }
  .footer { margin-top: 40px; padding-top: 14px; border-top: 1px solid #eee;
            font-size: 8px; color: #aaa; display: flex; justify-content: space-between; }
  .compliance-pass { color: #0f8a56; font-weight: 700; }
  .compliance-warn { color: #ba1a1a; font-weight: 700; }
  @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style>
</head>
<body>

<!-- COVER PAGE -->
<div class="cover">
  <div class="cover-logo">
    <div class="cover-logo-box">&#9650;</div>
    <div>
      <div class="cover-logo-text">TerraView Pro</div>
      <div class="cover-logo-sub">Land Survey Platform</div>
    </div>
  </div>
  <div style="position:relative;z-index:1;margin-top:auto;margin-bottom:auto;">
    <div class="cover-badge">&#9679; AI-Generated Report</div>
    <div class="cover-title">
      Survey Intelligence<br>Report — <span>${project.name}</span>
    </div>
    <div style="color:rgba(255,255,255,0.5);font-size:12px;line-height:1.6;max-width:380px;">
      Automated compliance checking, spatial analysis, and AI narrative generation
      via Gemini 1.5 Pro. This report is generated from live survey data.
    </div>
  </div>
  <div class="cover-meta">
    <div class="cover-meta-row"><span class="cover-meta-label">Project</span><span class="cover-meta-value">${project.name}</span></div>
    <div class="cover-meta-row"><span class="cover-meta-label">APN</span><span class="cover-meta-value">${project.apn || 'N/A'}</span></div>
    <div class="cover-meta-row"><span class="cover-meta-label">Area</span><span class="cover-meta-value">${project.area_acres} acres</span></div>
    <div class="cover-meta-row"><span class="cover-meta-label">Prepared by</span><span class="cover-meta-value">${createdBy}</span></div>
    <div class="cover-meta-row"><span class="cover-meta-label">Generated</span><span class="cover-meta-value">${now}</span></div>
    <div class="cover-meta-row"><span class="cover-meta-label">Classification</span><span class="cover-meta-value">PROFESSIONAL — Full Precision</span></div>
  </div>
</div>

<!-- PAGE 1: AI SUMMARY + KPIs -->
<div class="page">
  <div class="page-header">
    <div class="page-header-title">Survey Intelligence Report</div>
    <div class="page-header-meta">${project.name} &bull; ${now}<br>Powered by Gemini 1.5 Pro</div>
  </div>

  <div class="kpi-row">
    <div class="kpi"><div class="kpi-label">Total Area</div><div class="kpi-value">${project.area_acres}<span class="kpi-unit"> ac</span></div></div>
    <div class="kpi"><div class="kpi-label">Survey Points</div><div class="kpi-value">${surveyPoints.length}</div></div>
    <div class="kpi"><div class="kpi-label">Compliance Flags</div><div class="kpi-value" style="color:${complianceMarkers.length > 0 ? '#ba1a1a' : '#0f8a56'}">${complianceMarkers.length}</div></div>
    <div class="kpi"><div class="kpi-label">Status</div><div class="kpi-value" style="font-size:13px;color:${complianceMarkers.length > 0 ? '#ba1a1a' : '#0f8a56'}">${complianceMarkers.length > 0 ? 'REVIEW REQ.' : 'COMPLIANT'}</div></div>
  </div>

  <div class="section">
    <div class="section-title">&#9675; AI Technical Summary</div>
    <div class="ai-box">${formattedSummary}</div>
  </div>

  <div class="footer">
    <span>TerraView Pro &bull; Confidential &bull; ${project.name}</span>
    <span>Page 1 of 2</span>
  </div>
</div>

<!-- PAGE 2: SURVEY DATA + COMPLIANCE TABLE -->
<div class="page">
  <div class="page-header">
    <div class="page-header-title">Survey Data &amp; Compliance</div>
    <div class="page-header-meta">${project.name} &bull; ${now}</div>
  </div>

  <div class="section">
    <div class="section-title">&#9675; Compliance Assessment</div>
    <table>
      <thead><tr><th>Issue / Location</th><th>Details</th><th>Status</th></tr></thead>
      <tbody>${compRows}</tbody>
    </table>
  </div>

  <div class="section">
    <div class="section-title">&#9675; Survey Control Points</div>
    <table>
      <thead><tr><th>Label</th><th>Latitude</th><th>Longitude</th><th>Elevation</th><th>Type</th><th>Temp.</th></tr></thead>
      <tbody>${ptRows}</tbody>
    </table>
    ${surveyPoints.length > 20 ? '<div style="font-size:9px;color:#888;margin-top:8px;font-style:italic;">Showing first 20 of ' + surveyPoints.length + ' points. Full dataset available in the platform.</div>' : ''}
  </div>

  <div class="section" style="background:#f7f9fb;border-radius:8px;padding:16px;">
    <div class="section-title" style="margin-bottom:8px;">&#9675; Certification</div>
    <div style="font-size:10px;line-height:1.7;color:#45464d;">
      This report was generated automatically by TerraView Pro using Gemini 1.5 Pro AI analysis.
      All coordinate data is derived from field measurements and should be verified by a licensed
      Professional Land Surveyor before use in legal or regulatory submissions.
      Parcel: <strong>${project.apn || 'N/A'}</strong> &bull;
      Area: <strong>${project.area_acres} acres</strong> &bull;
      Datum: <strong>WGS84 (EPSG:4326)</strong>
    </div>
    <div style="margin-top:24px;display:flex;gap:48px;">
      <div>
        <div style="width:200px;height:1px;background:#000;margin-bottom:4px;"></div>
        <div style="font-size:9px;color:#888;">Licensed Surveyor Signature</div>
      </div>
      <div>
        <div style="width:120px;height:1px;background:#000;margin-bottom:4px;"></div>
        <div style="font-size:9px;color:#888;">Date</div>
      </div>
      <div>
        <div style="width:120px;height:1px;background:#000;margin-bottom:4px;"></div>
        <div style="font-size:9px;color:#888;">License No.</div>
      </div>
    </div>
  </div>

  <div class="footer">
    <span>TerraView Pro &bull; Confidential &bull; ${project.name}</span>
    <span>Page 2 of 2</span>
  </div>
</div>

</body>
</html>`;
}

module.exports = { generateReportPDF, getReportPDFBuffer };
