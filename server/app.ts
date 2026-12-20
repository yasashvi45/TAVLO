import fs from 'fs';
import path from 'path';
import express, {type Express} from 'express';
import apiRouter from './routes/index.ts';
import {errorHandler} from './middleware/errorHandler.ts';

export interface CreateApiAppOptions {
  enableLocalUploads?: boolean;
  attachErrorHandler?: boolean;
}

export function createApiApp(options: CreateApiAppOptions = {}): Express {
  const {enableLocalUploads = false, attachErrorHandler = false} = options;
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

  if (enableLocalUploads) {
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
  }

  app.use('/api', apiRouter);

  if (attachErrorHandler) {
    app.use(errorHandler);
  }

  return app;
}
