/**
 * Derives a clean display project name from user label, ZIP filename,
 * GitHub repo URL, live deployment URL, or saved project name.
 */
export function deriveProjectName({
  projectLabel = '',
  repoUrl = '',
  liveUrl = '',
  zipFileName = '',
  selectedProjectName = '',
} = {}) {
  const trimmedLabel = String(projectLabel || '').trim();
  if (trimmedLabel) {
    return trimmedLabel;
  }

  const trimmedZip = String(zipFileName || '').trim();
  if (trimmedZip) {
    const baseName = trimmedZip.split(/[\\/]/).pop() || '';
    const withoutExt = baseName.replace(/\.(zip|apk)$/i, '').trim();
    if (withoutExt) {
      return withoutExt;
    }
  }

  const trimmedRepo = String(repoUrl || '').trim();
  if (trimmedRepo) {
    try {
      const parsedRepo = new URL(trimmedRepo);
      if (parsedRepo.hostname.toLowerCase().endsWith('github.com')) {
        const segments = parsedRepo.pathname.split('/').filter(Boolean);
        if (segments.length >= 2) {
          const repoName = segments[1].replace(/\.git$/i, '').trim();
          if (repoName) {
            return repoName;
          }
        }
      }
    } catch {
      // Ignore partial URLs while the user is typing
    }
  }

  const trimmedLive = String(liveUrl || '').trim();
  if (trimmedLive) {
    try {
      const parsedLive = new URL(trimmedLive);
      const rawHost = parsedLive.hostname.toLowerCase().replace(/^www\./, '');
      if (rawHost && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(rawHost)) {
        const primaryLabel = rawHost.split('.')[0]?.trim();
        if (primaryLabel) {
          return primaryLabel;
        }
      }
    } catch {
      // Ignore partial URLs while the user is typing
    }
  }

  const trimmedSelected = String(selectedProjectName || '').trim();
  if (trimmedSelected) {
    return trimmedSelected;
  }

  return 'your project';
}
