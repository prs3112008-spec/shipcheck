import { Terminal, Home, ShieldCheck, BookOpen, Compass } from 'lucide-react';

export default function NotFoundPage({ path = '', isAuthenticated = false, onNavigate, footer = null }) {
  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      <header className="border-b border-zinc-800 bg-zinc-900/90 backdrop-blur">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/');
            }}
            className="flex items-center gap-2"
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
          </a>

          <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/30">
            HTTP 404
          </span>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="max-w-lg w-full bg-zinc-900 border border-zinc-800 rounded-2xl p-6 sm:p-8 text-center space-y-5 shadow-2xl">
          <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-400 flex items-center justify-center mx-auto">
            <Compass className="w-6 h-6" />
          </div>

          <div className="space-y-2">
            <p className="text-xs font-mono uppercase tracking-widest text-amber-400">
              404 · Page Not Found
            </p>
            <h1 className="text-2xl font-bold text-zinc-100">
              This route does not exist in ShipCheck
            </h1>
            <p className="text-xs text-zinc-400 leading-relaxed">
              The path{' '}
              <code className="px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-zinc-200 font-mono">
                {path || '/'}
              </code>{' '}
              could not be matched to an active workspace or documentation page.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/');
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition"
            >
              <Home className="w-3.5 h-3.5" />
              Back to Home
            </a>
            <a
              href="/audit"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/audit');
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 text-xs font-medium transition"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              {isAuthenticated ? 'Pre-Launch Audit' : 'Sign In to Audit'}
            </a>
            <a
              href="/docs"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/docs');
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 text-xs font-medium transition"
            >
              <BookOpen className="w-3.5 h-3.5 text-emerald-400" />
              Docs
            </a>
          </div>
        </div>
      </main>

      {footer}
    </div>
  );
}
