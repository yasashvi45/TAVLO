import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import express from 'express';
import {envConfig} from './server/config/env.ts';
import {applyIncrementalMigrations} from './server/db/migrate.ts';
import {ensureLaunchDataSeeded} from './server/services/rajaLaunchSeedService.ts';
import apiRouter from './server/routes/index.ts';
import {errorHandler} from './server/middleware/errorHandler.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer(): Promise<void> {
  try {
    await applyIncrementalMigrations();
    await ensureLaunchDataSeeded();
  } catch (err) {
    console.error(
      '[TAVLO] Incremental migration check warning:',
      err instanceof Error ? err.message : err,
    );
  }

  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=()');
    next();
  });
  app.use(express.json({limit: '8mb'}));
  app.use(express.urlencoded({extended: true, limit: '2mb'}));

  const uploadsDir = path.resolve(process.cwd(), 'uploads');
  fs.mkdirSync(uploadsDir, {recursive: true});
  app.use(
    '/uploads',
    express.static(uploadsDir, {
      index: false,
      fallthrough: false,
      setHeaders: (res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
      },
    }),
  );

  // REST API routes
  app.use('/api', apiRouter);

  if (!envConfig.isProduction) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, {index: false}));

    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(500).send('Production build not found. Run "npm run build" first.');
      }
    });
  }

  app.use(errorHandler);

  app.listen(envConfig.port, '0.0.0.0', () => {
    console.log(`[TAVLO] Server running on http://localhost:${envConfig.port}`);
  });
}

startServer().catch((err) => {
  console.error('[TAVLO] Failed to start server:', err);
  process.exit(1);
});
