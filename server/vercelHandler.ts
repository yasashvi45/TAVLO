import {createApiApp} from './app.ts';

const app = createApiApp({
  enableLocalUploads: false,
  attachErrorHandler: true,
});

export default app;
