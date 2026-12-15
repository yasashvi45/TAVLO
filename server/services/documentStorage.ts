import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {ApiError} from '../middleware/errorHandler.ts';

const PRIVATE_DOCS_ROOT = path.resolve(process.cwd(), 'private_uploads', 'verification_docs');
const MAX_DOC_BYTES = 5 * 1024 * 1024; // 5 MB

const ALLOWED_DOC_MIMES = new Map<string, string>([
  ['application/pdf', 'pdf'],
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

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

export function storePrivateVerificationDocument(params: {
  businessId: string;
  dataUrl: string;
  originalFilename?: string;
}): {
  storageKey: string;
  mimeType: string;
  fileSizeBytes: number;
  originalFilename: string;
} {
  const {businessId, dataUrl} = params;
  const match = dataUrl.match(
    /^data:((?:application\/pdf)|(?:image\/(?:jpeg|png|webp)));base64,([A-Za-z0-9+/=]+)$/,
  );

  if (!match) {
    throw new ApiError(
      400,
      'Verification document must be a valid PDF, JPEG, PNG, or WebP file.',
      'INVALID_DOCUMENT_FORMAT',
    );
  }

  const mimeType = match[1];
  const ext = ALLOWED_DOC_MIMES.get(mimeType);
  if (!ext) {
    throw new ApiError(400, 'Unsupported document MIME type.', 'INVALID_DOCUMENT_FORMAT');
  }

  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > MAX_DOC_BYTES) {
    throw new ApiError(400, 'Document size must be under 5 MB.', 'DOCUMENT_TOO_LARGE');
  }

  if (!matchesMagicBytes(mimeType, buffer)) {
    throw new ApiError(
      400,
      'Uploaded file signature does not match the declared PDF or image type.',
      'INVALID_DOCUMENT_BYTES',
    );
  }

  fs.mkdirSync(PRIVATE_DOCS_ROOT, {recursive: true});
  const businessDir = path.resolve(PRIVATE_DOCS_ROOT, businessId);
  if (!businessDir.startsWith(PRIVATE_DOCS_ROOT + path.sep)) {
    throw new ApiError(400, 'Invalid business storage path.', 'INVALID_STORAGE_PATH');
  }
  fs.mkdirSync(businessDir, {recursive: true});

  const fileName = `${crypto.randomUUID()}.${ext}`;
  const storageKey = `${businessId}/${fileName}`;
  const targetPath = path.resolve(PRIVATE_DOCS_ROOT, storageKey);
  if (!targetPath.startsWith(businessDir + path.sep)) {
    throw new ApiError(400, 'Invalid verification storage path.', 'INVALID_STORAGE_PATH');
  }

  fs.writeFileSync(targetPath, buffer);

  return {
    storageKey,
    mimeType,
    fileSizeBytes: buffer.length,
    originalFilename: sanitizeOriginalFilename(params.originalFilename),
  };
}

export function resolvePrivateDocumentPath(storageKey: string): string {
  if (!storageKey || storageKey.includes('..') || path.isAbsolute(storageKey)) {
    throw new ApiError(400, 'Invalid document storage key.', 'INVALID_STORAGE_PATH');
  }
  const resolved = path.resolve(PRIVATE_DOCS_ROOT, storageKey);
  if (!resolved.startsWith(PRIVATE_DOCS_ROOT + path.sep)) {
    throw new ApiError(400, 'Invalid document storage path.', 'INVALID_STORAGE_PATH');
  }
  if (!fs.existsSync(resolved)) {
    throw new ApiError(404, 'Verification document file not found on storage.', 'DOCUMENT_FILE_MISSING');
  }
  return resolved;
}

const PRIVATE_SUPPORT_ROOT = path.resolve(process.cwd(), 'private_uploads', 'support_attachments');

export function storePrivateSupportAttachment(params: {
  ticketId: string;
  dataUrl: string;
  originalFilename?: string;
}): {
  storageKey: string;
  mimeType: string;
  fileSizeBytes: number;
  originalFilename: string;
} {
  const {ticketId, dataUrl} = params;
  const match = dataUrl.match(
    /^data:((?:application\/pdf)|(?:image\/(?:jpeg|png|webp)));base64,([A-Za-z0-9+/=]+)$/,
  );

  if (!match) {
    throw new ApiError(
      400,
      'Support attachment must be a valid PDF, JPEG, PNG, or WebP file.',
      'INVALID_ATTACHMENT_FORMAT',
    );
  }

  const mimeType = match[1];
  const ext = ALLOWED_DOC_MIMES.get(mimeType);
  if (!ext) {
    throw new ApiError(400, 'Unsupported attachment MIME type.', 'INVALID_ATTACHMENT_FORMAT');
  }

  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > MAX_DOC_BYTES) {
    throw new ApiError(400, 'Attachment size must be under 5 MB.', 'ATTACHMENT_TOO_LARGE');
  }

  if (!matchesMagicBytes(mimeType, buffer)) {
    throw new ApiError(
      400,
      'Attachment file signature does not match the declared PDF or image type.',
      'INVALID_ATTACHMENT_BYTES',
    );
  }

  fs.mkdirSync(PRIVATE_SUPPORT_ROOT, {recursive: true});
  const ticketDir = path.resolve(PRIVATE_SUPPORT_ROOT, ticketId);
  if (!ticketDir.startsWith(PRIVATE_SUPPORT_ROOT + path.sep)) {
    throw new ApiError(400, 'Invalid support attachment storage path.', 'INVALID_STORAGE_PATH');
  }
  fs.mkdirSync(ticketDir, {recursive: true});

  const fileName = `${crypto.randomUUID()}.${ext}`;
  const storageKey = `${ticketId}/${fileName}`;
  const targetPath = path.resolve(PRIVATE_SUPPORT_ROOT, storageKey);
  if (!targetPath.startsWith(ticketDir + path.sep)) {
    throw new ApiError(400, 'Invalid support attachment storage path.', 'INVALID_STORAGE_PATH');
  }

  fs.writeFileSync(targetPath, buffer);

  return {
    storageKey,
    mimeType,
    fileSizeBytes: buffer.length,
    originalFilename: sanitizeOriginalFilename(params.originalFilename || 'support-attachment'),
  };
}

export function resolvePrivateSupportAttachmentPath(storageKey: string): string {
  if (!storageKey || storageKey.includes('..') || path.isAbsolute(storageKey)) {
    throw new ApiError(400, 'Invalid attachment storage key.', 'INVALID_STORAGE_PATH');
  }
  const resolved = path.resolve(PRIVATE_SUPPORT_ROOT, storageKey);
  if (!resolved.startsWith(PRIVATE_SUPPORT_ROOT + path.sep)) {
    throw new ApiError(400, 'Invalid attachment storage path.', 'INVALID_STORAGE_PATH');
  }
  if (!fs.existsSync(resolved)) {
    throw new ApiError(404, 'Support attachment file not found on storage.', 'ATTACHMENT_FILE_MISSING');
  }
  return resolved;
}
