import React, { useState, useEffect } from 'react';
import { Mail, KeyRound, X, Eye, EyeOff } from 'lucide-react';
import { HermesIMAPCredentials } from '../types/arena';
import { inferImapServerFromEmail } from '../utils/hermesMailService';

interface HermesCredentialsModalProps {
  isOpen: boolean;
  initialCredentials: HermesIMAPCredentials | null;
  isSyncing?: boolean;
  syncError?: string | null;
  onSaveAndFetch: (credentials: HermesIMAPCredentials) => void;
  onSkipLater: () => void;
}

export const HermesCredentialsModal: React.FC<HermesCredentialsModalProps> = ({
  isOpen,
  initialCredentials,
  isSyncing = false,
  syncError = null,
  onSaveAndFetch,
  onSkipLater,
}) => {
  const [email, setEmail] = useState<string>(
    initialCredentials?.email || ''
  );
  const [appPassword, setAppPassword] = useState<string>(
    initialCredentials?.appPassword || ''
  );
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setEmail(initialCredentials?.email || '');
      setAppPassword(initialCredentials?.appPassword || '');
      setValidationError(null);
    }
  }, [isOpen, initialCredentials]);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const resolvedEmail = email.trim();
    const resolvedPassword = appPassword.trim();
    if (!resolvedEmail || !resolvedPassword) {
      setValidationError(
        'Enter both your Email and App Password to sync live SEEN mail, or click Skip.'
      );
      return;
    }
    setValidationError(null);
    onSaveAndFetch({
      email: resolvedEmail,
      appPassword: resolvedPassword,
      imapServer: inferImapServerFromEmail(resolvedEmail),
    });
  };

  const activeError = syncError || validationError;

  return (
    <div
      data-testid="hermes-credentials-modal"
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#050811]/75 backdrop-blur-sm p-4"
    >
      <div className="relative w-full max-w-sm rounded-xl border border-emerald-500/45 bg-[#0B101E]/95 text-slate-100 shadow-[0_0_32px_rgba(16,185,129,0.2)] overflow-hidden">
        <div className="h-1 w-full bg-gradient-to-r from-emerald-500 via-amber-400 to-emerald-500" />

        {/* Compact Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800/90 bg-[#0F172A]/80">
          <div className="flex items-center gap-2">
            <Mail className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm font-bold tracking-wide text-slate-100">
              Hermes Mail Sync
            </h2>
          </div>

          <button
            type="button"
            onClick={onSkipLater}
            aria-label="Close"
            className="p-1 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-slate-800/70 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Minimal Form Body */}
        <form onSubmit={handleSubmit} className="p-4 space-y-3">
          {activeError && (
            <div
              data-testid="hermes-sync-error"
              className="rounded-lg border border-rose-500/50 bg-rose-950/60 px-3 py-2 text-[11px] font-mono text-rose-200 leading-relaxed"
            >
              {activeError}
            </div>
          )}
          {/* Email */}
          <div className="space-y-1">
            <label
              htmlFor="hermes-email-input"
              className="flex items-center gap-1.5 text-xs font-medium text-slate-300"
            >
              <Mail className="w-3.5 h-3.5 text-emerald-400" />
              <span>Email</span>
            </label>
            <input
              id="hermes-email-input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder="you@example.com"
              autoComplete="email"
              className="w-full rounded-lg border border-slate-800 bg-[#070B14] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400/30 font-mono"
            />
          </div>

          {/* App Password */}
          <div className="space-y-1">
            <label
              htmlFor="hermes-password-input"
              className="flex items-center gap-1.5 text-xs font-medium text-slate-300"
            >
              <KeyRound className="w-3.5 h-3.5 text-amber-400" />
              <span>App Password</span>
            </label>
            <div className="relative flex items-center">
              <input
                id="hermes-password-input"
                type={showPassword ? 'text' : 'password'}
                value={appPassword}
                onChange={(e) => setAppPassword(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                placeholder="xxxx xxxx xxxx xxxx"
                autoComplete="off"
                className="w-full rounded-lg border border-slate-800 bg-[#070B14] pl-3 pr-9 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400/30 font-mono"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-2.5 p-1 text-slate-400 hover:text-slate-200 cursor-pointer"
                aria-label={showPassword ? 'Hide App Password' : 'Show App Password'}
              >
                {showPassword ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          {/* Actions */}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              data-testid="hermes-modal-skip"
              onClick={onSkipLater}
              className="px-3.5 py-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 hover:bg-slate-800 text-xs font-medium text-slate-300 hover:text-slate-100 transition-colors cursor-pointer"
            >
              Skip
            </button>

            <button
              type="submit"
              data-testid="hermes-modal-save-fetch"
              disabled={isSyncing}
              className="px-4 py-1.5 rounded-lg bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-semibold text-xs shadow-[0_0_14px_rgba(16,185,129,0.3)] transition-all cursor-pointer disabled:opacity-60"
            >
              {isSyncing ? 'Syncing...' : 'Save & Sync'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
