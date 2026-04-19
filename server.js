// server.js — Multiplayer FPS Server
// Node.js + Express + Socket.IO

'use strict';

const express  = require('express');
const http     = require('http');
const https    = require('https');
const path     = require('path');
const session  = require('express-session');
const { Server } = require('socket.io');
const multer   = require('multer');
const fs       = require('fs');

const db       = require('./database');
const pairing  = require('./pairing');
const { BotManager, generateBotUsername } = require('./bot');
const { BulletCollisionSystem }           = require('./collision');
const FileEditorManager = require('./file-editor');
const jwt      = require('jsonwebtoken');

const app    = express();
const server = http.createServer(app);
const io     = new Server(server);

// File Editor Manager
const fileEditor = new FileEditorManager(__dirname);
let editorAuthTokens = new Map(); // In-memory token storage
const JWT_SECRET = process.env.JWT_SECRET || 'file-editor-secret-change-in-production';

// Backsound directory
const backsoundDir = path.join(__dirname, 'backsound_lobby');
if (!fs.existsSync(backsoundDir)) {
  fs.mkdirSync(backsoundDir);
}

// Lobby logo directory
const logoDir = path.join(__dirname, 'lobby_logo');
if (!fs.existsSync(logoDir)) {
  fs.mkdirSync(logoDir);
}

// Admin configuration
const ADMIN_ACCOUNTS = {
  'Golden_Game989': process.env.ADMIN_PASSWORD || 'Golden_Game989/***' // Change in production!
};

let currentLogoFile = 'fps.webp'; // Default logo
let logoMetadata = {
  name: 'fps.webp',
  uploadedAt: null,
  uploadedBy: null
};

// Load logo metadata if exists
const metadataPath = path.join(logoDir, 'metadata.json');
if (fs.existsSync(metadataPath)) {
  try {
    const data = fs.readFileSync(metadataPath, 'utf-8');
    logoMetadata = JSON.parse(data);
  } catch (err) {
    console.log('[INFO] Could not load logo metadata:', err.message);
  }
}

// ─── Collision System ────────────────────────────────────────────────
const collisionSystem = new BulletCollisionSystem();

// ─── Game Configuration ───────────────────────────────────────────────
let ENTRY_FEE = 3000; // Configurable entry fee (can be changed via admin endpoint)

// ─── Middleware ──────────────────────────────────────────────────────
// Debug logging for ALL requests
app.use((req, res, next) => {
  console.log(`[REQUEST] ${req.method} ${req.path} | Stack depth: ${res.headersSent ? 'headers sent' : 'processing'}`);
  next();
});

app.use(express.json());
app.use(session({
  secret: process.env.SESSION_SECRET || 'change-this-secret-in-production',
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    sameSite: 'lax',
  },
}));

// ════════════════════════════════════════════════════════════════════
// ENTRY FEE MANAGEMENT ENDPOINTS (Simple, no auth - like convert_list)
// ════════════════════════════════════════════════════════════════════

app.get('/entry-fee/get', (req, res) => {
  res.json({ currentFee: ENTRY_FEE });
});

app.post('/entry-fee/set', (req, res) => {
  const { secretKey, amount } = req.body;
  const ADMIN_SECRET = process.env.ADMIN_SECRET || 'admin_secret_key_change_this';
  
  if (!secretKey || secretKey !== ADMIN_SECRET) {
    return res.json({ success: false, message: 'Invalid secret key' });
  }
  
  if (typeof amount !== 'number' || amount < 0) {
    return res.json({ success: false, message: 'Invalid amount' });
  }
  
  ENTRY_FEE = amount;
  return res.json({ success: true, newFee: ENTRY_FEE });
});

// ════════════════════════════════════════════════════════════════════
// ADMIN ENTRY FEE ROUTE (GET ONLY - NO REDIRECT)
// ════════════════════════════════════════════════════════════════════

app.get('/admin/entry-fee', (req, res) => {
  const { amount, secretKey } = req.query;
  
  // If amount is provided, SET the fee
  if (amount !== undefined) {
    const ADMIN_SECRET = process.env.ADMIN_SECRET || 'admin_secret_key_change_this';
    
    if (!secretKey || secretKey !== ADMIN_SECRET) {
      return res.json({ success: false, message: 'Invalid secret key' });
    }
    
    const numAmount = parseInt(amount, 10);
    if (isNaN(numAmount) || numAmount < 0) {
      return res.json({ success: false, message: 'Invalid amount' });
    }
    
    ENTRY_FEE = numAmount;
    return res.json({ success: true, newFee: ENTRY_FEE });
  }
  
  // Otherwise, GET current fee
  res.json({ 
    success: true,
    currentEntryFee: ENTRY_FEE 
  });
});

// ════════════════════════════════════════════════════════════════════
// ADMIN LOGO MANAGEMENT ROUTES
// ════════════════════════════════════════════════════════════════════

// Admin login endpoint
app.post('/admin/login', (req, res) => {
  const { username, password } = req.body;

  console.log('[ADMIN LOGIN] Attempt for username:', username);

  if (!username || !password) {
    console.log('[ADMIN LOGIN] Missing username or password');
    return res.json({ success: false, message: 'Username and password required' });
  }

  // Check admin credentials
  if (ADMIN_ACCOUNTS[username] && ADMIN_ACCOUNTS[username] === password) {
    const tokenString = `admin:${username}:${Date.now()}`;
    const token = Buffer.from(tokenString).toString('base64');
    
    console.log('[ADMIN LOGIN] Success for:', username);
    console.log('[ADMIN LOGIN] Token generated (raw):', tokenString);
    console.log('[ADMIN LOGIN] Token generated (base64):', token.substring(0, 30) + '...');
    
    return res.json({
      success: true,
      message: 'Admin login successful',
      token: token,
      username: username
    });
  }

  console.log('[ADMIN LOGIN] Invalid credentials for:', username);
  return res.json({ success: false, message: 'Invalid username or password' });
});

// Get current lobby logo info
app.get('/get-lobby-logo', (req, res) => {
  let logoPath = path.join(__dirname, currentLogoFile);
  
  // Check if custom logo exists
  const customLogoPath = path.join(logoDir, 'lobby_logo.webp');
  if (fs.existsSync(customLogoPath)) {
    logoPath = customLogoPath;
    console.log('[GET LOGO] Serving custom logo');
    return res.json({
      success: true,
      logoUrl: '/lobby_logo/lobby_logo.webp',
      logoName: logoMetadata.name || 'Custom Logo',
      lastUpdated: logoMetadata.uploadedAt ? new Date(logoMetadata.uploadedAt).toLocaleString() : 'Never'
    });
  }

  // Default logo
  console.log('[GET LOGO] Serving default logo');
  res.json({
    success: true,
    logoUrl: `/${currentLogoFile}`,
    logoName: currentLogoFile,
    lastUpdated: logoMetadata.uploadedAt ? new Date(logoMetadata.uploadedAt).toLocaleString() : 'Default'
  });
});

// Admin upload logo endpoint
const logoUpload = multer({
  dest: logoDir,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
  fileFilter: (req, file, cb) => {
    const allowedMimes = ['image/png', 'image/webp', 'image/jpeg'];
    if (allowedMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only PNG, WebP, and JPEG images are allowed'));
    }
  }
});

app.post('/admin/upload-logo', logoUpload.single('logo'), (req, res) => {
  // Verify admin token
  const token = req.body.token;
  
  if (!token) {
    console.error('[LOGO UPLOAD] No token provided in request');
    return res.json({ success: false, message: 'Unauthorized: No token provided' });
  }

  // Decode token from base64
  let decodedToken;
  try {
    decodedToken = Buffer.from(token, 'base64').toString('utf-8');
  } catch (err) {
    console.error('[LOGO UPLOAD] Invalid token format:', err.message);
    return res.json({ success: false, message: 'Unauthorized: Invalid token format' });
  }

  if (!decodedToken.startsWith('admin:')) {
    console.error('[LOGO UPLOAD] Token validation failed. Decoded token:', decodedToken.substring(0, 20) + '...');
    return res.json({ success: false, message: 'Unauthorized: Invalid token' });
  }

  if (!req.file) {
    console.error('[LOGO UPLOAD] No file in request');
    return res.json({ success: false, message: 'No file uploaded' });
  }

  try {
    console.log('[LOGO UPLOAD] Starting upload for file:', req.file.originalname);
    
    // Parse token to get admin username
    const tokenParts = decodedToken.split(':');
    const adminUsername = tokenParts[1];

    // Rename uploaded file to lobby_logo.webp
    const targetPath = path.join(logoDir, 'lobby_logo.webp');
    
    // Remove old logo if it exists
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
      console.log('[LOGO UPLOAD] Removed old logo');
    }

    // Rename uploaded file
    fs.renameSync(req.file.path, targetPath);
    console.log('[LOGO UPLOAD] File saved to:', targetPath);

    // Update metadata
    logoMetadata = {
      name: req.file.originalname,
      uploadedAt: new Date().toISOString(),
      uploadedBy: adminUsername
    };

    // Save metadata to file for persistence
    const metadataPath = path.join(logoDir, 'metadata.json');
    fs.writeFileSync(metadataPath, JSON.stringify(logoMetadata, null, 2));
    console.log('[LOGO UPLOAD] Metadata saved. Uploaded by:', adminUsername);

    return res.json({
      success: true,
      message: 'Logo uploaded successfully',
      logoUrl: '/lobby_logo/lobby_logo.webp'
    });
  } catch (err) {
    console.error('[LOGO UPLOAD ERROR]', err);
    return res.json({ success: false, message: 'Failed to upload logo: ' + err.message });
  }
});

// Serve admin panel
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'admin.html'));
});

// ════════════════════════════════════════════════════════════════════

app.use('/backsound_lobby', express.static(backsoundDir));
app.use('/lobby_logo', express.static(logoDir));
// Static files ONLY for specific extensions and dirs, NOT for /admin
app.use(express.static(path.join(__dirname), {
  skip: (req) => {
    // SKIP API routes
    if (req.path.startsWith('/user_in') || req.path.startsWith('/convert') || req.path.startsWith('/point') || req.path.startsWith('/online_users') || req.path.startsWith('/acc') || req.path.startsWith('/get-session') || req.path.startsWith('/replays') || req.path.startsWith('/adjust') || req.path.startsWith('/upload-backsound') || req.path.startsWith('/get-backsound') || req.path.startsWith('/upload-lobby-image') || req.path.startsWith('/entry-fee') || req.path.startsWith('/admin') || req.path.startsWith('/get-lobby-logo')) return true;
    return false;
  }
}));

// Multer setup for backsound upload
const upload = multer({ dest: backsoundDir });

// ─── DEBUG MIDDLEWARE - Log EVERY request ────────────────────────────
app.use((req, res, next) => {
  console.log(`\n[${new Date().toISOString()}] ${req.method} ${req.path} | Headers:`, Object.keys(req.headers));
  next();
});

// ─── Rate limiter (simple in-memory) ────────────────────────────────
const rateLimitMap = new Map();

function rateLimit(key, maxRequests = 10, windowMs = 60_000) {
  const now = Date.now();
  const entry = rateLimitMap.get(key) || { count: 0, resetAt: now + windowMs };

  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + windowMs;
  }

  entry.count++;
  rateLimitMap.set(key, entry);
  return entry.count <= maxRequests;
}

// Clean rate limit map every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, val] of rateLimitMap) {
    if (now > val.resetAt) rateLimitMap.delete(key);
  }
}, 300_000);

// Lobby state
const lobbyUsers = new Map(); // userId -> Set(socketId)
const userMeta = new Map();   // userId -> username
const pendingChallenges = new Map(); // challengeId -> { from, to, createdAt }

function broadcastLobbyUsers() {
  const users = Array.from(lobbyUsers.keys()).map(userId => ({
    userId,
    username: userMeta.get(userId) || 'Unknown',
  }));
  io.emit('onlineUsersUpdate', { onlineUsers: users });
}

function getUserNickname(userId) {
  return userMeta.get(userId) || 'Unknown';
}

// =====================================================================
//  AUTH ENDPOINTS
// =====================================================================

async function performAuth(req, res, username, password) {
  const ip = req.ip || req.connection.remoteAddress;

  if (!rateLimit(`login:${ip}`, 10, 60_000)) {
    if (req.method === 'GET' || req.headers['accept']?.includes('text/html')) {
      return res.redirect('/?error=too_many_requests');
    }
    return res.status(429).json({ success: false, message: 'Too many requests, try again later' });
  }

  if (!username || !password) {
    if (req.method === 'GET' || req.headers['accept']?.includes('text/html')) {
      return res.redirect('/?error=missing_fields');
    }
    return res.status(400).json({ success: false, message: 'Username and password required' });
  }

  if (typeof username !== 'string' || username.length > 32 || username.length < 3) {
    if (req.method === 'GET' || req.headers['accept']?.includes('text/html')) {
      return res.redirect('/?error=invalid_username');
    }
    return res.status(400).json({ success: false, message: 'Invalid username length (3-32 chars)' });
  }

  try {
    const result = await db.authenticateUser(username, password);

    if (result.success) {
      const accessToken = Buffer.from(`${result.userId}:${Date.now()}`).toString('base64');
      req.session.token    = accessToken;
      req.session.userId   = result.userId;
      req.session.username = result.username;
      return res.redirect('/lobby');
    }

    if (req.method === 'GET' || req.headers['accept']?.includes('text/html')) {
      return res.redirect('/?error=invalid_credentials');
    }
    return res.status(401).json({ success: false, message: result.message });
  } catch (err) {
    console.error('[AUTH ERROR]', err);
    if (req.method === 'GET' || req.headers['accept']?.includes('text/html')) {
      return res.redirect('/?error=server_error');
    }
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

app.post('/user_in', async (req, res) => {
  const { username, password } = req.body;
  return performAuth(req, res, username, password);
});

app.get('/user_in', async (req, res) => {
  const { username, password } = req.query;
  return performAuth(req, res, username, password);
});

app.get('/get-session-data', async (req, res) => {
  if (!req.session.token) {
    return res.status(401).json({ error: 'Not authenticated' });
  }

  try {
    const stats = await db.getUserStats(req.session.userId);
    return res.json({
      token:    req.session.token,
      userId:   req.session.userId,
      username: req.session.username,
      points:   stats.points ?? 3000,
    });
  } catch (err) {
    console.error('[SESSION DATA ERROR]', err);
    return res.status(500).json({ error: 'Failed to fetch session data' });
  }
});

// ─── Point topup (internal/admin) ───────────────────────────────────
const POINT_SECRET = process.env.POINT_SECRET || 'SH0U1D_B3_53CR3T';

app.post('/point_player', async (req, res) => {
  const { username, points, secret } = req.body;

  if (secret !== POINT_SECRET) {
    return res.status(403).json({ success: false, message: 'Invalid secret key' });
  }

  if (!username || typeof points !== 'number' || !Number.isFinite(points)) {
    return res.status(400).json({ success: false, message: 'username and numeric points are required' });
  }

  try {
    const userId = await db.getUserIdByUsername(username);
    if (!userId) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    await db.updateUserPoints(userId, points);
    return res.json({ success: true, message: `Added ${points} points to ${username}` });
  } catch (err) {
    console.error('[POINT_PLAYER ERROR]', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ─── Point conversion ────────────────────────────────────────────────
const convertRequests = [];
let convertRequestId  = 1;

app.post('/convert_point', async (req, res) => {
  if (!req.session.userId) {
    return res.status(401).json({ success: false, message: 'Not authenticated' });
  }

  const { amount } = req.body;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid amount' });
  }

  const userId = req.session.userId;

  try {
    const stats = await db.getUserStats(userId);
    if ((stats.points ?? 0) < amount) {
      return res.status(400).json({ success: false, message: 'Not enough points' });
    }

    await db.updateUserPoints(userId, -amount);

    const requestId = convertRequestId++;
    convertRequests.unshift({
      id:        requestId,
      userId,
      username:  req.session.username,
      amount,
      status:    'pending',
      createdAt: new Date().toISOString(),
    });

    if (convertRequests.length > 100) convertRequests.pop();

    return res.json({ success: true, requestId, status: 'pending' });
  } catch (err) {
    console.error('[CONVERT_POINT ERROR]', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
});

app.get('/convert_list', (req, res) => {
  let requests = convertRequests;

  const userId = parseInt(req.query.userId, 10);
  if (!Number.isNaN(userId)) {
    requests = requests.filter(r => r.userId === userId);
  }

  res.json({ requests: requests.slice(0, 10) });
});

app.post('/adjust_points', async (req, res) => {
  const { username, userId, amount, secret, action } = req.body;

  if (secret !== POINT_SECRET) {
    return res.status(403).json({ success: false, message: 'Invalid secret key' });
  }

  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    return res.status(400).json({ success: false, message: 'amount must be a finite number' });
  }

  let targetUserId = userId;
  if (!targetUserId && username) {
    targetUserId = await db.getUserIdByUsername(username);
  }

  if (!targetUserId) {
    return res.status(404).json({ success: false, message: 'User not found' });
  }

  try {
    const currentPoints = await db.getUserPoints(targetUserId);
    let newPoints;

    if (action === 'set') {
      newPoints = Math.max(0, Math.floor(amount));
      await db.setUserPoints(targetUserId, newPoints);
    } else {
      newPoints = Math.max(0, currentPoints + amount);
      await db.setUserPoints(targetUserId, newPoints);
    }

    return res.json({ success: true, userId: targetUserId, points: newPoints });
  } catch (err) {
    console.error('[ADJUST_POINTS ERROR]', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
});

app.get('/user_points', async (req, res) => {
  const { userId, username } = req.query;

  let targetUserId = Number(userId) || null;
  if (!targetUserId && username) {
    targetUserId = await db.getUserIdByUsername(username);
  }

  if (!targetUserId) {
    return res.status(404).json({ success: false, message: 'User not found' });
  }

  try {
    const stats = await db.getUserStats(targetUserId);
    return res.json({ success: true, userId: targetUserId, points: stats.points ?? 3000 });
  } catch (err) {
    console.error('[USER_POINTS ERROR]', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
});

app.get('/online_users', (_req, res) => {
  const users = Array.from(lobbyUsers.entries()).map(([userId, sockets]) => ({
    userId,
    username: userMeta.get(userId) || 'Unknown',
  }));

  if (users.length === 0) {
    const fallback = Array.from(onlineUsers.entries()).map(([userId, data]) => ({ userId, username: data.username }));
    return res.json({ success: true, onlineUsers: fallback });
  }

  res.json({ success: true, onlineUsers: users });
});

app.get('/acc', (req, res) => {
  const idRequest = parseInt(req.query.id_request, 10);
  if (!idRequest) {
    return res.status(400).json({ success: false, message: 'id_request is required' });
  }

  const request = convertRequests.find(r => r.id === idRequest);
  if (!request) {
    return res.status(404).json({ success: false, message: 'Request not found' });
  }

  if (request.status !== 'pending') {
    return res.status(400).json({ success: false, message: 'Request already processed' });
  }

  request.status      = 'completed';
  request.completedAt = new Date().toISOString();

  return res.json({ success: true, message: 'Request processed', request });
});

// ─── Page routes ─────────────────────────────────────────────────────
function requireSession(req, res, next) {
  if (!req.session.token || !req.session.userId || !req.session.username) {
    return res.redirect('/');
  }
  next();
}

app.get('/game', (req, res, next) => {
  const { token, userId, username } = req.query;
  if (token && userId && username) {
    req.session.token    = token;
    req.session.userId   = Number(userId);
    req.session.username = username;
    return res.redirect('/game');
  }
  next();
}, requireSession, (_req, res) => {
  res.sendFile(path.join(__dirname, 'game.html'));
});

app.get('/lobby', (req, res, next) => {
  const { token, userId, username } = req.query;
  if (token && userId && username) {
    req.session.token    = token;
    req.session.userId   = Number(userId);
    req.session.username = username;
    return res.redirect('/lobby');
  }
  next();
}, requireSession, (_req, res) => {
  res.sendFile(path.join(__dirname, 'lobby.html'));
});

app.get('/favicon.ico', (_req, res) => {
  res.status(204).end();
});

app.get('/convert', (req, res, next) => {
  if (!req.session.userId) {
    return res.redirect('/');
  }
  next();
}, (_req, res) => {
  res.sendFile(path.join(__dirname, 'convert.html'));
});

// Backsound endpoints
app.post('/upload-backsound', requireSession, upload.single('backsound'), (req, res) => {
  if (!req.file) {
    return res.json({ success: false, message: 'No file uploaded.' });
  }
  const userId = req.session.userId;
  const oldPath = req.file.path;
  const newPath = path.join(backsoundDir, `${userId}.mp3`);
  fs.rename(oldPath, newPath, (err) => {
    if (err) {
      return res.json({ success: false, message: 'Failed to save file.' });
    }
    res.json({ success: true });
  });
});

app.get('/get-backsound', requireSession, (req, res) => {
  const userId = req.session.userId;
  const filePath = path.join(backsoundDir, `${userId}.mp3`);
  if (fs.existsSync(filePath)) {
    res.json({ backsound: `/backsound_lobby/${userId}.mp3` });
  } else {
    res.json({ backsound: null });
  }
});

// ════════════════════════════════════════════════════════════════════
// LOBBY IMAGE UPLOAD ENDPOINT
// ════════════════════════════════════════════════════════════════════

// Multer setup for image upload - only accept image files
const uploadImage = multer({
  dest: path.join(__dirname),
  fileFilter: (req, file, cb) => {
    const allowedMimes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (allowedMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only image files (JPEG, PNG, WebP, GIF) are allowed'));
    }
  },
  limits: { fileSize: 5 * 1024 * 1024 } // 5MB limit
});

app.post('/upload-lobby-image', uploadImage.single('image'), (req, res) => {
  if (!req.file) {
    return res.json({ success: false, message: 'No file uploaded.' });
  }

  try {
    const newPath = path.join(__dirname, 'fps.png');
    
    // Remove old fps.png if it exists
    if (fs.existsSync(newPath)) {
      fs.unlinkSync(newPath);
    }
    
    // Rename the uploaded file to fps.png
    fs.rename(req.file.path, newPath, (err) => {
      if (err) {
        console.error('File rename error:', err);
        return res.json({ success: false, message: 'Failed to save file.' });
      }
      
      // Return success with cache buster for client
      res.json({ 
        success: true, 
        message: 'Lobby image updated successfully',
        imageUrl: `/fps.png?t=${Date.now()}`
      });
    });
  } catch (error) {
    console.error('Upload error:', error);
    res.json({ success: false, message: 'Upload failed: ' + error.message });
  }
});

// ════════════════════════════════════════════════════════════════════
// REPLAY ENDPOINTS
// ════════════════════════════════════════════════════════════════════

app.get('/replays/list', (_req, res) => {
  // Return list of recent replays (last 20)
  const replayList = Object.entries(replays)
    .slice(-20)
    .reverse()
    .map(([replayId, replay]) => ({
      replayId,
      winner: replay.winner,
      winnerKills: replay.winnerKills,
      duration: replay.duration,
      playerCount: Object.keys(replay.players).length,
      playersInvolved: Object.values(replay.players)
        .map(p => p.username)
        .slice(0, 5)
        .join(' vs '),
    }));
  
  res.json({ success: true, replays: replayList });
});

app.get('/replays/:replayId', (req, res) => {
  const replayId = req.params.replayId;
  const replay = replays[replayId];
  
  if (!replay) {
    return res.json({ success: false, message: 'Replay not found' });
  }
  
  res.json({ success: true, replay });
});

// ════════════════════════════════════════════════════════════════════
// PAGE ROUTES (MOVED TO END - AFTER EDITOR ROUTES)
// ════════════════════════════════════════════════════════════════════

// =====================================================================
//  GAME STATE
// =====================================================================

const games           = {};
const replays         = {}; // Store recorded replays: replayId -> replayData
const pairingTimeouts = {};
const timeControlTimeouts = {};
const userToGame      = {};
const onlineUsers     = new Map();

function emitOnlineUsers() {
  const users = Array.from(onlineUsers.entries()).map(([userId, data]) => ({ userId, username: data.username }));
  io.emit('onlineUsersUpdate', { onlineUsers: users });
}

function setUserOnlineStatus(userId, username, active) {
  if (!userId) return;

  const id = Number(userId);
  if (Number.isNaN(id)) return;

  const existing = onlineUsers.get(id) || { username, count: 0 };

  if (active) {
    existing.count += 1;
    existing.username = username || existing.username;
    onlineUsers.set(id, existing);
  } else {
    existing.count = Math.max(0, existing.count - 1);
    if (existing.count === 0) {
      onlineUsers.delete(id);
    } else {
      onlineUsers.set(id, existing);
    }
  }

  emitOnlineUsers();
}

const SPAWN_POINTS = [
  { x: -30, z: -30 }, { x:  30, z:  30 },
  { x: -30, z:  30 }, { x:  30, z: -30 },
  { x:   0, z: -35 }, { x:   0, z:  35 },
  { x: -35, z:   0 }, { x:  35, z:   0 },
];

function getRandomSpawn() {
  const sp = SPAWN_POINTS[Math.floor(Math.random() * SPAWN_POINTS.length)];
  return { x: sp.x, y: 1.7, z: sp.z };
}

function getGame(gameId) {
  if (!games[gameId]) {
    games[gameId] = {
      players:           {},
      bots:              {},
      timer:             null,
      botActionInterval: null,
      remainingSeconds:  300,
      started:           false,
      ended:             false,
      pairingId:         null,
      botManager:        new BotManager(3),
      gameStartTime:     null,
      collisionSystem,
      isChallenge:       false,
    };
  }
  return games[gameId];
}

function buildPlayersPayload(players) {
  const payload = {};
  for (const id in players) {
    const p = players[id];
    payload[id] = {
      username: p.username,
      position: p.position,
      rotation: p.rotation,
      hp:       p.hp,
      alive:    p.alive,
      kills:    p.kills,
    };
  }
  return payload;
}

// =====================================================================
//  REGISTRATION
// =====================================================================

function registerPlayer(username, gameId, place) {
  return new Promise((resolve) => {
    const postData = JSON.stringify({ username, game_id: gameId, place });
    const options  = {
      hostname: 'smmpanel1st.com',
      port:     443,
      path:     '/register',
      method:   'POST',
      headers:  {
        'Content-Type':   'application/json',
        'Content-Length': Buffer.byteLength(postData),
      },
      timeout: 10_000,
    };

    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        console.log(`[REGISTER] ${username} (${place}) -> ${res.statusCode}: ${body.slice(0, 100)}`);
        resolve();
      });
    });

    req.on('timeout', () => {
      console.error(`[REGISTER TIMEOUT] ${username}`);
      req.destroy();
      resolve();
    });

    req.on('error', (err) => {
      console.error(`[REGISTER ERROR] ${username}:`, err.message);
      resolve();
    });

    req.write(postData);
    req.end();
  });
}

// =====================================================================
//  REPLAY RECORDING HELPERS
// =====================================================================

function recordReplayEvent(game, eventType, data) {
  if (!game || !game.replayRecording) return;
  
  const elapsedTime = Date.now() - game.gameStartTime;
  game.replayRecording.events.push({
    type:      eventType,
    timestamp: elapsedTime,
    data:      data,
  });
}

function updateReplayPlayerStats(game, playerId, stats) {
  if (!game || !game.replayRecording || !game.replayRecording.players[playerId]) return;
  
  const player = game.replayRecording.players[playerId];
  if (stats.kills !== undefined) player.kills = stats.kills;
  if (stats.deaths !== undefined) player.deaths = stats.deaths;
  if (stats.finalPos !== undefined) player.finalPos = stats.finalPos;
  if (stats.alive !== undefined) player.alive = stats.alive;
}

// =====================================================================
//  SOCKET.IO
// =====================================================================

io.on('connection', (socket) => {
  console.log(`[CONNECT] ${socket.id}`);

  socket.on('lobbyJoin', ({ userId, username }) => {
    if (!userId) return;
    socket.userId   = userId;
    socket.username = username;

    const numericId = Number(userId);
    if (Number.isNaN(numericId)) return;

    const connections = lobbyUsers.get(numericId) || new Set();
    connections.add(socket.id);
    lobbyUsers.set(numericId, connections);
    userMeta.set(numericId, username);

    broadcastLobbyUsers();
    socket.emit('onlineUsersUpdate', { onlineUsers: Array.from(lobbyUsers.keys()).map(uid => ({ userId: uid, username: userMeta.get(uid) || 'Unknown' })) });
  });

  socket.on('getOnlineUsers', () => {
    const users = Array.from(onlineUsers.keys()).map(userId => ({ userId, username: onlineUsers.get(userId).username }));
    socket.emit('onlineUsers', { onlineUsers: users });
  });

  socket.on('publicMessage', ({ message }) => {
    if (!socket.userId || !message || typeof message !== 'string') return;
    const payload = {
      from:      socket.username || getUserNickname(socket.userId),
      userId:    socket.userId,
      message:   message.slice(0, 500),
      timestamp: new Date().toISOString(),
    };
    io.emit('publicMessage', payload);
  });

  socket.on('challengePlayer', async ({ targetUserId }) => {
    const fromId = Number(socket.userId);
    const toId   = Number(targetUserId);

    if (!fromId || !toId || fromId === toId) {
      socket.emit('challengeFailed', { message: 'Invalid challenge target.' });
      return;
    }

    const targetSockets = lobbyUsers.get(toId);
    if (!targetSockets || targetSockets.size === 0) {
      socket.emit('challengeFailed', { message: 'Player is not online.' });
      return;
    }

    const challengeId = `chal_${Date.now()}_${Math.random().toString(36).substr(2, 8)}`;
    pendingChallenges.set(challengeId, {
      from:      fromId,
      to:        toId,
      status:    'pending',
      createdAt: Date.now(),
    });

    for (const sid of targetSockets) {
      const targetSocket = io.sockets.sockets.get(sid);
      if (targetSocket) {
        targetSocket.emit('challengeRequest', {
          challengeId,
          fromUserId:   fromId,
          fromUsername: socket.username || getUserNickname(fromId),
        });
      }
    }

    socket.emit('challengeSent', {
      challengeId,
      toUserId:   toId,
      toUsername: getUserNickname(toId),
    });
  });

  socket.on('respondChallenge', async ({ challengeId, accept }) => {
    const challenge = pendingChallenges.get(challengeId);
    if (!challenge) {
      socket.emit('challengeFailed', { message: 'Challenge not found.' });
      return;
    }

    if (challenge.status !== 'pending') {
      socket.emit('challengeFailed', { message: 'This challenge is no longer pending.' });
      return;
    }

    if (Number(socket.userId) !== challenge.to) {
      socket.emit('challengeFailed', { message: 'Not authorized to respond to this challenge.' });
      return;
    }

    const fromSockets  = lobbyUsers.get(challenge.from);
    const toSockets    = lobbyUsers.get(challenge.to);
    const fromUsername = getUserNickname(challenge.from);
    const toUsername   = getUserNickname(challenge.to);

    if (!fromSockets || fromSockets.size === 0) {
      socket.emit('challengeFailed', { message: 'Challenger is offline.' });
      return;
    }

    if (!accept) {
      challenge.status = 'rejected';
      pendingChallenges.delete(challengeId);

      for (const sid of fromSockets) {
        const s = io.sockets.sockets.get(sid);
        if (s) s.emit('challengeDeclined', { challengeId, byUserId: challenge.to, byUsername: toUsername, message: `${toUsername} declined your challenge.` });
      }
      for (const sid of toSockets) {
        const s = io.sockets.sockets.get(sid);
        if (s) s.emit('challengeRejected', { challengeId, message: 'You declined the challenge.' });
      }
      return;
    }

    const fromPoints = await db.getUserPoints(challenge.from);
    const toPoints   = await db.getUserPoints(challenge.to);
    if (fromPoints < ENTRY_FEE || toPoints < ENTRY_FEE) {
      challenge.status = 'rejected';
      pendingChallenges.delete(challengeId);

      const fromMessage = fromPoints < ENTRY_FEE
        ? `Your balance is not enough to start the challenge (requires ${ENTRY_FEE}).`
        : `${toUsername} does not have enough balance to accept the challenge (requires ${ENTRY_FEE}).`;
      const toMessage = toPoints < ENTRY_FEE
        ? `Saldo Anda tidak cukup untuk menerima tantangan (memerlukan ${ENTRY_FEE}).`
        : `Saldo opponent tidak cukup untuk memulai tantangan (memerlukan ${ENTRY_FEE}).`;

      for (const sid of fromSockets) {
        const s = io.sockets.sockets.get(sid);
        if (s) s.emit('challengeDeclined', { challengeId, byUserId: challenge.to, byUsername: toUsername, message: fromMessage });
      }
      for (const sid of toSockets) {
        const s = io.sockets.sockets.get(sid);
        if (s) s.emit('challengeRejected', { challengeId, message: toMessage });
      }
      return;
    }

    await db.updateUserPoints(challenge.from, -ENTRY_FEE);
    await db.updateUserPoints(challenge.to,   -ENTRY_FEE);

    challenge.status     = 'accepted';
    challenge.acceptedAt = Date.now();
    pendingChallenges.set(challengeId, challenge);

    const acceptedPayload = {
      challengeId,
      fromUserId:   challenge.from,
      fromUsername,
      toUserId:     challenge.to,
      toUsername,
      message: `Challenge accepted. ${ENTRY_FEE} points entry fee has been deducted from each player.`,
    };

    for (const sid of fromSockets) {
      const s = io.sockets.sockets.get(sid);
      if (s) s.emit('challengeAccepted', acceptedPayload);
    }
    for (const sid of toSockets) {
      const s = io.sockets.sockets.get(sid);
      if (s) s.emit('challengeAccepted', acceptedPayload);
    }

    const challengeGameId = `challenge_${challengeId}_${Date.now()}`;
    const game = getGame(challengeGameId);
    game.isChallenge = true;

    const fromSocket = Array.from(fromSockets)[0];
    const toSocket   = Array.from(toSockets)[0];

    if (fromSocket && toSocket) {
      const fromPlayerSocket = io.sockets.sockets.get(fromSocket);
      const toPlayerSocket   = io.sockets.sockets.get(toSocket);

      if (fromPlayerSocket) {
        fromPlayerSocket.emit('autoJoinGame', {
          gameId: challengeGameId, username: fromUsername, userId: challenge.from,
          timeControl: 5, botEnemies: [], isChallenge: true, challengeId, opponentId: challenge.to, opponentName: toUsername,
        });
      }
      if (toPlayerSocket) {
        toPlayerSocket.emit('autoJoinGame', {
          gameId: challengeGameId, username: toUsername, userId: challenge.to,
          timeControl: 5, botEnemies: [], isChallenge: true, challengeId, opponentId: challenge.from, opponentName: fromUsername,
        });
      }
    }
  });

  socket.on('challengeResult', async ({ challengeId, winnerUserId }) => {
    const challenge = pendingChallenges.get(challengeId);
    if (!challenge) {
      socket.emit('challengeFailed', { message: 'Challenge not found.' });
      return;
    }

    if (challenge.status !== 'accepted') {
      socket.emit('challengeFailed', { message: 'Challenge has not been accepted or is already completed.' });
      return;
    }

    const fromId   = challenge.from;
    const toId     = challenge.to;
    const winnerId = Number(winnerUserId);
    if (![fromId, toId].includes(winnerId)) {
      socket.emit('challengeFailed', { message: 'Invalid winner.' });
      return;
    }

    const loserId = winnerId === fromId ? toId : fromId;
    await db.updateUserPoints(winnerId, 6000);

    challenge.status      = 'completed';
    challenge.completedAt = Date.now();
    challenge.winner      = winnerId;
    pendingChallenges.set(challengeId, challenge);

    const resultPayload = {
      challengeId,
      winnerUserId:   winnerId,
      winnerUsername: getUserNickname(winnerId),
      loserUserId:    loserId,
      loserUsername:  getUserNickname(loserId),
      winnerDelta:    +6000,
      loserDelta:     0,
    };

    io.emit('challengeResult', resultPayload);
    pendingChallenges.delete(challengeId);

    const notifyPointUpdate = async (userId) => {
      const stats = await db.getUserStats(userId);
      const sockets = lobbyUsers.get(userId);
      if (!sockets) return;
      for (const sid of sockets) {
        const s = io.sockets.sockets.get(sid);
        if (s) s.emit('pointsUpdated', { points: stats.points ?? 3000 });
      }
    };

    await Promise.all([notifyPointUpdate(winnerId), notifyPointUpdate(loserId)]);
  });

  // ── SEEK GAME ──────────────────────────────────────────────────────
  socket.on('seekGame', async ({ userId, username, timeControl = 5 }) => {
    try {
      socket.userId   = userId;
      socket.username = username;
      setUserOnlineStatus(userId, username, true);

      const points = await db.getUserPoints(userId);
      if (points < ENTRY_FEE) {
        socket.emit('seekError', { message: `Not enough points to join game (requires ${ENTRY_FEE})` });
        return;
      }

      await pairing.addCandidate(socket.id, userId, username, timeControl);
      socket.userId      = userId;
      socket.username    = username;
      socket.timeControl = timeControl;

      if (pairingTimeouts[socket.id]) {
        clearTimeout(pairingTimeouts[socket.id]);
        delete pairingTimeouts[socket.id];
      }

      async function createGameWithBots(humanCands, botCount, enteringUsername) {
        const gameId        = `game_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        let eligiblePlayers = [...humanCands];

        for (const cand of [...eligiblePlayers]) {
          if (!cand.user_id) continue;
          const currentPoints = await db.getUserPoints(cand.user_id);
          if (currentPoints < ENTRY_FEE) {
            const playerSocket = io.sockets.sockets.get(cand.socket_id);
            if (playerSocket) {
              playerSocket.emit('seekError', { message: `Your balance dropped below ${ENTRY_FEE} before match started. Please seek again.` });
            }
            await pairing.removeCandidate(cand.socket_id);
            eligiblePlayers = eligiblePlayers.filter(x => x.socket_id !== cand.socket_id);
          }
        }

        if (eligiblePlayers.length === 0) return;

        const matchedSocketIds = eligiblePlayers.map(c => c.socket_id);

        const botEntries = Array.from({ length: botCount }, (_, i) => ({
          botId:         `bot_${Date.now()}_${i}_${Math.random().toString(36).substr(2, 4)}`,
          botUsername:   generateBotUsername(),
          botDifficulty: 'ultra',
        }));

        const allIds = [...matchedSocketIds, ...botEntries.map(b => b.botId)];
        await pairing.createPairing(gameId, matchedSocketIds[0], timeControl, allIds);

        for (const cand of eligiblePlayers) {
          await pairing.removeCandidate(cand.socket_id);
          if (pairingTimeouts[cand.socket_id]) {
            clearTimeout(pairingTimeouts[cand.socket_id]);
            delete pairingTimeouts[cand.socket_id];
          }
        }

        for (const socketId of matchedSocketIds) {
          const ps = io.sockets.sockets.get(socketId);
          if (ps) {
            if (botCount > 0 && botEntries.length > 0) {
              ps.emit('botSpawned', { botUsername: botEntries[0].botUsername });
            }
            ps.emit('pairingFound', { gameId, message: 'Game found! Starting in 3 seconds...', countdown: 3 });
          }
        }

        setTimeout(() => {
          matchedSocketIds.forEach((socketId, idx) => {
            const ps = io.sockets.sockets.get(socketId);
            if (ps) {
              ps.emit('autoJoinGame', {
                gameId,
                username:   ps.username || enteringUsername || `Player_${idx + 1}`,
                userId:     ps.userId   || null,
                timeControl,
                botEnemies: botEntries,
              });
            }
          });
        }, 3_000);
      }

      const allCandidates   = await pairing.getCandidatesByTimeControl(timeControl);
      const humanCandidates = allCandidates.filter(c => !c.is_bot);

      if (humanCandidates.length >= 5) {
        await createGameWithBots(humanCandidates.slice(0, 5), 0, username);
        return;
      }

      socket.emit('waitingForMatch', { candidates: humanCandidates.length, message: 'Waiting for opponent...' });

      const timeoutKey = `timeout_${timeControl}`;

      if (!timeControlTimeouts[timeoutKey]) {
        timeControlTimeouts[timeoutKey] = setTimeout(async () => {
          delete timeControlTimeouts[timeoutKey];

          const current       = await pairing.getCandidatesByTimeControl(timeControl);
          const currentHumans = current.filter(c => !c.is_bot);

          if (currentHumans.length >= 5) {
            await createGameWithBots(currentHumans.slice(0, 5), 0, 'Player');
            return;
          }

          if (currentHumans.length >= 2) {
            const requiredBots = Math.max(0, 5 - currentHumans.length);
            await createGameWithBots(currentHumans, requiredBots, 'Player');
          } else if (currentHumans.length === 1) {
            // Only 1 player waiting - CANCEL pairing and RESTORE points
            const soloCand = currentHumans[0];
            console.log(`[PAIRING CANCELLED] Only 1 player after timeout. Restoring ${ENTRY_FEE} points to ${soloCand.username}`);            
            await db.updateUserPoints(soloCand.user_id, ENTRY_FEE);
            const playerSocket = io.sockets.sockets.get(soloCand.socket_id);
            if (playerSocket) {
              playerSocket.emit('pairingCancelled', {
                message: 'No opponent found within 1 minute. Pairing cancelled.',
                refundAmount: ENTRY_FEE,
                newBalance: await db.getUserPoints(soloCand.user_id)
              });
            }
            await pairing.removeCandidate(soloCand.socket_id);
          }
        }, 60_000);
      }
    } catch (err) {
      console.error('[SEEK ERROR]', err);
      socket.emit('seekError', { message: 'Failed to seek game' });
    }
  });

  // ── CANCEL SEEK ────────────────────────────────────────────────────
  socket.on('cancelSeek', async () => {
    try {
      const timeControl = socket.timeControl || 5;
      await pairing.removeCandidate(socket.id);

      const remaining = await pairing.getCandidatesByTimeControl(timeControl);
      if (remaining.length === 0) {
        const timeoutKey = `timeout_${timeControl}`;
        if (timeControlTimeouts[timeoutKey]) {
          clearTimeout(timeControlTimeouts[timeoutKey]);
          delete timeControlTimeouts[timeoutKey];
        }
      }

      if (pairingTimeouts[socket.id]) {
        clearTimeout(pairingTimeouts[socket.id]);
        delete pairingTimeouts[socket.id];
      }
      socket.emit('seekCancelled');
    } catch (err) {
      console.error('[CANCEL SEEK ERROR]', err);
    }
  });

  // ── JOIN GAME ──────────────────────────────────────────────────────
  socket.on('joinGame', async ({ username, gameId, count, userId = null, botEnemies = [], isChallenge = false, challengeId = null }) => {
    const game = getGame(gameId);

    if (isChallenge) {
      game.isChallenge = true;
      game.challengeId = challengeId;
    }

    if (!socket.userId && userId) socket.userId = userId;
    const finalUserId = userId || socket.userId;

    if (game.ended) { socket.emit('gameFull'); return; }
    if (Object.keys(game.players).length >= 10) { socket.emit('gameFull'); return; }

    const spawn = game.collisionSystem.getSafeSpawnPosition(5);

    game.players[socket.id] = {
      id:        socket.id,
      username:  username || `Player_${socket.id.slice(0, 4)}`,
      userId:    finalUserId,
      position:  spawn,
      rotation:  { x: 0, y: 0 },
      hp:        100,
      alive:     true,
      kills:     0,
      isMoving:  false,
      isJumping: false,
    };

    if (finalUserId) userToGame[finalUserId] = gameId;
    socket.gameId   = gameId;
    socket.username = game.players[socket.id].username;

    let remainingSeconds = (parseInt(count, 10) || 5) * 60;
    if (game.started && game.gameStartTime) {
      const elapsed = Math.floor((Date.now() - game.gameStartTime) / 1000);
      remainingSeconds = Math.max(30, remainingSeconds - elapsed);
    }
    game.remainingSeconds = remainingSeconds;

    socket.join(gameId);

    io.to(gameId).emit('playerJoined', {
      yourId:          socket.id,
      players:         buildPlayersPayload(game.players),
      gameStarted:     game.started,
      collisionSystem: game.collisionSystem.getWalls(),
    });

    // Spawn bots
    if (Array.isArray(botEnemies) && botEnemies.length > 0 && Object.keys(game.bots).length === 0) {
      for (const botData of botEnemies) {
        const botId    = botData.botId || `bot_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
        const botSpawn = game.collisionSystem.getSafeSpawnPosition(5);

        game.players[botId] = {
          id:          botId,
          username:    botData.botUsername || generateBotUsername(),
          userId:      null,
          position:    botSpawn,
          rotation:    { x: 0, y: 0 },
          hp:          100,
          alive:       true,
          kills:       0,
          isMoving:    false,
          isJumping:   false,
          isBot:       true,
          grenades:    botData.botDifficulty === 'ultra' ? 20 : 10,
          fireRate:    botData.botDifficulty === 'ultra' ? 1000 : 100,
          weaponIndex: botData.botDifficulty === 'ultra' ? 2 : 0,
        };

        game.bots[botId] = game.botManager.createBot(botId, botData.botDifficulty || 'hard', botSpawn);

        io.to(gameId).emit('botJoined', {
          botId,
          botUsername: game.players[botId].username,
          position:    botSpawn,
          difficulty:  botData.botDifficulty,
        });
      }
    }

    const playerCount = Object.keys(game.players).length;
    if (playerCount >= 2 && !game.started) {
      game.gameStartTime = Date.now();

      const humanPlayers = Object.values(game.players).filter(p => p.userId && !p.isBot);
      game.originalHumanPlayerCount = humanPlayers.length;

      // Initialize replay recording
      game.replayRecording = {
        gameId:      gameId,
        startTime:   game.gameStartTime,
        players:     {},
        events:      [],
        mapData:     null,
        endTime:     null,
        winner:      null,
        duration:    0,
      };

      for (const id in game.players) {
        const p = game.players[id];
        game.replayRecording.players[id] = {
          username:  p.username,
          userId:    p.userId || null,
          isBot:     p.isBot || false,
          startPos:  { ...p.position },
          kills:     0,
          deaths:    0,
          finalPos:  null,
        };
      }

      for (const player of humanPlayers) {
        if (player.userId) {
          const currentPoints = await db.getUserPoints(player.userId);
          if (currentPoints >= ENTRY_FEE) {
            await db.updateUserPoints(player.userId, -ENTRY_FEE);
            const newPoints = await db.getUserPoints(player.userId);
            const playerSocket = Array.from(io.sockets.sockets.values()).find(s => s.userId === player.userId);
            if (playerSocket) {
              playerSocket.emit('pointsDeducted', { amount: ENTRY_FEE, remaining: newPoints });
            }
          }
        }
      }

      const mapSeed = parseInt(gameId.split('').slice(0, 8).join(''), 16) || Date.now();
      if (!game.mapData) {
        game.mapData = generateMapData(mapSeed);
      }

      game.replayRecording.mapData = game.mapData;

      io.to(gameId).emit('mapData', game.mapData);
      startGame(gameId, game);
      io.to(gameId).emit('gameStarted', { message: 'Game is starting!' });
    }
  });

  // ── UPDATE PLAYER ──────────────────────────────────────────────────
  socket.on('updatePlayer', (data) => {
    const game = games[socket.gameId];
    if (!game || !game.players[socket.id]) return;

    const p     = game.players[socket.id];
    p.position  = data.position;
    p.rotation  = data.rotation;
    p.hp        = data.hp;
    p.alive     = data.alive;
    p.isMoving  = data.isMoving;
    p.isJumping = data.isJumping;

    // Record to replay (sample every 5 frames to reduce data volume)
    if ((game.replayRecording?.events.length || 0) % 5 === 0) {
      recordReplayEvent(game, 'playerMoved', {
        playerId: socket.id,
        position: data.position,
        rotation: data.rotation,
        hp: data.hp,
        alive: data.alive,
      });
    }

    socket.to(socket.gameId).emit('playerUpdated', {
      playerId:  socket.id,
      position:  data.position,
      rotation:  data.rotation,
      hp:        data.hp,
      alive:     data.alive,
      isMoving:  data.isMoving,
      isJumping: data.isJumping,
    });
  });

  // ── SHOOT ──────────────────────────────────────────────────────────
  socket.on('shoot', (data) => {
    const game = games[socket.gameId];
    if (!game) return;

    const bulletEnd = {
      x: data.startPos.x + data.direction.x * 100,
      y: data.startPos.y + data.direction.y * 100,
      z: data.startPos.z + data.direction.z * 100,
    };
    const collision = game.collisionSystem.checkBulletWallCollision(data.startPos, bulletEnd);

    // Record to replay
    recordReplayEvent(game, 'bulletFired', {
      playerId:  socket.id,
      startPos:  data.startPos,
      direction: data.direction,
      weaponIdx: data.weaponIdx,
      hitWall:   collision.hit,
    });

    socket.to(socket.gameId).emit('bulletFired', {
      playerId:     socket.id,
      startPos:     data.startPos,
      direction:    data.direction,
      weaponIdx:    data.weaponIdx,
      hitWall:      collision.hit,
      wallHitPoint: collision.hit ? collision.intersection : null,
    });
  });

  // ── GRENADE ────────────────────────────────────────────────────────
  socket.on('throwGrenade', (data) => {
    const game = games[socket.gameId];
    if (!game) return;

    const throwerId  = socket.id;
    const grenadeId  = data.grenadeId;
    const thrower    = game.players[throwerId];

    if (!grenadeId) return;

    if (!game.grenadeTracking) game.grenadeTracking = {};

    game.grenadeTracking[grenadeId] = {
      ownerId:     throwerId,
      throwerName: thrower ? thrower.username : 'UNKNOWN',
      createdAt:   Date.now(),
      startPos:    data.startPos,
    };

    // Auto-cleanup tracking setelah 4 detik
    setTimeout(() => {
      if (game.grenadeTracking && game.grenadeTracking[grenadeId]) {
        delete game.grenadeTracking[grenadeId];
      }
    }, 4000);

    // Record to replay
    recordReplayEvent(game, 'grenadeThrown', {
      playerId:  socket.id,
      grenadeId: grenadeId,
      startPos:  data.startPos,
      velocity:  data.velocity,
    });

    socket.to(socket.gameId).emit('grenadeThrown', {
      playerId:  socket.id,
      ownerId:   socket.id,
      grenadeId: grenadeId,
      startPos:  data.startPos,
      velocity:  data.velocity,
    });
  });

  // ── GRENADE EXPLODED ───────────────────────────────────────────────
  // FIX: Respawn hanya untuk socket player aktif, bukan bot atau disconnect
  // FIX: Kill dihitung di sini (server) lalu broadcast via playerDied ke client
  // FIX: Client hanya menghitung kill dari playerDied, tidak dari grenadeExploded
  socket.on('grenadeExploded', (data) => {
    const game = games[socket.gameId];
    if (!game) return;

    const explosionPos = data.pos;

    if (!game.grenadeTracking) game.grenadeTracking = {};

    // Tentukan siapa pemilik grenade
    let ownerId = data.ownerId;
    if (!ownerId && data.grenadeId) {
      const entry = game.grenadeTracking[data.grenadeId];
      if (entry) ownerId = entry.ownerId;
    }
    if (!ownerId) ownerId = socket.id;

    const shooter = game.players[ownerId];
    const explosionRadius = 50;
    const selfKillRadius  = 10;

    // Record to replay
    recordReplayEvent(game, 'grenadeExploded', {
      pos:    explosionPos,
      ownerId: ownerId,
      radius: explosionRadius,
    });

    // Broadcast efek ledakan ke semua player di room
    io.to(socket.gameId).emit('grenadeExploded', {
      pos: explosionPos,
      ownerId,
    });

    // Proses damage ke setiap player
    for (const playerId in game.players) {
      const victim = game.players[playerId];
      if (!victim || !victim.alive || !victim.position) continue;

      const dx   = victim.position.x - explosionPos.x;
      const dy   = victim.position.y - explosionPos.y;
      const dz   = victim.position.z - explosionPos.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      let damage = 0;

      if (playerId === ownerId) {
        // Self damage hanya jika sangat dekat
        if (dist <= selfKillRadius) damage = 100;
      } else if (dist <= explosionRadius) {
        // Sistem damage random
        const roll = Math.random() * 100;
        if (roll < 30)      damage = 50;
        else if (roll < 60) damage = 80;
        else if (roll < 90) damage = 100;
        // else 0 = miss
      }

      if (damage <= 0) continue;

      victim.hp = Math.max(0, victim.hp - damage);

      // Kirim notif hit ke victim jika punya socket aktif
      const victimSocket = io.sockets.sockets.get(playerId);
      if (victimSocket) {
        victimSocket.emit('playerHit', {
          playerId,
          shooterId: ownerId,
          damage,
          isGrenade: true,
        });
      }

      // Proses kematian
      if (victim.hp <= 0 && victim.alive) {
        victim.alive = false;

        if (shooter) {
          shooter.kills++;
          console.log(`[GRENADE KILL] ${shooter.username} killed ${victim.username} (kills: ${shooter.kills})`);
        }

        // Broadcast kematian — isGrenade=true agar client tidak double-count
        io.to(socket.gameId).emit('playerDied', {
          playerId,
          shooterId: ownerId,
          isGrenade: true,
        });

        // ── RESPAWN: hanya untuk human player yang socketnya masih aktif ──
        // Bot tidak punya socket, jadi io.sockets.sockets.get(botId) = undefined
        // Ini mencegah respawn salah yang menyebabkan "teleport"
        if (!victim.isBot) {
          const activeVictimSocket = io.sockets.sockets.get(playerId);
          if (activeVictimSocket) {
            const gameId = socket.gameId;
            setTimeout(() => {
              if (games[gameId] && games[gameId].players[playerId]) {
                respawnPlayerOnServer(games[gameId], playerId, gameId);
              }
            }, 2000);
          }
          // Jika tidak ada socket aktif (player disconnect), skip respawn
        }
        // Bot yang mati karena grenade tidak perlu respawn manual
        // Bot AI loop handle state bot, tidak bergantung pada setTimeout respawn
      }
    }

    // Cleanup tracking entry
    if (data.grenadeId && game.grenadeTracking[data.grenadeId]) {
      delete game.grenadeTracking[data.grenadeId];
    }
  });

  // ── HIT ENEMY ─────────────────────────────────────────────────────
  socket.on('hitEnemy', ({ enemyId, damage, isHeadshot, isGrenade, weaponIndex }) => {
    const game = games[socket.gameId];
    if (!game) return;

    const victim  = game.players[enemyId];
    const shooter = game.players[socket.id];
    if (!victim || !victim.alive || !shooter) return;

    const weaponNames = ['Rifle', 'Heavy', 'Turbo'];
    const weaponName = weaponNames[weaponIndex] || 'Unknown';

    const shooterPos  = shooter.position || { x: 0, y: 0, z: 0 };
    const victimPos   = victim.position  || { x: 0, y: 0, z: 0 };
    
    // HEAD VALIDATION: Verify headshot claim - BERLAKU UNTUK SEMUA SENJATA
    let validatedHeadshot = false;
    if (isHeadshot) {
      // Head position should be at victimPos.y + 1.45
      const headPos = { x: victimPos.x, y: victimPos.y + 1.45, z: victimPos.z };
      const bodyPos = { x: victimPos.x, y: victimPos.y + 0.9, z: victimPos.z };
      
      // Calculate distances from shooter to head and body
      const headDist = Math.sqrt(
        Math.pow(shooterPos.x - headPos.x, 2) +
        Math.pow(shooterPos.y - headPos.y, 2) +
        Math.pow(shooterPos.z - headPos.z, 2)
      );
      const bodyDist = Math.sqrt(
        Math.pow(shooterPos.x - bodyPos.x, 2) +
        Math.pow(shooterPos.y - bodyPos.y, 2) +
        Math.pow(shooterPos.z - bodyPos.z, 2)
      );
      
      // Head should be closer to shooter than body
      if (headDist < bodyDist) {
        validatedHeadshot = true;
        console.log(`[HEADSHOT VALID] ${shooter.username}(${weaponName}) → ${victim.username}: headDist=${headDist.toFixed(2)}, bodyDist=${bodyDist.toFixed(2)}`);
      } else {
        console.log(`[HEADSHOT INVALID] ${shooter.username}(${weaponName}) claimed headshot but head farther than body! headDist=${headDist.toFixed(2)}, bodyDist=${bodyDist.toFixed(2)}`);
        isHeadshot = false; // Override false claim
      }
    }
    
    const targetPoint = isHeadshot ? { x: victimPos.x, y: victimPos.y + 1.45, z: victimPos.z } : { x: victimPos.x, y: victimPos.y + 0.9, z: victimPos.z };

    const collision = game.collisionSystem.checkBulletWallCollision(shooterPos, targetPoint);
    if (collision.hit) {
      const hitDist = Math.sqrt(
        Math.pow(shooterPos.x - collision.intersection.x, 2) +
        Math.pow(shooterPos.y - collision.intersection.y, 2) +
        Math.pow(shooterPos.z - collision.intersection.z, 2)
      );
      const targetDist = Math.sqrt(
        Math.pow(shooterPos.x - targetPoint.x, 2) +
        Math.pow(shooterPos.y - targetPoint.y, 2) +
        Math.pow(shooterPos.z - targetPoint.z, 2)
      );
      if (hitDist < targetDist - 0.5) {
        console.log(`[HIT BLOCKED] ${weaponName} pellet blocked by wall`);
        return;
      }
    }

    const actualDamage = (validatedHeadshot || isGrenade || damage >= 100) ? 100 : (damage || 25);
    victim.hp = Math.max(0, victim.hp - actualDamage);

    io.to(enemyId).emit('playerHit', {
      playerId:   enemyId,
      shooterId:  socket.id,
      damage:     actualDamage,
      isHeadshot: validatedHeadshot,
      weaponIndex: weaponIndex,
    });

    console.log(`[HIT] ${shooter.username}(${weaponName}) → ${victim.username}: dmg=${actualDamage}, hp=${victim.hp}, headshot=${validatedHeadshot}`);

    // Record to replay
    recordReplayEvent(game, 'playerHit', {
      shooterId:  socket.id,
      victimId:   enemyId,
      damage:     actualDamage,
      isHeadshot: validatedHeadshot,
      weaponIndex: weaponIndex,
      weapon:     weaponName,
    });

    if (victim.hp <= 0 && victim.alive) {
      victim.alive = false;
      if (shooter) {
        shooter.kills++;
        console.log(`[KILL] ${shooter.username} killed ${victim.username} with ${weaponName} (kills: ${shooter.kills})`);
      }

      updateReplayPlayerStats(game, enemyId, { deaths: game.replayRecording.players[enemyId]?.deaths !== undefined ? game.replayRecording.players[enemyId].deaths + 1 : 1, alive: false });
      updateReplayPlayerStats(game, socket.id, { kills: shooter.kills });

      // Record to replay
      recordReplayEvent(game, 'playerKilled', {
        victimId:   enemyId,
        shooterId:  socket.id,
        weapon:     weaponName,
        isHeadshot: validatedHeadshot,
      });

      io.to(socket.gameId).emit('playerDied', { playerId: enemyId, shooterId: socket.id, isHeadshot: validatedHeadshot });
      setTimeout(() => {
        if (games[socket.gameId]?.players[enemyId]) {
          respawnPlayerOnServer(games[socket.gameId], enemyId, socket.gameId);
        }
      }, 2_000);
    }
  });

  // ── REQUEST RESPAWN ────────────────────────────────────────────────
  socket.on('requestRespawn', () => {
    const game = games[socket.gameId];
    if (!game || !game.players[socket.id]) return;
    respawnPlayerOnServer(game, socket.id, socket.gameId);
  });

  // ── DISCONNECT ────────────────────────────────────────────────────
  socket.on('disconnect', async () => {
    setUserOnlineStatus(socket.userId, socket.username, false);

    const timeControl = socket.timeControl || 5;
    if (!socket.gameId) {
      await pairing.removeCandidate(socket.id);

      const remaining = await pairing.getCandidatesByTimeControl(timeControl);
      if (remaining.length === 0) {
        const timeoutKey = `timeout_${timeControl}`;
        if (timeControlTimeouts[timeoutKey]) {
          clearTimeout(timeControlTimeouts[timeoutKey]);
          delete timeControlTimeouts[timeoutKey];
        }
      }
    }

    const game = games[socket.gameId];
    if (game?.players[socket.id]) {
      const username = game.players[socket.id].username;
      const userId   = game.players[socket.id].userId;

      if (!game.started && userId) {
        await db.updateUserPoints(userId, 3000);
      }

      delete game.players[socket.id];
      io.to(socket.gameId).emit('playerLeft', { playerId: socket.id });

      const humanCount = Object.values(game.players).filter(p => !p.isBot).length;
      if (humanCount <= 1 && !game.ended) {
        endGame(socket.gameId, game, 'last_standing');
      }
    }

    if (pairingTimeouts[socket.id]) {
      clearTimeout(pairingTimeouts[socket.id]);
      delete pairingTimeouts[socket.id];
    }

    if (socket.userId) {
      const numericId   = Number(socket.userId);
      const connections = lobbyUsers.get(numericId);
      if (connections) {
        connections.delete(socket.id);
        if (connections.size === 0) {
          lobbyUsers.delete(numericId);
          userMeta.delete(numericId);
        } else {
          lobbyUsers.set(numericId, connections);
        }
        broadcastLobbyUsers();
      }
    }
  });

  // ── LOBBY STATS ────────────────────────────────────────────────────
  socket.on('getLobbyStats', async ({ userId }) => {
    try {
      const stats = await db.getUserStats(userId);
      socket.emit('lobbyStats', {
        userId,
        totalGames: stats.total_games,
        totalWins:  stats.total_wins,
        winRate:    stats.total_games > 0
          ? ((stats.total_wins / stats.total_games) * 100).toFixed(1)
          : 0,
        points: stats.points ?? 3000,
      });
    } catch (err) {
      console.error('[LOBBY STATS ERROR]', err);
      socket.emit('lobbyStats', { error: 'Failed to fetch stats' });
    }
  });

  // ── GAME HISTORY ───────────────────────────────────────────────────
  socket.on('getGameHistory', async ({ userId }) => {
    try {
      const history = await db.getUserGameHistory(userId);
      socket.emit('gameHistory', { userId, games: history });
    } catch (err) {
      console.error('[GAME HISTORY ERROR]', err);
      socket.emit('gameHistory', { error: 'Failed to fetch game history', games: [] });
    }
  });
});

// =====================================================================
//  RESPAWN HELPER
// =====================================================================

function respawnPlayerOnServer(game, playerId, gameId) {
  const player = game.players[playerId];
  if (!player) return;

  const spawn     = getRandomSpawn();
  player.position = spawn;
  player.hp       = 100;
  player.alive    = true;

  io.to(playerId).emit('respawnPosition', { position: spawn });
  io.to(gameId).emit('playerUpdated', {
    playerId,
    position:  spawn,
    rotation:  player.rotation,
    hp:        100,
    alive:     true,
    isMoving:  false,
    isJumping: false,
  });
}

// =====================================================================
//  SEEDED RANDOM GENERATOR
// =====================================================================
class SeededRandom {
  constructor(seed) { this.seed = seed; }

  next() {
    this.seed = (this.seed * 9301 + 49297) % 233280;
    return this.seed / 233280;
  }

  nextInt(min, max) {
    return Math.floor(this.next() * (max - min + 1)) + min;
  }

  nextBool(probability = 0.5) {
    return this.next() < probability;
  }
}

// =====================================================================
//  MAP GENERATOR
// =====================================================================
function generateMapData(mapSeed) {
  const rng   = new SeededRandom(mapSeed);
  const boxes = [];

  const zones = [
    { minX: -40, maxX: -10, minZ:  10, maxZ:  35 },
    { minX:  10, maxX:  40, minZ:  10, maxZ:  35 },
    { minX: -40, maxX: -10, minZ: -35, maxZ: -10 },
    { minX:  10, maxX:  40, minZ: -35, maxZ: -10 },
  ];

  let boxCount = 0;
  for (const zone of zones) {
    const clusterCount = rng.nextInt(3, 5);
    for (let i = 0; i < clusterCount; i++) {
      const x        = rng.nextInt(zone.minX, zone.maxX);
      const z        = rng.nextInt(zone.minZ, zone.maxZ);
      const isDouble = rng.nextBool(0.4);
      const type     = rng.nextBool(0.5) ? 'crateA' : 'crateB';

      boxes.push({ x, y: 1, z, w: 3, h: 2, d: 3, type });
      boxCount++;

      if (isDouble && boxCount < 25) {
        boxes.push({ x, y: 3, z, w: 3, h: 2, d: 3, type });
        boxCount++;
      }
    }
  }

  return { seed: mapSeed, boxes };
}

// =====================================================================
//  GAME TIMER + BOT AI
// =====================================================================

function startGame(gameId, game) {
  if (game.started && game.timer) return;
  game.started = true;

  game.timer = setInterval(() => {
    game.remainingSeconds--;
    io.to(gameId).emit('gameTimer', { remainingSeconds: game.remainingSeconds });

    if (game.remainingSeconds <= 0) {
      clearInterval(game.timer);
      if (game.botActionInterval) clearInterval(game.botActionInterval);
      endGame(gameId, game, 'time_up');
    }
  }, 1_000);

  if (Object.keys(game.bots).length === 0) return;

  game.botActionInterval = setInterval(() => {
    const botActions = game.botManager.updateBotActions(game.players);

    for (const botId in botActions) {
      const action    = botActions[botId];
      const botPlayer = game.players[botId];
      const bot       = game.bots[botId];
      if (!bot || !botPlayer) continue;

      if (action.type === 'throw_grenade') {
        io.to(gameId).emit('botThrowGrenade', { botId, pos: botPlayer.position, radius: 50 });

        for (const pid in game.players) {
          const p = game.players[pid];
          if (!p.alive || p.isBot || pid === botId) continue;
          const dx   = p.position.x - botPlayer.position.x;
          const dz   = p.position.z - botPlayer.position.z;
          const dist = Math.sqrt(dx * dx + dz * dz);
          if (dist <= 50) {
            p.hp    = 0;
            p.alive = false;
            io.to(gameId).emit('playerDied', { playerId: pid, shooterId: botId, botKill: true });
          }
        }
        continue;
      }

      if (action.type === 'attack' && action.isDamaging) {
        const target = game.players[action.targetPlayerId];
        if (target?.alive) {
          const dmg  = action.killingBlow ? 100 : (20 + Math.random() * 30);
          target.hp  = Math.max(0, target.hp - dmg);

          io.to(gameId).emit('playerHit', {
            playerId:   action.targetPlayerId,
            shooterId:  botId,
            damage:     Math.floor(dmg),
            isHeadshot: action.killingBlow,
            fromBot:    true,
          });

          if (target.hp <= 0 && target.alive) {
            target.alive = false;
            bot.recordKill?.();
            botPlayer.kills++;
            io.to(gameId).emit('playerDied', { playerId: action.targetPlayerId, shooterId: botId, botKill: true });
            setTimeout(() => {
              if (games[gameId]?.players[action.targetPlayerId]) {
                respawnPlayerOnServer(games[gameId], action.targetPlayerId, gameId);
              }
            }, 2_000);
          }
        }
        continue;
      }

      if ((action.type === 'move_towards' || action.type === 'move') && action.targetPosition) {
        const dx   = action.targetPosition.x - botPlayer.position.x;
        const dz   = action.targetPosition.z - botPlayer.position.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist > 0.5) {
          botPlayer.position.x += (dx / dist) * 0.5;
          botPlayer.position.z += (dz / dist) * 0.5;
          botPlayer.isMoving = true;
        } else {
          botPlayer.isMoving = false;
        }
      }

      io.to(gameId).emit('playerUpdated', {
        playerId:  botId,
        position:  botPlayer.position,
        rotation:  botPlayer.rotation,
        hp:        botPlayer.hp,
        alive:     botPlayer.alive,
        isMoving:  botPlayer.isMoving,
        isJumping: false,
      });
    }
  }, 150);
}

// =====================================================================
//  END GAME + RANKING + POINTS
// =====================================================================

async function endGame(gameId, game, reason) {
  if (game.ended) return;
  game.ended = true;

  clearInterval(game.timer);
  clearInterval(game.botActionInterval);
  game.timer             = null;
  game.botActionInterval = null;

  console.log(`[GAME END] ${gameId} — reason: ${reason}`);

  const rankings = Object.values(game.players)
    .sort((a, b) => b.kills - a.kills)
    .map((p, i) => ({
      username: p.username,
      userId:   p.userId || null,
      kills:    p.kills,
      place:    i === 0 ? 'champion' : (i === 1 ? 'runner_up' : 'participant'),
      rank:     i + 1,
      isBot:    p.isBot || false,
    }));

  const humanRankings = rankings.filter(r => !r.isBot);
  await Promise.all(humanRankings.map(r => registerPlayer(r.username, gameId, r.place)));

  if (!game.isChallenge) {
    const humanCount = game.originalHumanPlayerCount || humanRankings.length;
    
    console.log(`[REWARD CALC] Game: ${gameId}, Human Players: ${humanCount}, Total Rankings: ${rankings.length}`);

    function getRewardPoints(rank, playerCount) {
      // REWARD STRUCTURE (hanya untuk human players, ranked dari kills):
      // 2 player: juara 1 = 4000
      // 3 player: juara 1 = 5000
      // 4 player: juara 1 = 6000
      // 5 player: juara 1 = 7000
      // 6+ player: juara 1 = 8000, juara 2 = 6000, juara 3 = 4000, rest = 0
      
      if (playerCount === 2) {
        return rank === 1 ? 4000 : 0;
      }
      if (playerCount === 3) {
        return rank === 1 ? 5000 : 0;
      }
      if (playerCount === 4) {
        return rank === 1 ? 6000 : 0;
      }
      if (playerCount === 5) {
        return rank === 1 ? 7000 : 0;
      }
      
      // 6+ player: top 3 get rewards
      if (playerCount >= 6) {
        if (rank === 1) return 8000;
        if (rank === 2) return 6000;
        if (rank === 3) return 4000;
        return 0;
      }
      
      // Default fallback (shouldn't happen)
      return 0;
    }

    // Calculate rewards untuk setiap human player
    const rewardInfo = [];
    for (const r of humanRankings) {
      const reward = getRewardPoints(r.rank, humanCount);
      r.rewardPoints = reward;
      rewardInfo.push({ 
        username: r.username, 
        reward: reward, 
        playerCount: humanCount, 
        rank: r.rank 
      });
      console.log(`[REWARD] ${r.username} (Rank ${r.rank}/${humanCount}): +${reward} points`);
    }

    // SINGLE gameEnded emit dengan lengkap info
    io.to(gameId).emit('gameEnded', {
      rankings,
      winner:      rankings[0]?.username || 'Nobody',
      winnerKills: rankings[0]?.kills    || 0,
      hasBots:     rankings.some(r => r.isBot),
      rewardInfo:  rewardInfo,
    });

    // Update player points di database
    const pointPromises = humanRankings
      .filter(r => r.userId && r.rewardPoints > 0)
      .map(async (r) => {
        await db.updateUserPoints(r.userId, r.rewardPoints);
        console.log(`[DB UPDATE] ${r.username}: +${r.rewardPoints} points saved to database`);
      });

    await Promise.all(pointPromises);

    // SAVE REPLAY
    if (game.replayRecording) {
      const replayId = `replay_${gameId}_${Date.now()}`;
      game.replayRecording.endTime = Date.now();
      game.replayRecording.duration = game.replayRecording.endTime - game.replayRecording.startTime;
      game.replayRecording.winner = rankings[0]?.username || 'Nobody';
      game.replayRecording.winnerKills = rankings[0]?.kills || 0;
      game.replayRecording.rankings = rankings;
      
      replays[replayId] = game.replayRecording;
      console.log(`[REPLAY SAVED] ${replayId} — ${game.replayRecording.events.length} events, ${Object.keys(game.replayRecording.players).length} players`);
    }
  } else {
    // Challenge mode - send original gameEnded
    io.to(gameId).emit('gameEnded', {
      rankings,
      winner:      rankings[0]?.username || 'Nobody',
      winnerKills: rankings[0]?.kills    || 0,
      hasBots:     rankings.some(r => r.isBot),
      rewardInfo:  [],
    });
  }

  // Notify players about points update
  await new Promise(resolve => setTimeout(resolve, 100));

  for (const ranking of humanRankings) {
    if (ranking.userId) {
      try {
        const updatedStats = await db.getUserStats(ranking.userId);
        const userConnections = lobbyUsers.get(ranking.userId);
        if (userConnections) {
          for (const socketId of userConnections) {
            const s = io.sockets.sockets.get(socketId);
            if (s) s.emit('pointsUpdated', { points: updatedStats.points ?? 3000 });
          }
        }
      } catch (err) {
        console.error(`[POINT UPDATE ERROR] ${ranking.username}:`, err);
      }
    }
  }

  // Save game results
  if (!game.isChallenge) {
    const savePromises = humanRankings
      .filter(r => r.userId)
      .map(r => db.addGameResult(r.userId, gameId, r.rank));
    await Promise.all(savePromises);
  }

  setTimeout(() => {
    delete games[gameId];
  }, 10_000);
}

// =====================================================================
// FILE EDITOR - AUTHENTICATION & MIDDLEWARE
// =====================================================================

// Middleware to verify JWT token for file editor
const fileEditorAuthMiddleware = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  const accessToken = req.query.access;

  // Check JWT token
  if (token) {
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      req.editorUser = decoded.username;
      return next();
    } catch (err) {
      return res.status(401).json({ success: false, error: 'Invalid token' });
    }
  }

  // Check access token (GET method access)
  if (accessToken) {
    const tokenData = fileEditor.validateAccessToken(accessToken);
    if (tokenData && tokenData.permissions.read) {
      req.editorUser = 'guest';
      req.accessToken = accessToken;
      return next();
    }
    return res.status(401).json({ success: false, error: 'Invalid or expired access token' });
  }

  return res.status(401).json({ success: false, error: 'No authentication provided' });
};

// =====================================================================
// FILE EDITOR - API ROUTES
// =====================================================================

// Serve the editor interface
app.get('/editor', (req, res) => {
  const accessToken = req.query.access;
  
  if (accessToken && fileEditor.validateAccessToken(accessToken)) {
    return res.sendFile(path.join(__dirname, 'editor.html'));
  }
  
  const authToken = req.query.token;
  if (authToken) {
    try {
      jwt.verify(authToken, JWT_SECRET);
      return res.sendFile(path.join(__dirname, 'editor.html'));
    } catch (err) {
      // Fall through to show login page
    }
  }
  
  // If no valid token, redirect or show login
  res.sendFile(path.join(__dirname, 'editor.html'));
});

// SECRET ROUTE - Auto-login to editor without manual login
app.get('/editor/secret', (req, res) => {
  // Generate JWT token for admin automatically
  const token = jwt.sign({ username: 'Golden_Game989' }, JWT_SECRET, { expiresIn: '24h' });
  
  // Redirect to editor with token
  res.redirect(`/editor?token=${token}`);
});

// Generate access token (requires admin authentication)
app.post('/api/file-editor/generate-token', async (req, res) => {
  const { username, password, permissions = {} } = req.body;

  // Simple admin check (can be integrated with your existing auth system)
  if (username !== 'Golden_Game989' || password !== ADMIN_ACCOUNTS['Golden_Game989']) {
    return res.json({ success: false, error: 'Invalid credentials' });
  }

  const tokenData = fileEditor.generateAccessToken(permissions);
  return res.json({
    success: true,
    token: tokenData.token,
    url: `${req.protocol}://${req.get('host')}/editor?access=${tokenData.token}`,
    expiresAt: new Date(tokenData.expiresAt),
    permissions: tokenData.permissions
  });
});

// Login (JWT token generation)
app.post('/api/file-editor/login', (req, res) => {
  const { username, password } = req.body;

  // Validate against admin accounts
  if (!ADMIN_ACCOUNTS[username] || ADMIN_ACCOUNTS[username] !== password) {
    return res.json({ success: false, error: 'Invalid username or password' });
  }

  const token = jwt.sign({ username }, JWT_SECRET, { expiresIn: '24h' });
  return res.json({
    success: true,
    token,
    user: username,
    message: 'Login successful'
  });
});

// Get current user info
app.get('/api/file-editor/user', fileEditorAuthMiddleware, (req, res) => {
  res.json({ success: true, user: req.editorUser });
});

// List files in a directory
app.get('/api/file-editor/list', fileEditorAuthMiddleware, (req, res) => {
  const dirPath = req.query.path || '';
  const result = fileEditor.listFiles(dirPath);
  res.json(result);
});

// Read a file
app.get('/api/file-editor/read', fileEditorAuthMiddleware, (req, res) => {
  const filePath = req.query.path;
  if (!filePath) {
    return res.json({ success: false, error: 'No file path provided' });
  }

  // Check write permissions if using access token
  if (req.accessToken && !fileEditor.validateAccessToken(req.accessToken).permissions.read) {
    return res.status(403).json({ success: false, error: 'Read access denied' });
  }

  const result = fileEditor.readFile(filePath);
  res.json(result);
});

// Write/Save a file
app.post('/api/file-editor/write', fileEditorAuthMiddleware, (req, res) => {
  const { path: filePath, content } = req.body;

  if (!filePath || content === undefined) {
    return res.json({ success: false, error: 'File path and content required' });
  }

  // Check write permissions
  if (req.accessToken) {
    const tokenData = fileEditor.validateAccessToken(req.accessToken);
    if (!tokenData || !tokenData.permissions.write) {
      return res.status(403).json({ success: false, error: 'Write access denied' });
    }
  }

  const result = fileEditor.writeFile(filePath, content);
  
  // Broadcast change to connected clients via Socket.IO
  io.emit('fileChanged', { path: filePath, type: 'write', timestamp: Date.now() });
  
  res.json(result);
});

// Create a new file
app.post('/api/file-editor/create', fileEditorAuthMiddleware, (req, res) => {
  const { path: filePath, content = '' } = req.body;

  if (!filePath) {
    return res.json({ success: false, error: 'File path required' });
  }

  // Check write permissions
  if (req.accessToken) {
    const tokenData = fileEditor.validateAccessToken(req.accessToken);
    if (!tokenData || !tokenData.permissions.write) {
      return res.status(403).json({ success: false, error: 'Write access denied' });
    }
  }

  const result = fileEditor.createFile(filePath, content);
  
  if (result.success) {
    io.emit('fileChanged', { path: filePath, type: 'create', timestamp: Date.now() });
  }
  
  res.json(result);
});

// Delete a file
app.delete('/api/file-editor/delete', fileEditorAuthMiddleware, (req, res) => {
  const filePath = req.query.path;

  if (!filePath) {
    return res.json({ success: false, error: 'No file path provided' });
  }

  // Check delete permissions
  if (req.accessToken) {
    const tokenData = fileEditor.validateAccessToken(req.accessToken);
    if (!tokenData || !tokenData.permissions.delete) {
      return res.status(403).json({ success: false, error: 'Delete access denied' });
    }
  }

  const result = fileEditor.deleteFile(filePath);
  
  if (result.success) {
    io.emit('fileChanged', { path: filePath, type: 'delete', timestamp: Date.now() });
  }
  
  res.json(result);
});

// Rename a file
app.post('/api/file-editor/rename', fileEditorAuthMiddleware, (req, res) => {
  const { oldPath, newPath } = req.body;

  if (!oldPath || !newPath) {
    return res.json({ success: false, error: 'Old path and new path required' });
  }

  // Check write permissions
  if (req.accessToken) {
    const tokenData = fileEditor.validateAccessToken(req.accessToken);
    if (!tokenData || !tokenData.permissions.write) {
      return res.status(403).json({ success: false, error: 'Write access denied' });
    }
  }

  const result = fileEditor.renameFile(oldPath, newPath);
  
  if (result.success) {
    io.emit('fileChanged', { oldPath, newPath, type: 'rename', timestamp: Date.now() });
  }
  
  res.json(result);
});

// Get file stats
app.get('/api/file-editor/stats', fileEditorAuthMiddleware, (req, res) => {
  const filePath = req.query.path;

  if (!filePath) {
    return res.json({ success: false, error: 'No file path provided' });
  }

  const result = fileEditor.getFileStats(filePath);
  res.json(result);
});

// Restart server
app.post('/api/file-editor/restart', fileEditorAuthMiddleware, (req, res) => {
  // Only allow admin
  if (req.editorUser !== 'Golden_Game989') {
    return res.status(403).json({ success: false, error: 'Admin access required' });
  }

  res.json({ success: true, message: 'Server restarting...' });

  // Restart after response is sent
  setTimeout(() => {
    console.log('[EDITOR] Server restart triggered by admin');
    
    // Update mtime dari server.js untuk trigger nodemon
    const serverPath = path.join(__dirname, 'server.js');
    const now = new Date();
    fs.utimesSync(serverPath, now, now);
    
    console.log('[EDITOR] File timestamp updated, triggering nodemon...');
  }, 300);
});

// ════════════════════════════════════════════════════════════════════
// PAGE ROUTES (CATCH-ALL - MUST BE LAST)
// ════════════════════════════════════════════════════════════════════

app.get('/*', (req, res) => {
  if (req.path.includes('.')) return res.status(404).send('File not found');
  res.sendFile(path.join(__dirname, 'index.html'));
});

// =====================================================================
//  START SERVER
// =====================================================================

const PORT = process.env.PORT || 6767;

Promise.all([db.initDB(), pairing.initPairingDB()])
  .then(() => {
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`[SERVER] Running on port ${PORT}`);

      setInterval(() => {
        pairing.clearOldCandidates(3600).catch(err => console.error('[CLEANUP ERROR]', err));
      }, 600_000);
    });
  })
  .catch((err) => {
    console.error('[FATAL] Failed to initialize databases:', err);
    process.exit(1);
  });