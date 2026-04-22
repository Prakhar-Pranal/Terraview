const logger = require('./logger');

/**
 * Socket.io real-time collaboration.
 *
 * Events emitted by client:
 *   join_project  { project_id, token }
 *   marker_placed { marker }
 *   comment_added { marker_id, comment }
 *   cursor_move   { lat, lng }
 *
 * Events broadcast to room:
 *   marker_placed  { marker, placed_by }
 *   comment_added  { marker_id, comment }
 *   user_joined    { user }
 *   user_left      { user_id }
 *   cursor_update  { user_id, lat, lng }
 */
function registerSocketHandlers(io) {
  const jwt = require('jsonwebtoken');

  // Auth middleware for socket connections
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error('Unauthenticated'));
    try {
      const payload    = jwt.verify(token, process.env.JWT_SECRET);
      socket.userId    = payload.sub;
      socket.userTier  = payload.tier;
      next();
    } catch {
      next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    logger.info(`[Socket] Connected: ${socket.userId} (${socket.userTier})`);

    // ── Join a project room ──────────────────────────────────
    socket.on('join_project', ({ project_id, user }) => {
      const room = `project:${project_id}`;
      socket.join(room);
      socket.currentProject = project_id;
      socket.userInfo = user;

      // Notify others in the room
      socket.to(room).emit('user_joined', {
        user_id:      socket.userId,
        full_name:    user?.full_name || 'Unknown',
        initials:     user?.initials  || '??',
        avatar_color: user?.avatar_color || '#497cff',
        tier:         socket.userTier
      });

      logger.info(`[Socket] ${socket.userId} joined project ${project_id}`);
    });

    // ── Marker placed (broadcast to all in room) ─────────────
    socket.on('marker_placed', (marker) => {
      if (!socket.currentProject) return;
      const room = `project:${socket.currentProject}`;
      // Broadcast to everyone EXCEPT the sender (sender already has it from REST response)
      socket.to(room).emit('marker_placed', marker);
    });

    // ── Comment added ────────────────────────────────────────
    socket.on('comment_added', ({ marker_id, comment }) => {
      if (!socket.currentProject) return;
      const room = `project:${socket.currentProject}`;
      socket.to(room).emit('comment_added', { marker_id, comment });
    });

    // ── Live cursor (demo of presence awareness) ─────────────
    socket.on('cursor_move', ({ lat, lng }) => {
      if (!socket.currentProject) return;
      const room = `project:${socket.currentProject}`;
      socket.to(room).emit('cursor_update', {
        user_id: socket.userId,
        lat, lng
      });
    });

    // ── Disconnect ───────────────────────────────────────────
    socket.on('disconnect', () => {
      if (socket.currentProject) {
        const room = `project:${socket.currentProject}`;
        socket.to(room).emit('user_left', { user_id: socket.userId });
      }
      logger.info(`[Socket] Disconnected: ${socket.userId}`);
    });
  });
}

module.exports = { registerSocketHandlers };
