import path from 'node:path';
import multer from 'multer';

const MAX_ZIP_BYTES = 15 * 1024 * 1024; // 15 MB cap (safe for Render 512 MB RAM)

const ALLOWED_ZIP_MIMES = new Set([
  'application/zip',
  'application/x-zip-compressed',
  'application/x-zip',
  'multipart/x-zip',
  'application/octet-stream', // Windows/PowerShell often sends .zip as octet-stream
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_ZIP_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mimeOk = ALLOWED_ZIP_MIMES.has(file.mimetype);

    if (ext !== '.zip' || !mimeOk) {
      return cb(new Error('Only .zip project archives are allowed'));
    }

    return cb(null, true);
  },
});

/**
 * Middleware wrapper for single optional "project_zip" file field.
 * Converts Multer errors into clean HTTP 400 JSON responses.
 */
export function handleProjectZipUpload(req, res, next) {
  const singleUpload = upload.single('project_zip');

  singleUpload(req, res, (err) => {
    if (!err) {
      return next();
    }

    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'ZIP file exceeds the 15 MB maximum limit' });
      }
      return res.status(400).json({ error: `Upload error: ${err.message}` });
    }

    return res.status(400).json({ error: err.message || 'Invalid ZIP upload' });
  });
}
