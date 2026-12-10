/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  Terminal,
  ChevronDown,
  ChevronUp,
  Anchor,
  Volume2,
  VolumeX,
  Palette,
  Search,
  X,
  Mail,
  KeyRound,
  RefreshCw,
  Maximize2,
  Minimize2,
  FolderOpen,
} from 'lucide-react';
import { motion } from 'motion/react';
import { PhaserArena, PhaserArenaHandle } from './components/PhaserArena';
import { EventInjectorDock } from './components/EventInjectorDock';
import { BoilerplateDrawer } from './components/BoilerplateDrawer';
import { HermesCredentialsModal } from './components/HermesCredentialsModal';
import { MountOlympusLogo } from './components/MountOlympusLogo';
import {
  AgentState,
  ArenaAgent,
  ArenaWebSocketEvent,
  HermesIMAPCredentials,
  HermesMailContextSummary,
  TerminalLogEntry,
} from './types/arena';
import {
  PANTHEON_ROSTER,
  generateRandomArenaCoords,
  parseZeusTaskPrompt,
  resolveAgentsFromRoleNames,
} from './data/pantheonRoster';
import {
  isDockSoundMuted,
  setDockSoundMuted,
  playDockSnapSound,
  playTaskSuccessSound,
  playToolTransitionSound,
  playUndockSound,
} from './utils/soundEffects';
import {
  loadSavedHermesCredentials,
  saveHermesCredentials,
  loadCachedHermesMailContext,
  syncHermesReadMails,
} from './utils/hermesMailService';
import { resolveApiUrl } from './utils/apiBaseUrl';

const DEFAULT_FASTAPI_WS_URL = 'ws://127.0.0.1:8000/ws';
const TYPEWRITER_INTERVAL_MS = 15;

export type TerminalTheme = 'Terminal Classic' | 'Matrix' | 'Cyberpunk';

export const TERMINAL_THEME_ORDER: TerminalTheme[] = [
  'Terminal Classic',
  'Matrix',
  'Cyberpunk',
];

interface TerminalThemeStyleConfig {
  id: string;
  label: TerminalTheme;
  shortLabel: string;
  containerClass: string;
  headerClass: string;
  themeBarClass: string;
  activePillClass: string;
  inactivePillClass: string;
  accentIconClass: string;
  titleClass: string;
  mutedTextClass: string;
  logCardClass: string;
  logTextClass: string;
  promptSymbolClass: string;
  cursorClass: string;
  streamingBadgeClass: string;
  dockActiveClass: string;
  dockInactiveClass: string;
  dockAnchorActiveClass: string;
  dockAnchorInactiveClass: string;
  filterInputWrapperClass: string;
  filterInputClass: string;
}

const TERMINAL_THEME_CONFIG: Record<TerminalTheme, TerminalThemeStyleConfig> = {
  'Terminal Classic': {
    id: 'classic',
    label: 'Terminal Classic',
    shortLabel: 'Classic',
    containerClass:
      'terminal-theme-classic bg-[#0B0F17]/80 border-[#1E293B] text-slate-100 shadow-2xl',
    headerClass: 'bg-[#111827]/75 border-[#1E293B]/80 text-slate-200',
    themeBarClass: 'bg-[#0B0F17]/70 border-[#1E293B]/70',
    activePillClass:
      'bg-cyan-500/20 border-cyan-400/60 text-cyan-300 shadow-[0_0_8px_rgba(34,211,238,0.2)]',
    inactivePillClass:
      'bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700',
    accentIconClass: 'text-cyan-400',
    titleClass: 'text-slate-200',
    mutedTextClass: 'text-slate-400',
    logCardClass: 'bg-[#111827]/70 border-[#1E293B]',
    logTextClass: 'text-slate-200',
    promptSymbolClass: 'text-cyan-500/70',
    cursorClass:
      'bg-cyan-400 shadow-[0_0_6px_rgba(34,211,238,0.8)]',
    streamingBadgeClass: 'text-cyan-400/90',
    dockActiveClass:
      'bg-cyan-950/75 border-cyan-500/50 text-cyan-300 shadow-[0_0_10px_rgba(34,211,238,0.2)]',
    dockInactiveClass: 'bg-[#0B0F17]/75 border-[#1E293B] text-slate-400',
    dockAnchorActiveClass: 'text-cyan-400',
    dockAnchorInactiveClass: 'text-slate-500',
    filterInputWrapperClass:
      'bg-[#0B0F17]/90 border-[#1E293B] focus-within:border-cyan-400/70 focus-within:ring-1 focus-within:ring-cyan-400/30',
    filterInputClass: 'text-slate-100 placeholder:text-slate-500',
  },
  Matrix: {
    id: 'matrix',
    label: 'Matrix',
    shortLabel: 'Matrix',
    containerClass:
      'terminal-theme-matrix bg-[#020C06]/90 border-emerald-500/60 text-emerald-300 shadow-[0_0_25px_rgba(16,185,129,0.22)]',
    headerClass: 'bg-[#041A0E]/85 border-emerald-500/40 text-emerald-300',
    themeBarClass: 'bg-[#021008]/80 border-emerald-500/30',
    activePillClass:
      'bg-emerald-500/25 border-emerald-400/80 text-emerald-200 shadow-[0_0_10px_rgba(16,185,129,0.35)]',
    inactivePillClass:
      'bg-[#03140A]/70 border-emerald-900/60 text-emerald-600 hover:text-emerald-300 hover:border-emerald-700',
    accentIconClass: 'text-emerald-400',
    titleClass: 'text-emerald-300 tracking-wider',
    mutedTextClass: 'text-emerald-500/80',
    logCardClass: 'bg-[#041E0F]/75 border-emerald-500/35',
    logTextClass: 'text-emerald-200',
    promptSymbolClass: 'text-emerald-400',
    cursorClass:
      'bg-emerald-400 shadow-[0_0_8px_rgba(16,185,129,0.95)]',
    streamingBadgeClass: 'text-emerald-300',
    dockActiveClass:
      'bg-emerald-950/80 border-emerald-400/60 text-emerald-200 shadow-[0_0_12px_rgba(16,185,129,0.3)]',
    dockInactiveClass:
      'bg-[#020C06]/80 border-emerald-900/70 text-emerald-600',
    dockAnchorActiveClass: 'text-emerald-400',
    dockAnchorInactiveClass: 'text-emerald-700',
    filterInputWrapperClass:
      'bg-[#020C06]/90 border-emerald-500/40 focus-within:border-emerald-400 focus-within:ring-1 focus-within:ring-emerald-400/35',
    filterInputClass: 'text-emerald-200 placeholder:text-emerald-700',
  },
  Cyberpunk: {
    id: 'cyberpunk',
    label: 'Cyberpunk',
    shortLabel: 'Cyberpunk',
    containerClass:
      'terminal-theme-cyberpunk bg-[#130524]/90 border-fuchsia-500/70 text-fuchsia-200 shadow-[0_0_26px_rgba(217,70,239,0.28)]',
    headerClass: 'bg-[#1F083A]/85 border-fuchsia-500/50 text-fuchsia-200',
    themeBarClass: 'bg-[#16052B]/80 border-fuchsia-500/35',
    activePillClass:
      'bg-fuchsia-500/25 border-amber-400/80 text-amber-300 shadow-[0_0_10px_rgba(217,70,239,0.4)]',
    inactivePillClass:
      'bg-[#1B0633]/70 border-fuchsia-900/60 text-fuchsia-400/70 hover:text-fuchsia-200 hover:border-fuchsia-600',
    accentIconClass: 'text-amber-400',
    titleClass: 'text-fuchsia-200 tracking-wide',
    mutedTextClass: 'text-fuchsia-400/80',
    logCardClass: 'bg-[#21083E]/75 border-fuchsia-500/40',
    logTextClass: 'text-fuchsia-100',
    promptSymbolClass: 'text-amber-400',
    cursorClass:
      'bg-amber-400 shadow-[0_0_8px_rgba(250,204,21,0.95)]',
    streamingBadgeClass: 'text-amber-300',
    dockActiveClass:
      'bg-fuchsia-950/80 border-amber-400/60 text-amber-300 shadow-[0_0_12px_rgba(217,70,239,0.35)]',
    dockInactiveClass:
      'bg-[#130524]/80 border-fuchsia-900/70 text-fuchsia-400/70',
    dockAnchorActiveClass: 'text-amber-400',
    dockAnchorInactiveClass: 'text-fuchsia-600',
    filterInputWrapperClass:
      'bg-[#130524]/90 border-fuchsia-500/45 focus-within:border-amber-400/80 focus-within:ring-1 focus-within:ring-amber-400/35',
    filterInputClass: 'text-fuchsia-100 placeholder:text-fuchsia-400/50',
  },
};

interface TypewriterLogEntryProps {
  entry: TerminalLogEntry;
  theme: TerminalTheme;
  initiallyCompleted: boolean;
  onComplete: (id: string) => void;
  onProgressScroll: () => void;
}

const TypewriterLogEntry: React.FC<TypewriterLogEntryProps> = ({
  entry,
  theme,
  initiallyCompleted,
  onComplete,
  onProgressScroll,
}) => {
  const themeStyles = TERMINAL_THEME_CONFIG[theme];
  const fullText = entry.text;
  const [revealedCount, setRevealedCount] = useState<number>(() =>
    initiallyCompleted ? fullText.length : 0
  );
  const [isTyping, setIsTyping] = useState<boolean>(
    () => !initiallyCompleted && fullText.length > 0
  );

  const onCompleteRef = useRef(onComplete);
  const onProgressScrollRef = useRef(onProgressScroll);
  const intervalRef = useRef<number | null>(null);

  useEffect(() => {
    onCompleteRef.current = onComplete;
    onProgressScrollRef.current = onProgressScroll;
  }, [onComplete, onProgressScroll]);

  useEffect(() => {
    if (initiallyCompleted || fullText.length === 0) {
      setRevealedCount(fullText.length);
      setIsTyping(false);
      onCompleteRef.current(entry.id);
      return;
    }

    setRevealedCount(0);
    setIsTyping(true);

    let currentIndex = 0;
    const step = fullText.length > 240 ? 2 : 1;

    const intervalId = window.setInterval(() => {
      currentIndex = Math.min(fullText.length, currentIndex + step);
      setRevealedCount(currentIndex);

      if (currentIndex % 12 === 0 || currentIndex >= fullText.length) {
        onProgressScrollRef.current();
      }

      if (currentIndex >= fullText.length) {
        window.clearInterval(intervalId);
        intervalRef.current = null;
        setIsTyping(false);
        onCompleteRef.current(entry.id);
      }
    }, TYPEWRITER_INTERVAL_MS);

    intervalRef.current = intervalId;

    return () => {
      window.clearInterval(intervalId);
      intervalRef.current = null;
    };
  }, [entry.id, fullText, initiallyCompleted]);

  const handleFastForward = () => {
    if (isTyping) {
      if (intervalRef.current !== null) {
        window.clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
      setRevealedCount(fullText.length);
      setIsTyping(false);
      onCompleteRef.current(entry.id);
      onProgressScrollRef.current();
    }
  };

  const visibleText = isTyping ? fullText.slice(0, revealedCount) : fullText;

  return (
    <div
      data-testid="terminal-log-entry"
      data-typing={isTyping ? 'true' : 'false'}
      onClick={handleFastForward}
      title={isTyping ? 'Click to reveal full output immediately' : undefined}
      className={`${themeStyles.logCardClass} border rounded-lg px-3 py-2 space-y-1 transition-colors`}
    >
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <div className="flex items-center gap-1.5">
          <span
            className="font-semibold"
            style={{
              color:
                theme === 'Matrix'
                  ? '#34D399'
                  : theme === 'Cyberpunk'
                    ? '#F472B6'
                    : entry.color,
            }}
          >
            {entry.agentName}
          </span>
          <span className={themeStyles.mutedTextClass}>·</span>
          <span className={themeStyles.mutedTextClass}>{entry.role}</span>
          {isTyping && (
            <span
              className={`text-[9px] ${themeStyles.streamingBadgeClass} uppercase tracking-wider animate-pulse`}
            >
              streaming
            </span>
          )}
        </div>
        <span className={`${themeStyles.mutedTextClass} tabular-nums`}>
          {new Date(entry.timestamp).toLocaleTimeString([], {
            hour12: false,
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })}
        </span>
      </div>
      <p
        data-testid="terminal-log-text"
        className={`${themeStyles.logTextClass} text-xs leading-relaxed whitespace-pre-wrap break-words`}
      >
        <span className={`${themeStyles.promptSymbolClass} select-none mr-1.5`}>
          &gt;
        </span>
        {visibleText}
        {isTyping && (
          <span
            data-testid="typewriter-cursor"
            aria-hidden="true"
            className={`inline-block w-1.5 h-3.5 ml-0.5 align-middle animate-pulse ${themeStyles.cursorClass}`}
          />
        )}
      </p>
    </div>
  );
};

export default function App() {
  const arenaRef = useRef<PhaserArenaHandle | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const terminalEndRef = useRef<HTMLDivElement | null>(null);
  const completedLogIdsRef = useRef<Set<string>>(new Set());

  // Arena starts completely empty; agents are static unless manually dragged with the mouse
  const [agents, setAgents] = useState<ArenaAgent[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);

  // Minimalist Output Terminal state (`task_output` WebSocket events)
  const [terminalLogs, setTerminalLogs] = useState<TerminalLogEntry[]>([]);
  const [terminalCollapsed, setTerminalCollapsed] = useState<boolean>(false);
  const [terminalTheme, setTerminalTheme] =
    useState<TerminalTheme>('Terminal Classic');
  const [logFilterQuery, setLogFilterQuery] = useState<string>('');

  const activeThemeConfig = TERMINAL_THEME_CONFIG[terminalTheme];

  const normalizedLogFilter = logFilterQuery.trim().toLowerCase();
  const filteredTerminalLogs = normalizedLogFilter
    ? terminalLogs.filter(
        (entry) =>
          entry.agentName.toLowerCase().includes(normalizedLogFilter) ||
          entry.role.toLowerCase().includes(normalizedLogFilter)
      )
    : terminalLogs;

  const handleCycleTerminalTheme = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      setTerminalTheme((prev) => {
        const currentIndex = TERMINAL_THEME_ORDER.indexOf(prev);
        const nextIndex = (currentIndex + 1) % TERMINAL_THEME_ORDER.length;
        return TERMINAL_THEME_ORDER[nextIndex];
      });
    },
    []
  );

  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [drawerSection, setDrawerSection] = useState<
    'commands' | 'code' | 'architecture' | 'atlas'
  >('commands');

  // Selected Project Folder for sandboxed code read/write/save
  const [activeProjectFolder, setActiveProjectFolder] = useState<string>(() => {
    try {
      return (
        window.localStorage.getItem('tartarus_selected_project_folder_v1') ||
        '.'
      );
    } catch {
      return '.';
    }
  });

  // Full-Screen / Full-Viewport state (Web Fullscreen API + Tauri v2 window + F11 shortcut)
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  const toggleFullscreen = useCallback(async () => {
    try {
      const win = window as Window & {
        __TAURI_INTERNALS__?: {
          invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
      };
      if (win.__TAURI_INTERNALS__?.invoke) {
        const nextState = !isFullscreen;
        await win.__TAURI_INTERNALS__.invoke('plugin:window|set_fullscreen', {
          label: 'main',
          value: nextState,
        });
        setIsFullscreen(nextState);
        window.dispatchEvent(new Event('resize'));
        return;
      }

      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        setIsFullscreen(true);
      } else if (document.exitFullscreen) {
        await document.exitFullscreen();
        setIsFullscreen(false);
      }
    } catch {
      // Fallback for iframe environments where requestFullscreen is restricted: toggle full-viewport state & trigger canvas resize
      setIsFullscreen((prev) => !prev);
    } finally {
      window.dispatchEvent(new Event('resize'));
    }
  }, [isFullscreen]);

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
      window.dispatchEvent(new Event('resize'));
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F11') {
        e.preventDefault();
        void toggleFullscreen();
      }
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [toggleFullscreen]);

  // Hermes (7th Pantheon God — Messenger & Context Intel) IMAP credential & Read-Mail (SEEN) context state
  const [hermesCredentials, setHermesCredentials] =
    useState<HermesIMAPCredentials | null>(() => loadSavedHermesCredentials());
  const [hermesMailContext, setHermesMailContext] =
    useState<HermesMailContextSummary | null>(() =>
      loadCachedHermesMailContext()
    );
  const [hermesModalOpen, setHermesModalOpen] = useState<boolean>(false);
  const [isSyncingHermes, setIsSyncingHermes] = useState<boolean>(false);
  const [hermesSyncError, setHermesSyncError] = useState<string | null>(null);
  const hermesCredentialsRef = useRef<HermesIMAPCredentials | null>(
    hermesCredentials
  );

  useEffect(() => {
    hermesCredentialsRef.current = hermesCredentials;
  }, [hermesCredentials]);

  const dockedAgents = agents.filter((a) => a.state === 'docks');
  const dockedCount = dockedAgents.length;

  // Magnetic bounce & sound feedback state triggered when an agent enters or leaves the 'docks' state
  const [dockBounceTick, setDockBounceTick] = useState<number>(0);
  const [isDockBouncing, setIsDockBouncing] = useState<boolean>(false);
  const [soundMuted, setSoundMuted] = useState<boolean>(() =>
    isDockSoundMuted()
  );
  const prevDockedIdsRef = useRef<Set<string>>(new Set());
  const dockBounceTimeoutRef = useRef<number | null>(null);

  const handleToggleDockSound = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      setSoundMuted((prev) => {
        const nextMuted = !prev;
        setDockSoundMuted(nextMuted);
        if (!nextMuted) {
          playDockSnapSound();
        }
        return nextMuted;
      });
    },
    []
  );

  const triggerMagneticDockBounce = useCallback(() => {
    setDockBounceTick((prev) => prev + 1);
    setIsDockBouncing(true);
    playDockSnapSound();
    if (dockBounceTimeoutRef.current !== null) {
      window.clearTimeout(dockBounceTimeoutRef.current);
    }
    dockBounceTimeoutRef.current = window.setTimeout(() => {
      setIsDockBouncing(false);
    }, 520);
  }, []);

  useEffect(() => {
    const currentDockedIds = new Set<string>(dockedAgents.map((a) => a.id));
    let newlyDocked = false;
    let newlyUndocked = false;

    currentDockedIds.forEach((id) => {
      if (!prevDockedIdsRef.current.has(id)) {
        newlyDocked = true;
      }
    });

    prevDockedIdsRef.current.forEach((id) => {
      if (!currentDockedIds.has(id)) {
        newlyUndocked = true;
      }
    });

    prevDockedIdsRef.current = currentDockedIds;

    if (newlyDocked) {
      triggerMagneticDockBounce();
    } else if (newlyUndocked) {
      playUndockSound();
    }
  }, [dockedAgents, triggerMagneticDockBounce]);

  const pendingTerminalTimersRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    const timers = pendingTerminalTimersRef.current;
    return () => {
      if (dockBounceTimeoutRef.current !== null) {
        window.clearTimeout(dockBounceTimeoutRef.current);
      }
      timers.forEach((timerId) => window.clearTimeout(timerId));
      timers.clear();
    };
  }, []);

  const scrollTerminalToBottom = useCallback(() => {
    if (!terminalCollapsed) {
      terminalEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [terminalCollapsed]);

  const handleMarkLogTyped = useCallback((id: string) => {
    completedLogIdsRef.current.add(id);
  }, []);

  // Auto-scroll output terminal when new LLM responses arrive
  useEffect(() => {
    scrollTerminalToBottom();
  }, [terminalLogs, scrollTerminalToBottom]);

  // Route incoming server or drag events into React state, Phaser scene, and Output Terminal
  const routeServerEventToPhaser = useCallback(
    (payload: ArenaWebSocketEvent, skipPhaserDispatch = false) => {
      const enriched: ArenaWebSocketEvent = {
        ...payload,
        id:
          payload.id ||
          `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: payload.timestamp || new Date().toISOString(),
      };

      // 1. Route immediately into Phaser.js scene so the floating text bubble
      //    appears above the agent in the arena before the output reaches the terminal
      if (!skipPhaserDispatch && enriched.type !== 'zeus_task') {
        arenaRef.current?.dispatchEventToScene(enriched);
      }

      // 2. Deliver LLM conversational response or technical status update to Minimalist Output Terminal
      //    after the floating arena bubble previews the truncated message
      if (enriched.type === 'task_output' && enriched.output) {
        const entry: TerminalLogEntry = {
          id:
            enriched.id ||
            `out-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          agentId: enriched.agentId || enriched.agent?.id || 'agent-athena',
          agentName: enriched.agentName || enriched.agent?.name || 'Athena',
          role:
            enriched.role ||
            enriched.agent?.role ||
            'Conversational / Chat',
          color: enriched.color || enriched.agent?.color || '#22D3EE',
          text: enriched.output,
          timestamp: enriched.timestamp,
        };
        const timerId = window.setTimeout(() => {
          pendingTerminalTimersRef.current.delete(timerId);
          setTerminalLogs((prev) => [...prev, entry]);
          setTerminalCollapsed(false);
          playTaskSuccessSound();
        }, 520);
        pendingTerminalTimersRef.current.add(timerId);
        return;
      }

      // 3. Synchronize React dynamic agent list
      if (enriched.type === 'init_arena' && Array.isArray(enriched.agents)) {
        setAgents(enriched.agents);
        if (enriched.agents.length > 0) {
          setSelectedAgentId(enriched.agents[0].id);
        } else {
          setSelectedAgentId(null);
        }
      } else if (
        (enriched.type === 'agent_spawn' ||
          enriched.type === 'agent_move' ||
          enriched.type === 'agent_state') &&
        enriched.agent
      ) {
        const incomingAgent = enriched.agent;
        const isHermesSpawn =
          enriched.type === 'agent_spawn' &&
          (incomingAgent.id === 'agent-hermes' ||
            incomingAgent.name.toLowerCase().includes('hermes'));

        setAgents((prev) => {
          const exists = prev.some((a) => a.id === incomingAgent.id);
          if (exists) {
            return prev.map((a) =>
              a.id === incomingAgent.id ? { ...a, ...incomingAgent } : a
            );
          }
          return [...prev, incomingAgent];
        });
        setSelectedAgentId((prev) => prev || incomingAgent.id);

        // Non-blocking popup on Hermes spawn when IMAP credentials are not saved yet
        if (isHermesSpawn && !hermesCredentialsRef.current) {
          setHermesModalOpen(true);
        }
      } else if (enriched.type === 'arena_reset') {
        pendingTerminalTimersRef.current.forEach((timerId) =>
          window.clearTimeout(timerId)
        );
        pendingTerminalTimersRef.current.clear();
        setAgents([]);
        setSelectedAgentId(null);
        setTerminalLogs([]);
        completedLogIdsRef.current.clear();
      }
    },
    []
  );

  // Execute Hermes Read-Mail (SEEN) context extraction and post summary into the Output Terminal under Hermes
  const executeHermesReadMailSync = useCallback(
    async (overrideCreds?: HermesIMAPCredentials | null) => {
      setIsSyncingHermes(true);
      setHermesSyncError(null);
      const hermesTemplate = PANTHEON_ROSTER.find(
        (p) => p.id === 'agent-hermes'
      )!;

      try {
        const summary = await syncHermesReadMails(
          overrideCreds !== undefined ? overrideCreds : hermesCredentialsRef.current
        );
        setHermesMailContext(summary);

        routeServerEventToPhaser({
          type: 'task_output',
          agentId: hermesTemplate.id,
          agentName: hermesTemplate.name,
          role: hermesTemplate.role,
          color: hermesTemplate.color,
          output: summary.formattedTerminalReport,
          timestamp: new Date().toISOString(),
          source: 'injector',
        });

        return summary;
      } catch (err) {
        const errMsg =
          err instanceof Error
            ? err.message
            : 'Hermes IMAP Read-Mail (SEEN) sync failed.';
        setHermesSyncError(errMsg);
        routeServerEventToPhaser({
          type: 'task_output',
          agentId: hermesTemplate.id,
          agentName: hermesTemplate.name,
          role: hermesTemplate.role,
          color: hermesTemplate.color,
          output: `Hermes · Caduceus Mail Uplink [IMAP ERROR]:\n${errMsg}`,
          timestamp: new Date().toISOString(),
          source: 'injector',
        });
        return null;
      } finally {
        setIsSyncingHermes(false);
      }
    },
    [routeServerEventToPhaser]
  );

  const handleSaveAndFetchHermesCredentials = useCallback(
    async (creds: HermesIMAPCredentials) => {
      playToolTransitionSound('dispatch');
      const saved = saveHermesCredentials(creds);
      setHermesCredentials(saved);
      hermesCredentialsRef.current = saved;
      const summary = await executeHermesReadMailSync(saved);
      if (summary) {
        setHermesModalOpen(false);
      }
    },
    [executeHermesReadMailSync]
  );

  const handleSkipHermesModal = useCallback(async () => {
    playToolTransitionSound('close');
    setHermesSyncError(null);
    setHermesModalOpen(false);
    // If Hermes is active on the arena and no context has been extracted yet, run a clean demo fallback sync
    if (!hermesMailContext) {
      await executeHermesReadMailSync(null);
    }
  }, [hermesMailContext, executeHermesReadMailSync]);

  // Quick Summon Hermes button handler: spawns Hermes onto the arena and either opens credential modal or runs read-mail sync
  const handleSpawnHermes = useCallback(async () => {
    const hermesTemplate = PANTHEON_ROSTER.find(
      (p) => p.id === 'agent-hermes'
    )!;
    const existingHermes = agents.find((a) => a.id === 'agent-hermes');
    const coords = existingHermes
      ? { x: existingHermes.x, y: existingHermes.y }
      : { x: hermesTemplate.defaultX, y: hermesTemplate.defaultY };

    routeServerEventToPhaser({
      type: 'agent_spawn',
      agent: {
        id: hermesTemplate.id,
        name: hermesTemplate.name,
        role: hermesTemplate.role,
        state: 'reviewing',
        x: coords.x,
        y: coords.y,
        color: hermesTemplate.color,
        task: 'Syncing read (SEEN) emails & extracting context intel',
      },
      timestamp: new Date().toISOString(),
      source: 'injector',
    });

    if (hermesCredentialsRef.current) {
      await executeHermesReadMailSync(hermesCredentialsRef.current);
    } else {
      setHermesModalOpen(true);
    }
  }, [agents, routeServerEventToPhaser, executeHermesReadMailSync]);

  // Establish live WebSocket connection to ws://127.0.0.1:8000/ws on mount
  const connectToFastApiWebSocket = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }

    if (wsRef.current) {
      wsRef.current.onclose = null;
      wsRef.current.onerror = null;
      wsRef.current.onmessage = null;
      wsRef.current.close();
      wsRef.current = null;
    }

    try {
      const socket = new WebSocket(DEFAULT_FASTAPI_WS_URL);
      wsRef.current = socket;

      socket.onmessage = (event: MessageEvent) => {
        try {
          const parsed = JSON.parse(event.data);
          routeServerEventToPhaser({
            ...parsed,
            source: 'websocket',
          });
        } catch (err) {
          console.error('Malformed WebSocket JSON frame:', err);
        }
      };

      socket.onclose = () => {
        reconnectTimerRef.current = window.setTimeout(() => {
          connectToFastApiWebSocket();
        }, 5000);
      };
    } catch {
      // Fallback to local orchestrator when local FastAPI server is not running
    }
  }, [routeServerEventToPhaser]);

  useEffect(() => {
    connectToFastApiWebSocket();
    return () => {
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
      }
    };
  }, [connectToFastApiWebSocket]);

  const handleSendOrInjectEvent = useCallback(
    (event: ArenaWebSocketEvent, skipPhaserDispatch = false) => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: event.type,
            prompt: event.prompt,
            agent: event.agent,
            agents: event.agents,
          })
        );
        if (skipPhaserDispatch) {
          routeServerEventToPhaser(event, true);
        }
      } else {
        routeServerEventToPhaser(event, skipPhaserDispatch);
      }
    },
    [routeServerEventToPhaser]
  );

  // 1. Initialize Zeus button handler: spawns only Zeus initially at the center
  const handleInitializeZeus = useCallback(() => {
    const zeusTemplate = PANTHEON_ROSTER[0];
    const existingZeus = agents.find((a) => a.id === 'agent-zeus');

    handleSendOrInjectEvent({
      type: 'agent_spawn',
      agent: {
        id: zeusTemplate.id,
        name: zeusTemplate.name,
        role: zeusTemplate.role,
        state: 'orchestrating',
        x: existingZeus ? existingZeus.x : 0,
        y: existingZeus ? existingZeus.y : 0,
        color: zeusTemplate.color,
        task: zeusTemplate.task,
      },
      timestamp: new Date().toISOString(),
      source: 'injector',
    });
  }, [agents, handleSendOrInjectEvent]);

  // 2. Clear Arena button handler: emits arena_reset to despawn all agents and clear terminal log
  const handleClearArena = useCallback(() => {
    playToolTransitionSound('close');
    routeServerEventToPhaser({
      type: 'arena_reset',
      agents: [],
      timestamp: new Date().toISOString(),
      source: 'injector',
    });

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'arena_reset',
        })
      );
    }
  }, [routeServerEventToPhaser]);

  // 3. Submit Task to Zeus ('zeus_task' WebSocket event) with Hermes Read-Mail Context attached
  const handleSubmitZeusTask = useCallback(
    async (prompt: string) => {
      const cleanPrompt = prompt.trim();
      if (!cleanPrompt) return;

      playToolTransitionSound('dispatch');
      const zeusTemplate = PANTHEON_ROSTER[0];
      const existingZeus = agents.find((a) => a.id === 'agent-zeus');

      // Instant Visual Feedback (0ms): Immediately set Zeus to active 'orchestrating' state in Phaser
      routeServerEventToPhaser({
        type: existingZeus ? 'agent_state' : 'agent_spawn',
        agent: {
          id: zeusTemplate.id,
          name: zeusTemplate.name,
          role: zeusTemplate.role,
          state: 'orchestrating',
          x: existingZeus ? existingZeus.x : 0,
          y: existingZeus ? existingZeus.y : 0,
          color: zeusTemplate.color,
          task: `Orchestrating: ${cleanPrompt}`,
        },
        timestamp: new Date().toISOString(),
        source: 'injector',
      });

      const activeMailContext = hermesMailContext?.promptContextBlock || '';
      const promptWithMailContext = activeMailContext
        ? `${cleanPrompt}\n\n[Hermes Read-Mail Context (SEEN)]:\n${activeMailContext}`
        : cleanPrompt;

      // Parse optional inline sandboxed file write directives:
      // e.g. "save file notes/plan.md: # Plan..." or "write file src/demo.txt: hello"
      const inlineWriteMatch = cleanPrompt.match(
        /^(?:save|write|create)\s+file\s+([^\s:]+)\s*:\s*([\s\S]+)$/i
      );
      const parsedFileEdits = inlineWriteMatch
        ? [
            {
              relativePath: inlineWriteMatch[1].trim(),
              content: inlineWriteMatch[2],
            },
          ]
        : [];

      if (
        parsedFileEdits.length === 0 &&
        wsRef.current &&
        wsRef.current.readyState === WebSocket.OPEN
      ) {
        wsRef.current.send(
          JSON.stringify({
            type: 'zeus_task',
            prompt: promptWithMailContext,
            mailContext: activeMailContext,
          })
        );
        return;
      }

      let matchedSpecialists = parseZeusTaskPrompt(cleanPrompt);
      let llmOutputText = '';

      try {
        const res = await fetch(resolveApiUrl('/api/zeus-orchestrate'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: cleanPrompt,
            mailContext: activeMailContext,
            workspaceRoot: activeProjectFolder || '.',
            fileEdits: parsedFileEdits,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.agents) && data.agents.length > 0) {
            const resolved = resolveAgentsFromRoleNames(data.agents);
            if (resolved.length > 0) {
              matchedSpecialists = resolved;
            }
          }
          if (typeof data.output === 'string' && data.output.trim()) {
            llmOutputText = data.output.trim();
          }
        }
      } catch {
        // Fallback to local specialist matching if offline
      }

      const nowIso = new Date().toISOString();
      const hermesSelected = matchedSpecialists.some(
        (spec) => spec.id === 'agent-hermes'
      );

      // Concurrent Spawning: Dispatch all selected specialist agent_spawn events immediately
      matchedSpecialists.forEach((spec) => {
        const spawnCoords = generateRandomArenaCoords();

        routeServerEventToPhaser({
          type: 'agent_spawn',
          agent: {
            id: spec.id,
            name: spec.name,
            role: spec.role,
            state:
              spec.id === 'agent-athena' ||
              spec.id === 'agent-hades' ||
              spec.id === 'agent-hermes'
                ? 'reviewing'
                : 'coding',
            x: spawnCoords.x,
            y: spawnCoords.y,
            color: spec.color,
            task: `Dispatched by Zeus: ${cleanPrompt}`,
          },
          timestamp: nowIso,
          source: 'injector',
        });
      });

      // If Hermes was spawned/dispatched by Zeus, run read-mail sync & share context into Output Terminal
      let latestSummary = hermesMailContext;
      if (hermesSelected) {
        latestSummary = await executeHermesReadMailSync(
          hermesCredentialsRef.current
        );
      }

      // Broadcast task_output WebSocket event so the Minimalist Output Terminal displays the LLM response
      const primaryAgent = matchedSpecialists[0] || PANTHEON_ROSTER[5];
      const contextFootnote =
        latestSummary && latestSummary.items.length > 0
          ? `\n[Hermes Context Applied: ${latestSummary.items.length} read (SEEN) emails — latest: "${latestSummary.items[0].subject}"]`
          : '';

      const fallbackOutput =
        primaryAgent.id === 'agent-hermes' && latestSummary
          ? `Hermes Caduceus Intel: Synced ${latestSummary.readCount} read (SEEN) emails for "${cleanPrompt}". Key takeaway from ${latestSummary.items[0]?.sender}: ${latestSummary.items[0]?.keyTakeaway}`
          : primaryAgent.id === 'agent-athena'
            ? `Greetings from Athena. Regarding "${cleanPrompt}": I have analyzed your request${latestSummary ? ' alongside Hermes read-mail context' : ''} and am ready to assist.${contextFootnote}`
            : `Dispatched ${matchedSpecialists.map((s) => `${s.name} (${s.role})`).join(', ')} to execute: "${cleanPrompt}".${contextFootnote}`;

      routeServerEventToPhaser({
        type: 'task_output',
        agentId: primaryAgent.id,
        agentName: primaryAgent.name,
        role: primaryAgent.role,
        color: primaryAgent.color,
        output: llmOutputText || fallbackOutput,
        timestamp: new Date().toISOString(),
        source: 'injector',
      });
    },
    [
      agents,
      activeProjectFolder,
      hermesMailContext,
      routeServerEventToPhaser,
      executeHermesReadMailSync,
    ]
  );

  // Fired on Phaser dragend: constrains position within circular arena or snaps into 'docks' state near terminal
  const handleAgentDragMove = useCallback(
    (draggedAgent: ArenaAgent) => {
      setSelectedAgentId(draggedAgent.id);
      handleSendOrInjectEvent(
        {
          type: 'agent_move',
          agent: draggedAgent,
          timestamp: new Date().toISOString(),
          source: 'arena_click',
        },
        true
      );
    },
    [handleSendOrInjectEvent]
  );

  // Syncs React agent state when Phaser's 3-5s task progress bar finishes or when an agent snaps to 'docks'
  const handleAgentStateChange = useCallback(
    (agentId: string, newState: AgentState) => {
      if (newState === 'docks') {
        triggerMagneticDockBounce();
      }
      setAgents((prev) =>
        prev.map((a) => (a.id === agentId ? { ...a, state: newState } : a))
      );
    },
    [triggerMagneticDockBounce]
  );

  const openDrawerWithSection = (
    section: 'commands' | 'code' | 'architecture' | 'atlas'
  ) => {
    playToolTransitionSound(drawerOpen ? 'switch' : 'open');
    setDrawerSection(section);
    setDrawerOpen(true);
  };

  // Dispatches an accepted Chain of Balance assignment through Zeus onto the arena without touching ws://127.0.0.1:8000/ws protocol
  const handleChainOfBalanceArenaDispatch = useCallback(
    (objective: string, assignedAgentNames: string[], summary: string) => {
      const zeusTemplate = PANTHEON_ROSTER[0];
      const existingZeus = agents.find((a) => a.id === 'agent-zeus');
      const nowIso = new Date().toISOString();

      routeServerEventToPhaser({
        type: existingZeus ? 'agent_state' : 'agent_spawn',
        agent: {
          id: zeusTemplate.id,
          name: zeusTemplate.name,
          role: zeusTemplate.role,
          state: 'orchestrating',
          x: existingZeus ? existingZeus.x : 0,
          y: existingZeus ? existingZeus.y : 0,
          color: zeusTemplate.color,
          task: `[Chain of Balance] Orchestrating: ${objective}`,
        },
        timestamp: nowIso,
        source: 'injector',
      });

      const resolvedSpecialists = resolveAgentsFromRoleNames(
        assignedAgentNames.filter((n) => n.toLowerCase() !== 'zeus')
      );

      resolvedSpecialists.forEach((spec) => {
        const coords = generateRandomArenaCoords();
        routeServerEventToPhaser({
          type: 'agent_spawn',
          agent: {
            id: spec.id,
            name: spec.name,
            role: spec.role,
            state:
              spec.id === 'agent-athena' ||
              spec.id === 'agent-hades' ||
              spec.id === 'agent-hermes'
                ? 'reviewing'
                : 'coding',
            x: coords.x,
            y: coords.y,
            color: spec.color,
            task: `[ATLAS CoB] ${objective}`,
          },
          timestamp: nowIso,
          source: 'injector',
        });
      });

      const primarySpec = resolvedSpecialists[0] || zeusTemplate;
      routeServerEventToPhaser({
        type: 'task_output',
        agentId: primarySpec.id,
        agentName: primarySpec.name,
        role: primarySpec.role,
        color: primarySpec.color,
        output: summary,
        timestamp: nowIso,
        source: 'injector',
      });
    },
    [agents, routeServerEventToPhaser]
  );

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#0B0F17] text-slate-100 flex flex-col">
      {/* Top Navigation Bar */}
      <header className="relative z-30 flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-3 bg-[#0B0F17]/95 border-b border-[#1E293B]">
        {/* Brand Emblem & Wordmark */}
        <a
          href="#arena"
          onClick={(e) => {
            e.preventDefault();
            setDrawerOpen(false);
          }}
          className="flex items-center gap-2.5 text-lg font-bold tracking-tight text-slate-100 font-display whitespace-nowrap shrink-0 group"
        >
          <MountOlympusLogo
            size={32}
            className="transition-transform duration-200 group-hover:scale-105"
          />
          <span>Project Tartarus</span>
        </a>

        {/* Navigation Links */}
        <nav className="hidden xl:flex items-center gap-5 text-sm font-medium text-slate-400">
          <button
            onClick={() => setDrawerOpen(false)}
            className={`hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              !drawerOpen
                ? 'text-slate-100 underline underline-offset-8 decoration-amber-500'
                : ''
            }`}
          >
            Arena Canvas
          </button>
          <button
            onClick={() => openDrawerWithSection('commands')}
            className={`hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              drawerOpen && drawerSection === 'commands'
                ? 'text-slate-100 underline underline-offset-8 decoration-amber-500'
                : ''
            }`}
          >
            Terminal Setup
          </button>
          <button
            onClick={() => openDrawerWithSection('code')}
            className={`hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              drawerOpen && drawerSection === 'code'
                ? 'text-slate-100 underline underline-offset-8 decoration-amber-500'
                : ''
            }`}
          >
            Source Files
          </button>
          <button
            onClick={() => openDrawerWithSection('architecture')}
            className={`hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              drawerOpen && drawerSection === 'architecture'
                ? 'text-slate-100 underline underline-offset-8 decoration-amber-500'
                : ''
            }`}
          >
            PyInstaller Spec
          </button>
          <button
            data-testid="nav-atlas-connector-btn"
            onClick={() => openDrawerWithSection('atlas')}
            className={`hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              drawerOpen && drawerSection === 'atlas'
                ? 'text-amber-400 underline underline-offset-8 decoration-amber-500 font-semibold'
                : ''
            }`}
          >
            ATLAS Connector
          </button>
        </nav>

        {/* Primary Action Buttons (Project Folder, ATLAS Connector, Boilerplate, Full-Screen Toggle) */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="header-project-folder-btn"
            onClick={() => openDrawerWithSection('atlas')}
            title={`Sandboxed Project Folder: ${activeProjectFolder || '.'} (click to select folder or read/write files)`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono font-medium text-cyan-300 bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span className="max-w-[8.5rem] truncate">
              {activeProjectFolder && activeProjectFolder !== '.'
                ? activeProjectFolder.split(/[\\/]/).filter(Boolean).pop() ||
                  activeProjectFolder
                : 'Project Folder'}
            </span>
          </button>

          <button
            data-testid="header-atlas-connector-btn"
            onClick={() => {
              if (drawerOpen && drawerSection === 'atlas') {
                setDrawerOpen(false);
              } else {
                openDrawerWithSection('atlas');
              }
            }}
            className="px-3 py-1.5 text-xs font-semibold text-amber-300 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            ATLAS Connector
          </button>

          <button
            onClick={() => {
              if (drawerOpen) {
                setDrawerOpen(false);
              } else {
                openDrawerWithSection('code');
              }
            }}
            className="px-3.5 py-1.5 text-xs font-semibold text-slate-950 bg-amber-500 hover:bg-amber-400 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {drawerOpen ? 'Return to Arena' : 'Boilerplate & Commands'}
          </button>

          <button
            type="button"
            data-testid="header-fullscreen-btn"
            onClick={toggleFullscreen}
            title={
              isFullscreen
                ? 'Exit Full Screen (F11)'
                : 'Enter True Full Screen (F11)'
            }
            aria-label={
              isFullscreen
                ? 'Exit Full Screen (F11)'
                : 'Enter True Full Screen (F11)'
            }
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:text-slate-100 bg-slate-800/85 hover:bg-slate-700/85 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isFullscreen ? (
              <Minimize2 className="w-3.5 h-3.5 text-amber-400" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5 text-cyan-400" />
            )}
            <span className="hidden sm:inline">
              {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            </span>
          </button>
        </div>
      </header>

      {/* Main Full-Screen Phaser 2.5D Circular Arena Viewport */}
      <main className="relative flex-1 w-full h-full overflow-hidden">
        <PhaserArena
          ref={arenaRef}
          onAgentDragMove={handleAgentDragMove}
          onAgentStateChange={handleAgentStateChange}
          onSelectAgent={(id) => setSelectedAgentId(id)}
          selectedAgentId={selectedAgentId}
        />

        {/* Quick Hermes Credential & Mail Sync Floating Pill when Hermes is on the arena */}
        {agents.some((a) => a.id === 'agent-hermes') && (
          <div
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="absolute top-3 right-4 z-20 flex items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-[#0B101E]/90 backdrop-blur-md px-3 py-1.5 text-xs shadow-[0_0_20px_rgba(16,185,129,0.2)]"
          >
            <Mail className="w-3.5 h-3.5 text-emerald-400" />
            <span className="font-mono text-[11px] font-semibold text-emerald-300">
              Hermes Active
            </span>
            <button
              type="button"
              onClick={() => {
                setHermesSyncError(null);
                setHermesModalOpen(true);
              }}
              className="ml-1 inline-flex items-center gap-1 rounded border border-amber-400/50 bg-amber-500/15 hover:bg-amber-500/25 px-2 py-0.5 text-[10px] font-mono text-amber-300 transition-colors cursor-pointer"
            >
              <KeyRound className="w-3 h-3" />
              <span>{hermesCredentials ? 'Edit IMAP' : 'Setup IMAP'}</span>
            </button>
            <button
              type="button"
              onClick={() =>
                executeHermesReadMailSync(hermesCredentialsRef.current)
              }
              disabled={isSyncingHermes}
              className="inline-flex items-center gap-1 rounded border border-emerald-400/50 bg-emerald-500/20 hover:bg-emerald-500/30 px-2 py-0.5 text-[10px] font-mono text-emerald-200 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3 h-3 ${isSyncingHermes ? 'animate-spin' : ''}`}
              />
              <span>Sync SEEN</span>
            </button>
          </div>
        )}

        {/* Bottom-Right Control Dock: Initialize Zeus, Summon Hermes, Prompt Zeus, Submit, Clear Arena */}
        <div className="absolute bottom-4 right-4 z-20 max-w-[calc(100vw-2rem)]">
          <EventInjectorDock
            onInitializeZeus={handleInitializeZeus}
            onSubmitZeusTask={handleSubmitZeusTask}
            onClearArena={handleClearArena}
            onSpawnHermes={handleSpawnHermes}
            onOpenHermesCredentials={() => {
              setHermesSyncError(null);
              setHermesModalOpen(true);
            }}
            hasHermesCredentials={Boolean(hermesCredentials)}
            hermesContextCount={hermesMailContext?.readCount || 0}
            activeProjectFolder={activeProjectFolder}
            onOpenProjectFolder={() => openDrawerWithSection('atlas')}
          />
        </div>

        {/* Non-Blocking Hermes IMAP Credential Popup on Spawn */}
        <HermesCredentialsModal
          isOpen={hermesModalOpen}
          initialCredentials={hermesCredentials}
          isSyncing={isSyncingHermes}
          syncError={hermesSyncError}
          onSaveAndFetch={handleSaveAndFetchHermesCredentials}
          onSkipLater={handleSkipHermesModal}
        />

        {/* Collapsible, Semi-Transparent Minimalist Output Terminal (`task_output` events) */}
        <section
          data-terminal-container="true"
          data-terminal-theme={terminalTheme}
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          aria-label="Minimalist Output Terminal"
          className={`absolute bottom-4 left-4 z-20 w-[34rem] max-w-[calc(100vw-2rem)] backdrop-blur-md border rounded-xl overflow-hidden select-text transition-colors duration-200 ${activeThemeConfig.containerClass}`}
        >
          <div
            data-testid="terminal-header"
            onClick={() => setTerminalCollapsed((prev) => !prev)}
            className={`flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 border-b cursor-pointer transition-colors duration-200 ${activeThemeConfig.headerClass}`}
          >
            <div className="flex items-center gap-2 text-xs font-mono shrink-0">
              <Terminal
                className={`w-3.5 h-3.5 shrink-0 transition-colors ${activeThemeConfig.accentIconClass}`}
              />
              <span
                className={`font-semibold tracking-tight ${activeThemeConfig.titleClass}`}
              >
                Output Terminal
              </span>
              {terminalLogs.length > 0 && (
                <span
                  data-testid="terminal-log-count"
                  className={`text-[10px] tabular-nums ${activeThemeConfig.mutedTextClass}`}
                >
                  {normalizedLogFilter
                    ? `(${filteredTerminalLogs.length}/${terminalLogs.length})`
                    : `(${terminalLogs.length})`}
                </span>
              )}
            </div>

            {/* Real-time log filter input by agent name or role */}
            <div
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              className={`flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-mono transition-all flex-1 min-w-[9.5rem] max-w-[13rem] ${activeThemeConfig.filterInputWrapperClass}`}
            >
              <Search
                className={`w-3 h-3 shrink-0 ${
                  normalizedLogFilter
                    ? activeThemeConfig.accentIconClass
                    : activeThemeConfig.mutedTextClass
                }`}
              />
              <input
                type="text"
                data-testid="terminal-log-filter"
                value={logFilterQuery}
                onChange={(e) => {
                  setLogFilterQuery(e.target.value);
                  if (terminalCollapsed) {
                    setTerminalCollapsed(false);
                  }
                }}
                placeholder="Filter agent / role..."
                aria-label="Filter terminal logs by agent name or role"
                className={`w-full bg-transparent outline-none text-[11px] font-mono ${activeThemeConfig.filterInputClass}`}
              />
              {logFilterQuery.length > 0 && (
                <button
                  type="button"
                  data-testid="terminal-log-filter-clear"
                  onClick={(e) => {
                    e.stopPropagation();
                    setLogFilterQuery('');
                  }}
                  title="Clear log filter"
                  aria-label="Clear log filter"
                  className={`p-0.5 rounded hover:opacity-100 opacity-75 transition-opacity cursor-pointer ${activeThemeConfig.mutedTextClass}`}
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {/* Visual indicator icon showing how many agents are currently docked with magnetic bounce feedback */}
              <motion.div
                key={`dock-indicator-${dockBounceTick}`}
                data-testid="terminal-docked-indicator"
                data-bouncing={isDockBouncing ? 'true' : 'false'}
                initial={
                  dockBounceTick > 0
                    ? { scale: 0.92, y: -4 }
                    : false
                }
                animate={
                  dockBounceTick > 0
                    ? {
                        scaleX: [1, 0.92, 1.15, 0.96, 1.03, 1],
                        scaleY: [1, 1.12, 0.9, 1.05, 0.98, 1],
                        y: [0, -4, 2, -1.5, 0.5, 0],
                      }
                    : { scaleX: 1, scaleY: 1, y: 0 }
                }
                transition={{
                  duration: 0.5,
                  ease: [0.22, 1, 0.36, 1],
                }}
                title={
                  dockedCount > 0
                    ? `${dockedCount} agent${dockedCount === 1 ? '' : 's'} docked: ${dockedAgents.map((a) => a.name).join(', ')}`
                    : 'No agents docked — drag an agent near the terminal to dock'
                }
                className={`flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[10px] font-mono transition-colors ${
                  isDockBouncing ? 'animate-magnetic-dock ring-2 ring-cyan-400/50' : ''
                } ${
                  dockedCount > 0
                    ? activeThemeConfig.dockActiveClass
                    : activeThemeConfig.dockInactiveClass
                }`}
              >
                <motion.span
                  animate={
                    dockBounceTick > 0
                      ? {
                          rotate: [0, -16, 12, -5, 0],
                          scale: [1, 1.28, 0.94, 1.06, 1],
                        }
                      : { rotate: 0, scale: 1 }
                  }
                  transition={{ duration: 0.48, ease: 'easeOut' }}
                  className="inline-flex items-center justify-center"
                >
                  <Anchor
                    className={`w-3 h-3 shrink-0 transition-colors ${
                      dockedCount > 0
                        ? activeThemeConfig.dockAnchorActiveClass
                        : activeThemeConfig.dockAnchorInactiveClass
                    }`}
                  />
                </motion.span>
                <span className="font-semibold tabular-nums">{dockedCount}</span>
                <span className="text-[9px] uppercase tracking-wider opacity-80">
                  Docked
                </span>
              </motion.div>

              <button
                type="button"
                data-testid="terminal-theme-toggle"
                onClick={handleCycleTerminalTheme}
                title={`Terminal Theme: ${terminalTheme} (click to cycle)`}
                aria-label={`Cycle terminal theme (current: ${terminalTheme})`}
                className={`flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-mono transition-colors cursor-pointer ${activeThemeConfig.activePillClass}`}
              >
                <Palette className="w-3 h-3 shrink-0" />
                <span>{activeThemeConfig.shortLabel}</span>
              </button>

              <button
                type="button"
                data-testid="terminal-sound-toggle"
                onClick={handleToggleDockSound}
                title={
                  soundMuted
                    ? 'Unmute terminal docking sound effects'
                    : 'Mute terminal docking sound effects'
                }
                aria-label={
                  soundMuted
                    ? 'Unmute terminal docking sound effects'
                    : 'Mute terminal docking sound effects'
                }
                className={`p-1 rounded transition-colors cursor-pointer ${
                  soundMuted
                    ? `${activeThemeConfig.mutedTextClass} opacity-60 hover:opacity-100`
                    : `${activeThemeConfig.accentIconClass} hover:opacity-80`
                }`}
              >
                {soundMuted ? (
                  <VolumeX className="w-3.5 h-3.5" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5" />
                )}
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setTerminalCollapsed((prev) => !prev);
                }}
                className={`p-1 rounded transition-colors cursor-pointer ${activeThemeConfig.mutedTextClass} hover:opacity-100`}
                aria-label={
                  terminalCollapsed ? 'Expand Output Terminal' : 'Collapse Output Terminal'
                }
              >
                {terminalCollapsed ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          {!terminalCollapsed && (
            <>
              {/* Aesthetic Theme Selector Bar */}
              <div
                data-testid="terminal-theme-selector"
                className={`flex items-center justify-between gap-2 px-3.5 py-1.5 border-b text-[10px] font-mono transition-colors duration-200 ${activeThemeConfig.themeBarClass}`}
              >
                <span className={`uppercase tracking-wider ${activeThemeConfig.mutedTextClass}`}>
                  Theme
                </span>
                <div className="flex items-center gap-1.5">
                  {TERMINAL_THEME_ORDER.map((themeOption) => {
                    const cfg = TERMINAL_THEME_CONFIG[themeOption];
                    const isSelected = terminalTheme === themeOption;
                    return (
                      <button
                        key={themeOption}
                        type="button"
                        data-testid={`terminal-theme-${cfg.id}`}
                        aria-pressed={isSelected}
                        onClick={(e) => {
                          e.stopPropagation();
                          setTerminalTheme(themeOption);
                        }}
                        className={`px-2 py-0.5 rounded border text-[10px] font-mono transition-all cursor-pointer ${
                          isSelected
                            ? cfg.activePillClass
                            : activeThemeConfig.inactivePillClass
                        }`}
                      >
                        {themeOption}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="max-h-48 overflow-y-auto p-3.5 space-y-2.5 font-mono text-xs">
                {terminalLogs.length === 0 ? (
                  <p className={`${activeThemeConfig.mutedTextClass} text-[11px] leading-relaxed`}>
                    Awaiting{' '}
                    <span className={activeThemeConfig.accentIconClass}>
                      task_output
                    </span>{' '}
                    stream from Zeus / Athena...
                  </p>
                ) : filteredTerminalLogs.length === 0 ? (
                  <div
                    data-testid="terminal-filter-empty"
                    className={`flex items-center justify-between gap-2 py-1 text-[11px] ${activeThemeConfig.mutedTextClass}`}
                  >
                    <span>
                      No logs matching agent or role{' '}
                      <span className={`font-semibold ${activeThemeConfig.titleClass}`}>
                        &ldquo;{logFilterQuery.trim()}&rdquo;
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setLogFilterQuery('')}
                      className={`px-2 py-0.5 rounded border text-[10px] font-mono transition-colors cursor-pointer ${activeThemeConfig.inactivePillClass}`}
                    >
                      Clear
                    </button>
                  </div>
                ) : (
                  filteredTerminalLogs.map((entry) => (
                    <TypewriterLogEntry
                      key={entry.id}
                      entry={entry}
                      theme={terminalTheme}
                      initiallyCompleted={completedLogIdsRef.current.has(
                        entry.id
                      )}
                      onComplete={handleMarkLogTyped}
                      onProgressScroll={scrollTerminalToBottom}
                    />
                  ))
                )}
                <div ref={terminalEndRef} />
              </div>
            </>
          )}
        </section>
      </main>

      {/* Slide-Over Boilerplate Code & Terminal Command Drawer */}
      <BoilerplateDrawer
        isOpen={drawerOpen}
        onClose={() => {
          playToolTransitionSound('close');
          setDrawerOpen(false);
        }}
        activeSection={drawerSection}
        onSectionChange={(sec) => {
          playToolTransitionSound('switch');
          setDrawerSection(sec);
        }}
        onZeusArenaDispatch={handleChainOfBalanceArenaDispatch}
        activeProjectFolder={activeProjectFolder}
        onProjectFolderChange={(folder) => setActiveProjectFolder(folder)}
      />
    </div>
  );
}
