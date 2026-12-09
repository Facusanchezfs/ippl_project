const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const path = require('path');
const fs = require('fs');
const { globalLimiter, writeLimiter } = require('./middleware/rateLimiter');
const requestLogger = require('./middleware/requestLogger');
const errorLogger = require('./middleware/errorLogger');
const logger = require('./utils/logger');
const appointmentsRouter = require('./routes/appointments');
const usersRouter = require('./routes/users');
const uploadRouter = require('./routes/upload');
const postsRouter = require('./routes/posts');
const professionalsRouter = require('./routes/professionals');
const messagesRouter = require('./routes/messageRoutes');
const statsRoutes = require('./routes/stats');
const contentRoutes = require('./routes/content');
const statusRequestsRoutes = require('./routes/statusRequests');
const frequencyRequestsRoutes = require('./routes/frequencyRequests');
const vacationRequestsRoutes = require('./routes/vacationRequests');
const medicalHistoryRouter = require('./routes/medicalHistory');
const activitiesRouter = require('./routes/activities');
const paymentsRouter = require('./routes/payments');
const derivationsRouter = require('./routes/derivations');
const reportsRouter = require('./routes/reports');
const recurringAppointmentsRouter = require('./routes/recurringAppointments');
const adminRecurringAppointmentsRouter = require('./routes/adminRecurringAppointments');
const adminPatientsRouter = require('./routes/adminPatients');
const appointmentCancellationRequestsRouter = require('./routes/appointmentCancellationRequests');
const financialReconcileRouter = require('./routes/financialReconcile');
require('./jobs/recurringAppointmentsCron');
const { getCronHealth } = require('./services/cronHealthService');

const app = express();

app.set('trust proxy', 1);

const isProduction = process.env.NODE_ENV === 'production';

app.use(helmet({
	contentSecurityPolicy: isProduction ? {
		directives: {
			defaultSrc: ["'self'"],
			scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
			styleSrc: ["'self'", "'unsafe-inline'"],
			imgSrc: ["'self'", "data:", "blob:", "*"],
			mediaSrc: ["'self'", "blob:", "https://ippl.com.ar", "https://www.ippl.com.ar", "http://45.227.162.189:5000"], // TEMP: acceso por IP sin HTTPS
			fontSrc: ["'self'", "data:"],
			connectSrc: ["*"],
			frameSrc: ["'self'", "https://www.google.com", "https://www.youtube.com"],
			objectSrc: ["'none'"],
			baseUri: ["'self'"],
			formAction: ["'self'"],
			frameAncestors: ["'none'"],
			upgradeInsecureRequests: null, // TEMP: acceso por IP sin HTTPS (original: [])
		},
	} : {
		directives: {
			defaultSrc: ["'self'"],
			scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
			styleSrc: ["'self'", "'unsafe-inline'"],
			imgSrc: ["'self'", "data:", "blob:", "*"],
			mediaSrc: ["'self'", "blob:"],
			fontSrc: ["'self'", "data:"],
			connectSrc: ["*"],
			frameSrc: ["'self'", "https://www.google.com", "https://www.youtube.com"],
			objectSrc: ["'none'"],
			baseUri: ["'self'"],
			formAction: ["'self'"],
			frameAncestors: ["'none'"],
			upgradeInsecureRequests: null,
		},
	},
	// TEMP: acceso por IP sin HTTPS. Original:
	// strictTransportSecurity: isProduction ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
	// crossOriginOpenerPolicy: isProduction ? { policy: "same-origin" } : false,
	strictTransportSecurity: false,
	crossOriginOpenerPolicy: false,
	crossOriginResourcePolicy: false,
	noSniff: true,
	frameguard: {
		action: 'deny'
	},
	hidePoweredBy: true,
	xssFilter: true,
}));

app.use(express.static(path.join(__dirname, '../../public')));

const allowedOrigins = [
	'http://localhost:5173',
	'https://www.ippl.com.ar',
	'http://45.227.162.189:5000' // TEMP: acceso por IP sin HTTPS
];

app.use(cors({
	origin: (origin, callback) => {
		if (!origin) return callback(null, true);
		if (allowedOrigins.includes(origin)) {
			return callback(null, true);
		}
		return callback(new Error('Origin not allowed by CORS'));
	},
	credentials: true,
	methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
	allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(express.json());

app.use(requestLogger);

app.use('/api', globalLimiter);

app.use('/api', writeLimiter);

const uploadsDir = path.join(__dirname, '..', 'uploads');
const audioUploadsDir = path.join(uploadsDir, 'audios');
const postsUploadsDir = path.join(uploadsDir, 'posts');
const carouselUploadsDir = path.join(uploadsDir, 'carousel');
const imagesUploadsDir = path.join(uploadsDir, 'images');

[uploadsDir, audioUploadsDir, postsUploadsDir, carouselUploadsDir, imagesUploadsDir].forEach(dir => {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    logger.info(`Created directory: ${dir}`);
  }
});

app.use('/uploads', (req, res, next) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  } else if (!origin) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  
  if (req.path.match(/\.(webm|ogg|mp3|wav)$/)) {
    const extension = path.extname(req.path).toLowerCase();
    const mimeTypes = {
      '.webm': 'audio/webm',
      '.ogg': 'audio/ogg',
      '.mp3': 'audio/mpeg',
      '.wav': 'audio/wav'
    };
    
    res.setHeader('Content-Type', mimeTypes[extension]);
    res.setHeader('Accept-Ranges', 'bytes');
  }
  
  if (req.path.match(/\.(jpg|jpeg|png|gif|webp|svg)$/i)) {
    const extension = path.extname(req.path).toLowerCase();
    const mimeTypes = {
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.svg': 'image/svg+xml'
    };
    
    if (mimeTypes[extension]) {
      res.setHeader('Content-Type', mimeTypes[extension]);
    }
    res.setHeader('Cache-Control', 'public, max-age=31536000');
  }
  
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  
  next();
}, express.static(path.join(__dirname, '..', 'uploads'), {
  setHeaders: (res, filePath) => {
    const extension = path.extname(filePath).toLowerCase();
    
    const audioMimeTypes = {
      '.webm': 'audio/webm',
      '.ogg': 'audio/ogg',
      '.mp3': 'audio/mpeg',
      '.wav': 'audio/wav'
    };
    
    const imageMimeTypes = {
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.svg': 'image/svg+xml'
    };
    
    if (audioMimeTypes[extension]) {
      res.setHeader('Content-Type', audioMimeTypes[extension]);
      res.setHeader('Accept-Ranges', 'bytes');
    } else if (imageMimeTypes[extension]) {
      res.setHeader('Content-Type', imageMimeTypes[extension]);
      res.setHeader('Cache-Control', 'public, max-age=31536000');
    }
  }
}));

app.use('/api/appointments', appointmentsRouter);
app.use('/api/users', usersRouter);
app.use('/api/upload', uploadRouter);
app.use('/api/posts', postsRouter);
app.use('/api/professionals', professionalsRouter);
app.use('/api/messages', messagesRouter);
app.use('/api/stats', statsRoutes);
app.use('/api/content', contentRoutes);
app.use('/api/status-requests', statusRequestsRoutes);
app.use('/api/frequency-requests', frequencyRequestsRoutes);
app.use('/api/vacation-requests', vacationRequestsRoutes);
app.use('/api/medical-history', medicalHistoryRouter);
app.use('/api/activities', activitiesRouter);
app.use('/api/payments', paymentsRouter);
app.use('/api/derivations', derivationsRouter);
app.use('/api/admin/reports', reportsRouter);
app.use('/api/recurring-appointments', recurringAppointmentsRouter);
app.use('/api/admin/recurring-appointments', adminRecurringAppointmentsRouter);
app.use('/api/admin/patients', adminPatientsRouter);
app.use('/api/appointment-cancellation-requests', appointmentCancellationRequestsRouter);
app.use('/api/financial/reconcile-saldos', financialReconcileRouter);

app.get('/health', (req, res) => {
  const cron = getCronHealth();
  const staleMs = cron.updatedAt ? Date.now() - new Date(cron.updatedAt).getTime() : null;
  const isStale = staleMs != null && staleMs > 1000 * 60 * 20;

  return res.json({
    status: isStale ? 'warn' : cron.status,
    service: 'ippl-backend',
    uptimeSeconds: Math.floor(process.uptime()),
    updatedAt: cron.updatedAt,
    stale: isStale,
  });
});

app.get('/health/cron', (req, res) => {
  const cron = getCronHealth();
  const staleMs = cron.updatedAt ? Date.now() - new Date(cron.updatedAt).getTime() : null;

  return res.json({
    ...cron,
    stale: staleMs != null && staleMs > 1000 * 60 * 20,
    staleMs,
    uptimeSeconds: Math.floor(process.uptime()),
  });
});

app.use(errorLogger);

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  res.status(500).json({ 
    message: 'Error interno del servidor',
    error: process.env.NODE_ENV === 'development' ? err.message : undefined
  });
});

module.exports = app; 