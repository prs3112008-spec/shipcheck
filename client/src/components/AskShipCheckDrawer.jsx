import { useEffect, useRef, useState } from 'react';
import { X, Send, Loader2, Sparkles, RotateCcw, Lock } from 'lucide-react';
import { apiRequest } from '../lib/api';

const STARTER_PROMPTS = [
  'What should I fix first before launch?',
  'Explain my biggest risk in plain English',
  'Give me a 1-hour fix plan',
];

export default function AskShipCheckDrawer({
  open,
  scanId,
  projectName = 'your project',
  billing = null,
  onClose,
  onRequireUpgrade,
  onRefreshBilling,
}) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const [quotaOverride, setQuotaOverride] = useState(null);
  const inputRef = useRef(null);
  const bottomRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;

    function handleKeyDown(e) {
      if (e.key === 'Escape') {
        onClose?.();
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    const focusTimer = setTimeout(() => {
      inputRef.current?.focus();
    }, 60);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      clearTimeout(focusTimer);
    };
  }, [open, onClose]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, asking]);

  if (!open) return null;

  const isPro = billing?.plan === 'pro';
  const defaultLimit = Number(billing?.limits?.askQuestionsPerMonth ?? (isPro ? 50 : 5));
  const defaultUsed = Number(billing?.usage?.ask_questions_used ?? 0);
  const usedCount = quotaOverride ? quotaOverride.ask_questions_used : defaultUsed;
  const limitCount = quotaOverride ? quotaOverride.limit : defaultLimit;
  const remainingCount = Math.max(0, limitCount - usedCount);

  async function handleAsk(questionText) {
    const clean = String(questionText ?? input).trim();
    if (!clean || asking || !scanId) return;

    setError('');
    setInput('');
    const nextUserMsg = { role: 'user', content: clean.slice(0, 1000) };
    const historyToSend = messages.slice(-6).map((m) => ({
      role: m.role,
      content: m.content,
    }));

    setMessages((prev) => [...prev, nextUserMsg]);
    setAsking(true);

    try {
      const data = await apiRequest(`/api/scans/${scanId}/ask`, {
        method: 'POST',
        body: {
          question: nextUserMsg.content,
          history: historyToSend,
        },
      });

      if (data?.usage) {
        setQuotaOverride(data.usage);
      }
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: data?.answer || 'No response returned.',
        },
      ]);
      if (typeof onRefreshBilling === 'function') {
        onRefreshBilling();
      }
    } catch (err) {
      if ((err?.status === 402 || err?.code === 'UPGRADE_REQUIRED') && typeof onRequireUpgrade === 'function') {
        onRequireUpgrade(
          err.data || {
            error: err.message,
            code: 'UPGRADE_REQUIRED',
            requiredPlan: 'pro',
            feature: 'ask_shipcheck',
          }
        );
      }
      setError(err.message || 'Ask ShipCheck failed to generate an answer.');
    } finally {
      setAsking(false);
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    handleAsk(input);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Ask ShipCheck Report Assistant"
    >
      <aside className="w-full max-w-lg h-full bg-zinc-950 border-l border-zinc-800 flex flex-col shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-800 bg-zinc-900/70 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-400 shrink-0" />
              <h2 className="text-sm font-bold text-zinc-100 truncate">Ask ShipCheck</h2>
              <span className="text-[10px] font-mono tabular-nums px-2 py-0.5 rounded-full bg-zinc-950 border border-zinc-800 text-zinc-300">
                {remainingCount}/{limitCount} left
              </span>
            </div>
            <p className="text-[11px] text-zinc-400 truncate mt-0.5">
              Grounded in sanitized report metadata for <strong className="text-zinc-200">{projectName}</strong>
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setMessages([]);
                  setError('');
                }}
                title="Clear conversation"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-300 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Ask ShipCheck drawer"
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Conversation Area */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {messages.length === 0 ? (
            <div className="space-y-4">
              <div className="rounded-xl bg-zinc-900/70 border border-zinc-800 p-4 space-y-1.5">
                <p className="text-xs font-medium text-zinc-200">
                  Ask anything about this scan&apos;s security findings, score, or launch plan.
                </p>
                <p className="text-[11px] text-zinc-400">
                  Only sanitized titles, CWEs, paths, and summary counts are shared with Gemini — raw tokens, secrets, and <code className="text-zinc-300">.env</code> values never leave your environment.
                </p>
              </div>

              <div className="space-y-2">
                <p className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">
                  Starter Questions
                </p>
                <div className="flex flex-col gap-2">
                  {STARTER_PROMPTS.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      disabled={asking || remainingCount <= 0}
                      onClick={() => handleAsk(chip)}
                      className="text-left px-3.5 py-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800/90 border border-zinc-800 hover:border-emerald-500/40 text-xs text-zinc-200 transition cursor-pointer disabled:opacity-50"
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {messages.map((msg, idx) => (
                <div
                  key={idx}
                  className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                      msg.role === 'user'
                        ? 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-100'
                        : 'bg-zinc-900 border border-zinc-800 text-zinc-200'
                    }`}
                  >
                    {msg.content}
                  </div>
                </div>
              ))}

              {asking && (
                <div className="flex justify-start">
                  <div className="inline-flex items-center gap-2 rounded-2xl bg-zinc-900 border border-zinc-800 px-3.5 py-2 text-xs text-zinc-400">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                    Analyzing scan context...
                  </div>
                </div>
              )}
              <div ref={bottomRef} />
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-xl bg-red-950/60 border border-red-800 p-3 text-xs text-red-200 space-y-2"
            >
              <p>{error}</p>
              {remainingCount <= 0 && !isPro && typeof onRequireUpgrade === 'function' && (
                <button
                  type="button"
                  onClick={() =>
                    onRequireUpgrade({
                      error: 'Monthly Ask ShipCheck quota reached (5/month on Free). Upgrade to Pro for 50 questions/month.',
                      code: 'UPGRADE_REQUIRED',
                      requiredPlan: 'pro',
                      feature: 'ask_shipcheck',
                    })
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-[11px] cursor-pointer"
                >
                  <Lock className="w-3 h-3" />
                  Upgrade to Pro (50/month)
                </button>
              )}
            </div>
          )}
        </div>

        {/* Input Footer */}
        <form onSubmit={handleSubmit} className="p-4 border-t border-zinc-800 bg-zinc-900/50 space-y-2">
          <div className="flex items-end gap-2">
            <textarea
              ref={inputRef}
              rows={2}
              maxLength={1000}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleAsk(input);
                }
              }}
              placeholder={
                remainingCount <= 0
                  ? 'Monthly Ask ShipCheck limit reached'
                  : 'Ask about priorities, risk impact, or how to fix a finding...'
              }
              disabled={asking || remainingCount <= 0}
              className="flex-1 resize-none rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500 disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={asking || !input.trim() || remainingCount <= 0}
              aria-label="Send question"
              className="inline-flex items-center justify-center p-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 disabled:cursor-not-allowed text-zinc-950 transition cursor-pointer shrink-0"
            >
              {asking ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            </button>
          </div>
          <div className="flex items-center justify-between text-[10px] text-zinc-500 font-mono tabular-nums">
            <span>Enter to send · Esc to close</span>
            <span>{input.length}/1000</span>
          </div>
        </form>
      </aside>
    </div>
  );
}
