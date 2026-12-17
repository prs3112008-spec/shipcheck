export const CERTIFICATE_CANVAS_PRESETS = {
  og: {
    key: 'og',
    label: '1200×630 Social / Link Card',
    shortLabel: '1200×630 PNG',
    width: 1200,
    height: 630,
  },
  instagram: {
    key: 'instagram',
    label: '1080×1350 Instagram Feed',
    shortLabel: '1080×1350 PNG',
    width: 1080,
    height: 1350,
  },
  story: {
    key: 'story',
    label: '1080×1920 Instagram Story',
    shortLabel: '1080×1920 PNG',
    width: 1080,
    height: 1920,
  },
};

function drawRoundedRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function getScorePalette(score) {
  if (score >= 80) {
    return {
      accent: '#10b981',
      text: '#34d399',
      pillBg: 'rgba(16, 185, 129, 0.14)',
      pillBorder: 'rgba(16, 185, 129, 0.45)',
    };
  }
  if (score >= 50) {
    return {
      accent: '#f59e0b',
      text: '#fbbf24',
      pillBg: 'rgba(245, 158, 11, 0.14)',
      pillBorder: 'rgba(245, 158, 11, 0.45)',
    };
  }
  return {
    accent: '#f43f5e',
    text: '#fb7185',
    pillBg: 'rgba(244, 63, 94, 0.14)',
    pillBorder: 'rgba(244, 63, 94, 0.45)',
  };
}

function wrapLines(ctx, text, maxWidth, maxLines = 2) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (words.length === 0) return ['ShipCheck Project'];
  const lines = [];
  let current = words[0];

  for (let i = 1; i < words.length; i += 1) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
      if (lines.length === maxLines - 1) {
        const rest = [current, ...words.slice(i + 1)].join(' ');
        let clipped = rest;
        while (clipped.length > 3 && ctx.measureText(`${clipped}…`).width > maxWidth) {
          clipped = clipped.slice(0, -1);
        }
        lines.push(clipped === rest ? clipped : `${clipped}…`);
        return lines;
      }
    }
  }
  lines.push(current);
  return lines;
}

function drawScoreRing(ctx, cx, cy, radius, score, palette) {
  ctx.save();
  // Outer disc
  ctx.beginPath();
  ctx.arc(cx, cy, radius + 24, 0, Math.PI * 2);
  ctx.fillStyle = '#18181b';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#27272a';
  ctx.stroke();

  // Track
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.lineWidth = 16;
  ctx.strokeStyle = '#27272a';
  ctx.stroke();

  // Progress arc
  const pct = Math.max(0, Math.min(100, Number(score) || 0)) / 100;
  if (pct > 0) {
    ctx.beginPath();
    ctx.arc(cx, cy, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pct);
    ctx.lineWidth = 16;
    ctx.lineCap = 'round';
    ctx.strokeStyle = palette.accent;
    ctx.stroke();
  }

  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffffff';
  ctx.font = `800 ${Math.round(radius * 0.62)}px system-ui, -apple-system, sans-serif`;
  ctx.fillText(String(Math.round(score)), cx, cy + Math.round(radius * 0.16));

  ctx.fillStyle = '#a1a1aa';
  ctx.font = `600 ${Math.round(radius * 0.17)}px system-ui, -apple-system, sans-serif`;
  ctx.fillText('OUT OF 100', cx, cy + Math.round(radius * 0.44));
  ctx.restore();
}

function drawCheckPill(ctx, x, y, width, height, label) {
  ctx.save();
  drawRoundedRect(ctx, x, y, width, height, 10);
  ctx.fillStyle = '#18181b';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#27272a';
  ctx.stroke();

  const cy = y + height / 2;
  const cx = x + 20;
  ctx.beginPath();
  ctx.arc(cx, cy, 8, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(16, 185, 129, 0.18)';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#10b981';
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(cx - 4, cy);
  ctx.lineTo(cx - 1, cy + 3);
  ctx.lineTo(cx + 4.5, cy - 3);
  ctx.lineWidth = 1.8;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#34d399';
  ctx.stroke();

  ctx.fillStyle = '#e4e4e7';
  ctx.font = '600 17px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(String(label || ''), x + 38, cy + 6, width - 52);
  ctx.restore();
}

const DEFAULT_PUBLIC_SITE_HOST = 'shipcheck-sigma.vercel.app';

function resolveCanvasPublicSiteHost(certificate) {
  const rawHost = String(certificate?.publicSiteHost || '').trim();
  if (rawHost && !/^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/i.test(rawHost)) {
    return rawHost;
  }

  for (const candidate of [certificate?.publicSiteUrl, certificate?.verificationUrl]) {
    if (!candidate) continue;
    try {
      const host = new URL(candidate).hostname;
      if (host && !/^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/i.test(host)) {
        return host;
      }
    } catch {
      // Ignore malformed candidate
    }
  }

  if (typeof window !== 'undefined' && window.location?.hostname) {
    const winHost = window.location.hostname;
    if (winHost && !/^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/i.test(winHost)) {
      return winHost;
    }
  }

  return DEFAULT_PUBLIC_SITE_HOST;
}

export function renderCertificateToCanvas(certificate, presetKey = 'og') {
  const preset = CERTIFICATE_CANVAS_PRESETS[presetKey] || CERTIFICATE_CANVAS_PRESETS.og;
  const { width, height } = preset;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context is unavailable.');

  const score = Math.max(0, Math.min(100, Number(certificate?.overallScore) || 0));
  const palette = getScorePalette(score);
  const projectName = String(certificate?.projectName || 'ShipCheck Project');
  const certId = String(certificate?.certificateId || 'SC-0000-0000');
  const statusText = String(certificate?.status || 'READY TO SHIP');
  const scannedAtUtc = String(certificate?.scannedAtUtc || '');
  const checks = Array.isArray(certificate?.executedChecks) ? certificate.executedChecks : [];
  const fixedCount = Math.max(0, Number(certificate?.issuesFixedCount) || 0);
  const publicSiteHost = resolveCanvasPublicSiteHost(certificate);

  // Base background + subtle radial glow
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, '#09090b');
  bg.addColorStop(1, '#0f172a');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const glow = ctx.createRadialGradient(width * 0.78, height * 0.36, 40, width * 0.78, height * 0.36, width * 0.55);
  glow.addColorStop(0, 'rgba(16, 185, 129, 0.16)');
  glow.addColorStop(1, 'rgba(9, 9, 11, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  if (preset.key === 'og') {
    // 1200x630 landscape social card
    drawRoundedRect(ctx, 28, 28, width - 56, height - 56, 24);
    ctx.fillStyle = 'rgba(9, 9, 11, 0.76)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#27272a';
    ctx.stroke();

    // Brand mark
    drawRoundedRect(ctx, 72, 68, 40, 40, 10);
    ctx.fillStyle = '#064e3b';
    ctx.fill();
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#34d399';
    ctx.font = '700 17px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('>_', 92, 94);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#f4f4f5';
    ctx.font = '800 24px system-ui, -apple-system, sans-serif';
    ctx.fillText('ShipCheck', 124, 96);

    ctx.fillStyle = '#a1a1aa';
    ctx.font = '600 14px system-ui, -apple-system, sans-serif';
    ctx.fillText('PRE-LAUNCH READINESS CERTIFICATE', 260, 95);

    // Cert ID pill
    drawRoundedRect(ctx, width - 270, 72, 198, 34, 17);
    ctx.fillStyle = '#18181b';
    ctx.fill();
    ctx.strokeStyle = '#3f3f46';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#e4e4e7';
    ctx.font = '700 14px monospace';
    ctx.fillText(certId, width - 171, 94);

    // Title
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 42px system-ui, -apple-system, sans-serif';
    const titleLines = wrapLines(ctx, projectName, 660, 1);
    ctx.fillText(titleLines[0], 72, 176);

    // Status pill
    drawRoundedRect(ctx, 72, 204, 212, 38, 19);
    ctx.fillStyle = palette.pillBg;
    ctx.fill();
    ctx.strokeStyle = palette.pillBorder;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.fillStyle = palette.text;
    ctx.font = '800 14px system-ui, -apple-system, sans-serif';
    ctx.fillText(statusText, 178, 228);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#a1a1aa';
    ctx.font = '500 16px system-ui, -apple-system, sans-serif';
    const deltaMsg =
      fixedCount > 0
        ? `${fixedCount} issue${fixedCount === 1 ? '' : 's'} fixed since prior scan`
        : 'Verified point-in-time snapshot';
    ctx.fillText(deltaMsg, 302, 229);

    ctx.fillStyle = '#71717a';
    ctx.font = '700 13px system-ui, -apple-system, sans-serif';
    ctx.fillText(`EXECUTED AUTOMATED CHECKS · ${scannedAtUtc}`, 72, 290);

    checks.slice(0, 4).forEach((chk, idx) => {
      drawCheckPill(ctx, 72, 314 + idx * 48, 590, 38, chk.label);
    });

    drawScoreRing(ctx, 965, 315, 92, score, palette);

    // Footer
    ctx.strokeStyle = '#27272a';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(72, 540);
    ctx.lineTo(width - 72, 540);
    ctx.stroke();

    ctx.fillStyle = '#a1a1aa';
    ctx.font = '600 14px system-ui, -apple-system, sans-serif';
    ctx.fillText('Verified with ShipCheck — Automated Pre-Launch Snapshot', 72, 572);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#34d399';
    ctx.font = '700 14px monospace';
    ctx.fillText(`Verify free: ${publicSiteHost}`, width - 72, 572);
    return canvas;
  }

  // Portrait layouts: Instagram Feed (1080x1350 -> centered 1080x1080 safe zone at y=135..1215)
  // or Instagram Story (1080x1920)
  const isStory = preset.key === 'story';
  const safeTop = isStory ? 220 : 135;
  const safeHeight = isStory ? 1480 : 1080;
  const cardX = 56;
  const cardY = safeTop;
  const cardW = width - 112;
  const cardH = safeHeight;

  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 32);
  ctx.fillStyle = 'rgba(9, 9, 11, 0.82)';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#27272a';
  ctx.stroke();

  // Top Header inside safe frame
  const innerX = cardX + 52;
  const innerW = cardW - 104;
  drawRoundedRect(ctx, innerX, cardY + 52, 48, 48, 12);
  ctx.fillStyle = '#064e3b';
  ctx.fill();
  ctx.strokeStyle = '#10b981';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.fillStyle = '#34d399';
  ctx.font = '700 20px monospace';
  ctx.fillText('>_', innerX + 24, cardY + 83);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#f4f4f5';
  ctx.font = '800 28px system-ui, -apple-system, sans-serif';
  ctx.fillText('ShipCheck', innerX + 64, cardY + 84);

  // Cert ID
  drawRoundedRect(ctx, innerX + innerW - 220, cardY + 56, 220, 40, 20);
  ctx.fillStyle = '#18181b';
  ctx.fill();
  ctx.strokeStyle = '#3f3f46';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.fillStyle = '#e4e4e7';
  ctx.font = '700 16px monospace';
  ctx.fillText(certId, innerX + innerW - 110, cardY + 82);

  // Subtitle
  ctx.textAlign = 'center';
  ctx.fillStyle = '#a1a1aa';
  ctx.font = '700 16px system-ui, -apple-system, sans-serif';
  ctx.fillText('AUTOMATED PRE-LAUNCH READINESS CERTIFICATE', width / 2, cardY + 158);

  // Project Title
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 46px system-ui, -apple-system, sans-serif';
  const portraitTitles = wrapLines(ctx, projectName, innerW, 2);
  portraitTitles.forEach((line, idx) => {
    ctx.fillText(line, width / 2, cardY + 220 + idx * 54);
  });

  const ringY = cardY + (portraitTitles.length > 1 ? 420 : 390);
  drawScoreRing(ctx, width / 2, ringY, isStory ? 128 : 112, score, palette);

  // Status Pill below ring
  const pillY = ringY + (isStory ? 174 : 152);
  drawRoundedRect(ctx, width / 2 - 140, pillY, 280, 46, 23);
  ctx.fillStyle = palette.pillBg;
  ctx.fill();
  ctx.strokeStyle = palette.pillBorder;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = palette.text;
  ctx.font = '800 17px system-ui, -apple-system, sans-serif';
  ctx.fillText(statusText, width / 2, pillY + 29);

  ctx.fillStyle = '#a1a1aa';
  ctx.font = '500 18px system-ui, -apple-system, sans-serif';
  const subStatus =
    fixedCount > 0
      ? `${fixedCount} issue${fixedCount === 1 ? '' : 's'} fixed · ${scannedAtUtc}`
      : scannedAtUtc;
  ctx.fillText(subStatus, width / 2, pillY + 82);

  // Checks list
  const checksStartY = pillY + 124;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#71717a';
  ctx.font = '700 15px system-ui, -apple-system, sans-serif';
  ctx.fillText('VERIFIED AUTOMATED CHECKS', innerX, checksStartY);

  const maxChecks = isStory ? 6 : 4;
  checks.slice(0, maxChecks).forEach((chk, idx) => {
    drawCheckPill(ctx, innerX, checksStartY + 20 + idx * 52, innerW, 44, chk.label);
  });

  // Card footer inside safe area
  const footerLineY = cardY + cardH - 134;
  ctx.strokeStyle = '#27272a';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(innerX, footerLineY);
  ctx.lineTo(innerX + innerW, footerLineY);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#e4e4e7';
  ctx.font = '600 17px system-ui, -apple-system, sans-serif';
  ctx.fillText('Verified with ShipCheck — Automated Pre-Launch Snapshot', width / 2, footerLineY + 34);

  ctx.fillStyle = '#34d399';
  ctx.font = '700 16px monospace';
  ctx.fillText(`Verify your app free at ${publicSiteHost}`, width / 2, footerLineY + 68);

  ctx.fillStyle = '#71717a';
  ctx.font = '500 14px system-ui, -apple-system, sans-serif';
  ctx.fillText('Not a manual pentest, SOC 2, or ISO 27001 certification.', width / 2, footerLineY + 100);

  return canvas;
}

export async function renderCertificatePngBlob(certificate, presetKey = 'og') {
  const canvas = renderCertificateToCanvas(certificate, presetKey);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error('Failed to render PNG image blob.'));
      }
    }, 'image/png');
  });
}

export async function downloadCertificatePng(certificate, presetKey = 'og') {
  const blob = await renderCertificatePngBlob(certificate, presetKey);
  const safeSlug = String(certificate?.projectName || 'shipcheck')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'shipcheck';
  const fileName = `${safeSlug}-shipcheck-${presetKey}.png`;

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { fileName, blob };
}
