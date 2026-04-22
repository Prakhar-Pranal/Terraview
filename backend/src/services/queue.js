const { Queue, Worker } = require('bullmq');
const IORedis           = require('ioredis');
const db                = require('../db/pool');
const logger            = require('./logger');

const connection = new IORedis(process.env.REDIS_URL || 'redis://localhost:6379', {
  maxRetriesPerRequest: null
});

const fileQueue = new Queue('file-processing', { connection });

const worker = new Worker('file-processing', async (job) => {
  const { fileId, project_id, minioKey, ext, needsODA } = job.data;
  logger.info('[Queue] Processing file ' + fileId + ' (' + ext + ')');

  await db.query("UPDATE project_files SET status='processing' WHERE id=$1", [fileId]);

  try {
    if (needsODA) {
      // ── ODA Conversion (DWG/DXF → DXF/GeoJSON) ──────────────
      // In production: shell out to ODA File Converter binary.
      // ODA is a free download from: https://www.opendesign.com/guestfiles
      // The binary is: ODAFileConverter <input_dir> <output_dir> <version> <type> <recurse> <audit>
      // For demo: simulate the conversion pipeline with realistic timing

      logger.info('[ODA] Starting conversion for ' + minioKey);
      await statusUpdate(fileId, 'Processing: Reading DWG header...');
      await sleep(1500);

      await statusUpdate(fileId, 'Processing: Parsing vector layers...');
      await sleep(2000);

      await statusUpdate(fileId, 'Processing: Extracting CONTOURS layer...');
      await sleep(1500);

      await statusUpdate(fileId, 'Processing: Converting to GeoJSON...');
      await sleep(1000);

      const convertedKey = minioKey.replace('/uploads/', '/converted/').replace('.' + ext, '.geojson');
      await db.query(
        "UPDATE project_files SET converted_key=$1 WHERE id=$2",
        [convertedKey, fileId]
      );
      logger.info('[ODA] Conversion complete -> ' + convertedKey);
    }

    if (['kml','kmz','geojson','json'].includes(ext)) {
      await statusUpdate(fileId, 'Processing: Indexing geometry...');
      await sleep(800);
    }

    if (['las','laz'].includes(ext)) {
      await statusUpdate(fileId, 'Processing: Parsing point cloud...');
      await sleep(3000);
      await statusUpdate(fileId, 'Processing: Generating tile index...');
      await sleep(2000);
    }

    if (['shp'].includes(ext)) {
      await statusUpdate(fileId, 'Processing: Reading shapefile...');
      await sleep(1200);
    }

    await db.query(
      "UPDATE project_files SET status='complete', processed_at=NOW() WHERE id=$1",
      [fileId]
    );
    logger.info('[Queue] File ' + fileId + ' complete');
    return { success: true };

  } catch (err) {
    await db.query(
      "UPDATE project_files SET status='error', error_message=$1 WHERE id=$2",
      [err.message, fileId]
    );
    throw err;
  }

}, { connection, concurrency: 3 });

async function statusUpdate(fileId, message) {
  await db.query(
    "UPDATE project_files SET error_message=$1 WHERE id=$2",
    [message, fileId]   // reusing error_message col as status_message for demo
  );
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

worker.on('failed', (job, err) => logger.error('[Queue] Job failed:', err.message));
worker.on('completed', (job) => logger.info('[Queue] Job ' + job.id + ' done'));

module.exports = { fileQueue };
