import JSZip from 'jszip';

export const MAX_ZIP_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB source archive cap
export const MAX_APK_INPUT_BYTES = 150 * 1024 * 1024; // 150 MB local APK pre-slim cap

const SKIPPED_BINARY_EXTENSIONS = new Set([
  '.so',
  '.tflite',
  '.onnx',
  '.bin',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.mp3',
  '.wav',
  '.ogg',
  '.mp4',
  '.webm',
  '.ttf',
  '.otf',
]);

function isSecurityRelevantApkEntry(entryPath) {
  const normalized = String(entryPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const lower = normalized.toLowerCase();

  if (
    lower.startsWith('lib/') ||
    lower.startsWith('res/drawable') ||
    lower.startsWith('res/mipmap')
  ) {
    return false;
  }

  for (const ext of SKIPPED_BINARY_EXTENSIONS) {
    if (lower.endsWith(ext)) return false;
  }

  if (normalized === 'AndroidManifest.xml') return true;
  if (/^classes\d*\.dex$/i.test(normalized)) return true;
  if (/^META-INF\/(?:MANIFEST\.MF|.+\.(?:RSA|DSA|EC|SF))$/i.test(normalized)) return true;
  if (/^res\/xml\/[^/]+\.xml$/i.test(normalized)) return true;
  if (/^res\/values\/strings\.xml$/i.test(normalized)) return true;
  if (/^assets\/.+\.(?:json|xml)$/i.test(normalized)) return true;

  return false;
}

/**
 * Slims large Android .apk packages in-browser to security-relevant manifest, DEX,
 * signing certificate, and XML/JSON config entries before uploading to ShipCheck.
 */
export async function prepareUploadArchive(file) {
  if (!file) {
    throw new Error('No archive file provided.');
  }

  const originalName = file.name || 'archive.zip';
  const isApk = /\.apk$/i.test(originalName);

  if (!isApk) {
    return {
      uploadFile: file,
      originalName,
      wasSlimmed: false,
    };
  }

  if (file.size > MAX_APK_INPUT_BYTES) {
    throw new Error('Android APK exceeds the 150 MB browser pre-processing limit.');
  }

  const sourceZip = await JSZip.loadAsync(file);
  const slimZip = new JSZip();
  let keptCount = 0;

  const entryNames = Object.keys(sourceZip.files);
  for (const name of entryNames) {
    const entry = sourceZip.files[name];
    if (!entry || entry.dir) continue;
    if (!isSecurityRelevantApkEntry(name)) continue;

    const bytes = await entry.async('uint8array');
    slimZip.file(name.replace(/\\/g, '/'), bytes);
    keptCount += 1;
  }

  if (keptCount === 0) {
    if (file.size <= MAX_ZIP_UPLOAD_BYTES) {
      return {
        uploadFile: file,
        originalName,
        wasSlimmed: false,
      };
    }
    throw new Error('No AndroidManifest.xml or DEX entries were found inside this APK.');
  }

  const blob = await slimZip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  if (blob.size > MAX_ZIP_UPLOAD_BYTES) {
    throw new Error(
      `Slimmed APK (${(blob.size / (1024 * 1024)).toFixed(1)} MB) still exceeds the 15 MB upload limit.`
    );
  }

  const baseName = originalName.replace(/\.apk$/i, '').trim() || 'android-app';
  const slimmedFile = new File([blob], `${baseName}.apk`, {
    type: 'application/vnd.android.package-archive',
  });

  return {
    uploadFile: slimmedFile,
    originalName,
    wasSlimmed: true,
    originalSizeMb: Number((file.size / (1024 * 1024)).toFixed(1)),
    slimmedSizeMb: Number((slimmedFile.size / (1024 * 1024)).toFixed(1)),
  };
}
