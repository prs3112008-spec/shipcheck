import path from 'node:path';
import multer from 'multer';

const MAX_ZIP_BYTES = 15 * 1024 * 1024; // 15 MB cap (safe for Render 512 MB RAM)

const ALLOWED_ARCHIVE_EXTENSIONS = new Set(['.zip', '.apk']);

const ALLOWED_ARCHIVE_MIMES = new Set([
  'application/zip',
  'application/x-zip-compressed',
  'application/x-zip',
  'multipart/x-zip',
  'application/vnd.android.package-archive',
  'application/java-archive',
  'application/octet-stream', // Windows/PowerShell often sends .zip/.apk as octet-stream
  '',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_ZIP_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mimeOk = ALLOWED_ARCHIVE_MIMES.has(String(file.mimetype || '').toLowerCase());

    if (!ALLOWED_ARCHIVE_EXTENSIONS.has(ext) || !mimeOk) {
      return cb(new Error('Only .zip or .apk archives are allowed'));
    }

    return cb(null, true);
  },
});

/**
 * Middleware wrapper for single optional "project_zip" (.zip or .apk) file field.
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
        return res.status(400).json({ error: 'Uploaded archive exceeds the 15 MB maximum limit' });
      }
      return res.status(400).json({ error: `Upload error: ${err.message}` });
    }

    return res.status(400).json({ error: err.message || 'Invalid archive upload' });
  });
}
