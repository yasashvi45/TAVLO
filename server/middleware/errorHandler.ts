import type {NextFunction, Request, Response} from 'express';
import {DatabaseNotConfiguredError} from '../config/db.ts';
import {PickupSecretNotConfiguredError} from '../utils/crypto.ts';

export class ApiError extends Error {
  statusCode: number;
  code: string;

  constructor(statusCode: number, message: string, code = 'API_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function apiNotFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({
    error: 'API endpoint not found.',
    code: 'NOT_FOUND',
  });
}

function getPgErrorDetails(err: unknown): {code: string | null; message: string} {
  if (typeof err === 'object' && err !== null) {
    const code = 'code' in err && typeof err.code === 'string' ? err.code : null;
    const message = 'message' in err && typeof err.message === 'string' ? err.message : '';
    return {code, message};
  }
  return {code: null, message: ''};
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof ApiError) {
    res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
    return;
  }

  if (err instanceof DatabaseNotConfiguredError) {
    res.status(503).json({
      error: 'PostgreSQL database is not configured yet.',
      code: 'DATABASE_NOT_CONFIGURED',
    });
    return;
  }

  if (err instanceof PickupSecretNotConfiguredError) {
    res.status(503).json({
      error: err.message,
      code: 'PICKUP_SECRET_NOT_CONFIGURED',
    });
    return;
  }

  const {code: errCode, message: errMessage} = getPgErrorDetails(err);
  if (errCode === 'ENOENT' || (typeof err === 'object' && err !== null && 'statusCode' in err && err.statusCode === 404)) {
    res.status(404).json({
      error: 'Requested resource was not found.',
      code: 'NOT_FOUND',
    });
    return;
  }

  const pgCode = errCode;
  const pgMessage = errMessage;
  if (pgCode) {
    console.error('[TAVLO Database Error]', pgCode);
    if (pgCode === '42P01') {
      res.status(503).json({
        error: 'Database schema is not initialized yet. Approve and run the Neon database migration before creating or accessing accounts.',
        code: 'DATABASE_SCHEMA_NOT_INITIALIZED',
      });
      return;
    }
    if (pgCode === '23505') {
      res.status(409).json({
        error: 'A record with this unique value already exists.',
        code: 'DUPLICATE_RECORD',
      });
      return;
    }
    if (pgCode === '42501') {
      const isSystemPrivilegeError = /permission denied|must be owner/i.test(pgMessage);
      res.status(403).json({
        error:
          !isSystemPrivilegeError && pgMessage
            ? pgMessage
            : 'Action is not permitted by database authorization rules.',
        code: 'FORBIDDEN_DB_POLICY',
      });
      return;
    }
    if (pgCode === '23503' || pgCode === '22P02' || pgCode === '23502' || pgCode === '23514') {
      res.status(400).json({
        error: 'Invalid or out-of-range database input.',
        code: 'INVALID_DATABASE_INPUT',
      });
      return;
    }
    res.status(503).json({
      error: 'A database operation failed.',
      code: 'DATABASE_ERROR',
    });
    return;
  }

  console.error('[TAVLO Server Error]', err instanceof Error ? err.message : 'Unknown error');
  res.status(500).json({
    error: 'An unexpected server error occurred.',
    code: 'INTERNAL_SERVER_ERROR',
  });
}
