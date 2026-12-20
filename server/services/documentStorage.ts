import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type {Response} from 'express';
import {
  envConfig,
  getActivePrivateStorageMode,
  getActivePublicStorageMode,
} from '../config/env.ts';
import {ApiError} from '../middleware/errorHandler.ts';

const PUBLIC_UPLOADS_ROOT = path.resolve(process.cwd(), 'uploads');
const PRIVATE_DOCS_ROOT = path.resolve(process.cwd(), 'private_uploads', 'verification_docs');
const PRIVATE_SUPPORT_ROOT = path.resolve(process.cwd(), 'private_uploads', 'support_attachments');

const MAX_DOC_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_FOOD_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB
const VERCEL_BLOB_API_BASE = 'https://blob.vercel-storage.com';
const BLOB_KEY_PREFIX = 'blob:';

const ALLOWED_DOC_MIMES = new Map<string, string>([
  ['application/pdf', 'pdf'],
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

const ALLOWED_IMAGE_MIMES = new Map<string, string>([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

export interface StoredFileMeta {
  storageKey: string;
  mimeType: string;
  fileSizeBytes: number;
  originalFilename: string;
}

export function matchesMagicBytes(mimeType: string, buffer: Buffer): boolean {
  if (mimeType === 'application/pdf') {
    return buffer.subarray(0, 4).toString('ascii') === '%PDF';
  }
  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8;
  }
  if (mimeType === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    );
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

export function sanitizeOriginalFilename(rawName: unknown): string {
  const base = path.basename(String(rawName || 'verification-document'));
  const clean = base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  return clean || 'verification-document';
}

function sanitizeKeySegment(segment: string): string {
  const clean = String(segment || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!clean || clean.includes('..')) {
    throw new ApiError(400, 'Invalid storage path segment.', 'INVALID_STORAGE_PATH');
  }
  return clean;
}

function parseValidatedDataUrl(params: {
  dataUrl: string;
  allowedMimes: Map<string, string>;
  maxBytes: number;
  formatError: {message: string; code: string};
  sizeError: {message: string; code: string};
  bytesError: {message: string; code: string};
}): {mimeType: string; ext: string; buffer: Buffer} {
  const mimePattern = Array.from(params.allowedMimes.keys())
    .map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const regex = new RegExp(`^data:(${mimePattern});base64,([A-Za-z0-9+/=]+)$`);
  const match = params.dataUrl.match(regex);
  if (!match) {
    throw new ApiError(400, params.formatError.message, params.formatError.code);
  }

  const mimeType = match[1];
  const ext = params.allowedMimes.get(mimeType);
  if (!ext) {
    throw new ApiError(400, params.formatError.message, params.formatError.code);
  }

  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > params.maxBytes) {
    throw new ApiError(400, params.sizeError.message, params.sizeError.code);
  }

  if (!matchesMagicBytes(mimeType, buffer)) {
    throw new ApiError(400, params.bytesError.message, params.bytesError.code);
  }

  return {mimeType, ext, buffer};
}

function ensurePublicStorageConfiguredError(): ApiError {
  return new ApiError(
    503,
    'Public image storage is not configured for this serverless deployment. Set PUBLIC_BLOB_READ_WRITE_TOKEN (or BLOB_READ_WRITE_TOKEN) in Vercel environment variables.',
    'STORAGE_NOT_CONFIGURED',
  );
}

function ensurePrivateStorageConfiguredError(): ApiError {
  return new ApiError(
    503,
    'Private document storage is not configured for this serverless deployment. Set PRIVATE_BLOB_READ_WRITE_TOKEN backed by a Vercel Blob private store.',
    'PRIVATE_STORAGE_NOT_CONFIGURED',
  );
}

function isPublicVercelBlobUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.endsWith('.blob.vercel-storage.com') &&
      !parsed.hostname.includes('.private.blob.vercel-storage.com')
    );
  } catch {
    return false;
  }
}

function isPrivateVercelBlobUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.endsWith('.private.blob.vercel-storage.com')
    );
  } catch {
    return false;
  }
}

async function putVercelBlob(params: {
  tier: 'public' | 'private';
  objectPath: string;
  buffer: Buffer;
  mimeType: string;
  cacheControlMaxAge?: number;
}): Promise<{url: string}> {
  const isPrivate = params.tier === 'private';
  const token = isPrivate
    ? envConfig.privateBlobReadWriteToken
    : envConfig.publicBlobReadWriteToken;

  if (!token) {
    throw isPrivate
      ? ensurePrivateStorageConfiguredError()
      : ensurePublicStorageConfiguredError();
  }

  const encodedPath = params.objectPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');

  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    'content-type': params.mimeType,
    'x-api-version': '7',
    'x-vercel-blob-access': isPrivate ? 'private' : 'public',
    'x-add-random-suffix': '1',
    'x-cache-control-max-age': String(isPrivate ? 0 : (params.cacheControlMaxAge ?? 31536000)),
  };

  const response = await fetch(`${VERCEL_BLOB_API_BASE}/${encodedPath}`, {
    method: 'PUT',
    headers,
    body: new Uint8Array(params.buffer),
  });

  if (!response.ok) {
    console.error(`[TAVLO Storage Error] ${params.tier} Blob upload failed with status`, response.status);
    throw new ApiError(502, 'Unable to store uploaded file in object storage.', 'STORAGE_UPLOAD_FAILED');
  }

  const payload = (await response.json()) as {url?: string};
  const url = payload?.url || '';

  if (isPrivate) {
    // Reject public store URLs so sensitive documents are never stored in a public bucket
    if (!isPrivateVercelBlobUrl(url)) {
      await deleteVercelBlob(url, 'public').catch(() => undefined);
      console.error('[TAVLO Storage Error] Private upload did not target a *.private.blob.vercel-storage.com store.');
      throw new ApiError(
        502,
        'PRIVATE_BLOB_READ_WRITE_TOKEN must point to a Vercel Blob private store.',
        'INVALID_PRIVATE_STORAGE_TARGET',
      );
    }
    return {url};
  }

  if (!isPublicVercelBlobUrl(url)) {
    throw new ApiError(502, 'Public image storage returned an invalid file URL.', 'STORAGE_UPLOAD_FAILED');
  }

  return {url};
}

async function deleteVercelBlob(rawUrl: string, tier: 'public' | 'private'): Promise<void> {
  const isPrivate = tier === 'private';
  const token = isPrivate
    ? envConfig.privateBlobReadWriteToken
    : envConfig.publicBlobReadWriteToken;
  const validUrl = isPrivate ? isPrivateVercelBlobUrl(rawUrl) : isPublicVercelBlobUrl(rawUrl);

  if (!token || !validUrl) {
    return;
  }

  await fetch(`${VERCEL_BLOB_API_BASE}/delete`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-api-version': '7',
    },
    body: JSON.stringify({urls: [rawUrl]}),
  });
}

function writeLocalPrivateFile(params: {
  rootDir: string;
  folderId: string;
  ext: string;
  buffer: Buffer;
}): string {
  const safeFolder = sanitizeKeySegment(params.folderId);
  fs.mkdirSync(params.rootDir, {recursive: true});
  const folderDir = path.resolve(params.rootDir, safeFolder);
  if (!folderDir.startsWith(params.rootDir + path.sep)) {
    throw new ApiError(400, 'Invalid storage path.', 'INVALID_STORAGE_PATH');
  }
  fs.mkdirSync(folderDir, {recursive: true});

  const fileName = `${crypto.randomUUID()}.${params.ext}`;
  const storageKey = `${safeFolder}/${fileName}`;
  const targetPath = path.resolve(params.rootDir, storageKey);
  if (!targetPath.startsWith(folderDir + path.sep)) {
    throw new ApiError(400, 'Invalid storage path.', 'INVALID_STORAGE_PATH');
  }

  fs.writeFileSync(targetPath, params.buffer);
  return storageKey;
}

function resolveLocalPath(
  rootDir: string,
  storageKey: string,
  missingCode: string,
  missingMessage: string,
): string {
  if (!storageKey || storageKey.includes('..') || path.isAbsolute(storageKey)) {
    throw new ApiError(400, 'Invalid storage key.', 'INVALID_STORAGE_PATH');
  }
  const resolved = path.resolve(rootDir, storageKey);
  if (!resolved.startsWith(rootDir + path.sep)) {
    throw new ApiError(400, 'Invalid storage path.', 'INVALID_STORAGE_PATH');
  }
  if (!fs.existsSync(resolved)) {
    throw new ApiError(404, missingMessage, missingCode);
  }
  return resolved;
}

export async function storePublicFoodImage(params: {
  dataUrl: string;
  prefix?: string;
}): Promise<{imageUrl: string}> {
  const parsed = parseValidatedDataUrl({
    dataUrl: params.dataUrl,
    allowedMimes: ALLOWED_IMAGE_MIMES,
    maxBytes: MAX_FOOD_IMAGE_BYTES,
    formatError: {
      message: 'Upload must be a valid JPEG, PNG, or WebP image.',
      code: 'INVALID_IMAGE_FILE',
    },
    sizeError: {
      message: 'Image size must be under 2 MB.',
      code: 'IMAGE_TOO_LARGE',
    },
    bytesError: {
      message: 'Image content does not match declared file format.',
      code: 'INVALID_IMAGE_BYTES',
    },
  });

  const mode = getActivePublicStorageMode();
  const safePrefix = params.prefix ? `${sanitizeKeySegment(params.prefix)}-` : '';
  const filename = `${safePrefix}${crypto.randomUUID()}.${parsed.ext}`;

  if (mode === 'vercel-blob') {
    const uploaded = await putVercelBlob({
      tier: 'public',
      objectPath: `food-images/${filename}`,
      buffer: parsed.buffer,
      mimeType: parsed.mimeType,
      cacheControlMaxAge: 31536000,
    });
    return {imageUrl: uploaded.url};
  }

  if (mode === 'unconfigured') {
    throw ensurePublicStorageConfiguredError();
  }

  fs.mkdirSync(PUBLIC_UPLOADS_ROOT, {recursive: true});
  const targetPath = path.resolve(PUBLIC_UPLOADS_ROOT, filename);
  if (!targetPath.startsWith(PUBLIC_UPLOADS_ROOT + path.sep)) {
    throw new ApiError(400, 'Invalid upload path.', 'INVALID_PATH');
  }
  fs.writeFileSync(targetPath, parsed.buffer);
  return {imageUrl: `/uploads/${filename}`};
}

export async function storePrivateVerificationDocument(params: {
  businessId: string;
  dataUrl: string;
  originalFilename?: string;
}): Promise<StoredFileMeta> {
  const parsed = parseValidatedDataUrl({
    dataUrl: params.dataUrl,
    allowedMimes: ALLOWED_DOC_MIMES,
    maxBytes: MAX_DOC_BYTES,
    formatError: {
      message: 'Verification document must be a valid PDF, JPEG, PNG, or WebP file.',
      code: 'INVALID_DOCUMENT_FORMAT',
    },
    sizeError: {
      message: 'Document size must be under 5 MB.',
      code: 'DOCUMENT_TOO_LARGE',
    },
    bytesError: {
      message: 'Uploaded file signature does not match the declared PDF or image type.',
      code: 'INVALID_DOCUMENT_BYTES',
    },
  });

  const mode = getActivePrivateStorageMode();
  let storageKey: string;

  if (mode === 'vercel-blob') {
    const safeBiz = sanitizeKeySegment(params.businessId);
    const uploaded = await putVercelBlob({
      tier: 'private',
      objectPath: `verification-docs/${safeBiz}/${crypto.randomUUID()}.${parsed.ext}`,
      buffer: parsed.buffer,
      mimeType: parsed.mimeType,
      cacheControlMaxAge: 0,
    });
    storageKey = `${BLOB_KEY_PREFIX}${uploaded.url}`;
  } else if (mode === 'local') {
    storageKey = writeLocalPrivateFile({
      rootDir: PRIVATE_DOCS_ROOT,
      folderId: params.businessId,
      ext: parsed.ext,
      buffer: parsed.buffer,
    });
  } else {
    throw ensurePrivateStorageConfiguredError();
  }

  return {
    storageKey,
    mimeType: parsed.mimeType,
    fileSizeBytes: parsed.buffer.length,
    originalFilename: sanitizeOriginalFilename(params.originalFilename),
  };
}

export async function storePrivateSupportAttachment(params: {
  ticketId: string;
  dataUrl: string;
  originalFilename?: string;
}): Promise<StoredFileMeta> {
  const parsed = parseValidatedDataUrl({
    dataUrl: params.dataUrl,
    allowedMimes: ALLOWED_DOC_MIMES,
    maxBytes: MAX_DOC_BYTES,
    formatError: {
      message: 'Support attachment must be a valid PDF, JPEG, PNG, or WebP file.',
      code: 'INVALID_ATTACHMENT_FORMAT',
    },
    sizeError: {
      message: 'Attachment size must be under 5 MB.',
      code: 'ATTACHMENT_TOO_LARGE',
    },
    bytesError: {
      message: 'Attachment file signature does not match the declared PDF or image type.',
      code: 'INVALID_ATTACHMENT_BYTES',
    },
  });

  const mode = getActivePrivateStorageMode();
  let storageKey: string;

  if (mode === 'vercel-blob') {
    const safeTicket = sanitizeKeySegment(params.ticketId);
    const uploaded = await putVercelBlob({
      tier: 'private',
      objectPath: `support-attachments/${safeTicket}/${crypto.randomUUID()}.${parsed.ext}`,
      buffer: parsed.buffer,
      mimeType: parsed.mimeType,
      cacheControlMaxAge: 0,
    });
    storageKey = `${BLOB_KEY_PREFIX}${uploaded.url}`;
  } else if (mode === 'local') {
    storageKey = writeLocalPrivateFile({
      rootDir: PRIVATE_SUPPORT_ROOT,
      folderId: params.ticketId,
      ext: parsed.ext,
      buffer: parsed.buffer,
    });
  } else {
    throw ensurePrivateStorageConfiguredError();
  }

  return {
    storageKey,
    mimeType: parsed.mimeType,
    fileSizeBytes: parsed.buffer.length,
    originalFilename: sanitizeOriginalFilename(params.originalFilename || 'support-attachment'),
  };
}

export function resolvePrivateDocumentPath(storageKey: string): string {
  return resolveLocalPath(
    PRIVATE_DOCS_ROOT,
    storageKey,
    'DOCUMENT_FILE_MISSING',
    'Verification document file not found on storage.',
  );
}

export function resolvePrivateSupportAttachmentPath(storageKey: string): string {
  return resolveLocalPath(
    PRIVATE_SUPPORT_ROOT,
    storageKey,
    'ATTACHMENT_FILE_MISSING',
    'Support attachment file not found on storage.',
  );
}

export async function sendStoredPrivateFile(
  res: Response,
  params: {
    storageKey: string;
    mimeType: string;
    originalFilename: string;
    kind: 'verification_doc' | 'support_attachment';
  },
): Promise<void> {
  const safeFilename = sanitizeOriginalFilename(params.originalFilename);
  res.setHeader('Content-Type', params.mimeType);
  res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (params.storageKey.startsWith(BLOB_KEY_PREFIX)) {
    const rawUrl = params.storageKey.slice(BLOB_KEY_PREFIX.length);
    if (!isPrivateVercelBlobUrl(rawUrl)) {
      throw new ApiError(400, 'Invalid private storage reference.', 'INVALID_STORAGE_PATH');
    }
    if (!envConfig.privateBlobReadWriteToken) {
      throw ensurePrivateStorageConfiguredError();
    }

    const upstream = await fetch(rawUrl, {
      headers: {
        authorization: `Bearer ${envConfig.privateBlobReadWriteToken}`,
      },
      cache: 'no-store',
    });

    if (upstream.status === 404) {
      throw new ApiError(
        404,
        params.kind === 'verification_doc'
          ? 'Verification document file not found on storage.'
          : 'Support attachment file not found on storage.',
        params.kind === 'verification_doc' ? 'DOCUMENT_FILE_MISSING' : 'ATTACHMENT_FILE_MISSING',
      );
    }
    if (!upstream.ok) {
      throw new ApiError(502, 'Unable to read stored private file right now.', 'STORAGE_READ_FAILED');
    }

    const arrayBuffer = await upstream.arrayBuffer();
    res.send(Buffer.from(arrayBuffer));
    return;
  }

  const filePath =
    params.kind === 'verification_doc'
      ? resolvePrivateDocumentPath(params.storageKey)
      : resolvePrivateSupportAttachmentPath(params.storageKey);

  res.sendFile(filePath);
}

export async function deleteStoredPrivateFile(
  storageKey: string,
  kind: 'verification_doc' | 'support_attachment',
): Promise<void> {
  try {
    if (storageKey.startsWith(BLOB_KEY_PREFIX)) {
      const rawUrl = storageKey.slice(BLOB_KEY_PREFIX.length);
      await deleteVercelBlob(rawUrl, 'private');
      return;
    }

    const filePath =
      kind === 'verification_doc'
        ? resolvePrivateDocumentPath(storageKey)
        : resolvePrivateSupportAttachmentPath(storageKey);

    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Ignore missing file cleanup errors
  }
}
