const Minio  = require('minio');
const logger = require('./logger');

const client = new Minio.Client({
  endPoint:        process.env.MINIO_ENDPOINT || 'localhost',
  port:            parseInt(process.env.MINIO_PORT || '9000'),
  useSSL:          false,
  accessKey:       process.env.MINIO_ACCESS_KEY,
  secretKey:       process.env.MINIO_SECRET_KEY
});

const BUCKET = process.env.MINIO_BUCKET || 'terraview-files';

async function initMinio() {
  const exists = await client.bucketExists(BUCKET);
  if (!exists) {
    await client.makeBucket(BUCKET, 'us-east-1');
    logger.info(`MinIO bucket '${BUCKET}' created`);
  }
}

async function uploadToMinio(key, buffer, contentType = 'application/octet-stream') {
  await client.putObject(BUCKET, key, buffer, buffer.length, {
    'Content-Type': contentType
  });
  return key;
}

async function getPresignedUrl(key, expirySeconds = 3600) {
  return client.presignedGetObject(BUCKET, key, expirySeconds);
}

async function deleteObject(key) {
  await client.removeObject(BUCKET, key);
}

module.exports = { initMinio, uploadToMinio, getPresignedUrl, deleteObject, client, BUCKET };
