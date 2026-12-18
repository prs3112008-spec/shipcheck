import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';

const GOOGLE_CLIENT_ID = String(import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();
const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';

let gisLoadPromise = null;

function loadGoogleIdentityScript() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Google Sign-In requires a browser environment.'));
  }
  if (window.google?.accounts?.id) {
    return Promise.resolve(window.google.accounts.id);
  }
  if (gisLoadPromise) {
    return gisLoadPromise;
  }

  gisLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${GIS_SCRIPT_SRC}"]`);
    if (existing) {
      existing.addEventListener('load', () => {
        if (window.google?.accounts?.id) {
          resolve(window.google.accounts.id);
        } else {
          gisLoadPromise = null;
          reject(new Error('Google Sign-In initialized unexpectedly.'));
        }
      });
      existing.addEventListener('error', () => {
        gisLoadPromise = null;
        reject(new Error('Google Sign-In was blocked by the browser or an extension.'));
      });
      return;
    }

    const script = document.createElement('script');
    script.src = GIS_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.google?.accounts?.id) {
        resolve(window.google.accounts.id);
      } else {
        gisLoadPromise = null;
        reject(new Error('Google Sign-In script loaded without identity client.'));
      }
    };
    script.onerror = () => {
      gisLoadPromise = null;
      reject(new Error('Google Sign-In could not be loaded (check ad/tracker blockers).'));
    };
    document.head.appendChild(script);
  });

  return gisLoadPromise;
}

export default function GoogleSignInButton({
  mode = 'login',
  disabled = false,
  onCredential,
  onError,
}) {
  const wrapperRef = useRef(null);
  const buttonContainerRef = useRef(null);
  const onCredentialRef = useRef(onCredential);
  const onErrorRef = useRef(onError);
  const [ready, setReady] = useState(false);
  const [scriptError, setScriptError] = useState('');
  const [buttonWidth, setButtonWidth] = useState(320);

  useEffect(() => {
    onCredentialRef.current = onCredential;
    onErrorRef.current = onError;
  }, [onCredential, onError]);

  useEffect(() => {
    if (!GOOGLE_CLIENT_ID || !wrapperRef.current) return undefined;

    const updateWidth = () => {
      const measured = wrapperRef.current?.clientWidth || 320;
      const clamped = Math.max(220, Math.min(396, Math.floor(measured)));
      setButtonWidth(clamped);
    };

    updateWidth();
    if (typeof ResizeObserver === 'undefined') return undefined;

    const observer = new ResizeObserver(updateWidth);
    observer.observe(wrapperRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!GOOGLE_CLIENT_ID) return undefined;

    let active = true;

    loadGoogleIdentityScript()
      .then((googleId) => {
        if (!active || !buttonContainerRef.current) return;

        googleId.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: (response) => {
            if (response?.credential) {
              onCredentialRef.current?.(response.credential);
            } else {
              onErrorRef.current?.('Google Sign-In did not return a valid credential.');
            }
          },
          auto_select: false,
          cancel_on_tap_outside: true,
        });

        buttonContainerRef.current.innerHTML = '';
        googleId.renderButton(buttonContainerRef.current, {
          type: 'standard',
          theme: 'filled_black',
          size: 'large',
          text: mode === 'register' ? 'signup_with' : 'continue_with',
          shape: 'rectangular',
          logo_alignment: 'left',
          width: buttonWidth,
        });

        setScriptError('');
        setReady(true);
      })
      .catch((err) => {
        if (!active) return;
        const msg =
          err?.message ||
          'Google Sign-In is unavailable in this browser session. Use email and password instead.';
        setScriptError(msg);
        onErrorRef.current?.(msg);
      });

    return () => {
      active = false;
    };
  }, [mode, buttonWidth]);

  if (!GOOGLE_CLIENT_ID) {
    return null;
  }

  return (
    <div className="space-y-3.5 pt-1">
      <div className="relative flex items-center" aria-hidden="true">
        <div className="flex-1 border-t border-zinc-800" />
        <span className="px-3 text-[11px] font-mono uppercase tracking-wider text-zinc-500">
          or
        </span>
        <div className="flex-1 border-t border-zinc-800" />
      </div>

      <div ref={wrapperRef} className="w-full">
        {scriptError ? (
          <p className="rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-[11px] text-zinc-400 text-center">
            {scriptError}
          </p>
        ) : (
          <div className="relative flex flex-col items-center justify-center min-h-[40px]">
            {!ready && (
              <div className="w-full h-[40px] rounded-lg bg-zinc-950 border border-zinc-800 flex items-center justify-center gap-2 text-xs text-zinc-400">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                Loading Google Sign-In...
              </div>
            )}
            <div
              ref={buttonContainerRef}
              style={{ colorScheme: 'light', width: `${buttonWidth}px` }}
              className={`mx-auto h-[40px] rounded-[4px] overflow-hidden bg-[#131314] [&_iframe]:!block [&_iframe]:!m-0 ${
                disabled ? 'pointer-events-none opacity-60' : ''
              } ${ready ? 'block' : 'hidden'}`}
            />
          </div>
        )}
      </div>

      <p className="text-[11px] text-zinc-500 text-center leading-relaxed">
        By continuing with Google, you agree to ShipCheck&apos;s{' '}
        <a
          href="/terms"
          target="_blank"
          rel="noopener noreferrer"
          className="text-zinc-400 hover:text-emerald-300 underline underline-offset-2"
        >
          Terms
        </a>{' '}
        and{' '}
        <a
          href="/privacy"
          target="_blank"
          rel="noopener noreferrer"
          className="text-zinc-400 hover:text-emerald-300 underline underline-offset-2"
        >
          Privacy Policy
        </a>
        .
      </p>
    </div>
  );
}
