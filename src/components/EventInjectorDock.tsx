import React, { useState } from 'react';
import { Send, Zap, Trash2, Mail, KeyRound, CheckCircle2 } from 'lucide-react';

interface EventInjectorDockProps {
  onInitializeZeus: () => void;
  onSubmitZeusTask: (prompt: string) => void;
  onClearArena: () => void;
  onSpawnHermes: () => void;
  onOpenHermesCredentials: () => void;
  hasHermesCredentials: boolean;
  hermesContextCount: number;
}

export const EventInjectorDock: React.FC<EventInjectorDockProps> = ({
  onInitializeZeus,
  onSubmitZeusTask,
  onClearArena,
  onSpawnHermes,
  onOpenHermesCredentials,
  hasHermesCredentials,
  hermesContextCount,
}) => {
  const [zeusPrompt, setZeusPrompt] = useState<string>('');

  const handlePromptSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = zeusPrompt.trim();
    if (!trimmed) return;
    onSubmitZeusTask(trimmed);
    setZeusPrompt('');
  };

  return (
    <aside
      data-control-dock="true"
      aria-label="Council Command & Prompt Dock"
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      className="w-[26rem] max-w-[calc(100vw-2rem)] bg-[#0B0F17]/90 backdrop-blur-md border border-[#1E293B] rounded-xl p-3.5 text-slate-100 shadow-2xl select-text space-y-2.5"
    >
      {/* Top Action Row: Initialize Zeus + Summon Hermes (Messenger & Intel) + IMAP Credentials */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onInitializeZeus}
          className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
        >
          <Zap className="w-3.5 h-3.5 fill-slate-950" />
          <span>Initialize Zeus</span>
        </button>

        <button
          type="button"
          data-testid="spawn-hermes-button"
          onClick={onSpawnHermes}
          title="Summon Hermes (7th God — Messenger & Context Intel) to sync read (SEEN) emails"
          className="flex items-center justify-center gap-1.5 px-3 py-2 bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/60 text-emerald-300 font-semibold text-xs rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-[0_0_12px_rgba(16,185,129,0.18)]"
        >
          <Mail className="w-3.5 h-3.5 text-emerald-300" />
          <span>Summon Hermes</span>
        </button>

        <button
          type="button"
          data-testid="hermes-credentials-button"
          onClick={onOpenHermesCredentials}
          title={
            hasHermesCredentials
              ? 'Hermes IMAP credentials saved — click to edit or re-sync read mails'
              : 'Configure Hermes IMAP email credentials (optional)'
          }
          className={`flex items-center gap-1 px-2.5 py-2 rounded-lg border text-xs font-mono transition-colors cursor-pointer shrink-0 ${
            hasHermesCredentials
              ? 'bg-emerald-950/80 border-emerald-500/60 text-emerald-300 hover:bg-emerald-900/70'
              : 'bg-slate-900/90 border-slate-700/80 text-slate-300 hover:border-amber-400/60 hover:text-amber-300'
          }`}
        >
          {hasHermesCredentials ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
          ) : (
            <KeyRound className="w-3.5 h-3.5 text-amber-400" />
          )}
          <span className="text-[10px] uppercase tracking-wider">
            {hasHermesCredentials ? 'IMAP' : 'Keys'}
          </span>
        </button>
      </div>

      {/* Controlled 'Prompt Zeus' Text Input + Submit & Clear Arena Buttons */}
      <form onSubmit={handlePromptSubmit} className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="prompt-zeus-input"
            className="block text-xs font-medium text-slate-300"
          >
            Prompt Zeus
          </label>
          {hermesContextCount > 0 && (
            <span
              data-testid="hermes-context-badge"
              onClick={onOpenHermesCredentials}
              title="Hermes read-mail context is attached to Zeus & Council prompts (click to configure)"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-emerald-500/45 bg-emerald-950/70 text-[10px] font-mono text-emerald-300 cursor-pointer hover:border-emerald-400"
            >
              <Mail className="w-2.5 h-2.5 text-emerald-400" />
              <span>Hermes Context ({hermesContextCount} SEEN)</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <input
            id="prompt-zeus-input"
            type="text"
            value={zeusPrompt}
            onChange={(e) => setZeusPrompt(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
            placeholder="Ask Athena, sync Hermes mails, or assign a task..."
            autoComplete="off"
            className="w-full bg-[#070B14] border border-[#1E293B] focus:border-amber-500 rounded-lg px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!zeusPrompt.trim()}
            className="px-3 py-2 bg-amber-500 hover:bg-amber-400 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:cursor-not-allowed"
            title="Emit zeus_task WebSocket payload with your typed prompt"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Submit</span>
          </button>
          <button
            type="button"
            onClick={onClearArena}
            className="px-2.5 py-2 bg-slate-800/90 hover:bg-rose-500/20 hover:border-rose-500/50 text-slate-300 hover:text-rose-300 border border-[#1E293B] rounded-lg text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            title="Emit arena_reset WebSocket event to despawn all agents and clear the terminal"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear Arena</span>
          </button>
        </div>
      </form>
    </aside>
  );
};
