import { useState } from 'react';
import {
  Terminal,
  ArrowLeft,
  ShieldCheck,
  Mail,
  Send,
  Copy,
  Check,
  FileText,
  BookOpen,
  History,
  ExternalLink,
  Loader2,
  AlertTriangle,
} from 'lucide-react';
import { API_BASE } from '../lib/api';

const SUPPORT_EMAIL = String(import.meta.env.VITE_SUPPORT_EMAIL || '').trim();
const GITHUB_NEW_ISSUE_URL = 'https://github.com/prs3112008-spec/shipcheck/issues/new';

const TOPICS = [
  'General Support',
  'Bug Report',
  'Security Disclosure',
  'Feature Request',
];

export default function ContactPage({ onNavigate, onBackHome, footer = null }) {
  const [name, setName] = useState('');
  const [senderEmail, setSenderEmail] = useState('');
  const [topic, setTopic] = useState(TOPICS[0]);
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [submitSuccess, setSubmitSuccess] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [copiedEmail, setCopiedEmail] = useState(false);

  const mailtoSubject = `[ShipCheck · ${topic}] ${name.trim() || 'Developer Inquiry'}`;
  const mailtoBody = [
    `Name: ${name.trim() || 'N/A'}`,
    `Reply Email: ${senderEmail.trim() || 'N/A'}`,
    `Topic: ${topic}`,
    '',
    message.trim(),
  ].join('\n');
  const fallbackMailtoHref = SUPPORT_EMAIL
    ? `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(mailtoSubject)}&body=${encodeURIComponent(
        mailtoBody
      )}`
    : '';

  async function handleCopyEmail() {
    if (!SUPPORT_EMAIL) return;
    try {
      await navigator.clipboard.writeText(SUPPORT_EMAIL);
      setCopiedEmail(true);
      setTimeout(() => setCopiedEmail(false), 1800);
    } catch {
      // Ignore clipboard permission denials
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (sending) return;

    setSending(true);
    setSubmitSuccess('');
    setSubmitError('');

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);

    try {
      const response = await fetch(`${API_BASE}/api/public/contact`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          name: name.trim(),
          email: senderEmail.trim(),
          topic,
          message: message.trim(),
        }),
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = Array.isArray(payload?.details) && payload.details[0]?.message
          ? payload.details[0].message
          : '';
        throw new Error(detail || payload?.error || `Request failed (${response.status})`);
      }

      setSubmitSuccess('Message delivered to the ShipCheck maintainer.');
      setName('');
      setSenderEmail('');
      setTopic(TOPICS[0]);
      setMessage('');
    } catch (err) {
      if (err?.name === 'AbortError') {
        setSubmitError(
          'Request timed out — the server may still be waking up. Please try again in a moment.'
        );
      } else {
        setSubmitError(
          err.message ||
            (SUPPORT_EMAIL
              ? `Could not deliver automatically. Use the mailto link below to send directly to ${SUPPORT_EMAIL}.`
              : 'Could not deliver automatically. Please try again later or open a GitHub issue.')
        );
      }
    } finally {
      clearTimeout(timeoutId);
      setSending(false);
    }
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      <header className="border-b border-zinc-800 bg-zinc-900/90 backdrop-blur sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 min-h-14 py-2 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBackHome}
            className="flex items-center gap-2 text-left cursor-pointer"
          >
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <Terminal className="w-4 h-4" />
            </div>
            <span className="font-bold text-base tracking-tight text-zinc-100">
              Ship<span className="text-emerald-400">Check</span>
            </span>
            <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 border border-zinc-700">
              v5.2.0
            </span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate('/changelog')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800 transition cursor-pointer"
            >
              <History className="w-3.5 h-3.5 text-emerald-400" />
              Changelog
            </button>
            <button
              type="button"
              onClick={onBackHome}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to ShipCheck
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div className="space-y-2">
          <p className="text-[11px] font-mono uppercase tracking-wider text-emerald-400">
            Contact &amp; Support
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold text-zinc-100">
            Reach the ShipCheck Maintainer
          </h1>
          <p className="text-xs sm:text-sm text-zinc-400 max-w-2xl leading-relaxed">
            Report bugs, request scanner rules, verify responsible disclosure procedures, or get
            help setting up GitHub Actions release gates and custom webhook alerts.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Direct Channels & Trust Docs */}
          <div className="lg:col-span-5 space-y-4">
            <section className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-3">
              <div className="flex items-center gap-2 text-emerald-400">
                <ShieldCheck className="w-4 h-4" />
                <h2 className="text-sm font-semibold text-zinc-100">
                  Direct Support &amp; Security Disclosure
                </h2>
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Found a vulnerability in ShipCheck&apos;s API, SSRF guards, or audit sandbox? Send
                responsible disclosure details directly or open a public bug report on GitHub.
              </p>
              {SUPPORT_EMAIL ? (
                <div className="flex items-center justify-between gap-2 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2">
                  <a
                    href={`mailto:${SUPPORT_EMAIL}`}
                    className="text-xs font-mono text-emerald-300 hover:text-emerald-200 truncate"
                  >
                    {SUPPORT_EMAIL}
                  </a>
                  <button
                    type="button"
                    onClick={handleCopyEmail}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 transition cursor-pointer shrink-0"
                  >
                    {copiedEmail ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-400" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
              ) : (
                <p className="text-[11px] text-zinc-400 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2">
                  Use the message form on this page to reach the maintainer privately, or open a
                  public issue on GitHub.
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <a
                  href={GITHUB_NEW_ISSUE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-100 transition"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-emerald-400" />
                  Open GitHub Issue
                </a>
              </div>
              <a
                href="/.well-known/security.txt"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-[11px] font-mono text-zinc-400 hover:text-emerald-400 transition"
              >
                <FileText className="w-3.5 h-3.5" />
                View /.well-known/security.txt (RFC 9116)
              </a>
            </section>

            <section className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-3">
              <div className="flex items-center gap-2 text-emerald-400">
                <BookOpen className="w-4 h-4" />
                <h2 className="text-sm font-semibold text-zinc-100">Self-Serve Resources</h2>
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Most setup questions for local ZIP limits, APK trimming, domain meta tags, and CI/CD
                quality gates are covered in our guides.
              </p>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <a
                  href="/docs"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/docs');
                  }}
                  className="px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-emerald-500/40 text-zinc-200 transition"
                >
                  Quickstart Docs
                </a>
                <a
                  href="/changelog"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/changelog');
                  }}
                  className="px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-emerald-500/40 text-zinc-200 transition"
                >
                  Release Changelog
                </a>
                <a
                  href="/terms"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/terms');
                  }}
                  className="px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-emerald-500/40 text-zinc-200 transition"
                >
                  Scanning Rules
                </a>
                <a
                  href="/privacy"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/privacy');
                  }}
                  className="px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-emerald-500/40 text-zinc-200 transition"
                >
                  Privacy Policy
                </a>
              </div>
            </section>
          </div>

          {/* Brevo Contact Delivery Form */}
          <section className="lg:col-span-7 bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-4">
            <div className="flex items-center gap-2">
              <Mail className="w-4 h-4 text-emerald-400" />
              <h2 className="text-sm font-semibold text-zinc-100">Send a Message</h2>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="contact-name" className="block text-xs text-zinc-400 mb-1">
                    Your Name
                  </label>
                  <input
                    id="contact-name"
                    type="text"
                    required
                    maxLength={100}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Alex Rivera"
                    className="w-full rounded-lg bg-zinc-950 border border-zinc-800 focus:border-emerald-500 focus:outline-none px-3 py-2 text-xs text-zinc-100"
                  />
                </div>
                <div>
                  <label htmlFor="contact-email" className="block text-xs text-zinc-400 mb-1">
                    Reply Email
                  </label>
                  <input
                    id="contact-email"
                    type="email"
                    required
                    maxLength={255}
                    value={senderEmail}
                    onChange={(e) => setSenderEmail(e.target.value)}
                    placeholder="you@company.com"
                    className="w-full rounded-lg bg-zinc-950 border border-zinc-800 focus:border-emerald-500 focus:outline-none px-3 py-2 text-xs text-zinc-100"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="contact-topic" className="block text-xs text-zinc-400 mb-1">
                  Topic
                </label>
                <select
                  id="contact-topic"
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  className="w-full rounded-lg bg-zinc-950 border border-zinc-800 focus:border-emerald-500 focus:outline-none px-3 py-2 text-xs text-zinc-100"
                >
                  {TOPICS.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="contact-message" className="block text-xs text-zinc-400">
                    Message
                  </label>
                  <span className="text-[11px] font-mono text-zinc-500 tabular-nums">
                    {message.length}/3000
                  </span>
                </div>
                <textarea
                  id="contact-message"
                  required
                  minLength={10}
                  maxLength={3000}
                  rows={5}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Share steps to reproduce, target scan type (GitHub, ZIP, APK, live URL), or feature context..."
                  className="w-full rounded-lg bg-zinc-950 border border-zinc-800 focus:border-emerald-500 focus:outline-none px-3 py-2 text-xs text-zinc-100 resize-y"
                />
              </div>

              {submitSuccess && (
                <div
                  role="status"
                  className="rounded-xl bg-emerald-950/50 border border-emerald-500/30 px-3.5 py-2.5 text-xs text-emerald-200 flex items-center gap-2"
                >
                  <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>{submitSuccess}</span>
                </div>
              )}

              {submitError && (
                <div
                  role="alert"
                  className="rounded-xl bg-red-950/60 border border-red-800 px-3.5 py-2.5 text-xs text-red-200 flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  <span>{submitError}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <button
                  type="submit"
                  disabled={sending}
                  aria-busy={sending}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 disabled:cursor-not-allowed text-zinc-950 text-xs font-semibold transition cursor-pointer"
                >
                  {sending ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  {sending ? 'Sending...' : 'Send Message'}
                </button>

                {fallbackMailtoHref && (
                  <a
                    href={fallbackMailtoHref}
                    className="text-[11px] text-zinc-400 hover:text-emerald-400 underline underline-offset-2 transition"
                  >
                    Prefer your own mail app? Open draft instead
                  </a>
                )}
              </div>
            </form>
          </section>
        </div>
      </main>

      {footer}
    </div>
  );
}
