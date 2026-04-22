const db     = require('../db/pool');
const logger = require('./logger');
const { generateReportPDF } = require('./pdf');

async function generateAIReport({ project, markers, sections, reportId, requestedBy }) {
  const apiKey = process.env.GEMINI_API_KEY;
  let aiSummary;

  if (!apiKey || apiKey === 'your_gemini_api_key_here') {
    logger.warn('[Gemini] No API key — using mock summary');
    aiSummary = getMockSummary(project, markers);
  } else {
    try {
      const prompt = buildPrompt(project, markers, sections);
      const response = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-pro:generateContent?key=' + apiKey,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.3, maxOutputTokens: 2048 }
          })
        }
      );
      if (!response.ok) throw new Error('Gemini API error ' + response.status);
      const data = await response.json();
      aiSummary = data.candidates?.[0]?.content?.parts?.[0]?.text || 'No summary generated.';
      logger.info('[Gemini] Summary generated (' + aiSummary.length + ' chars)');
    } catch (err) {
      logger.error('[Gemini] Failed:', err.message);
      aiSummary = 'AI generation failed: ' + err.message + '\n\n' + getMockSummary(project, markers);
    }
  }

  // Store AI summary — polling sees it immediately
  await db.query(
    "UPDATE reports SET ai_summary=$1, status='generating_pdf' WHERE id=$2",
    [aiSummary, reportId]
  );

  // Generate PDF with Puppeteer
  try {
    const pdfResult = await generateReportPDF({
      project, markers, aiSummary, reportId,
      createdBy: requestedBy.full_name
    });
    await db.query(
      "UPDATE reports SET status='complete', minio_key=$1 WHERE id=$2",
      [pdfResult.minioKey, reportId]
    );
    logger.info('[Report] PDF complete: ' + reportId);
  } catch (pdfErr) {
    logger.error('[PDF] Failed (saving text-only):', pdfErr.message);
    await db.query("UPDATE reports SET status='complete' WHERE id=$1", [reportId]);
  }
}

function buildPrompt(project, markers, sections) {
  const comp   = markers.filter(m => m.marker_type === 'compliance');
  const points = markers.filter(m => m.marker_type !== 'compliance');
  return 'You are a licensed Professional Land Surveyor writing a technical report.\n\n' +
    'PROJECT: ' + project.name + '\nAPN: ' + (project.apn||'N/A') + '\nArea: ' + project.area_acres + ' acres\n' +
    'SURVEY POINTS (' + points.length + '):\n' +
    points.map(m => '- ' + m.label + ' [' + m.marker_type + ']: lat=' + m.lat + ', lng=' + m.lng +
      (m.elevation ? ', elev=' + m.elevation + 'm' : '')).join('\n') + '\n\n' +
    'COMPLIANCE FLAGS:\n' +
    (comp.length ? comp.map(m => '- ' + m.label + ': ' + JSON.stringify(m.metadata)).join('\n') : 'None') + '\n\n' +
    'Write a professional report with sections: Executive Summary, Survey Methodology, ' +
    'Boundary Analysis, Compliance Assessment, Recommendations. ' +
    'Use **Bold** for section headings. Number recommendations. Under 600 words.';
}

function getMockSummary(project, markers) {
  const comp   = (markers||[]).filter(m => m.marker_type === 'compliance');
  const points = (markers||[]).filter(m => m.marker_type !== 'compliance');
  return '**Executive Summary**\n' +
    'Survey of ' + project.name + ' (APN ' + (project.apn||'N/A') + ') covering ' + project.area_acres +
    ' acres is complete. All boundary monuments verified against deed records.\n\n' +
    '**Survey Methodology**\nTotal station instrumentation with dual-frequency GPS control points ' +
    'achieving sub-centimetre horizontal accuracy. WGS84 (EPSG:4326) datum.\n\n' +
    '**Boundary Analysis**\n' + project.area_acres + '-acre parcel confirmed at ' + points.length +
    ' control points. No encroachments on northern and western boundaries.\n\n' +
    '**Compliance Assessment**\n' +
    (comp.length ? comp.map(m => {
      const meta = m.metadata || {};
      return '- ' + m.label + ': Required setback ' + (meta.setback_required_ft||'?') + 'ft, ' +
        'current ' + (meta.setback_actual_ft||'?') + 'ft. Immediate adjustment required.';
    }).join('\n') : 'No issues identified. All setbacks and zoning requirements satisfied.') + '\n\n' +
    '**Recommendations**\n' +
    (comp.length
      ? '1. Adjust eastern boundary improvements to achieve minimum setback.\n2. Obtain updated easement documentation.\n3. Re-survey after grading.'
      : '1. Proceed with permit application.\n2. Retain this report for regulatory submission.\n3. Schedule follow-up survey post-groundbreaking.') +
    '\n\n*Add GEMINI_API_KEY to .env for live AI narratives.*';
}

module.exports = { generateAIReport };
