require('dotenv').config();
const express     = require('express');
const http        = require('http');
const { Server }  = require('socket.io');
const cors        = require('cors');
const helmet      = require('helmet');
const morgan      = require('morgan');
const rateLimit   = require('express-rate-limit');

const db           = require('./db/pool');
const logger       = require('./services/logger');
const authRoutes   = require('./routes/auth');
const projectRoutes= require('./routes/projects');
const markerRoutes = require('./routes/markers');
const fileRoutes   = require('./routes/files');
const reportRoutes = require('./routes/reports');
const { initMinio }= require('./services/minio');
const { registerSocketHandlers } = require('./services/socket');

const app    = express();
const server = http.createServer(app);
const io     = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] }
});

// ─── Middleware ────────────────────────────────────────────────
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: '*' }));
app.use(morgan('dev'));
app.use(express.json({ limit: '50mb' }));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { error: 'Too many requests, please try again later.' }
});
app.use('/api/auth', authLimiter);

// ─── Routes ───────────────────────────────────────────────────
app.use('/api/auth',     authRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api/markers',  markerRoutes);
app.use('/api/files',    fileRoutes);
app.use('/api/reports',  reportRoutes);

// Health check — always responds, even if MinIO is down
app.get('/api/health', async (req, res) => {
  try {
    await db.query('SELECT 1');
    res.json({ status: 'ok', db: 'connected', ts: new Date().toISOString() });
  } catch (err) {
    res.status(503).json({ status: 'error', db: 'disconnected' });
  }
});

app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  logger.error(err.stack);
  res.status(500).json({ error: 'Internal server error' });
});

// ─── Socket.io ────────────────────────────────────────────────
registerSocketHandlers(io);

// ─── Startup ──────────────────────────────────────────────────
const PORT = process.env.PORT || 3001;

async function start() {
  // ── Wait for PostgreSQL ──────────────────────────────────────
  logger.info('Connecting to PostgreSQL...');
  let dbRetries = 15;
  while (dbRetries > 0) {
    try {
      await db.query('SELECT 1');
      logger.info('✅ PostgreSQL connected');
      break;
    } catch (err) {
      dbRetries--;
      if (dbRetries === 0) {
        logger.error('❌ Could not connect to PostgreSQL after 15 attempts. Exiting.');
        process.exit(1);
      }
      logger.warn(`DB not ready (${err.message}), retrying in 3s... (${dbRetries} left)`);
      await new Promise(r => setTimeout(r, 3000));
    }
  }

  // ── MinIO (non-fatal — file uploads degrade gracefully) ──────
  try {
    await initMinio();
    logger.info('✅ MinIO connected');
  } catch (err) {
    logger.warn(`⚠️  MinIO unavailable: ${err.message}`);
    logger.warn('   File uploads will be disabled but all other features work.');
  }

  // ── Start HTTP server ─────────────────────────────────────────
  server.listen(PORT, '0.0.0.0', () => {
    logger.info(`🚀 TerraView API running on port ${PORT}`);
  });
}

start().catch(err => {
  logger.error('Fatal startup error:', err);
  process.exit(1);
});

module.exports = { io };
