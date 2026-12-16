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
} from 'lucide-react';

const SUPPORT_EMAIL = 'security@shipcheck.dev';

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
  const [submitted, setSubmitted] = useState(false);
  const [copiedEmail, setCopiedEmail] = useState(false);

  async function handleCopyEmail() {
    try {
      await navigator.clipboard.writeText(SUPPORT_EMAIL);
      setCopiedEmail(true);
      setTimeout(() => setCopiedEmail(false), 1800);
    } catch {
      // Ignore clipboard permission denials
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    const subject = `[ShipCheck · ${topic}] ${name.trim() || 'Developer Inquiry'}`;
    const body = [
      `Name: ${name.trim() || 'N/A'}`,
      `Reply Email: ${senderEmail.trim() || 'N/A'}`,
      `Topic: ${topic}`,
      '',
      message.trim(),
    ].join('\n');

    const mailtoHref = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(
      subject
    )}&body=${encodeURIComponent(body)}`;

    setSubmitted(true);
    if (typeof window !== 'undefined') {
      window.location.href = mailtoHref;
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
              v5.1.0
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
            Reach the ShipCheck Team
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
                <h2 className="text-sm font-semibold text-zinc-100">Security Disclosure</h2>
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Found a vulnerability in ShipCheck&apos;s API, SSRF guards, or audit sandbox? Please
                send responsible disclosure details directly so we can triage and patch promptly.
              </p>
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

          {/* Feedback / Mailto Form */}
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
                <label htmlFor="contact-message" className="block text-xs text-zinc-400 mb-1">
                  Message
                </label>
                <textarea
                  id="contact-message"
                  required
                  rows={5}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Share steps to reproduce, target scan type (GitHub, ZIP, APK, live URL), or feature context..."
                  className="w-full rounded-lg bg-zinc-950 border border-zinc-800 focus:border-emerald-500 focus:outline-none px-3 py-2 text-xs text-zinc-100 resize-y"
                />
              </div>

              {submitted && (
                <div
                  role="status"
                  className="rounded-xl bg-emerald-950/50 border border-emerald-500/30 px-3.5 py-2.5 text-xs text-emerald-200"
                >
                  Your default mail client was opened with a pre-filled draft to{' '}
                  <span className="font-mono text-emerald-300">{SUPPORT_EMAIL}</span>. If nothing
                  opened, copy the address on the left and send your note directly.
                </div>
              )}

              <button
                type="submit"
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                Open Draft in Mail App
              </button>
            </form>
          </section>
        </div>
      </main>

      {footer}
    </div>
  );
}
