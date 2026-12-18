import { useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';

/**
 * Displays separated, single-line copyable badge snippets:
 * 1) Direct SVG URL, 2) GitHub README.md Markdown, and 3) HTML Embed.
 */
export default function BadgeSnippetPanel({
  badgeSvgUrl,
  certificateUrl,
  readmeMarkdown,
  title = 'Readiness Badge & Embeds',
  boxBgClass = 'bg-zinc-950',
}) {
  const [copiedKey, setCopiedKey] = useState('');
  const [copyError, setCopyError] = useState('');

  if (!badgeSvgUrl) return null;

  const cleanCertUrl = certificateUrl || '';
  const markdownSnippet =
    readmeMarkdown ||
    (cleanCertUrl
      ? `[![ShipCheck Audit](${badgeSvgUrl})](${cleanCertUrl})`
      : `![ShipCheck Audit](${badgeSvgUrl})`);
  const htmlSnippet = cleanCertUrl
    ? `<a href="${cleanCertUrl}"><img src="${badgeSvgUrl}" alt="ShipCheck Audit" /></a>`
    : `<img src="${badgeSvgUrl}" alt="ShipCheck Audit" />`;

  async function handleCopy(key, value) {
    setCopyError('');
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(''), 2000);
    } catch {
      setCopyError('Clipboard copy failed. You can copy the snippet directly below.');
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <img src={badgeSvgUrl} alt="ShipCheck Audit Badge" className="h-5" />
          <span className="text-xs font-medium text-zinc-300">{title}</span>
        </div>
      </div>

      {copyError && (
        <p role="alert" className="text-[11px] text-red-300">
          {copyError}
        </p>
      )}

      {/* a) Direct Badge Image URL (.svg) */}
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-zinc-300">
            Direct Badge Image URL (.svg)
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => handleCopy('svg', badgeSvgUrl)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 cursor-pointer"
            >
              {copiedKey === 'svg' ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" />
                  Copied!
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  Copy SVG URL
                </>
              )}
            </button>
            <a
              href={badgeSvgUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200"
            >
              Open
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>
        <code
          className={`block w-full whitespace-nowrap overflow-x-auto rounded-lg ${boxBgClass} border border-zinc-800 px-3 py-1.5 text-[11px] font-mono text-zinc-300`}
        >
          {badgeSvgUrl}
        </code>
      </div>

      {/* b) GitHub README.md Markdown */}
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-zinc-300">
            GitHub <code className="font-mono text-zinc-200">README.md</code> Markdown
          </span>
          <button
            type="button"
            onClick={() => handleCopy('markdown', markdownSnippet)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 cursor-pointer shrink-0"
          >
            {copiedKey === 'markdown' ? (
              <>
                <Check className="w-3 h-3 text-emerald-400" />
                Copied!
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                Copy Markdown
              </>
            )}
          </button>
        </div>
        <p className="text-[11px] text-zinc-500">
          Required syntax for GitHub <code className="font-mono text-zinc-400">README.md</code> —
          GitHub hides the brackets and renders a clickable badge. For a plain URL with no
          brackets, copy row 1 above.
        </p>
        <code
          className={`block w-full whitespace-nowrap overflow-x-auto rounded-lg ${boxBgClass} border border-zinc-800 px-3 py-1.5 text-[11px] font-mono text-emerald-300`}
        >
          {markdownSnippet}
        </code>
      </div>

      {/* c) HTML Embed */}
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-zinc-300">HTML Embed</span>
          <button
            type="button"
            onClick={() => handleCopy('html', htmlSnippet)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 cursor-pointer shrink-0"
          >
            {copiedKey === 'html' ? (
              <>
                <Check className="w-3 h-3 text-emerald-400" />
                Copied!
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                Copy HTML
              </>
            )}
          </button>
        </div>
        <code
          className={`block w-full whitespace-nowrap overflow-x-auto rounded-lg ${boxBgClass} border border-zinc-800 px-3 py-1.5 text-[11px] font-mono text-zinc-300`}
        >
          {htmlSnippet}
        </code>
      </div>
    </div>
  );
}
