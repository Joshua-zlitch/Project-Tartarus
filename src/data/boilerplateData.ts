export interface CommandSection {
  id: string;
  stepNumber: string;
  title: string;
  subtitle: string;
  osVariant: 'windows' | 'unix' | 'both';
  commands: string;
  notes: string;
}

export interface CodeFileItem {
  id: string;
  filename: string;
  filepath: string;
  language: string;
  description: string;
  code: string;
}

export const TERMINAL_COMMANDS: CommandSection[] = [
  {
    id: 'step-1-dotenv-gemini',
    stepNumber: '01.',
    title: 'Configure .env & Install google-generativeai + python-dotenv',
    subtitle: 'Securely stores GEMINI_API_KEY in backend/.env and installs the Gemini SDK for the Zeus Orchestrator.',
    osVariant: 'both',
    commands: `# 1. Activate the Python virtual environment inside /backend
cd backend
.\\.venv\\Scripts\\Activate.ps1
# (Or on macOS/Linux: source .venv/bin/activate)

# 2. Install FastAPI, Uvicorn (WebSockets), Google Generative AI SDK, python-dotenv, and PyInstaller
pip install --upgrade pip
pip install fastapi "uvicorn[standard]" websockets google-generativeai python-dotenv pyinstaller

# 3. Create backend/.env and add your GEMINI_API_KEY (never commit .env to git)
echo GEMINI_API_KEY="YOUR_ACTUAL_GEMINI_API_KEY" > .env

# 4. Run the FastAPI WebSocket + Gemini server on ws://127.0.0.1:8000/ws
python main.py`,
    notes: 'main.py calls load_dotenv() to load GEMINI_API_KEY from backend/.env (or from the directory next to the compiled PyInstaller .exe).'
  },
  {
    id: 'step-2-pyinstaller',
    stepNumber: '02.',
    title: 'Compile Python FastAPI + Gemini Server via PyInstaller for Tauri externalBin',
    subtitle: 'Compiles main.py into the single-file executable expected by Tauri v2 bundle.externalBin ("binaries/tartarus-backend").',
    osVariant: 'windows',
    commands: `# Run inside /backend with .venv active
pyinstaller --onefile --noconsole --clean ^
  --hidden-import=uvicorn.logging ^
  --hidden-import=uvicorn.loops.auto ^
  --hidden-import=uvicorn.protocols.http.auto ^
  --hidden-import=uvicorn.protocols.websockets.auto ^
  --hidden-import=uvicorn.lifespan.on ^
  --hidden-import=google.generativeai ^
  --hidden-import=dotenv ^
  --distpath ../src-tauri/binaries ^
  --name tartarus-backend-x86_64-pc-windows-msvc main.py

# Place your .env file next to the compiled binary or in the project root:
# copy .env ..\\src-tauri\\binaries\\.env`,
    notes: 'Tauri v2 requires externalBin binaries inside src-tauri/binaries/ to append the host target triple (run "rustc -Vv" to inspect the "host:" line).'
  },
  {
    id: 'step-3-frontend',
    stepNumber: '03.',
    title: 'Scaffold React + Vite + Phaser.js + Tauri v2 Frontend',
    subtitle: 'Initializes the Vite React workspace, installs Phaser 3, and attaches the Rust Tauri v2 desktop wrapper.',
    osVariant: 'both',
    commands: `# 1. Create project root and scaffold Vite React project
mkdir project-tartarus && cd project-tartarus
npm create vite@latest . -- --template react

# 2. Install frontend runtime dependencies (Phaser 3 & Tauri Shell plugin)
npm install
npm install phaser @tauri-apps/api @tauri-apps/plugin-shell

# 3. Install Tauri v2 CLI and initialize the Rust desktop shell (src-tauri/)
npm install -D @tauri-apps/cli@latest
npx tauri init --app-name "Project Tartarus" --window-title "Project Tartarus" --dist-dir "../dist" --dev-path "http://localhost:5173"`,
    notes: 'Ensure Rust (rustup) and C++ Build Tools for Visual Studio are installed on Windows so cargo can compile the native .exe.'
  }
];

export const BOILERPLATE_FILES: CodeFileItem[] = [
  {
    id: 'main-jsx',
    filename: 'main.jsx',
    filepath: 'src/main.jsx',
    language: 'jsx',
    description: 'React entry point that auto-spawns the compiled PyInstaller tartarus-backend sidecar when running inside Tauri v2.',
    code: `import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';

async function spawnTartarusSidecar() {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    try {
      const { Command } = await import('@tauri-apps/plugin-shell');
      const sidecar = Command.sidecar('binaries/tartarus-backend');
      await sidecar.spawn();
    } catch (err) {
      console.error('Failed to spawn Tartarus Python sidecar:', err);
    }
  }
}

spawnTartarusSidecar();

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);`
  },
  {
    id: 'app-jsx',
    filename: 'App.jsx',
    filepath: 'src/App.jsx',
    language: 'jsx',
    description: 'Minimalist React workspace hosting the full-screen PhaserArena, floating control panel (Initialize Zeus, Prompt Zeus, Clear Arena), and collapsible semi-transparent Minimalist Output Terminal.',
    code: `import React, { useEffect, useRef, useState, useCallback } from 'react';
import PhaserArena from './components/PhaserArena.jsx';

const WS_URL = 'ws://127.0.0.1:8000/ws';

export default function App() {
  const arenaRef = useRef(null);
  const wsRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const [prompt, setPrompt] = useState('');
  const [terminalLogs, setTerminalLogs] = useState([]);
  const [terminalCollapsed, setTerminalCollapsed] = useState(false);

  const routeEventToArena = useCallback((payload) => {
    arenaRef.current?.dispatchEventToScene(payload);
  }, []);

  const connectWebSocket = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.onclose = null;
      wsRef.current.close();
    }

    const socket = new WebSocket(WS_URL);
    wsRef.current = socket;

    socket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === 'task_output' && data.output) {
          setTerminalLogs((prev) => [
            ...prev,
            {
              id: data.timestamp || String(Date.now()),
              agentName: data.agentName || 'Athena',
              role: data.role || 'Conversational / Chat',
              color: data.color || '#22D3EE',
              prompt: data.prompt,
              output: data.output,
              timestamp: data.timestamp || new Date().toISOString(),
            },
          ]);
          setTerminalCollapsed(false);
          routeEventToArena(data);
          return;
        }
        if (data.type === 'arena_reset') {
          setTerminalLogs([]);
        }
        routeEventToArena(data);
      } catch (err) {
        console.error('Invalid WebSocket JSON:', err);
      }
    };

    socket.onclose = () => {
      reconnectTimerRef.current = setTimeout(connectWebSocket, 3000);
    };
  }, [routeEventToArena]);

  useEffect(() => {
    connectWebSocket();
    return () => {
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
      }
    };
  }, [connectWebSocket]);

  const handleInitializeZeus = () => {
    const zeusSpawn = {
      type: 'agent_spawn',
      agent: {
        id: 'agent-zeus',
        name: 'Zeus',
        role: 'Orchestrator',
        state: 'orchestrating',
        x: 0,
        y: 0,
        color: '#FEF08A',
      },
    };

    routeEventToArena(zeusSpawn);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(zeusSpawn));
    }
  };

  const handlePromptSubmit = (e) => {
    e.preventDefault();
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt) return;

    // Instant 0ms visual feedback: set Zeus to 'orchestrating' immediately
    routeEventToArena({
      type: 'agent_state',
      agent: {
        id: 'agent-zeus',
        name: 'Zeus',
        role: 'Orchestrator',
        state: 'orchestrating',
        x: 0,
        y: 0,
        color: '#FEF08A',
      },
    });

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'zeus_task',
          prompt: cleanPrompt,
        })
      );
    }

    setPrompt('');
  };

  const handleClearArena = () => {
    const resetEvent = {
      type: 'arena_reset',
      agents: [],
      timestamp: new Date().toISOString(),
    };
    routeEventToArena(resetEvent);
    setTerminalLogs([]);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(resetEvent));
    }
  };

  const handleAgentDragMove = useCallback((movedAgent) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'agent_move',
          agent: movedAgent,
        })
      );
    }
  }, []);

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#0B0F17] text-slate-100">
      <PhaserArena ref={arenaRef} onAgentDragMove={handleAgentDragMove} />

      {/* Minimalist Floating Panel */}
      <aside
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        className="absolute top-4 left-4 z-20 w-80 bg-[#111827]/95 backdrop-blur-md border border-[#1E293B] rounded-xl p-4 shadow-2xl space-y-3.5"
      >
        <button
          type="button"
          onClick={handleInitializeZeus}
          className="w-full px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs rounded-lg transition-colors cursor-pointer"
        >
          Initialize Zeus
        </button>

        <form onSubmit={handlePromptSubmit} className="space-y-1.5">
          <label
            htmlFor="prompt-zeus-input"
            className="block text-xs font-medium text-slate-300"
          >
            Prompt Zeus
          </label>
          <div className="flex items-center gap-1.5">
            <input
              id="prompt-zeus-input"
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder="Type a custom task..."
              autoComplete="off"
              className="w-full bg-[#0B0F17] border border-[#1E293B] focus:border-amber-500 rounded-lg px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!prompt.trim()}
              className="px-3 py-2 bg-amber-500 hover:bg-amber-400 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
            >
              Submit
            </button>
            <button
              type="button"
              onClick={handleClearArena}
              className="px-2.5 py-2 bg-slate-800/90 hover:bg-rose-950/80 text-slate-300 hover:text-rose-200 border border-[#1E293B] hover:border-rose-500/40 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0"
            >
              Clear Arena
            </button>
          </div>
        </form>
      </aside>

      {/* Collapsible Semi-Transparent Minimalist Output Terminal */}
      <section
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        className="absolute bottom-4 left-4 z-20 w-[440px] max-w-[calc(100vw-2rem)] bg-[#0B0F17]/80 backdrop-blur-md border border-[#1E293B] rounded-xl shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-3.5 py-2 border-b border-[#1E293B]/80 bg-[#111827]/70">
          <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-slate-300">
            Minimalist Output Terminal ({terminalLogs.length})
          </span>
          <div className="flex items-center gap-2">
            {terminalLogs.length > 0 && (
              <button
                type="button"
                onClick={() => setTerminalLogs([])}
                className="text-[10px] font-mono text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={() => setTerminalCollapsed((prev) => !prev)}
              className="text-[10px] font-mono text-slate-300 hover:text-white cursor-pointer"
            >
              {terminalCollapsed ? 'Expand' : 'Collapse'}
            </button>
          </div>
        </div>
        {!terminalCollapsed && (
          <div className="max-h-48 overflow-y-auto p-3 space-y-2.5 font-mono text-xs">
            {terminalLogs.length === 0 ? (
              <div className="text-slate-500 text-[11px] py-2">
                Awaiting task_output from Athena or Pantheon specialists...
              </div>
            ) : (
              terminalLogs.map((entry) => (
                <div
                  key={entry.id}
                  className="bg-[#111827]/75 border border-[#1E293B] rounded-lg p-2.5 space-y-1"
                >
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="font-semibold" style={{ color: entry.color }}>
                      {entry.agentName} · {entry.role}
                    </span>
                  </div>
                  <p className="text-slate-100 text-[11px] leading-relaxed whitespace-pre-wrap">
                    {entry.output}
                  </p>
                </div>
              ))
            )}
          </div>
        )}
      </section>
    </div>
  );
}`
  },
  {
    id: 'phaser-arena-jsx',
    filename: 'PhaserArena.jsx',
    filepath: 'src/components/PhaserArena.jsx',
    language: 'jsx',
    description: 'Phaser.js 2.5D circular obsidian arena with static spawning, pixel-art progress bars above role tags (3-5s coding/reviewing -> idle), radial pulse pings on dispatch and terminal output, breathing idle animations, and strict mouse drag-and-drop.',
    code: `import React, { useEffect, useRef, useImperativeHandle, forwardRef } from 'react';
import Phaser from 'phaser';

export const ARENA_RADIUS = 250;
export const MAX_AGENT_RADIUS = ARENA_RADIUS - 26;

const STATE_VISUAL_CONFIG = {
  orchestrating: { ringHex: 0xfef08a, accentHex: 0xf59e0b, textHex: '#FEF08A', symbol: '⚡', pulseSpeed: 0.0115 },
  coding: { ringHex: 0x10b981, accentHex: 0x34d399, textHex: '#34D399', symbol: '</>', pulseSpeed: 0.0085 },
  moving: { ringHex: 0x38bdf8, accentHex: 0x22d3ee, textHex: '#38BDF8', symbol: '»', pulseSpeed: 0.014 },
  reviewing: { ringHex: 0xa855f7, accentHex: 0xc084fc, textHex: '#C084FC', symbol: '◈', pulseSpeed: 0.0052 },
  docks: { ringHex: 0x06b6d4, accentHex: 0x22d3ee, textHex: '#22D3EE', symbol: '⚓', pulseSpeed: 0.0038 },
  idle: { ringHex: 0x64748b, accentHex: 0x475569, textHex: '#94A3B8', symbol: '⏸', pulseSpeed: 0.0022 },
};

class TartarusArenaScene extends Phaser.Scene {
  constructor(initialData) {
    super({ key: 'TartarusArenaScene' });
    this.agentContainers = new Map();
    this.agentDataMap = new Map();
    this.agentTaskMap = new Map();
    this.draggingAgentIds = new Set();
    this.center = { x: 0, y: 0 };
    this.isCreated = false;
    if (initialData) {
      this.onAgentDragEnd = initialData.onAgentDragEnd;
      this.onReadyCallback = initialData.onReadyCallback;
    }
  }

  init(data) {
    if (data?.onAgentDragEnd) this.onAgentDragEnd = data.onAgentDragEnd;
    if (data?.onReadyCallback) this.onReadyCallback = data.onReadyCallback;
  }

  preload() {
    const assets = [
      ['olympus_bg', '/olympus_bg.png'],
      ['olympus_clouds', '/olympus_clouds.png'],
      ['zeus', '/zeus.png'],
      ['athena', '/athena.png'],
      ['hephaestus', '/hephaestus.png'],
      ['helios', '/helios.png'],
      ['poseidon', '/poseidon.png'],
      ['hades', '/hades.png'],
    ];

    for (const [key, path] of assets) {
      if (!this.textures.exists(key)) {
        this.load.image(key, path);
      }
    }
  }

  create() {
    this.center = {
      x: Math.round(this.scale.width / 2),
      y: Math.round(this.scale.height / 2),
    };

    // Deep static Olympus background centered at the very back (depth -10)
    this.olympusBg = this.add
      .image(this.center.x, this.center.y, 'olympus_bg')
      .setDepth(-10);
    this.fitBackgroundToViewport(this.scale.width, this.scale.height);

    // Seamless transparent fog/cloud layer spanning full canvas width & height (depth -9)
    this.olympusClouds = this.add
      .tileSprite(
        this.center.x,
        this.center.y,
        this.scale.width,
        this.scale.height,
        'olympus_clouds'
      )
      .setDepth(-9);

    this.arenaGraphics = this.add.graphics().setDepth(0);
    this.dragConstraintRing = this.add.graphics().setDepth(2);

    this.renderCircularArena();
    this.registerDragAndDropListeners();
    this.isCreated = true;

    if (this.onReadyCallback) {
      this.onReadyCallback();
    }

    this.scale.on('resize', (gameSize) => {
      this.center = {
        x: Math.round(gameSize.width / 2),
        y: Math.round(gameSize.height / 2),
      };
      if (this.olympusBg) {
        this.olympusBg.setPosition(this.center.x, this.center.y);
        this.fitBackgroundToViewport(gameSize.width, gameSize.height);
      }
      if (this.olympusClouds) {
        this.olympusClouds.setPosition(this.center.x, this.center.y);
        this.olympusClouds.setSize(gameSize.width, gameSize.height);
      }
      this.renderCircularArena();
      this.agentDataMap.forEach((agent, id) => {
        const container = this.agentContainers.get(id);
        if (container) {
          container.setPosition(this.center.x + agent.x, this.center.y + agent.y);
        }
      });
    });
  }

  fitBackgroundToViewport(viewWidth, viewHeight) {
    if (!this.olympusBg || !this.olympusBg.width || !this.olympusBg.height) return;
    const coverScale = Math.max(
      viewWidth / this.olympusBg.width,
      viewHeight / this.olympusBg.height
    );
    this.olympusBg.setScale(coverScale);
  }

  update(time, delta) {
    if (!this.isCreated) return;
    if (this.olympusClouds) {
      this.olympusClouds.tilePositionX += delta * 0.018;
    }
    this.updateAgentTaskProgressBars(delta);
    this.updateAgentIdleBreathing(time);
    this.updateAgentStatusRings(time);
  }

  updateAgentStatusRings(time) {
    this.agentContainers.forEach((container, agentId) => {
      const agent = this.agentDataMap.get(agentId);
      if (!agent) return;
      const statusRingGfx = container.getByName('statePulseRing');
      if (!statusRingGfx) return;

      const phase = container.getData('breathPhase') || 0;
      const isDragging = this.draggingAgentIds.has(agentId);
      const stateKey = isDragging
        ? 'moving'
        : (container.getData('statusState') || agent.state || 'idle').toLowerCase();

      this.drawStatusRingPrimitives(statusRingGfx, stateKey, time, phase);
    });
  }

  drawStatusRingPrimitives(gfx, stateKey, time, phase) {
    gfx.clear();
    const spec = STATE_VISUAL_CONFIG[stateKey] || STATE_VISUAL_CONFIG.idle;
    const cy = 14;
    const baseW = 34;
    const baseH = 14;
    const pulse01 = (Math.sin(time * spec.pulseSpeed + phase) + 1) * 0.5;

    if (stateKey === 'orchestrating') {
      const innerScale = 1 + pulse01 * 0.24;
      const outerPhase = ((time * 0.0022 + phase * 0.3) % 1 + 1) % 1;
      const outerScale = 1.05 + outerPhase * 0.65;
      gfx.fillStyle(spec.ringHex, 0.12 + pulse01 * 0.1).fillEllipse(0, cy, baseW * innerScale, baseH * innerScale);
      gfx.lineStyle(2, spec.ringHex, 0.95).strokeEllipse(0, cy, baseW * innerScale, baseH * innerScale);
      gfx.lineStyle(1.5, spec.accentHex, (1 - outerPhase) * 0.78).strokeEllipse(0, cy, baseW * outerScale, baseH * outerScale);
      const rot = time * 0.0032 + phase;
      const rx = (baseW * innerScale) / 2;
      const ry = (baseH * innerScale) / 2;
      for (let i = 0; i < 8; i++) {
        const a = rot + (i * Math.PI * 2) / 8;
        const sx = Math.cos(a) * rx;
        const sy = cy + Math.sin(a) * ry;
        const reach = (i % 2 === 0 ? 5 : 3) + pulse01 * 4;
        const ex = Math.cos(a) * (rx + reach);
        const ey = cy + Math.sin(a) * (ry + reach * 0.45);
        gfx.lineStyle(1.5, i % 2 === 0 ? spec.ringHex : spec.accentHex, 0.9).beginPath();
        gfx.moveTo(sx, sy);
        gfx.lineTo(ex, ey);
        gfx.strokePath();
      }
      return;
    }

    if (stateKey === 'coding' || stateKey === 'active') {
      const ringScale = 1 + pulse01 * 0.3;
      const waveCycle = ((time * 0.0018 + phase * 0.25) % 1 + 1) % 1;
      gfx.fillStyle(spec.ringHex, 0.1 + pulse01 * 0.08).fillEllipse(0, cy, baseW * ringScale, baseH * ringScale);
      gfx.lineStyle(2, spec.ringHex, 0.9).strokeEllipse(0, cy, baseW * ringScale, baseH * ringScale);
      gfx.lineStyle(1.25, spec.accentHex, (1 - waveCycle) * 0.72).strokeEllipse(0, cy, baseW * (1 + waveCycle * 0.52), baseH * (1 + waveCycle * 0.52));
      const orbitAngle = time * 0.0026 + phase;
      const rx = (baseW * ringScale) / 2 + 3;
      const ry = (baseH * ringScale) / 2 + 1.5;
      for (let i = 0; i < 6; i++) {
        const a = orbitAngle + (i * Math.PI * 2) / 6;
        gfx.fillStyle(spec.accentHex, 0.92).fillRect(Math.cos(a) * rx - 1.5, cy + Math.sin(a) * ry - 1.5, 3, 3);
      }
      return;
    }

    if (stateKey === 'reviewing') {
      const primaryScale = 1 + pulse01 * 0.22;
      const secondaryScale = 1.08 + (1 - pulse01) * 0.28;
      gfx.fillStyle(spec.ringHex, 0.1).fillEllipse(0, cy, baseW * primaryScale, baseH * primaryScale);
      gfx.lineStyle(2, spec.ringHex, 0.9).strokeEllipse(0, cy, baseW * primaryScale, baseH * primaryScale);
      gfx.lineStyle(1.25, spec.accentHex, 0.65).strokeEllipse(0, cy, baseW * secondaryScale, baseH * secondaryScale);
      return;
    }

    if (stateKey === 'docks') {
      const dockScale = 1.02 + pulse01 * 0.16;
      gfx.fillStyle(spec.ringHex, 0.14 + pulse01 * 0.08).fillEllipse(0, cy, baseW * dockScale, baseH * dockScale);
      gfx.lineStyle(2, spec.accentHex, 0.92).strokeEllipse(0, cy, baseW * dockScale, baseH * dockScale);
      return;
    }

    const idleScale = 0.98 + pulse01 * 0.1;
    gfx.fillStyle(spec.ringHex, 0.05).fillEllipse(0, cy, baseW * idleScale, baseH * idleScale);
    gfx.lineStyle(1.5, spec.ringHex, 0.32 + pulse01 * 0.28).strokeEllipse(0, cy, baseW * idleScale, baseH * idleScale);
  }

  updateAgentIdleBreathing(time) {
    this.agentContainers.forEach((container, agentId) => {
      const agent = this.agentDataMap.get(agentId);
      if (!agent || container.getData('spawningVFX')) return;

      const phase = container.getData('breathPhase') || 0;
      const isDragging = this.draggingAgentIds.has(agentId);

      const agentSprite = container.getByName('agentSprite');
      const agentShadow = container.getByName('agentShadow');
      const baseScale = 1.0;

      if (agentSprite) {
        if (isDragging) {
          agentSprite.setPosition(0, -3).setScale(baseScale * 1.06, baseScale * 1.06);
        } else {
          const wave = Math.sin(time / 150 + phase);
          const bobOffset = wave * 1.5;
          agentSprite
            .setPosition(0, bobOffset)
            .setScale(baseScale * (1 - wave * 0.032), baseScale * (1 + wave * 0.042));
          if (agentShadow) {
            const s = 1 - wave * 0.08;
            agentShadow.setScale(s, s).setAlpha(0.75 - wave * 0.12);
          }
        }
      }
    });
  }

  triggerActivityPing(worldX, worldY, hexColor = 0xf59e0b, variant = 'dispatch') {
    const primaryRing = this.add
      .circle(worldX, worldY, 10, hexColor, variant === 'terminal' ? 0.22 : 0.16)
      .setStrokeStyle(2.5, hexColor, 0.95)
      .setDepth(4);

    this.tweens.add({
      targets: primaryRing,
      scaleX: variant === 'terminal' ? 6.8 : 5.4,
      scaleY: variant === 'terminal' ? 6.8 : 5.4,
      alpha: 0,
      duration: variant === 'terminal' ? 760 : 620,
      ease: 'Cubic.easeOut',
      onComplete: () => primaryRing.destroy(),
    });

    const echoRing = this.add
      .circle(worldX, worldY, 8, hexColor, 0)
      .setStrokeStyle(1.5, variant === 'terminal' ? 0x22d3ee : hexColor, 0.85)
      .setDepth(4);

    this.tweens.add({
      targets: echoRing,
      scaleX: variant === 'terminal' ? 8.2 : 6.4,
      scaleY: variant === 'terminal' ? 8.2 : 6.4,
      alpha: 0,
      delay: 120,
      duration: variant === 'terminal' ? 780 : 640,
      ease: 'Quart.easeOut',
      onComplete: () => echoRing.destroy(),
    });
  }

  drawPixelTaskProgressBar(bar, progress, activeState) {
    bar.clear();
    const clamped = Phaser.Math.Clamp(progress, 0, 1);
    const width = 36;
    const height = 5;
    const x = -Math.floor(width / 2);
    const y = -62;

    bar.fillStyle(0x090d16, 0.92).fillRect(x - 1, y - 1, width + 2, height + 2);
    bar.lineStyle(1, 0x334155, 1).strokeRect(x - 1, y - 1, width + 2, height + 2);

    const fillHex = activeState === 'reviewing' ? 0xa855f7 : 0x10b981;
    const totalSegments = 6;
    const filledSegments = Math.max(1, Math.round(clamped * totalSegments));
    const segWidth = 5;
    const gap = 1;

    for (let i = 0; i < filledSegments; i++) {
      const segX = x + 1 + i * (segWidth + gap);
      bar.fillStyle(fillHex, 1).fillRect(segX, y, segWidth, height - 1);
    }
  }

  startAgentWorkExecution(agentId, preferredState) {
    if (agentId === 'agent-zeus') return;
    const container = this.agentContainers.get(agentId);
    const agent = this.agentDataMap.get(agentId);
    if (!container || !agent) return;

    const lower = (preferredState || '').toLowerCase();
    const activeState =
      lower === 'reviewing' || lower === 'coding'
        ? lower
        : agentId.includes('hades') || agentId.includes('athena')
          ? 'reviewing'
          : 'coding';

    const durationMs = Phaser.Math.Between(3000, 5000);
    this.agentTaskMap.set(agentId, { elapsedMs: 0, durationMs, activeState });

    const updated = { ...agent, state: activeState };
    this.agentDataMap.set(agentId, updated);
    this.applyAgentStateVisuals(container, activeState);

    const bar = container.getByName('taskProgressBar');
    if (bar) {
      this.drawPixelTaskProgressBar(bar, 0.05, activeState);
    }
  }

  updateAgentTaskProgressBars(delta) {
    if (this.agentTaskMap.size === 0) return;

    const completedIds = [];
    this.agentTaskMap.forEach((task, agentId) => {
      const container = this.agentContainers.get(agentId);
      const agent = this.agentDataMap.get(agentId);
      if (!container || agent?.state === 'docks') {
        completedIds.push(agentId);
        return;
      }

      task.elapsedMs += delta;
      const progress = Phaser.Math.Clamp(task.elapsedMs / task.durationMs, 0, 1);
      const bar = container.getByName('taskProgressBar');
      if (bar) {
        this.drawPixelTaskProgressBar(bar, progress, task.activeState);
      }

      if (progress >= 1) {
        completedIds.push(agentId);
      }
    });

    completedIds.forEach((agentId) => {
      this.agentTaskMap.delete(agentId);
      const container = this.agentContainers.get(agentId);
      const existing = this.agentDataMap.get(agentId);
      if (container) {
        const bar = container.getByName('taskProgressBar');
        if (bar) bar.clear();
      }
      if (container && existing && existing.state !== 'docks') {
        const idleAgent = { ...existing, state: 'idle' };
        this.agentDataMap.set(agentId, idleAgent);
        this.applyAgentStateVisuals(container, 'idle');
      }
    });
  }

  clampCoordinatesToArena(relX, relY) {
    const dist = Math.hypot(relX, relY);
    if (dist > MAX_AGENT_RADIUS && dist > 0) {
      const scale = MAX_AGENT_RADIUS / dist;
      return { x: Math.round(relX * scale), y: Math.round(relY * scale) };
    }
    return { x: Math.round(relX), y: Math.round(relY) };
  }

  registerDragAndDropListeners() {
    this.input.on('dragstart', (_pointer, gameObject) => {
      const agentId = gameObject.getData('agentId');
      if (!agentId) return;

      this.draggingAgentIds.add(agentId);
      this.tweens.killTweensOf(gameObject);
      gameObject.setDepth(20).setAlpha(1).setScale(1.08);
      this.applyAgentStateVisuals(gameObject, 'moving');

      this.dragConstraintRing.clear();
      this.dragConstraintRing.lineStyle(1.5, 0xf59e0b, 0.55);
      this.dragConstraintRing.strokeCircle(this.center.x, this.center.y, MAX_AGENT_RADIUS);
    });

    this.input.on('drag', (_pointer, gameObject, dragX, dragY) => {
      gameObject.setPosition(dragX, dragY);
    });

    this.input.on('dragend', (_pointer, gameObject) => {
      const agentId = gameObject.getData('agentId');
      if (!agentId) return;

      this.draggingAgentIds.delete(agentId);
      this.dragConstraintRing.clear();
      gameObject.setDepth(5).setScale(1);

      const clamped = this.clampCoordinatesToArena(
        gameObject.x - this.center.x,
        gameObject.y - this.center.y
      );
      const finalX = this.center.x + clamped.x;
      const finalY = this.center.y + clamped.y;
      gameObject.setPosition(finalX, finalY);

      const existing = this.agentDataMap.get(agentId);
      if (existing) {
        const activeTask = this.agentTaskMap.get(agentId);
        const restoredState = activeTask ? activeTask.activeState : 'idle';
        const updatedAgent = {
          ...existing,
          state: restoredState,
          x: clamped.x,
          y: clamped.y,
        };
        this.agentDataMap.set(agentId, updatedAgent);
        this.applyAgentStateVisuals(gameObject, updatedAgent.state);

        if (this.onAgentDragEnd) {
          this.onAgentDragEnd(updatedAgent);
        }
      }
    });
  }

  getTextureKeyForAgent(agent) {
    const key = ((agent.id || '') + ' ' + (agent.name || '')).toLowerCase();
    if (key.includes('zeus')) return 'zeus';
    if (key.includes('athena')) return 'athena';
    if (key.includes('hades')) return 'hades';
    if (key.includes('helios')) return 'helios';
    if (key.includes('poseidon')) return 'poseidon';
    return 'hephaestus';
  }

  getRoleLabelForAgent(agent) {
    if (agent.role && agent.role.trim()) return agent.role.trim();
    const key = ((agent.id || '') + ' ' + (agent.name || '')).toLowerCase();
    if (key.includes('zeus')) return 'Orchestrator';
    if (key.includes('athena')) return 'Conversational / Chat';
    if (key.includes('hephaestus')) return 'Database & Backend';
    if (key.includes('helios')) return 'Frontend';
    if (key.includes('hades')) return 'Systems & Security';
    if (key.includes('poseidon')) return 'API & Network';
    return 'Specialist';
  }

  renderCircularArena() {
    const { x: cx, y: cy } = this.center;
    const r = ARENA_RADIUS;
    const width = this.scale.width;
    const height = this.scale.height;
    const g = this.arenaGraphics;
    g.clear();

    // Subtle 2.5D workspace background digital grid
    const bgMinorStep = 24;
    const bgMajorStep = 96;
    for (let x = cx % bgMinorStep; x < width; x += bgMinorStep) {
      const isMajor = Math.abs(Math.round(x - cx)) % bgMajorStep === 0;
      g.lineStyle(1, isMajor ? 0x38bdf8 : 0x334155, isMajor ? 0.065 : 0.032);
      g.lineBetween(x, 0, x, height);
    }
    for (let y = cy % bgMinorStep; y < height; y += bgMinorStep) {
      const isMajor = Math.abs(Math.round(y - cy)) % bgMajorStep === 0;
      g.lineStyle(1, isMajor ? 0x38bdf8 : 0x334155, isMajor ? 0.065 : 0.032);
      g.lineBetween(0, y, width, y);
    }

    g.fillStyle(0x05080f, 0.85).fillCircle(cx, cy + 26, r + 26);
    g.fillStyle(0x0d1322, 1).fillCircle(cx, cy + 18, r + 10);
    g.fillStyle(0x1e293b, 1).fillCircle(cx, cy, r + 10);
    g.lineStyle(3, 0x334155, 1).strokeCircle(cx, cy, r + 10);
    g.fillStyle(0x111827, 1).fillCircle(cx, cy, r);
    g.fillStyle(0x0f172a, 1).fillCircle(cx, cy, Math.round(r * 0.72));
    g.fillStyle(0x131c31, 1).fillCircle(cx, cy, Math.round(r * 0.38));

    // Clipped low-opacity digital grid pattern inside the circular obsidian arena
    const clipRadius = r - 8;
    const gridStep = 24;
    const majorEvery = 72;
    for (let offset = -clipRadius; offset <= clipRadius; offset += gridStep) {
      const span = Math.sqrt(Math.max(0, clipRadius * clipRadius - offset * offset));
      const isMajor = Math.abs(offset) % majorEvery === 0;
      const isCenterAxis = offset === 0;
      g.lineStyle(
        1,
        isCenterAxis ? 0x38bdf8 : isMajor ? 0x38bdf8 : 0x475569,
        isCenterAxis ? 0.14 : isMajor ? 0.085 : 0.045
      );
      g.lineBetween(cx - span, cy + offset, cx + span, cy + offset);
      g.lineBetween(cx + offset, cy - span, cx + offset, cy + span);
    }

    g.lineStyle(2, 0xf59e0b, 0.35).strokeCircle(cx, cy, r - 6);
  }

  applyAgentStateVisuals(container, state) {
    const key = (state || 'idle').toLowerCase();
    container.setData('statusState', key);

    const pulseRing = container.getByName('statePulseRing');
    if (pulseRing) {
      const phase = container.getData('breathPhase') || 0;
      this.drawStatusRingPrimitives(pulseRing, key, this.time?.now || 0, phase);
    }
  }

  handleServerEvent(payload) {
    if (!this.isCreated) return;
    if (payload.type === 'init_arena' && Array.isArray(payload.agents)) {
      this.agentContainers.forEach((c) => c.destroy());
      this.agentContainers.clear();
      this.agentDataMap.clear();
      this.agentTaskMap.clear();
      payload.agents.forEach((ag) => this.upsertAgent(ag, 'agent_spawn'));
    } else if (
      (payload.type === 'agent_spawn' ||
        payload.type === 'agent_move' ||
        payload.type === 'agent_state') &&
      payload.agent
    ) {
      this.upsertAgent(payload.agent, payload.type);
    } else if (payload.type === 'task_output') {
      const targetId = payload.agentId || payload.agent?.id;
      const targetContainer = targetId ? this.agentContainers.get(targetId) : null;
      const pingX = targetContainer ? targetContainer.x : this.center.x;
      const pingY = targetContainer ? targetContainer.y : this.center.y;
      const colorNum = Phaser.Display.Color.HexStringToColor(payload.color || '#22D3EE').color;
      this.triggerActivityPing(pingX, pingY, colorNum, 'terminal');
    } else if (payload.type === 'arena_reset') {
      this.agentContainers.forEach((c) => c.destroy());
      this.agentContainers.clear();
      this.agentDataMap.clear();
      this.agentTaskMap.clear();
    }
  }

  upsertAgent(agent, eventType) {
    if (this.draggingAgentIds.has(agent.id) && eventType === 'agent_move') return;

    const clamped = this.clampCoordinatesToArena(agent.x || 0, agent.y || 0);
    const updatedAgent = {
      ...agent,
      role: this.getRoleLabelForAgent(agent),
      x: clamped.x,
      y: clamped.y,
    };
    this.agentDataMap.set(agent.id, updatedAgent);

    const screenX = this.center.x + clamped.x;
    const screenY = this.center.y + clamped.y;
    const agentColorNum = Phaser.Display.Color.HexStringToColor(
      updatedAgent.color || '#F59E0B'
    ).color;

    if (this.agentContainers.has(agent.id)) {
      const container = this.agentContainers.get(agent.id);
      container.setPosition(screenX, screenY);

      const roleTag = container.getByName('roleTag');
      if (roleTag) roleTag.setText(updatedAgent.role);

      const nameTag = container.getByName('nameTag');
      if (nameTag) nameTag.setText(updatedAgent.name);

      this.applyAgentStateVisuals(container, updatedAgent.state);
      if (eventType === 'agent_spawn' || eventType === 'agent_state') {
        this.triggerActivityPing(screenX, screenY, agentColorNum, 'dispatch');
      }
      if (eventType === 'agent_spawn') {
        this.playSpawnVFX(
          screenX,
          screenY,
          updatedAgent.name || updatedAgent.id,
          container
        );
        if (updatedAgent.id !== 'agent-zeus') {
          this.startAgentWorkExecution(updatedAgent.id, updatedAgent.state);
        }
      }
      return;
    }

    this.triggerActivityPing(screenX, screenY, agentColorNum, 'dispatch');

    const shadow = this.add.ellipse(0, 15, 28, 10, 0x05080f, 0.8).setName('agentShadow');
    const statePulseRing = this.add.graphics().setName('statePulseRing');

    const sprite = this.add
      .sprite(0, 0, this.getTextureKeyForAgent(updatedAgent))
      .setScale(1.0)
      .setName('agentSprite');

    const taskProgressBar = this.add.graphics().setName('taskProgressBar');

    const roleTag = this.add
      .text(0, -48, updatedAgent.role, {
        fontFamily: 'monospace',
        fontSize: '9px',
        color: '#94A3B8',
        backgroundColor: '#090D16E6',
        padding: { x: 4, y: 1 },
      })
      .setOrigin(0.5)
      .setName('roleTag');

    const nameTag = this.add
      .text(0, -32, updatedAgent.name, {
        fontFamily: 'monospace',
        fontSize: '11px',
        color: updatedAgent.color || '#F8FAFC',
        backgroundColor: '#0B0F17EB',
        padding: { x: 5, y: 1.5 },
      })
      .setOrigin(0.5)
      .setName('nameTag');

    let phaseSeed = 0;
    for (let i = 0; i < updatedAgent.id.length; i++) {
      phaseSeed = (phaseSeed * 31 + updatedAgent.id.charCodeAt(i)) % 628;
    }

    const container = this.add.container(screenX, screenY, [
      shadow,
      statePulseRing,
      sprite,
      taskProgressBar,
      roleTag,
      nameTag,
    ]);
    container.setDepth(5);
    container.setData('agentId', updatedAgent.id);
    container.setData('breathPhase', phaseSeed / 100);
    container.setSize(48, 52);
    container.setInteractive({
      hitArea: new Phaser.Geom.Rectangle(-24, -26, 48, 52),
      hitAreaCallback: Phaser.Geom.Rectangle.Contains,
      draggable: true,
      useHandCursor: true,
    });
    this.input.setDraggable(container);

    this.agentContainers.set(agent.id, container);
    this.applyAgentStateVisuals(container, updatedAgent.state);
    this.playSpawnVFX(
      screenX,
      screenY,
      updatedAgent.name || updatedAgent.id,
      container
    );

    if (updatedAgent.id !== 'agent-zeus') {
      this.startAgentWorkExecution(updatedAgent.id, updatedAgent.state);
    }
  }

  playSpawnVFX(x, y, agentName, container) {
    const key = (agentName || '').toLowerCase();

    if (container) {
      this.tweens.killTweensOf(container);
      container.setScale(1, 1).setAlpha(1);
    }

    if (key.includes('athena')) {
      // Athena (Wireframe Snap): jagged cyan wireframe boxes offset by 5-10px every frame for 200ms
      const gfx = this.add.graphics({ x, y }).setDepth(17);
      const colors = [0x22d3ee, 0x06b6d4, 0x67e8f9];
      const drawWireframeSnap = () => {
        if (!gfx.scene) return;
        gfx.clear();
        for (let i = 0; i < 3; i++) {
          const offsetX = (Math.random() < 0.5 ? -1 : 1) * Phaser.Math.Between(5, 10);
          const offsetY = (Math.random() < 0.5 ? -1 : 1) * Phaser.Math.Between(5, 10);
          const w = 34 + i * 6;
          const h = 44 + i * 6;
          const left = -w / 2 + offsetX;
          const top = -h / 2 + offsetY;
          const right = left + w;
          const bottom = top + h;
          const notch = (i % 2 === 0 ? 1 : -1) * 4;

          gfx.lineStyle(1.5, colors[i % colors.length], 0.95);
          gfx.beginPath();
          gfx.moveTo(left, top);
          gfx.lineTo(right + notch, top - 2);
          gfx.lineTo(right, bottom);
          gfx.lineTo(left - notch, bottom + 2);
          gfx.lineTo(left, top);
          gfx.strokePath();

          gfx.fillStyle(0x22d3ee, 0.9);
          gfx.fillRect(left - 2, top - 2, 4, 4);
          gfx.fillRect(right - 2, bottom - 2, 4, 4);
        }
      };
      drawWireframeSnap();
      this.events.on('update', drawWireframeSnap);
      this.time.delayedCall(200, () => {
        this.events.off('update', drawWireframeSnap);
        gfx.destroy();
      });
      return;
    }

    if (key.includes('hades')) {
      // Hades (VHS Tear): 5-8 random horizontal black/purple fillRect slices for 100ms
      const gfx = this.add.graphics({ x, y }).setDepth(17);
      const palette = [0x000000, 0x581c87, 0x090d16, 0x9333ea, 0x3b0764];
      const renderVHSTear = () => {
        if (!gfx.scene) return;
        gfx.clear();
        const barCount = Phaser.Math.Between(5, 8);
        for (let i = 0; i < barCount; i++) {
          const width = Phaser.Math.Between(36, 92);
          const height = Phaser.Math.Between(3, 8);
          const offsetX = Phaser.Math.Between(-30, 30) - Math.floor(width / 2);
          const sliceY = -28 + i * 8 + Phaser.Math.Between(-2, 2);
          gfx.fillStyle(palette[i % palette.length], 0.95);
          gfx.fillRect(offsetX, sliceY, width, height);
        }
      };
      renderVHSTear();
      this.time.delayedCall(50, renderVHSTear);
      this.time.delayedCall(100, () => gfx.destroy());
      return;
    }

    if (key.includes('helios')) {
      // Helios (Broken Glass): 6 jagged gold polygons via beginPath()/lineTo(), flashed over 4 frames
      const gfx = this.add.graphics({ x, y }).setDepth(17);
      const shardColors = [0xfbbf24, 0xf59e0b, 0xfef08a, 0xd97706];
      const renderShards = (reachBoost) => {
        if (!gfx.scene) return;
        gfx.clear();
        for (let i = 0; i < 6; i++) {
          const baseAngle = (i * Math.PI * 2) / 6 + (i % 2 === 0 ? 0.14 : -0.19);
          const innerR = 6 + (i % 3) * 3;
          const outerR = 30 + (i % 2) * 14 + reachBoost;
          const sideA = baseAngle - 0.22 - (i % 2) * 0.08;
          const sideB = baseAngle + 0.17 + ((i + 1) % 2) * 0.11;
          const jagAngle = baseAngle + 0.06;

          gfx.fillStyle(shardColors[i % shardColors.length], 0.92);
          gfx.lineStyle(1.5, 0xfef08a, 1);
          gfx.beginPath();
          gfx.moveTo(Math.cos(baseAngle) * innerR, Math.sin(baseAngle) * innerR);
          gfx.lineTo(Math.cos(sideA) * (outerR * 0.62), Math.sin(sideA) * (outerR * 0.62));
          gfx.lineTo(Math.cos(jagAngle) * outerR, Math.sin(jagAngle) * outerR);
          gfx.lineTo(Math.cos(sideB) * (outerR * 0.48), Math.sin(sideB) * (outerR * 0.48));
          gfx.lineTo(Math.cos(baseAngle) * innerR, Math.sin(baseAngle) * innerR);
          gfx.fillPath();
          gfx.strokePath();
        }
      };

      renderShards(0);
      let frame = 0;
      const stepFrames = () => {
        frame += 1;
        if (!gfx.scene) {
          this.events.off('update', stepFrames);
          return;
        }
        if (frame === 1) gfx.clear();
        else if (frame === 2) renderShards(14);
        else if (frame === 3) gfx.clear();
        else {
          this.events.off('update', stepFrames);
          gfx.destroy();
        }
      };
      this.events.on('update', stepFrames);
      return;
    }

    if (key.includes('poseidon')) {
      // Poseidon (Hex Glitch): clustered grid of 8x8 cyan squares snapping out of existence
      const gfx = this.add.graphics({ x, y }).setDepth(17);
      const cyanShades = [0x06b6d4, 0x22d3ee, 0x38bdf8, 0x0284c7];
      const cells = [];
      for (let gx = -24; gx <= 16; gx += 8) {
        for (let gy = -24; gy <= 16; gy += 8) {
          if (Math.abs(gx) + Math.abs(gy) <= 40) {
            cells.push({
              gx,
              gy,
              color: cyanShades[Phaser.Math.Between(0, cyanShades.length - 1)],
              active: true,
            });
          }
        }
      }
      const renderHexGrid = () => {
        if (!gfx.scene) return;
        gfx.clear();
        for (const cell of cells) {
          if (!cell.active) continue;
          gfx.fillStyle(cell.color, Phaser.Math.FloatBetween(0.25, 1.0));
          gfx.fillRect(cell.gx, cell.gy, 8, 8);
        }
      };
      renderHexGrid();
      let steps = 0;
      this.time.addEvent({
        delay: 45,
        repeat: 3,
        callback: () => {
          steps += 1;
          if (steps >= 4) {
            gfx.destroy();
            return;
          }
          for (const cell of cells) {
            if (cell.active && Math.random() < 0.45) cell.active = false;
          }
          renderHexGrid();
        },
      });
      return;
    }

    if (key.includes('zeus')) {
      const bolt = this.add.graphics({ x, y }).setDepth(18);
      const drawBolt = (jitter) => {
        if (!bolt.scene) return;
        bolt.clear();
        bolt.lineStyle(6, 0xfacc15, 0.9).beginPath();
        bolt.moveTo(0, -320);
        bolt.lineTo(-10 + jitter, -220);
        bolt.lineTo(9 - jitter, -130);
        bolt.lineTo(-8 + jitter, -55);
        bolt.lineTo(0, 14);
        bolt.strokePath();
        bolt.fillStyle(0xfef08a, 0.95);
        bolt.fillRect(-14, 4, 28, 10);
        bolt.fillRect(-22, 8, 44, 4);
      };
      drawBolt(0);
      this.cameras.main.shake(150, 0.005);
      this.time.delayedCall(55, () => drawBolt(5));
      this.time.delayedCall(120, () => bolt.destroy());
      return;
    }

    // Hephaestus (Block Drop): heavy red and orange squares snapping downward in raw 10px increments
    const gfx = this.add.graphics({ x, y }).setDepth(17);
    const forgePalette = [0xef4444, 0xf97316, 0xdc2626, 0xfbbf24];
    const blocks = Array.from({ length: 9 }, (_, idx) => ({
      bx: -24 + (idx % 3) * 16 + Phaser.Math.Between(-4, 4),
      by: -36 + Math.floor(idx / 3) * 10 + Phaser.Math.Between(-3, 3),
      size: idx % 2 === 0 ? 10 : 8,
      color: forgePalette[idx % forgePalette.length],
    }));

    const renderBlocks = () => {
      if (!gfx.scene) return;
      gfx.clear();
      for (const b of blocks) {
        gfx.fillStyle(b.color, 0.95);
        gfx.fillRect(b.bx, b.by, b.size, b.size);
      }
    };
    renderBlocks();

    let dropStep = 0;
    this.time.addEvent({
      delay: 48,
      repeat: 3,
      callback: () => {
        dropStep += 1;
        if (dropStep >= 4) {
          gfx.destroy();
          return;
        }
        for (const b of blocks) {
          b.by += 10;
        }
        renderBlocks();
      },
    });
  }
}

const PhaserArena = forwardRef(({ onAgentDragMove }, ref) => {
  const containerRef = useRef(null);
  const gameRef = useRef(null);
  const pendingEventsRef = useRef([]);
  const dragCallbackRef = useRef(onAgentDragMove);

  useEffect(() => {
    dragCallbackRef.current = onAgentDragMove;
  }, [onAgentDragMove]);

  useEffect(() => {
    if (!containerRef.current || gameRef.current) return;

    const arenaScene = new TartarusArenaScene({
      onAgentDragEnd: (agent) => dragCallbackRef.current?.(agent),
      onReadyCallback: () => {
        while (pendingEventsRef.current.length > 0) {
          arenaScene.handleServerEvent(pendingEventsRef.current.shift());
        }
      },
    });

    const game = new Phaser.Game({
      type: Phaser.AUTO,
      parent: containerRef.current,
      width: containerRef.current.clientWidth || window.innerWidth,
      height: containerRef.current.clientHeight || window.innerHeight,
      backgroundColor: '#0B0F17',
      pixelArt: true,
      antialias: false,
      roundPixels: true,
      input: { keyboard: false },
      scale: {
        mode: Phaser.Scale.RESIZE,
        autoCenter: Phaser.Scale.CENTER_BOTH,
      },
      scene: [arenaScene],
    });

    gameRef.current = game;
    return () => {
      game.destroy(true);
      gameRef.current = null;
    };
  }, []);

  useImperativeHandle(ref, () => ({
    dispatchEventToScene: (event) => {
      const scene = gameRef.current?.scene?.getScene('TartarusArenaScene');
      if (scene && scene.isCreated) {
        scene.handleServerEvent(event);
      } else {
        pendingEventsRef.current.push(event);
      }
    },
  }));

  return <div ref={containerRef} className="w-full h-full bg-[#0B0F17] overflow-hidden select-none" />;
});

export default PhaserArena;`
  },
  {
    id: 'main-py',
    filename: 'main.py',
    filepath: 'backend/main.py',
    language: 'python',
    description: 'FastAPI WebSocket server integrating async gemini-1.5-flash (generate_content_async), task_output broadcasting, arena_reset cleanup, and PyInstaller --onefile support.',
    code: `import os
import sys
import re
import math
import json
import random
import asyncio
import multiprocessing
from pathlib import Path
from datetime import datetime, timezone
from typing import Dict, List, Any, Optional, Set, Tuple

from dotenv import load_dotenv
import google.generativeai as genai
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
import uvicorn


def load_environment() -> Optional[str]:
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        load_dotenv(exe_dir / ".env")

    backend_dir = Path(__file__).resolve().parent
    load_dotenv(backend_dir / ".env")
    load_dotenv(backend_dir.parent / ".env")
    load_dotenv()
    return os.getenv("GEMINI_API_KEY")


GEMINI_API_KEY = load_environment()

ZEUS_SYSTEM_INSTRUCTION = (
    "You are Zeus. Analyze the task and return a strict JSON object with two keys: "
    "'agents' (a JSON array of required agents based on these roles: hephaestus for database/backend, "
    "helios for frontend, hades for systems/security, poseidon for API/network, athena for conversational/chat) "
    "and 'output' (a concise conversational response if Athena is selected, or a crisp technical execution summary). "
    "If the user's prompt is conversational, general knowledge, a greeting, or non-technical "
    "(not related to databases, frontends, or networking), you must output [\\"athena\\"] in the 'agents' array."
)

GENERATION_CONFIG = {"response_mime_type": "application/json"}

if GEMINI_API_KEY:
    genai.configure(api_key=GEMINI_API_KEY)

ZEUS_MODEL = genai.GenerativeModel(
    model_name="gemini-1.5-flash",
    system_instruction=ZEUS_SYSTEM_INSTRUCTION,
    generation_config=GENERATION_CONFIG,
)

ARENA_RADIUS = 250
MAX_AGENT_RADIUS = ARENA_RADIUS - 26

PANTHEON_TEMPLATES: Dict[str, Dict[str, Any]] = {
    "zeus": {
        "id": "agent-zeus",
        "name": "Zeus",
        "role": "Orchestrator",
        "state": "orchestrating",
        "color": "#FEF08A",
    },
    "hephaestus": {
        "id": "agent-hephaestus",
        "name": "Hephaestus",
        "role": "Database & Backend",
        "state": "coding",
        "color": "#F59E0B",
    },
    "helios": {
        "id": "agent-helios",
        "name": "Helios",
        "role": "Frontend",
        "state": "coding",
        "color": "#EAB308",
    },
    "hades": {
        "id": "agent-hades",
        "name": "Hades",
        "role": "Systems & Security",
        "state": "reviewing",
        "color": "#A855F7",
    },
    "poseidon": {
        "id": "agent-poseidon",
        "name": "Poseidon",
        "role": "API & Network",
        "state": "coding",
        "color": "#38BDF8",
    },
    "athena": {
        "id": "agent-athena",
        "name": "Athena",
        "role": "Conversational / Chat",
        "state": "reviewing",
        "color": "#22D3EE",
    },
}

VALID_SPECIALIST_KEYS = {"hephaestus", "helios", "hades", "poseidon", "athena"}


def clamp_to_circular_arena(x: float, y: float) -> tuple[int, int]:
    dist = math.hypot(x, y)
    if dist > MAX_AGENT_RADIUS and dist > 0:
        scale = MAX_AGENT_RADIUS / dist
        return round(x * scale), round(y * scale)
    return round(x), round(y)


def random_arena_coordinates(min_r: int = 55, max_r: int = 210) -> tuple[int, int]:
    angle = random.uniform(0, 2 * math.pi)
    radius = random.uniform(min_r, min(max_r, MAX_AGENT_RADIUS))
    return round(math.cos(angle) * radius), round(math.sin(angle) * radius)


def parse_llm_json_response(raw_text: str, task_prompt: str) -> Tuple[List[str], str]:
    cleaned = raw_text.strip()
    parsed = json.loads(cleaned)

    raw_agents: List[Any] = []
    output_text = ""

    if isinstance(parsed, dict):
        raw_agents = parsed.get("agents") if isinstance(parsed.get("agents"), list) else []
        output_text = str(parsed.get("output") or "").strip()
    elif isinstance(parsed, list):
        raw_agents = parsed

    selected_keys: List[str] = []
    for item in raw_agents:
        key = str(item).strip().lower().replace("agent-", "")
        if key in VALID_SPECIALIST_KEYS and key not in selected_keys:
            selected_keys.append(key)

    if not selected_keys:
        selected_keys = ["athena"]

    if not output_text:
        names = ", ".join(PANTHEON_TEMPLATES[k]["name"] for k in selected_keys)
        output_text = f"Dispatched {names} to execute: \\"{task_prompt}\\"."

    return selected_keys, output_text


def _sync_generate_json(task_prompt: str) -> str:
    response = ZEUS_MODEL.generate_content(
        task_prompt,
        generation_config=GENERATION_CONFIG,
    )
    return response.text


async def analyze_task_with_gemini_async(task_prompt: str) -> Tuple[List[str], str]:
    api_key = os.getenv("GEMINI_API_KEY") or GEMINI_API_KEY
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY is not set in .env")

    try:
        response = await ZEUS_MODEL.generate_content_async(
            task_prompt,
            generation_config=GENERATION_CONFIG,
        )
        raw_text = response.text
    except Exception:
        raw_text = await asyncio.to_thread(_sync_generate_json, task_prompt)

    return parse_llm_json_response(raw_text, task_prompt)


app = FastAPI(title="Project Tartarus — Zeus Gemini Orchestrator Server", version="1.4.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ConnectionManager:
    def __init__(self) -> None:
        self.active_connections: List[WebSocket] = []
        self.agents: Dict[str, Dict[str, Any]] = {}
        self.background_tasks: Set[asyncio.Task[Any]] = set()

    async def connect(self, websocket: WebSocket) -> None:
        await websocket.accept()
        self.active_connections.append(websocket)
        await websocket.send_text(json.dumps({
            "type": "init_arena",
            "agents": list(self.agents.values()),
            "timestamp": datetime.now(timezone.utc).isoformat()
        }))

    def disconnect(self, websocket: WebSocket) -> None:
        if websocket in self.active_connections:
            self.active_connections.remove(websocket)

    async def broadcast(self, payload: Dict[str, Any]) -> None:
        if not self.active_connections:
            return
        serialized = json.dumps(payload)
        connections = list(self.active_connections)
        results = await asyncio.gather(
            *(conn.send_text(serialized) for conn in connections),
            return_exceptions=True,
        )
        for conn, result in zip(connections, results):
            if isinstance(result, Exception):
                self.disconnect(conn)

    async def broadcast_zeus_orchestrating(self, clean_prompt: str) -> None:
        zeus_spec = PANTHEON_TEMPLATES["zeus"]
        zeus_existing = self.agents.get("agent-zeus")
        zeus_agent = {
            "id": "agent-zeus",
            "name": zeus_spec["name"],
            "role": zeus_spec["role"],
            "state": "orchestrating",
            "x": zeus_existing["x"] if zeus_existing else 0,
            "y": zeus_existing["y"] if zeus_existing else 0,
            "color": zeus_spec["color"],
            "task": f"Orchestrating: {clean_prompt}",
        }
        self.agents["agent-zeus"] = zeus_agent
        await self.broadcast({
            "type": "agent_spawn" if not zeus_existing else "agent_state",
            "agent": zeus_agent,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        })

    async def _resolve_llm_and_dispatch_spawns(self, clean_prompt: str) -> None:
        selected_role_keys, output_text = await analyze_task_with_gemini_async(clean_prompt)

        spawn_timestamp = datetime.now(timezone.utc).isoformat()
        outbound_tasks = []
        primary_spec = PANTHEON_TEMPLATES.get(selected_role_keys[0], PANTHEON_TEMPLATES["athena"])

        for role_key in selected_role_keys:
            spec = PANTHEON_TEMPLATES.get(role_key)
            if not spec:
                continue
            agent_id = spec["id"]
            rx, ry = random_arena_coordinates()
            spawned = {
                "id": agent_id,
                "name": spec["name"],
                "role": spec["role"],
                "state": spec["state"],
                "x": rx,
                "y": ry,
                "color": spec["color"],
                "task": f"Dispatched by Zeus: {clean_prompt}",
            }
            self.agents[agent_id] = spawned
            outbound_tasks.append(
                self.broadcast({
                    "type": "agent_spawn",
                    "agent": spawned,
                    "timestamp": spawn_timestamp,
                })
            )

        outbound_tasks.append(
            self.broadcast({
                "type": "task_output",
                "agentId": primary_spec["id"],
                "agentName": primary_spec["name"],
                "role": primary_spec["role"],
                "color": primary_spec["color"],
                "prompt": clean_prompt,
                "output": output_text,
                "timestamp": spawn_timestamp,
            })
        )

        await asyncio.gather(*outbound_tasks)

    async def process_event(self, payload: Dict[str, Any]) -> None:
        event_type = payload.get("type")
        now_iso = datetime.now(timezone.utc).isoformat()

        if event_type == "zeus_task":
            clean_prompt = str(payload.get("prompt") or "").strip() or "General task"
            await self.broadcast_zeus_orchestrating(clean_prompt)
            bg_task = asyncio.create_task(self._resolve_llm_and_dispatch_spawns(clean_prompt))
            self.background_tasks.add(bg_task)
            bg_task.add_done_callback(self.background_tasks.discard)
        elif event_type in ("agent_spawn", "agent_move"):
            agent_raw = payload.get("agent", {})
            agent_id = str(agent_raw.get("id") or "agent-zeus")
            existing = self.agents.get(agent_id, {})
            cx, cy = clamp_to_circular_arena(
                float(agent_raw.get("x", existing.get("x", 0))),
                float(agent_raw.get("y", existing.get("y", 0)))
            )
            updated = {**existing, **agent_raw, "id": agent_id, "x": cx, "y": cy}
            self.agents[agent_id] = updated
            await self.broadcast({"type": event_type, "agent": updated, "timestamp": now_iso})
        elif event_type == "arena_reset":
            self.agents.clear()
            await self.broadcast({"type": "arena_reset", "agents": [], "timestamp": now_iso})


manager = ConnectionManager()


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    await manager.connect(websocket)
    try:
        while True:
            raw_message = await websocket.receive_text()
            await manager.process_event(json.loads(raw_message))
    except WebSocketDisconnect:
        manager.disconnect(websocket)


def main() -> None:
    multiprocessing.freeze_support()
    uvicorn.run(app, host="127.0.0.1", port=8000, log_level="info", ws="websockets")


if __name__ == "__main__":
    main()`
  },
  {
    id: 'tauri-conf',
    filename: 'tauri.conf.json',
    filepath: 'src-tauri/tauri.conf.json',
    language: 'json',
    description: 'Tauri v2 configuration with bundle.externalBin configured for the PyInstaller tartarus-backend executable.',
    code: `{
  "$schema": "https://schema.tauri.app/config/2",
  "productName": "Project Tartarus",
  "version": "0.1.0",
  "identifier": "com.tartarus.workspace",
  "build": {
    "beforeDevCommand": "npm run dev",
    "devUrl": "http://localhost:5173",
    "beforeBuildCommand": "npm run build",
    "frontendDist": "../dist"
  },
  "app": {
    "windows": [
      {
        "title": "Project Tartarus — 2.5D AI Agent Workspace",
        "width": 1440,
        "height": 900,
        "minWidth": 1024,
        "minHeight": 680,
        "resizable": true,
        "fullscreen": false
      }
    ],
    "security": {
      "csp": "default-src 'self'; connect-src 'self' ws://127.0.0.1:8000 http://127.0.0.1:8000; style-src 'self' 'unsafe-inline'"
    }
  },
  "bundle": {
    "active": true,
    "targets": ["msi", "nsis"],
    "externalBin": [
      "binaries/tartarus-backend"
    ],
    "icon": [
      "icons/32x32.png",
      "icons/128x128.png",
      "icons/icon.ico"
    ]
  }
}`
  }
];
