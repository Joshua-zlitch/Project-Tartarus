import React, { useEffect, useRef, useImperativeHandle, forwardRef } from 'react';
import Phaser from 'phaser';
import { AgentState, ArenaAgent, ArenaWebSocketEvent } from '../types/arena';
import {
  playAgentSpawnSound,
  playDockProximityTick,
  playDockSnapSound,
  playTaskSuccessSound,
  playToolTransitionSound,
  playUndockSound,
} from '../utils/soundEffects';

export const ARENA_RADIUS = 250;
export const MAX_AGENT_RADIUS = ARENA_RADIUS - 26;

export interface PhaserArenaHandle {
  dispatchEventToScene: (event: ArenaWebSocketEvent) => void;
  setZoom: (zoom: number) => void;
  resetCamera: () => void;
  setGridVisible: (visible: boolean) => void;
}

interface PhaserArenaProps {
  onAgentDragMove: (agent: ArenaAgent) => void;
  onAgentStateChange?: (agentId: string, newState: AgentState) => void;
  onSelectAgent: (agentId: string) => void;
  selectedAgentId: string | null;
  onSceneReady?: () => void;
}

interface StateVisualSpec {
  ringHex: number;
  accentHex: number;
  textHex: string;
  iconKey: string;
  symbol: string;
  pulseScale: number;
  pulseDuration: number;
  pulseSpeed: number; // radians per ms for raw Graphics primitive pulse
}

interface AgentTaskExecutionState {
  active: boolean;
  elapsedMs: number;
  durationMs: number; // Simulated 3000ms - 5000ms work duration
  barColorHex: number;
  activeState: AgentState;
}

interface AgentIdleFlexState {
  idleElapsedMs: number;
  cooldownMs: number; // 12000ms - 18000ms randomized trigger window
  lastFlexAt: number;
  isFlexing: boolean;
}

interface ActiveIdleFlexSession {
  graphics: Phaser.GameObjects.Graphics[];
  nodes: Phaser.GameObjects.GameObject[];
  timers: Phaser.Time.TimerEvent[];
  tweens: Phaser.Tweens.Tween[];
  updateListeners: Array<() => void>;
  restoreSprite?: () => void;
}

const STATE_VISUAL_CONFIG: Record<string, StateVisualSpec> = {
  orchestrating: {
    ringHex: 0xfef08a,
    accentHex: 0xf59e0b,
    textHex: '#FEF08A',
    iconKey: 'state-icon-orchestrating',
    symbol: '⚡',
    pulseScale: 1.48,
    pulseDuration: 540,
    pulseSpeed: 0.0115, // Fastest command-frequency pulse
  },
  working: {
    ringHex: 0x10b981,
    accentHex: 0xf59e0b,
    textHex: '#34D399',
    iconKey: 'state-icon-coding',
    symbol: '⚙',
    pulseScale: 1.38,
    pulseDuration: 680,
    pulseSpeed: 0.0092, // Energetic active working cadence pulse
  },
  coding: {
    ringHex: 0x10b981,
    accentHex: 0x34d399,
    textHex: '#34D399',
    iconKey: 'state-icon-coding',
    symbol: '</>',
    pulseScale: 1.36,
    pulseDuration: 740,
    pulseSpeed: 0.0085, // Fast energetic compile/data pulse
  },
  active: {
    ringHex: 0x10b981,
    accentHex: 0x34d399,
    textHex: '#34D399',
    iconKey: 'state-icon-coding',
    symbol: '●',
    pulseScale: 1.36,
    pulseDuration: 740,
    pulseSpeed: 0.0085,
  },
  moving: {
    ringHex: 0x38bdf8,
    accentHex: 0x22d3ee,
    textHex: '#38BDF8',
    iconKey: 'state-icon-moving',
    symbol: '»',
    pulseScale: 1.55,
    pulseDuration: 420,
    pulseSpeed: 0.014, // Rapid tactical drag lock pulse
  },
  reviewing: {
    ringHex: 0xa855f7,
    accentHex: 0xc084fc,
    textHex: '#C084FC',
    iconKey: 'state-icon-reviewing',
    symbol: '◈',
    pulseScale: 1.28,
    pulseDuration: 1150,
    pulseSpeed: 0.0052, // Medium analytical scanner pulse
  },
  idle: {
    ringHex: 0x64748b,
    accentHex: 0x475569,
    textHex: '#94A3B8',
    iconKey: 'state-icon-idle',
    symbol: '⏸',
    pulseScale: 1.1,
    pulseDuration: 2600,
    pulseSpeed: 0.0022, // Slow calm ambient standby pulse
  },
  docks: {
    ringHex: 0x06b6d4,
    accentHex: 0x22d3ee,
    textHex: '#22D3EE',
    iconKey: 'state-icon-docks',
    symbol: '⚓',
    pulseScale: 1.18,
    pulseDuration: 1800,
    pulseSpeed: 0.0038, // Steady terminal dock link pulse
  },
};

class TartarusArenaScene extends Phaser.Scene {
  private skyVoidGraphics!: Phaser.GameObjects.Graphics;
  private astrolabeGraphics!: Phaser.GameObjects.Graphics;
  private acropolisGraphics!: Phaser.GameObjects.Graphics;
  private obeliskGraphics!: Phaser.GameObjects.Graphics;
  private cloudBanksGraphics!: Phaser.GameObjects.Graphics;
  private arenaGraphics!: Phaser.GameObjects.Graphics;
  private arenaEnergyGraphics!: Phaser.GameObjects.Graphics;
  private gridGraphics!: Phaser.GameObjects.Graphics;
  private dockThronesGraphics!: Phaser.GameObjects.Graphics;
  private selectionRing!: Phaser.GameObjects.Graphics;
  private dragConstraintRing!: Phaser.GameObjects.Graphics;
  private lastParallaxStepAt = -1;
  private activeDragState: { agentId: string; x: number; y: number } | null =
    null;
  private agentContainers: Map<string, Phaser.GameObjects.Container> = new Map();
  private agentDataMap: Map<string, ArenaAgent> = new Map();
  private draggingAgentIds: Set<string> = new Set();
  private agentTaskMap: Map<string, AgentTaskExecutionState> = new Map();
  private agentIdleFlexMap: Map<string, AgentIdleFlexState> = new Map();
  private activeIdleFlexes: Map<string, ActiveIdleFlexSession> = new Map();
  private activeOutputBubbles: Map<string, Phaser.GameObjects.Container> =
    new Map();
  private center = { x: 0, y: 0 };
  private showGrid = true;
  private selectedId: string | null = null;
  private isCreated = false;
  private onAgentDragEnd?: (agent: ArenaAgent) => void;
  private onAgentStateChange?: (agentId: string, newState: AgentState) => void;
  private onAgentSelect?: (id: string) => void;
  private onReadyCallback?: () => void;

  constructor(initialData?: {
    onAgentDragEnd?: (agent: ArenaAgent) => void;
    onAgentStateChange?: (agentId: string, newState: AgentState) => void;
    onAgentSelect?: (id: string) => void;
    onReadyCallback?: () => void;
  }) {
    super({ key: 'TartarusArenaScene' });
    if (initialData) {
      this.onAgentDragEnd = initialData.onAgentDragEnd;
      this.onAgentStateChange = initialData.onAgentStateChange;
      this.onAgentSelect = initialData.onAgentSelect;
      this.onReadyCallback = initialData.onReadyCallback;
    }
  }

  init(data?: {
    onAgentDragEnd?: (agent: ArenaAgent) => void;
    onAgentStateChange?: (agentId: string, newState: AgentState) => void;
    onAgentSelect?: (id: string) => void;
    onReadyCallback?: () => void;
  }) {
    if (data?.onAgentDragEnd) this.onAgentDragEnd = data.onAgentDragEnd;
    if (data?.onAgentStateChange)
      this.onAgentStateChange = data.onAgentStateChange;
    if (data?.onAgentSelect) this.onAgentSelect = data.onAgentSelect;
    if (data?.onReadyCallback) this.onReadyCallback = data.onReadyCallback;
  }

  preload() {
    const assets: Array<[string, string]> = [
      ['zeus', '/zeus.png'],
      ['athena', '/athena.png'],
      ['hephaestus', '/hephaestus.png'],
      ['helios', '/helios.png'],
      ['poseidon', '/poseidon.png'],
      ['hades', '/hades.png'],
      ['hermes', '/hermes.png'],
    ];

    for (const [key, path] of assets) {
      if (!this.textures.exists(key)) {
        this.load.image(key, path);
      }
    }

    // Attempt to load optional 8-10 FPS idle spritesheets (*_anim.png, 64x64 frames) if present on disk.
    // Checking via import.meta.glob avoids requesting missing URLs that return Vite's HTML fallback
    // and trigger Phaser's "Failed to process file: spritesheet *_anim" console error.
    const availableAnimSheets = import.meta.glob([
      '/public/*_anim.png',
      '/public/assets/*_anim.png',
    ]);

    const optionalIdleSpritesheets: Array<[string, string]> = [
      ['zeus_anim', '/zeus_anim.png'],
      ['athena_anim', '/athena_anim.png'],
      ['hephaestus_anim', '/hephaestus_anim.png'],
      ['helios_anim', '/helios_anim.png'],
      ['poseidon_anim', '/poseidon_anim.png'],
      ['hades_anim', '/hades_anim.png'],
      ['hermes_anim', '/hermes_anim.png'],
    ];

    for (const [animKey, animPath] of optionalIdleSpritesheets) {
      const rootPublicKey = `/public${animPath}`;
      const assetsPublicKey = `/public/assets${animPath}`;
      const resolvedUrl =
        rootPublicKey in availableAnimSheets
          ? animPath
          : assetsPublicKey in availableAnimSheets
            ? `/assets${animPath}`
            : null;

      if (resolvedUrl && !this.textures.exists(animKey)) {
        this.load.spritesheet(animKey, resolvedUrl, {
          frameWidth: 64,
          frameHeight: 64,
        });
      }
    }
  }

  /**
   * Generates a crisp 16-bit classical Greek god fallback texture for Hermes
   * matching the exact pixel resolution, palette, soft dark-slate outlines (#1E293B / #0F172A),
   * and painterly shading of /public/zeus.png and /public/helios.png whenever /public/hermes.png
   * is not yet loaded:
   * - Clean classical Greek face with warm multi-tone skin shading (#FDBA74, #EA9A56, #9A5B25),
   *   sharp eyes, and windswept wavy golden-chestnut hair
   * - Sleek gold circlet with delicate swept-back white-and-gold feather wings angled upward/backward
   * - Classical white-and-ivory draped Olympian robes/tunic (#F8FAFC, #CBD5E1, #94A3B8) layered
   *   with burnished gold breastplate trim (#F59E0B, #FEF08A) and a deep-emerald sash/mantle (#059669, #10B981)
   * - Crisp white-winged golden sandals and a golden Caduceus staff topped with white wings and an emerald-cyan orb
   */
  private ensureHermesFallbackTexture() {
    if (
      this.textures.exists('hermes') &&
      this.textures.get('hermes').key !== '__MISSING'
    ) {
      return;
    }

    const W = 48;
    const H = 48;
    const g = this.make.graphics({ x: 0, y: 0 });

    const PALETTE: Record<string, number> = {
      O: 0x0f172a, // Soft dark-slate primary outline (#0F172A)
      o: 0x1e293b, // Anti-aliased slate outer contour (#1E293B)
      s: 0xfed7aa, // Warm skin specular highlight
      S: 0xfdba74, // Warm classical Greek skin tone (#FDBA74)
      m: 0xea9a56, // Warm skin mid-shadow (#EA9A56)
      c: 0x9a5b25, // Deep bronze-brown anatomical contour (#9A5B25)
      W: 0xffffff, // Crisp white feather wing & eye sclera
      w: 0xe2e8f0, // Soft silver-white feather shading
      E: 0x10b981, // Glowing emerald-cyan Caduceus orb & sash highlight (#10B981)
      L: 0x6ee7b7, // Emerald-cyan orb core highlight
      T: 0x059669, // Deep emerald Olympian sash & shoulder mantle (#059669)
      K: 0x064e3b, // Deep emerald mantle fold shadow
      h: 0xd97706, // Wavy golden-chestnut hair highlight
      H: 0xb45309, // Golden-chestnut hair body
      b: 0x78350f, // Chestnut hair shadow & brow ridge
      Y: 0xfef08a, // Burnished gold specular (#FEF08A)
      G: 0xf59e0b, // Burnished gold breastplate & circlet (#F59E0B)
      B: 0xb45309, // Burnished gold shadow
      I: 0xf8fafc, // Classical white-and-ivory draped Olympian robe highlight (#F8FAFC)
      C: 0xcbd5e1, // Ivory-white Olympian chiton mid-fold (#CBD5E1)
      U: 0x94a3b8, // Draped Olympian robe fold shadow (#94A3B8)
    };

    const ROWS = [
      '..................oo..........oo................', // 00
      '.................oWWo........oWWo...............', // 01
      '.................oWWwo......owWWo...............', // 02
      '.................owWWYo....oYWWwo...............', // 03
      '..................oWWGYOOOOYGWWo................', // 04
      '..................oowGYhhhhYGwoo................', // 05
      '........oo.........oOGhHHHHhGOo.................', // 06
      '.......oELo.......oOHhYYYYYYhHOo................', // 07
      '......oELLLo.....oOHhGGGGGGGGhHOo...............', // 08
      '...ooo.oEELo.ooo.oOHhhHbbHhhHHhOo...............', // 09
      '..oWWWooYGGoOWWWooOHhbSssSbhHHhOo...............', // 10
      '..owWWYGYGGYGYWWwoOHbSSssSSbHHbo................', // 11
      '...oowwOGGGOwwoo..OHbSWpSSpWSbbo................', // 12
      '......oGYoYGo.....OHbSSmSSmSSbo.................', // 13
      '.....oGYoGoYGo....oObSSSmcSSSbo.................', // 14
      '.....oGYoGoYGo.....oOSmScccSSOo.................', // 15
      '......oGYGYGo.......oOSmmmmmSOo.................', // 16
      '......oGYoYGo........oOcmSSmOo..................', // 17
      '......oGYGYGo......oooOETTTTEOooo...............', // 18
      '.......oGYGo......oKTTEETTTTEETTKo..............', // 19
      '........oGo......oKTTTEYGTTTEETTTKo.............', // 20
      '........oGo.....oOsSSmOGYYGTTTEsSSOo............', // 21
      '........oGo....oOsSSmcOGGYYGIICSSmSOo...........', // 22
      '.......oOGOo..oOsSSmcOOGBBGIIICmSSmSOo..........', // 23
      '......oSSGSSOooOsGGcO.OGYYGIIICmsSSmSOo.........', // 24
      '......oSmGSmmSSsGYYGO.OIIICIIICVoGGYGOo.........', // 25
      '.......ooGooooooOOOO..OIIICIIICVoGYYGOo.........', // 26
      '........oGo..........oKTTTTTTTTKoOsSSmOo........', // 27
      '........oGo.........oKTTEETTTTEKoOSsSmOo........', // 28
      '........oGo........oKTTKIIICIIICVoOooOo.........', // 29
      '........oGo.......oKTTKOIIICIIICCUo.............', // 30
      '........oGo.......oKTKOIIIICIIICCUo.............', // 31
      '........oGo.......oKKOIIIICIIIICCUo.............', // 32
      '........oGo........ooOIIIICIIIIGYYo.............', // 33
      '........oGo.........OIIIICIIIIGYGOo.............', // 34
      '........oGo........OIIIICIIIGYGOSsOo............', // 35
      '........oGo.......OIIIICIIIGYGOSSmSOo...........', // 36
      '........oGo.......OIIIGYYGGGOo.OSmSOo...........', // 37
      '........oGo.......OGYYGGGGGOo..OSmSOo...........', // 38
      '.........oo......ooOSSmSOooo.ooOSmSOo...........', // 39
      '................oWWoOSmSOo..oWWoOGYGOo..........', // 40
      '................oWWwOGYGOo..oWWwOGYYGOo.........', // 41
      '.................owWGGYGOo...owWGGGBGGOo........', // 42
      '..................oOGYYGOo....oOGYYGGSSOo.......', // 43
      '..................oOGBGGOo.....oOOOOOOOo........', // 44
      '.................oOGYYYGGOo.....................', // 45
      '.................oOOOOOOOOo.....................', // 46
      '................................................', // 47
    ];

    for (let y = 0; y < H; y++) {
      const row = ROWS[y] || '';
      for (let x = 0; x < W; x++) {
        const ch = row[x];
        if (ch && ch !== '.' && PALETTE[ch] !== undefined) {
          g.fillStyle(PALETTE[ch], ch === 'o' ? 0.72 : 1);
          g.fillRect(x, y, 1, 1);
        }
      }
    }

    g.generateTexture('hermes', W, H);
    g.destroy();
  }

  private registerOptionalIdleSpritesheetAnimations() {
    const gods = [
      'zeus',
      'athena',
      'hephaestus',
      'helios',
      'poseidon',
      'hades',
      'hermes',
    ];
    for (const god of gods) {
      const sheetKey = `${god}_anim`;
      const animKey = `${god}_idle_anim`;
      if (this.textures.exists(sheetKey) && !this.anims.exists(animKey)) {
        const tex = this.textures.get(sheetKey);
        // Only register if the texture loaded cleanly with multiple frames (frameTotal > 2 includes __BASE)
        if (tex && tex.key !== '__MISSING' && tex.frameTotal > 2) {
          this.anims.create({
            key: animKey,
            frames: this.anims.generateFrameNumbers(sheetKey, {
              start: 0,
              end: Math.min(29, Math.max(0, tex.frameTotal - 2)),
            }),
            frameRate: 10,
            repeat: -1,
          });
        }
      }
    }
  }

  create() {
    this.ensureHermesFallbackTexture();
    this.registerOptionalIdleSpritesheetAnimations();

    this.center = {
      x: Math.round(this.scale.width / 2),
      y: Math.round(this.scale.height / 2),
    };

    this.agentContainers.clear();
    this.agentDataMap.clear();
    this.draggingAgentIds.clear();
    this.agentTaskMap.clear();
    this.clearAllIdleFlexes();
    this.clearAllWorkVfx();
    this.clearAllOutputBubbles();

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.clearAllIdleFlexes();
      this.clearAllWorkVfx();
    });
    this.events.once(Phaser.Scenes.Events.DESTROY, () => {
      this.clearAllIdleFlexes();
      this.clearAllWorkVfx();
    });

    // Cyber-Olympus Pantheon Sanctum procedural background layers (all strictly depth < 0)
    this.skyVoidGraphics = this.add.graphics().setDepth(-10);
    this.astrolabeGraphics = this.add.graphics().setDepth(-9);
    this.acropolisGraphics = this.add.graphics().setDepth(-8);
    this.obeliskGraphics = this.add.graphics().setDepth(-7);
    this.cloudBanksGraphics = this.add.graphics().setDepth(-6);
    this.arenaGraphics = this.add.graphics().setDepth(-3);
    this.arenaEnergyGraphics = this.add.graphics().setDepth(-2);
    this.gridGraphics = this.add.graphics().setDepth(-1);
    this.dragConstraintRing = this.add.graphics().setDepth(2);
    this.selectionRing = this.add.graphics().setDepth(3);
    this.dockThronesGraphics = this.add.graphics().setDepth(4);

    this.renderCyberOlympusStaticLayers();
    this.renderCircularArena();
    this.renderCyberOlympusDynamicLayers(0);
    this.renderCyberPantheonThrones(0);
    this.registerDragAndDropListeners();
    this.isCreated = true;

    if (this.onReadyCallback) {
      this.onReadyCallback();
    }

    this.scale.on('resize', (gameSize: Phaser.Structs.Size) => {
      this.center = {
        x: Math.round(gameSize.width / 2),
        y: Math.round(gameSize.height / 2),
      };

      this.renderCyberOlympusStaticLayers();
      this.renderCircularArena();
      this.renderCyberOlympusDynamicLayers(this.time.now || 0);
      this.renderCyberPantheonThrones(this.time.now || 0);

      this.agentDataMap.forEach((agent, id) => {
        const container = this.agentContainers.get(id);
        if (container) {
          if (agent.state === 'docks') {
            const slot = this.computeTerminalDockSlot(id);
            container.setPosition(slot.screenX, slot.screenY);
          } else {
            container.setPosition(
              this.center.x + agent.x,
              this.center.y + agent.y
            );
          }
        }
      });
      this.drawSelectionHighlight();
    });
  }

  update(time: number, delta: number) {
    if (!this.isCreated) return;

    // Step parallax clouds, 10 FPS sacred braziers, astrolabe rings & arena energy arcs every 100ms (10 FPS)
    if (time - this.lastParallaxStepAt >= 100) {
      this.lastParallaxStepAt = time;
      this.renderCyberOlympusDynamicLayers(time);
    }

    this.syncDockedAgentPositions();
    this.renderCyberPantheonThrones(time);
    this.updateAgentTaskProgressBars(delta, time);
    this.updateAgentActiveWorkingVfx(time);
    this.updateAgentIdlePowerFlex(time, delta);
    this.updateAgentIdleBreathing(time);
    this.updateAgentStatusRings(time);
    this.updateAgentFloatingStatusBadges(time);
    this.updateFloatingOutputBubbles();
  }

  /**
   * Keeps any active floating output bubbles anchored above their agent container
   * even if the agent is being dragged or snapped to the dock.
   */
  private updateFloatingOutputBubbles() {
    this.activeOutputBubbles.forEach((bubble, key) => {
      if (!bubble.scene || !bubble.active) {
        this.activeOutputBubbles.delete(key);
        return;
      }
      const targetContainer = bubble.getData('targetContainer') as
        | Phaser.GameObjects.Container
        | undefined;
      if (targetContainer && targetContainer.scene && targetContainer.active) {
        const floatOffsetY =
          (bubble.getData('floatOffsetY') as number | undefined) ?? -86;
        const margin = 115;
        const viewW = this.scale.width || window.innerWidth;
        const clampedX = Phaser.Math.Clamp(
          targetContainer.x,
          margin,
          Math.max(margin, viewW - margin)
        );
        bubble.setPosition(clampedX, targetContainer.y + floatOffsetY);
      }
    });
  }

  private clearAllOutputBubbles() {
    this.activeOutputBubbles.forEach((bubble) => {
      this.tweens.killTweensOf(bubble);
      bubble.destroy();
    });
    this.activeOutputBubbles.clear();
  }

  /**
   * Spawns a temporary floating text bubble above an agent in the Phaser arena
   * when they emit a `task_output` event, displaying a truncated preview of their
   * output message before it reaches the Minimalist Output Terminal.
   */
  private spawnFloatingOutputBubble(
    agentKey: string,
    worldX: number,
    worldY: number,
    rawOutput: string,
    agentName: string,
    hexColorStr: string,
    targetContainer?: Phaser.GameObjects.Container
  ) {
    const cleaned = (rawOutput || '').replace(/\s+/g, ' ').trim();
    if (!cleaned) return;

    const maxChars = 54;
    const truncatedText =
      cleaned.length > maxChars
        ? `${cleaned.slice(0, maxChars - 3).trimEnd()}...`
        : cleaned;

    // Destroy previous bubble for this agent if still visible
    const existingBubble = this.activeOutputBubbles.get(agentKey);
    if (existingBubble) {
      this.tweens.killTweensOf(existingBubble);
      existingBubble.destroy();
      this.activeOutputBubbles.delete(agentKey);
    }

    const colorNum = Phaser.Display.Color.HexStringToColor(
      hexColorStr || '#22D3EE'
    ).color;

    const headerLabel = `▸ ${(agentName || 'AGENT').toUpperCase()} // TX`;
    const headerText = this.add
      .text(0, 0, headerLabel, {
        fontFamily: '"JetBrains Mono", monospace',
        fontSize: '8.5px',
        color: hexColorStr || '#22D3EE',
        fontStyle: 'bold',
      })
      .setOrigin(0, 0);

    const bodyText = this.add
      .text(0, 0, truncatedText, {
        fontFamily: '"JetBrains Mono", monospace',
        fontSize: '10px',
        color: '#F8FAFC',
        wordWrap: { width: 196, useAdvancedWrap: true },
        lineSpacing: 2,
      })
      .setOrigin(0, 0);

    const padX = 10;
    const padY = 6;
    const headerGap = 3;
    const contentW = Math.max(
      118,
      Math.ceil(Math.max(headerText.width, bodyText.width))
    );
    const contentH = Math.ceil(
      headerText.height + headerGap + bodyText.height
    );
    const boxW = contentW + padX * 2 + 4;
    const boxH = contentH + padY * 2;
    const tailH = 6;

    // Local coordinates of the bubble box relative to the pointer tip at (0, 0)
    const boxLeft = -Math.round(boxW / 2);
    const boxTop = -(boxH + tailH);

    headerText.setPosition(boxLeft + padX + 3, boxTop + padY);
    bodyText.setPosition(
      boxLeft + padX + 3,
      boxTop + padY + headerText.height + headerGap
    );

    const bgGfx = this.add.graphics();
    // 2.5D Drop shadow
    bgGfx.fillStyle(0x020617, 0.78);
    bgGfx.fillRect(boxLeft + 2, boxTop + 3, boxW, boxH);

    // Main obsidian callout panel
    bgGfx.fillStyle(0x090d16, 0.94);
    bgGfx.fillRect(boxLeft, boxTop, boxW, boxH);

    // Left signature color accent bar
    bgGfx.fillStyle(colorNum, 0.95);
    bgGfx.fillRect(boxLeft, boxTop, 3, boxH);

    // Crisp outer border
    bgGfx.lineStyle(1.25, colorNum, 0.9);
    bgGfx.strokeRect(boxLeft, boxTop, boxW, boxH);

    // Speech callout tail pointing down toward the agent
    bgGfx.fillStyle(0x090d16, 0.94);
    bgGfx.beginPath();
    bgGfx.moveTo(-6, -tailH);
    bgGfx.lineTo(0, 0);
    bgGfx.lineTo(6, -tailH);
    bgGfx.closePath();
    bgGfx.fillPath();

    bgGfx.lineStyle(1.25, colorNum, 0.9);
    bgGfx.beginPath();
    bgGfx.moveTo(-6, -tailH);
    bgGfx.lineTo(0, 0);
    bgGfx.lineTo(6, -tailH);
    bgGfx.strokePath();

    const startOffsetY = -78;
    const restOffsetY = -86;
    const exitOffsetY = -100;

    const margin = 115;
    const viewW = this.scale.width || window.innerWidth;
    const initialX = Phaser.Math.Clamp(
      worldX,
      margin,
      Math.max(margin, viewW - margin)
    );
    const initialY = worldY + startOffsetY;

    const bubbleContainer = this.add.container(initialX, initialY, [
      bgGfx,
      headerText,
      bodyText,
    ]);
    bubbleContainer.setDepth(26);
    bubbleContainer.setAlpha(0);
    bubbleContainer.setScale(0.84);
    bubbleContainer.setData('targetContainer', targetContainer);
    bubbleContainer.setData('floatOffsetY', startOffsetY);

    this.activeOutputBubbles.set(agentKey, bubbleContainer);

    // 1. Pop-in entrance above the agent
    this.tweens.add({
      targets: bubbleContainer,
      alpha: 1,
      scaleX: 1,
      scaleY: 1,
      duration: 165,
      ease: 'Back.easeOut',
      onUpdate: (tween) => {
        const p = tween.progress;
        const offset = Phaser.Math.Linear(startOffsetY, restOffsetY, p);
        bubbleContainer.setData('floatOffsetY', offset);
        if (!targetContainer) {
          bubbleContainer.y = worldY + offset;
        }
      },
    });

    // 2. Visual telemetry packet shooting from the floating bubble to the Terminal header
    this.time.delayedCall(340, () => {
      if (!this.isCreated || !bubbleContainer.scene) return;
      const termBounds = this.getTerminalBoundsInCanvas();
      const packetStartX = bubbleContainer.x;
      const packetStartY = bubbleContainer.y - Math.round(boxH * 0.5);
      const packetTargetX = Math.round(
        termBounds.left + Math.min(140, termBounds.width * 0.35)
      );
      const packetTargetY = Math.round(termBounds.top + 14);

      const packet = this.add
        .circle(packetStartX, packetStartY, 3.5, colorNum, 0.95)
        .setDepth(25);
      packet.setStrokeStyle(1.5, 0xffffff, 0.85);

      this.tweens.add({
        targets: packet,
        x: packetTargetX,
        y: packetTargetY,
        scaleX: 0.4,
        scaleY: 0.4,
        alpha: 0.2,
        duration: 240,
        ease: 'Cubic.easeIn',
        onComplete: () => packet.destroy(),
      });
    });

    // 3. Hold then float upward & fade out cleanly
    this.time.delayedCall(2350, () => {
      if (!bubbleContainer.scene || !bubbleContainer.active) return;
      this.tweens.add({
        targets: bubbleContainer,
        alpha: 0,
        scaleX: 0.94,
        scaleY: 0.94,
        duration: 360,
        ease: 'Sine.easeIn',
        onUpdate: (tween) => {
          const p = tween.progress;
          const offset = Phaser.Math.Linear(restOffsetY, exitOffsetY, p);
          bubbleContainer.setData('floatOffsetY', offset);
          if (!targetContainer) {
            bubbleContainer.y = worldY + offset;
          }
        },
        onComplete: () => {
          if (this.activeOutputBubbles.get(agentKey) === bubbleContainer) {
            this.activeOutputBubbles.delete(agentKey);
          }
          bubbleContainer.destroy();
        },
      });
    });
  }

  /**
   * Returns the bounding rectangle of the DOM Minimalist Output Terminal
   * in Phaser canvas coordinates so dropping an agent near the terminal container
   * accurately snaps it into the 'docks' state.
   */
  private getTerminalBoundsInCanvas(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    const viewW = this.scale.width || window.innerWidth;
    const viewH = this.scale.height || window.innerHeight;
    const fallbackWidth = Math.min(416, Math.max(260, viewW - 32));
    const fallback = {
      left: 16,
      top: Math.max(80, viewH - 220),
      right: 16 + fallbackWidth,
      bottom: viewH - 16,
      width: fallbackWidth,
      height: 204,
    };

    if (typeof document === 'undefined' || !this.sys?.game?.canvas) {
      return fallback;
    }

    const terminalEl = document.querySelector(
      '[data-terminal-container="true"], [aria-label="Minimalist Output Terminal"]'
    );
    if (!terminalEl) {
      return fallback;
    }

    const termRect = terminalEl.getBoundingClientRect();
    const canvasRect = this.sys.game.canvas.getBoundingClientRect();
    if (termRect.width <= 0 || termRect.height <= 0) {
      return fallback;
    }

    const left = termRect.left - canvasRect.left;
    const top = termRect.top - canvasRect.top;
    const right = termRect.right - canvasRect.left;
    const bottom = termRect.bottom - canvasRect.top;

    return {
      left,
      top,
      right,
      bottom,
      width: termRect.width,
      height: termRect.height,
    };
  }

  /**
   * Computes the bounding rectangle of the bottom-right Council Control & Prompt Dock
   * in Phaser canvas coordinates so the Right 3 Pantheon Thrones align directly above it.
   */
  private getControlDockBoundsInCanvas(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    const viewW = this.scale.width || window.innerWidth;
    const viewH = this.scale.height || window.innerHeight;
    const fallbackWidth = Math.min(416, Math.max(260, viewW - 32));
    const fallback = {
      left: Math.max(16, viewW - 16 - fallbackWidth),
      top: Math.max(80, viewH - 160),
      right: viewW - 16,
      bottom: viewH - 16,
      width: fallbackWidth,
      height: 144,
    };

    if (typeof document === 'undefined' || !this.sys?.game?.canvas) {
      return fallback;
    }

    const dockEl = document.querySelector(
      '[data-control-dock="true"], [aria-label="Council Command & Prompt Dock"]'
    );
    if (!dockEl) {
      return fallback;
    }

    const dockRect = dockEl.getBoundingClientRect();
    const canvasRect = this.sys.game.canvas.getBoundingClientRect();
    if (dockRect.width <= 0 || dockRect.height <= 0) {
      return fallback;
    }

    const left = dockRect.left - canvasRect.left;
    const top = dockRect.top - canvasRect.top;
    const right = dockRect.right - canvasRect.left;
    const bottom = dockRect.bottom - canvasRect.top;

    return {
      left,
      top,
      right,
      bottom,
      width: dockRect.width,
      height: dockRect.height,
    };
  }

  /**
   * Fixed 3–1–3 Council of Olympus throne definitions (7 dedicated thrones across Left 3, Center 1, Right 3):
   * - Left 3 Thrones (above bottom-left Output Terminal): Athena (0), Helios (1), Hermes (2)
   * - Center 1 Throne (bottom middle of the screen, ~1.45x scale): Zeus (3)
   * - Right 3 Thrones (above bottom-right Control Dock): Hephaestus (4), Poseidon (5), Hades (6)
   */
  private getPantheonThroneSpecs(): Array<{
    slotIndex: number;
    key:
      | 'athena'
      | 'helios'
      | 'hermes'
      | 'zeus'
      | 'hephaestus'
      | 'poseidon'
      | 'hades';
    label: string;
    wing: 'left' | 'center' | 'right';
    scale: number;
    primaryHex: number;
    secondaryHex: number;
  }> {
    return [
      // Left 3 Thrones (above bottom-left Output Terminal)
      {
        slotIndex: 0,
        key: 'athena',
        label: 'ATHENA',
        wing: 'left',
        scale: 1.0,
        primaryHex: 0x38bdf8, // #38BDF8 cyan
        secondaryHex: 0xe0f2fe,
      },
      {
        slotIndex: 1,
        key: 'helios',
        label: 'HELIOS',
        wing: 'left',
        scale: 1.0,
        primaryHex: 0xfacc15, // #FACC15 solar-gold
        secondaryHex: 0xf59e0b,
      },
      {
        slotIndex: 2,
        key: 'hermes',
        label: 'HERMES',
        wing: 'left',
        scale: 1.0,
        primaryHex: 0x10b981, // #10B981 emerald-gold winged messenger
        secondaryHex: 0xfcd34d,
      },
      // Center 1 Grand Imperial Throne (bottom middle of the screen, ~1.45x scale)
      {
        slotIndex: 3,
        key: 'zeus',
        label: 'ZEUS',
        wing: 'center',
        scale: 1.45,
        primaryHex: 0xf59e0b, // #F59E0B imperial gold
        secondaryHex: 0xfef08a,
      },
      // Right 3 Thrones (above bottom-right Control Dock)
      {
        slotIndex: 4,
        key: 'hephaestus',
        label: 'HEPHAESTUS',
        wing: 'right',
        scale: 1.0,
        primaryHex: 0xf97316, // #F97316 / #EF4444 forge crimson/amber
        secondaryHex: 0xef4444,
      },
      {
        slotIndex: 5,
        key: 'poseidon',
        label: 'POSEIDON',
        wing: 'right',
        scale: 1.0,
        primaryHex: 0x06b6d4, // #06B6D4 sea-cyan
        secondaryHex: 0x38bdf8,
      },
      {
        slotIndex: 6,
        key: 'hades',
        label: 'HADES',
        wing: 'right',
        scale: 1.0,
        primaryHex: 0xa855f7, // #A855F7 shadow-violet
        secondaryHex: 0xc084fc,
      },
    ];
  }

  /**
   * Maps an agentId to its dedicated Cyber-Olympus Throne index (0..6) in the 3–1–3 Council formation.
   */
  private resolveThroneIndexForAgent(agentId: string): number {
    const agent = this.agentDataMap.get(agentId);
    const key = agent
      ? this.getTextureKeyForAgent(agent)
      : (agentId || '').toLowerCase();

    if (key.includes('athena')) return 0;
    if (key.includes('helios')) return 1;
    if (key.includes('hermes')) return 2;
    if (key.includes('zeus')) return 3;
    if (key.includes('hephaestus')) return 4;
    if (key.includes('poseidon')) return 5;
    if (key.includes('hades')) return 6;

    let hash = 0;
    for (let i = 0; i < agentId.length; i++) {
      hash = (hash * 31 + agentId.charCodeAt(i)) % 7;
    }
    return Math.abs(hash) % 7;
  }

  /**
   * Computes the screen & relative coordinates for a specific Council Throne index (0..6)
   * arranged in the symmetrical 3–1–3 formation:
   * - Slots 0..2: Left 3 Thrones above the bottom-left Output Terminal (Athena, Helios, Hermes)
   * - Slot 3: Center 1 Grand Throne at bottom-center of the viewport (Zeus, ~1.45x scale)
   * - Slots 4..6: Right 3 Thrones above the bottom-right Control Dock (Hephaestus, Poseidon, Hades)
   */
  private getThroneSlotPositionByIndex(slotIndex: number): {
    screenX: number;
    screenY: number;
    relX: number;
    relY: number;
  } {
    const viewW = this.scale.width || window.innerWidth;
    const viewH = this.scale.height || window.innerHeight;
    const termBounds = this.getTerminalBoundsInCanvas();
    const dockBounds = this.getControlDockBoundsInCanvas();
    const clampedIdx = Phaser.Math.Clamp(slotIndex, 0, 6);
    const wingSpacing = 74;

    let screenX = this.center.x;
    let screenY = Math.round(viewH - 64);

    if (clampedIdx <= 2) {
      // Left 3 Thrones (Athena, Helios, Hermes) centered above the bottom-left Output Terminal
      const leftAnchorX = Math.round(
        termBounds.left + Math.min(termBounds.width, 320) * 0.5
      );
      screenX = Math.round(leftAnchorX + (clampedIdx - 1) * wingSpacing);
      screenY = Math.round(Math.max(76, termBounds.top - 32));
    } else if (clampedIdx === 3) {
      // Center 1 Grand Throne (Zeus) at the bottom middle of the screen between both docks
      screenX = Math.round(viewW * 0.5);
      const wingRefY = Math.min(termBounds.top - 24, dockBounds.top - 24);
      screenY = Math.round(
        Phaser.Math.Clamp(Math.max(wingRefY, viewH - 68), 96, viewH - 48)
      );
    } else {
      // Right 3 Thrones (Hephaestus, Poseidon, Hades) centered above the bottom-right Control Dock
      const rightIdx = clampedIdx - 4; // 0, 1, 2
      const rightAnchorX = Math.round(
        dockBounds.right - Math.min(dockBounds.width, 320) * 0.5
      );
      screenX = Math.round(rightAnchorX + (rightIdx - 1) * wingSpacing);
      screenY = Math.round(Math.max(76, dockBounds.top - 32));
    }

    return {
      screenX,
      screenY,
      relX: Math.round(screenX - this.center.x),
      relY: Math.round(screenY - this.center.y),
    };
  }

  /**
   * Determines whether a canvas coordinate (screenX, screenY) is near any of the 3–1–3 Cyber-Pantheon Thrones
   * (Left 3 above the Output Terminal, Center 1 Grand Zeus Throne, or Right 3 above the Control Dock).
   */
  private isNearTerminalDock(screenX: number, screenY: number): boolean {
    // 1. Direct proximity check to any of the 7 thrones in the 3–1–3 Council layout
    for (let s = 0; s < 7; s++) {
      const pos = this.getThroneSlotPositionByIndex(s);
      const snapRadius = s === 3 ? 98 : 82;
      if (
        Phaser.Math.Distance.Between(
          screenX,
          screenY,
          pos.screenX,
          pos.screenY
        ) <= snapRadius
      ) {
        return true;
      }
    }

    // 2. Bounding zone check above the bottom-left Output Terminal & bottom-right Control Dock
    const termBounds = this.getTerminalBoundsInCanvas();
    const dockBounds = this.getControlDockBoundsInCanvas();
    const snapMarginX = 72;
    const snapMarginTop = 98;
    const snapMarginBottom = 44;

    const nearLeftTerminal =
      screenX >= termBounds.left - snapMarginX &&
      screenX <= termBounds.right + snapMarginX &&
      screenY >= termBounds.top - snapMarginTop &&
      screenY <= termBounds.bottom + snapMarginBottom;

    const nearRightControlDock =
      screenX >= dockBounds.left - snapMarginX &&
      screenX <= dockBounds.right + snapMarginX &&
      screenY >= dockBounds.top - snapMarginTop &&
      screenY <= dockBounds.bottom + snapMarginBottom;

    return nearLeftTerminal || nearRightControlDock;
  }

  /**
   * Computes the dedicated Cyber-Olympus Throne slot (0..6) for an agent in the 3–1–3 Council layout.
   */
  private computeTerminalDockSlot(agentId: string): {
    screenX: number;
    screenY: number;
    relX: number;
    relY: number;
  } {
    const dedicatedIdx = this.resolveThroneIndexForAgent(agentId);

    // Check if another agent already occupies that slot (fallback safety for custom agents)
    let occupiedByOther = false;
    this.agentDataMap.forEach((ag, id) => {
      if (
        id !== agentId &&
        ag.state === 'docks' &&
        this.resolveThroneIndexForAgent(id) === dedicatedIdx
      ) {
        occupiedByOther = true;
      }
    });

    if (!occupiedByOther) {
      return this.getThroneSlotPositionByIndex(dedicatedIdx);
    }

    const usedSlots = new Set<number>();
    this.agentDataMap.forEach((ag, id) => {
      if (id !== agentId && ag.state === 'docks') {
        usedSlots.add(this.resolveThroneIndexForAgent(id));
      }
    });
    for (let s = 0; s < 7; s++) {
      if (!usedSlots.has(s)) {
        return this.getThroneSlotPositionByIndex(s);
      }
    }

    return this.getThroneSlotPositionByIndex(dedicatedIdx);
  }

  /**
   * Keeps any agents in the 'docks' state smoothly aligned to their Cyber-Pantheon Throne
   * (e.g., when the terminal expands/collapses or the window resizes).
   */
  private syncDockedAgentPositions() {
    this.agentDataMap.forEach((agent, agentId) => {
      if (agent.state !== 'docks' || this.draggingAgentIds.has(agentId)) {
        return;
      }
      const container = this.agentContainers.get(agentId);
      if (!container) return;

      const slot = this.computeTerminalDockSlot(agentId);
      if (
        Math.abs(container.x - slot.screenX) > 1 ||
        Math.abs(container.y - slot.screenY) > 1
      ) {
        container.setPosition(slot.screenX, slot.screenY);
        agent.x = slot.relX;
        agent.y = slot.relY;
        if (this.selectedId === agentId) {
          this.drawSelectionHighlight();
        }
      }
    });
  }

  /**
   * Renders the symmetrical 3–1–3 Council of Olympus 7-Throne formation at depth 4
   * (immediately behind docked agent sprites at depth 5):
   * - Left 3 Thrones (above bottom-left Output Terminal): Athena (cyan), Helios (solar gold), Hermes (emerald-gold winged messenger)
   * - Center 1 Grand Throne (bottom middle of the screen, ~1.45x scale): Zeus with taller lightning-crowned backrest,
   *   wider golden armrests, 3-tier stepped marble base, and brighter imperial gold/lightning runes
   * - Right 3 Thrones (above bottom-right Control Dock): Hephaestus (forge crimson/amber), Poseidon (sea cyan), Hades (shadow violet)
   */
  private renderCyberPantheonThrones(time: number) {
    if (!this.dockThronesGraphics) return;

    const g = this.dockThronesGraphics;
    g.clear();

    const specs = this.getPantheonThroneSpecs();
    const stepFrame = Math.floor(time / 100);
    const pulseWave = 0.5 + 0.5 * Math.sin(stepFrame * 0.35);

    // Determine which thrones are currently occupied by docked agents
    const dockedBySlot = new Map<number, ArenaAgent>();
    this.agentDataMap.forEach((agent, id) => {
      if (agent.state === 'docks' && !this.draggingAgentIds.has(id)) {
        const slotIdx = this.resolveThroneIndexForAgent(id);
        dockedBySlot.set(slotIdx, agent);
      }
    });

    // Determine if an agent is actively being dragged near the docking thrones
    let draggedTargetSlot = -1;
    let isDragNearDock = false;
    let closestThroneIdx = -1;

    if (this.activeDragState) {
      const { agentId, x: dragX, y: dragY } = this.activeDragState;
      isDragNearDock = this.isNearTerminalDock(dragX, dragY);
      draggedTargetSlot = this.resolveThroneIndexForAgent(agentId);

      let minDist = Infinity;
      for (let s = 0; s < 7; s++) {
        const pos = this.getThroneSlotPositionByIndex(s);
        const dist = Phaser.Math.Distance.Between(
          dragX,
          dragY,
          pos.screenX,
          pos.screenY
        );
        if (dist < minDist) {
          minDist = dist;
          closestThroneIdx = s;
        }
      }
    }

    // Helper to draw a stepped marble & obsidian Council Wing Terrace Plinth beneath a 3-throne wing
    const drawWingTerracePlinth = (firstIdx: number, lastIdx: number) => {
      const firstPos = this.getThroneSlotPositionByIndex(firstIdx);
      const lastPos = this.getThroneSlotPositionByIndex(lastIdx);
      const daisLeft = firstPos.screenX - 34;
      const daisRight = lastPos.screenX + 34;
      const daisW = daisRight - daisLeft;
      const daisTopY = firstPos.screenY + 11;
      const daisH = 18;

      // Deep drop shadow under Council Wing Terrace
      g.fillStyle(0x04070f, 0.88);
      g.fillRect(daisLeft - 4, daisTopY + 3, daisW + 8, daisH + 2);

      // Lower obsidian base step (#090E1C & #0D1528)
      g.fillStyle(0x090e1c, 1);
      g.fillRect(daisLeft - 2, daisTopY + 6, daisW + 4, daisH - 4);
      g.fillStyle(0x0d1528, 1);
      g.fillRect(daisLeft, daisTopY, daisW, daisH - 2);

      // Shaded marble stylobate blocks (#16223D body + #1F3054 upper ledge)
      g.fillStyle(0x16223d, 1);
      g.fillRect(daisLeft + 2, daisTopY + 2, daisW - 4, 10);
      g.fillStyle(0x1f3054, 1);
      g.fillRect(daisLeft, daisTopY, daisW, 4);

      // Ashlar masonry joints along the Council Wing Terrace plinth
      for (let bx = daisLeft + 18; bx < daisRight - 12; bx += 31) {
        g.fillStyle(0x090e1c, 0.9);
        g.fillRect(bx, daisTopY + 4, 2, 10);
        g.fillStyle(0x283c68, 0.75);
        g.fillRect(bx + 2, daisTopY + 4, 2, 8);
      }

      // Gold (#F59E0B) & Cyan (#38BDF8) Sanctuary Conduit Bus linking the 3 wing thrones
      const busAlpha = isDragNearDock ? 0.95 : 0.68;
      g.fillStyle(0xf59e0b, busAlpha);
      g.fillRect(daisLeft + 4, daisTopY, daisW - 8, 2);
      g.fillStyle(0x38bdf8, isDragNearDock ? 0.88 : 0.55);
      g.fillRect(daisLeft + 8, daisTopY + 12, daisW - 16, 2);

      // Corner sanctuary end-pylons on the left & right of the wing terrace
      for (const endX of [daisLeft - 2, daisRight - 6]) {
        g.fillStyle(0x16223d, 1);
        g.fillRect(endX, daisTopY - 6, 8, 22);
        g.fillStyle(0x1f3054, 1);
        g.fillRect(endX, daisTopY - 6, 4, 22);
        g.fillStyle(0xf59e0b, 0.92);
        g.fillRect(endX + 1, daisTopY - 8, 6, 3);
        g.fillStyle(0x38bdf8, 0.85);
        g.fillRect(endX + 3, daisTopY - 3, 2, 14);
      }
    };

    // 1A. Left Wing Council Terrace (Athena, Helios, Hermes) & Right Wing Council Terrace (Hephaestus, Poseidon, Hades)
    drawWingTerracePlinth(0, 2);
    drawWingTerracePlinth(4, 6);

    // 1B. Center Imperial 3-Tier Stepped Marble & Gold Podium for Zeus's ~1.45x Grand Throne (slotIndex 3)
    const zeusPos = this.getThroneSlotPositionByIndex(3);
    const zx = zeusPos.screenX;
    const zy = zeusPos.screenY;
    const zBaseY = zy + 14;

    // Subtle golden energy circuit lines linking Center Zeus Throne to Left & Right Wing Terraces
    const leftWingInner = this.getThroneSlotPositionByIndex(2);
    const rightWingInner = this.getThroneSlotPositionByIndex(4);
    g.lineStyle(1.5, 0xf59e0b, isDragNearDock ? 0.72 : 0.35);
    g.lineBetween(
      leftWingInner.screenX + 34,
      leftWingInner.screenY + 14,
      zx - 52,
      zBaseY + 10
    );
    g.lineBetween(
      zx + 52,
      zBaseY + 10,
      rightWingInner.screenX - 34,
      rightWingInner.screenY + 14
    );

    // Zeus Grand Podium Drop Shadow
    g.fillStyle(0x03060d, 0.92);
    g.fillRect(zx - 58, zBaseY + 4, 116, 24);

    // Tier 3 (Lowest wide marble step)
    g.fillStyle(0x090e1c, 1);
    g.fillRect(zx - 54, zBaseY + 12, 108, 12);
    g.fillStyle(0x16223d, 1);
    g.fillRect(zx - 52, zBaseY + 12, 104, 8);
    g.fillStyle(0xf59e0b, 0.85);
    g.fillRect(zx - 52, zBaseY + 12, 104, 2);

    // Tier 2 (Middle imperial marble step)
    g.fillStyle(0x0d1528, 1);
    g.fillRect(zx - 44, zBaseY + 5, 88, 10);
    g.fillStyle(0x1f3054, 1);
    g.fillRect(zx - 42, zBaseY + 5, 84, 6);
    g.fillStyle(0xfef08a, 0.9);
    g.fillRect(zx - 42, zBaseY + 5, 84, 2);

    // Tier 1 (Upper sanctuary throne stylobate)
    g.fillStyle(0x16223d, 1);
    g.fillRect(zx - 34, zBaseY - 1, 68, 8);
    g.fillStyle(0x283c68, 1);
    g.fillRect(zx - 32, zBaseY - 1, 64, 4);
    g.fillStyle(0xf59e0b, 0.98);
    g.fillRect(zx - 34, zBaseY - 1, 68, 2);

    // Flanking Imperial Lightning Obelisk Pylons on Zeus's Center Dais
    for (const side of [-1, 1]) {
      const px = zx + side * 46 - 4;
      g.fillStyle(0x0d1528, 1);
      g.fillRect(px, zBaseY - 14, 8, 26);
      g.fillStyle(0x1f3054, 1);
      g.fillRect(px + 1, zBaseY - 14, 4, 24);
      g.fillStyle(0xf59e0b, 0.95);
      g.fillRect(px - 1, zBaseY - 17, 10, 3);
      g.fillStyle(0xfef08a, 0.75 + pulseWave * 0.25);
      g.fillRect(px + 3, zBaseY - 11, 2, 18);
    }

    // 2. Render each of the 7 ornate 16-bit Cyber-Olympus Thrones in 3–1–3 formation
    for (const spec of specs) {
      const pos = this.getThroneSlotPositionByIndex(spec.slotIndex);
      const tx = pos.screenX;
      const ty = pos.screenY;
      const sc = spec.scale; // 1.45 for Zeus center throne, 1.0 for the 6 specialist thrones
      const isZeus = spec.key === 'zeus';

      const isOccupied = dockedBySlot.has(spec.slotIndex);
      const isTargetHighlight =
        isDragNearDock &&
        (spec.slotIndex === draggedTargetSlot ||
          spec.slotIndex === closestThroneIdx);
      const isDedicatedDragTarget =
        this.activeDragState !== null &&
        spec.slotIndex === draggedTargetSlot;

      // Ambient seat/backrest aura when occupied, dragged near, or imperial Zeus presence
      if (isTargetHighlight) {
        g.fillStyle(spec.primaryHex, 0.28 + pulseWave * 0.14);
        g.fillCircle(tx, ty - Math.round(8 * sc), Math.round(31 * sc));
        g.lineStyle(2, spec.secondaryHex, 0.98);
        g.strokeCircle(tx, ty - Math.round(5 * sc), Math.round(27 * sc));
      } else if (isOccupied) {
        g.fillStyle(spec.primaryHex, 0.18 + pulseWave * 0.08);
        g.fillCircle(tx, ty - Math.round(7 * sc), Math.round(26 * sc));
      } else if (isZeus) {
        // Zeus's Grand Center Throne radiates a constant subtle imperial gold corona
        g.fillStyle(0xf59e0b, 0.12 + pulseWave * 0.06);
        g.fillCircle(tx, ty - 10, 38);
      } else if (isDedicatedDragTarget) {
        g.fillStyle(spec.primaryHex, 0.12);
        g.fillCircle(tx, ty - 4, 22);
      }

      // Scaled throne dimensions (1.45x for Zeus, 1.0x for specialists)
      const halfOuterW = Math.round(19 * sc);
      const outerH = Math.round(34 * sc);
      const outerTopY = ty - Math.round(22 * sc);

      const halfMidW = Math.round(15 * sc);
      const midTopY = ty - Math.round(29 * sc);
      const midH = Math.round(8 * sc);

      const halfCrownW = Math.round(9 * sc);
      const crownTopY = ty - Math.round(34 * sc);
      const crownH = Math.round(6 * sc);

      // 2A. Stepped High-Backed Obsidian-and-Marble Throne Backrest
      // Outer dark shadow silhouette (#050811)
      g.fillStyle(0x050811, 0.94);
      g.fillRect(tx - halfOuterW, outerTopY, halfOuterW * 2, outerH);
      g.fillRect(tx - halfMidW, midTopY, halfMidW * 2, midH);
      g.fillRect(tx - halfCrownW, crownTopY, halfCrownW * 2, crownH);

      // Base Obsidian Backrest Body (#0D1528)
      const halfBodyW = Math.round(17 * sc);
      const bodyTopY = ty - Math.round(21 * sc);
      const bodyH = Math.round(31 * sc);
      g.fillStyle(0x0d1528, 1);
      g.fillRect(tx - halfBodyW, bodyTopY, halfBodyW * 2, bodyH);
      g.fillRect(
        tx - Math.round(13 * sc),
        ty - Math.round(27 * sc),
        Math.round(26 * sc),
        Math.round(7 * sc)
      );
      g.fillRect(
        tx - Math.round(8 * sc),
        ty - Math.round(32 * sc),
        Math.round(16 * sc),
        Math.round(6 * sc)
      );

      // Extra Tall Lightning-Crowned Imperial Spire on Zeus's ~1.45x Throne
      if (isZeus) {
        g.fillStyle(0x0d1528, 1);
        g.fillRect(tx - 10, crownTopY - 9, 20, 10);
        g.fillStyle(0xd97706, 1);
        g.fillRect(tx - 8, crownTopY - 8, 16, 7);
        g.fillStyle(0xf59e0b, 1);
        g.fillRect(tx - 14, crownTopY - 5, 6, 4);
        g.fillRect(tx + 8, crownTopY - 5, 6, 4);
        // Twin lightning spire horns crowning Zeus's backrest
        g.fillStyle(0xfef08a, 0.92 + pulseWave * 0.08);
        g.fillRect(tx - 12, crownTopY - 11, 3, 6);
        g.fillRect(tx + 9, crownTopY - 11, 3, 6);
        g.fillRect(tx - 2, crownTopY - 14, 4, 7);
      }

      // Shaded Marble Backrest Pillars & Pediment Crown (#16223D mid + #1F3054 lit edge)
      const pillarW = Math.round(6 * sc);
      const pillarLitW = Math.round(3 * sc);
      const pillarH = Math.round(28 * sc);
      const leftPillarX = tx - Math.round(16 * sc);
      const rightPillarX = tx + Math.round(16 * sc) - pillarW;
      const pillarTopY = ty - Math.round(20 * sc);

      g.fillStyle(0x16223d, 1);
      g.fillRect(leftPillarX, pillarTopY, pillarW, pillarH);
      g.fillRect(rightPillarX, pillarTopY, pillarW, pillarH);
      g.fillRect(
        tx - Math.round(12 * sc),
        ty - Math.round(26 * sc),
        Math.round(24 * sc),
        Math.round(5 * sc)
      );
      g.fillRect(
        tx - Math.round(7 * sc),
        ty - Math.round(31 * sc),
        Math.round(14 * sc),
        Math.round(5 * sc)
      );

      g.fillStyle(0x1f3054, 1);
      g.fillRect(leftPillarX, pillarTopY, pillarLitW, pillarH);
      g.fillRect(rightPillarX, pillarTopY, pillarLitW, pillarH);
      g.fillRect(
        tx - Math.round(12 * sc),
        ty - Math.round(26 * sc),
        Math.round(24 * sc),
        2
      );
      g.fillRect(
        tx - Math.round(7 * sc),
        ty - Math.round(31 * sc),
        Math.round(14 * sc),
        2
      );

      // Recessed Inner Obsidian Throne Panel (#090E1C)
      const halfInnerW = Math.round(10 * sc);
      g.fillStyle(0x090e1c, 1);
      g.fillRect(
        tx - halfInnerW,
        ty - Math.round(21 * sc),
        halfInnerW * 2,
        Math.round(27 * sc)
      );

      // Golden Crown Finial & Backrest Edge Trim (#F59E0B & god accent)
      const trimAlpha = isZeus || isTargetHighlight || isOccupied ? 0.98 : 0.75;
      g.fillStyle(0xf59e0b, trimAlpha);
      g.fillRect(
        tx - Math.round(8 * sc),
        ty - Math.round(32 * sc),
        Math.round(16 * sc),
        Math.max(2, Math.round(2 * sc))
      );
      g.fillRect(
        tx - Math.round(13 * sc),
        ty - Math.round(27 * sc),
        Math.round(5 * sc),
        2
      );
      g.fillRect(
        tx + Math.round(8 * sc),
        ty - Math.round(27 * sc),
        Math.round(5 * sc),
        2
      );
      g.fillRect(
        tx - halfBodyW,
        bodyTopY,
        Math.round(4 * sc),
        2
      );
      g.fillRect(
        tx + halfBodyW - Math.round(4 * sc),
        bodyTopY,
        Math.round(4 * sc),
        2
      );

      // Glowing Cyan/Gold Circuit Inlays inside the Left & Right Backrest Pillars
      const inlayAlpha = isTargetHighlight
        ? 1
        : isOccupied || isZeus
          ? 0.94
          : 0.5;
      const inlayW = Math.max(2, Math.round(2 * sc));
      g.fillStyle(spec.primaryHex, inlayAlpha);
      g.fillRect(
        tx - Math.round(13 * sc),
        ty - Math.round(18 * sc),
        inlayW,
        Math.round(22 * sc)
      );
      g.fillRect(
        tx + Math.round(13 * sc) - inlayW,
        ty - Math.round(18 * sc),
        inlayW,
        Math.round(22 * sc)
      );
      g.fillStyle(spec.secondaryHex, inlayAlpha);
      g.fillRect(
        tx - Math.round(14 * sc),
        ty - Math.round(24 * sc),
        Math.round(4 * sc),
        3
      );
      g.fillRect(
        tx + Math.round(10 * sc),
        ty - Math.round(24 * sc),
        Math.round(4 * sc),
        3
      );

      // 2B. God-Specific Carved Emblem & Holographic Backrest Runes
      const runeAlpha = isTargetHighlight
        ? 1
        : isOccupied
          ? 0.95
          : isZeus
            ? 0.78 + pulseWave * 0.2
            : 0.38 + pulseWave * 0.1;
      const ey = ty - Math.round(14 * sc);

      // Glowing circuit trace framing the inner backrest
      g.lineStyle(
        isZeus || isTargetHighlight || isOccupied ? 2 : 1,
        spec.primaryHex,
        runeAlpha * 0.9
      );
      g.strokeRect(
        tx - Math.round(8 * sc),
        ty - Math.round(19 * sc),
        Math.round(16 * sc),
        Math.round(20 * sc)
      );

      // God-specific 16-bit pixel emblem in the upper backrest crown
      g.fillStyle(spec.primaryHex, runeAlpha);
      switch (spec.key) {
        case 'zeus': {
          // Grand Imperial Lightning Bolt & Eagle Wings Crest (~1.45x scale)
          g.fillStyle(0xf59e0b, runeAlpha);
          g.fillRect(tx - 9, ey - 5, 18, 3);
          g.fillRect(tx - 6, ey - 2, 12, 3);
          g.fillStyle(0xfef08a, runeAlpha);
          g.fillRect(tx - 2, ey - 10, 6, 5);
          g.fillRect(tx - 4, ey - 5, 7, 4);
          g.fillRect(tx - 2, ey - 1, 6, 6);
          g.fillStyle(0xffffff, runeAlpha);
          g.fillRect(tx - 1, ey - 4, 3, 3);
          break;
        }
        case 'athena': {
          // Tactical Aegis Diamond / Owl Shield Crest
          g.fillRect(tx - 2, ey - 6, 4, 10);
          g.fillRect(tx - 5, ey - 3, 10, 4);
          g.fillStyle(0xe0f2fe, runeAlpha);
          g.fillRect(tx - 1, ey - 2, 2, 2);
          break;
        }
        case 'helios': {
          // Radiant Solar Sunburst Disc
          g.fillRect(tx - 3, ey - 4, 6, 6);
          g.fillRect(tx - 1, ey - 7, 2, 12);
          g.fillRect(tx - 6, ey - 2, 12, 2);
          g.fillStyle(0xffffff, runeAlpha);
          g.fillRect(tx - 1, ey - 2, 2, 2);
          break;
        }
        case 'hermes': {
          // Winged Caduceus Staff & Golden Messenger Wings Crest
          g.fillStyle(0xfcd34d, runeAlpha);
          g.fillRect(tx - 1, ey - 7, 2, 12);
          g.fillRect(tx - 6, ey - 5, 4, 2);
          g.fillRect(tx + 2, ey - 5, 4, 2);
          g.fillStyle(0x10b981, runeAlpha);
          g.fillRect(tx - 4, ey - 2, 8, 2);
          g.fillRect(tx - 3, ey + 1, 6, 2);
          g.fillStyle(0xffffff, runeAlpha);
          g.fillRect(tx - 1, ey - 7, 2, 2);
          break;
        }
        case 'hephaestus': {
          // Forge Anvil & Hammer Crown
          g.fillRect(tx - 6, ey - 5, 12, 4);
          g.fillRect(tx - 3, ey - 1, 6, 4);
          g.fillRect(tx - 5, ey + 3, 10, 2);
          g.fillStyle(0xfef08a, runeAlpha);
          g.fillRect(tx - 2, ey - 4, 4, 2);
          break;
        }
        case 'poseidon': {
          // Three-Pronged Trident Crest
          g.fillRect(tx - 5, ey - 6, 2, 6);
          g.fillRect(tx - 1, ey - 7, 2, 11);
          g.fillRect(tx + 3, ey - 6, 2, 6);
          g.fillRect(tx - 5, ey - 1, 10, 2);
          break;
        }
        case 'hades': {
          // Bident & Underworld Helm Diamond
          g.fillRect(tx - 4, ey - 6, 2, 8);
          g.fillRect(tx + 2, ey - 6, 2, 8);
          g.fillRect(tx - 4, ey + 1, 8, 2);
          g.fillStyle(0xe9d5ff, runeAlpha);
          g.fillRect(tx - 1, ey - 4, 2, 4);
          break;
        }
      }

      // 2C. Stepped Seat Pedestal & Throne Cushion
      const halfSeatBaseW = Math.round(18 * sc);
      const halfSeatMidW = Math.round(16 * sc);
      const halfCushionW = Math.round(13 * sc);
      g.fillStyle(0x0d1528, 1);
      g.fillRect(
        tx - halfSeatBaseW,
        ty + Math.round(5 * sc),
        halfSeatBaseW * 2,
        Math.round(9 * sc)
      );
      g.fillStyle(0x16223d, 1);
      g.fillRect(
        tx - halfSeatMidW,
        ty + Math.round(5 * sc),
        halfSeatMidW * 2,
        Math.round(6 * sc)
      );
      g.fillStyle(0x1f3054, 1);
      g.fillRect(
        tx - halfSeatMidW,
        ty + Math.round(4 * sc),
        halfSeatMidW * 2,
        Math.round(3 * sc)
      );

      // Velvet/Energy Throne Seat Cushion accented with the god's signature hue
      g.fillStyle(0x090e1c, 1);
      g.fillRect(
        tx - halfCushionW,
        ty + Math.round(3 * sc),
        halfCushionW * 2,
        Math.round(5 * sc)
      );
      g.fillStyle(
        spec.primaryHex,
        isTargetHighlight ? 0.95 : isOccupied || isZeus ? 0.85 : 0.45
      );
      g.fillRect(
        tx - (halfCushionW - 1),
        ty + Math.round(4 * sc),
        (halfCushionW - 1) * 2,
        Math.round(3 * sc)
      );
      g.fillStyle(
        spec.secondaryHex,
        isTargetHighlight || isOccupied || isZeus ? 0.95 : 0.55
      );
      g.fillRect(
        tx - Math.round(8 * sc),
        ty + Math.round(4 * sc),
        Math.round(16 * sc),
        Math.max(1, Math.round(1.5 * sc))
      );

      // 2D. Ornate Golden Armrests framing the left and right sides of the seat (wider on Zeus's throne)
      const armW = Math.round(7 * sc);
      const armH = Math.round(13 * sc);
      const leftArmX = tx - Math.round(21 * sc);
      const rightArmX = tx + Math.round(21 * sc) - armW;
      const armTopY = ty - Math.round(4 * sc);

      // Left Armrest
      g.fillStyle(0x0d1528, 1);
      g.fillRect(leftArmX, armTopY, armW, armH);
      g.fillStyle(0xd97706, 1);
      g.fillRect(leftArmX, armTopY - 1, armW, Math.round(4 * sc));
      g.fillStyle(0xf59e0b, 1);
      g.fillRect(leftArmX, armTopY - 1, armW - 1, Math.round(2 * sc));
      g.fillStyle(spec.primaryHex, inlayAlpha);
      g.fillRect(
        leftArmX + 2,
        armTopY + 3,
        Math.max(3, armW - 4),
        Math.round(6 * sc)
      );

      // Right Armrest
      g.fillStyle(0x0d1528, 1);
      g.fillRect(rightArmX, armTopY, armW, armH);
      g.fillStyle(0xd97706, 1);
      g.fillRect(rightArmX, armTopY - 1, armW, Math.round(4 * sc));
      g.fillStyle(0xf59e0b, 1);
      g.fillRect(rightArmX, armTopY - 1, armW - 1, Math.round(2 * sc));
      g.fillStyle(spec.primaryHex, inlayAlpha);
      g.fillRect(
        rightArmX + 2,
        armTopY + 3,
        Math.max(3, armW - 4),
        Math.round(6 * sc)
      );

      // Front Pedestal Accent Plaque & Circuit Conduit Drop to Terrace Bus
      g.fillStyle(0x090e1c, 1);
      g.fillRect(
        tx - Math.round(6 * sc),
        ty + Math.round(8 * sc),
        Math.round(12 * sc),
        Math.round(6 * sc)
      );
      g.fillStyle(
        spec.primaryHex,
        isTargetHighlight || isOccupied || isZeus ? 0.95 : 0.58
      );
      g.fillRect(
        tx - Math.round(4 * sc),
        ty + Math.round(9 * sc),
        Math.round(8 * sc),
        Math.round(3 * sc)
      );
      g.fillRect(tx - 1, ty + Math.round(12 * sc), 2, Math.round(4 * sc));

      // 2E. Interactive State Feedback Overlays:
      if (!isOccupied && !isTargetHighlight) {
        // Empty State: Subtle dim holographic rune & holo-seat projection outline
        const holoAlpha = isDedicatedDragTarget
          ? 0.68 + pulseWave * 0.25
          : isZeus
            ? 0.45 + pulseWave * 0.15
            : 0.3 + pulseWave * 0.1;
        g.lineStyle(1, spec.primaryHex, holoAlpha);
        g.strokeRect(
          tx - Math.round(11 * sc),
          ty + Math.round(2 * sc),
          Math.round(22 * sc),
          Math.round(6 * sc)
        );

        // Corner holo-brackets above the empty cushion inviting a god to dock
        const bSpan = Math.round(12 * sc);
        const bTop = ty - Math.round(14 * sc);
        g.lineStyle(1.25, spec.secondaryHex, holoAlpha);
        g.lineBetween(tx - bSpan, bTop, tx - bSpan + 4, bTop);
        g.lineBetween(tx - bSpan, bTop, tx - bSpan, bTop + 4);
        g.lineBetween(tx + bSpan - 4, bTop, tx + bSpan, bTop);
        g.lineBetween(tx + bSpan, bTop, tx + bSpan, bTop + 4);
        g.fillStyle(spec.primaryHex, holoAlpha * 0.85);
        g.fillRect(
          tx - Math.round(4 * sc),
          ty - Math.round(3 * sc),
          Math.round(8 * sc),
          2
        );
      } else if (isTargetHighlight) {
        // Dragged Near Throne: Bright backrest runes, locking corner brackets & energized seat aura
        g.lineStyle(2, 0xffffff, 0.95);
        g.strokeRect(
          tx - Math.round(14 * sc),
          ty + Math.round(2 * sc),
          Math.round(28 * sc),
          Math.round(7 * sc)
        );

        g.lineStyle(2, spec.primaryHex, 1);
        g.strokeRect(
          tx - Math.round(20 * sc),
          ty - Math.round(28 * sc),
          Math.round(40 * sc),
          Math.round(40 * sc)
        );

        g.fillStyle(0xfef08a, 0.95);
        g.fillRect(tx - 3, ty - Math.round(35 * sc), 6, 3);
        g.fillRect(tx - Math.round(22 * sc), ty - 8, 3, 6);
        g.fillRect(tx + Math.round(19 * sc), ty - 8, 3, 6);
      } else if (isOccupied) {
        // Docked Council Seat: Glowing golden/accent framing rails & active throne lock nodes
        g.lineStyle(1.5, spec.primaryHex, 0.92);
        g.strokeRect(
          tx - Math.round(18 * sc),
          ty - Math.round(22 * sc),
          Math.round(36 * sc),
          Math.round(32 * sc)
        );

        g.fillStyle(0xfef08a, 0.95);
        g.fillRect(tx - 2, ty - Math.round(33 * sc), 4, 2);
        g.fillRect(tx - Math.round(19 * sc), ty - 5, 3, 2);
        g.fillRect(tx + Math.round(16 * sc), ty - 5, 3, 2);
      }
    }
  }

  /**
   * Draws the circular arena constraint ring and updates the Cyber-Pantheon Thrones
   * proximity highlight while an agent is being dragged.
   */
  private drawDragOverlayZones(
    agentId: string,
    dragX: number,
    dragY: number
  ) {
    this.dragConstraintRing.clear();
    this.activeDragState = { agentId, x: dragX, y: dragY };

    // 1. Arena boundary ring
    this.dragConstraintRing.lineStyle(1.5, 0xf59e0b, 0.45);
    this.dragConstraintRing.strokeCircle(
      this.center.x,
      this.center.y,
      MAX_AGENT_RADIUS
    );

    // 2. Highlight target Cyber-Pantheon Throne seat reticle & refresh throne graphics
    const nearDock = this.isNearTerminalDock(dragX, dragY);
    const slot = this.computeTerminalDockSlot(agentId);
    const targetIdx = this.resolveThroneIndexForAgent(agentId);
    const specs = this.getPantheonThroneSpecs();
    const spec = specs[targetIdx];
    const throneColor = spec?.primaryHex || 0x22d3ee;
    const sc = spec?.scale || 1.0;

    this.dragConstraintRing.lineStyle(
      nearDock ? 2 : 1.25,
      nearDock ? 0xfef08a : throneColor,
      nearDock ? 0.95 : 0.65
    );
    this.dragConstraintRing.strokeEllipse(
      slot.screenX,
      slot.screenY + Math.round(8 * sc),
      Math.round(36 * sc),
      Math.round(14 * sc)
    );

    this.renderCyberPantheonThrones(this.time?.now || 0);
  }

  /**
   * Updates animated status rings around each agent every frame using raw Graphics primitives,
   * pulsing at distinct speeds based on their current state (orchestrating vs coding vs reviewing vs docks vs idle).
   */
  private updateAgentStatusRings(time: number) {
    this.agentContainers.forEach((container, agentId) => {
      const agent = this.agentDataMap.get(agentId);
      if (!agent) return;

      const statusRingGfx = container.getByName(
        'statePulseRing'
      ) as Phaser.GameObjects.Graphics | null;
      if (!statusRingGfx) return;

      const phase = (container.getData('breathPhase') as number) || 0;
      const isDragging = this.draggingAgentIds.has(agentId);
      const stateKey = isDragging
        ? 'moving'
        : ((container.getData('statusState') as string) ||
            agent.state ||
            'idle'
          ).toLowerCase();

      this.drawStatusRingPrimitives(statusRingGfx, stateKey, time, phase);
    });
  }

  /**
   * Renders state-specific animated status rings around (0, 14) using raw Phaser Graphics
   * primitive methods (strokeEllipse, fillEllipse, beginPath, moveTo, lineTo, strokePath, fillRect).
   */
  private drawStatusRingPrimitives(
    gfx: Phaser.GameObjects.Graphics,
    stateKey: string,
    time: number,
    phase: number
  ) {
    gfx.clear();

    const spec = this.getStateVisualSpec(stateKey);
    const cy = 14;
    const baseW = 34;
    const baseH = 14;

    // Normalize wave in [0, 1] using the state's distinct pulseSpeed
    const rawSine = Math.sin(time * spec.pulseSpeed + phase);
    const pulse01 = (rawSine + 1) * 0.5;

    if (stateKey === 'orchestrating') {
      // ORCHESTRATING: High-speed command pulse (0.0115 rad/ms) with dual electric rings & jagged crown arcs
      const innerScale = 1 + pulse01 * 0.24;
      const outerPhase = ((time * 0.0022 + phase * 0.3) % 1 + 1) % 1;
      const outerScale = 1.05 + outerPhase * 0.65;
      const outerAlpha = (1 - outerPhase) * 0.78;

      gfx.fillStyle(spec.ringHex, 0.12 + pulse01 * 0.1);
      gfx.fillEllipse(0, cy, baseW * innerScale, baseH * innerScale);

      gfx.lineStyle(2, spec.ringHex, 0.95);
      gfx.strokeEllipse(0, cy, baseW * innerScale, baseH * innerScale);

      gfx.lineStyle(1.5, spec.accentHex, outerAlpha);
      gfx.strokeEllipse(0, cy, baseW * outerScale, baseH * outerScale);

      // 8 radial electric arc spikes & orbiting command nodes via raw lineTo/fillRect
      const spikeCount = 8;
      const rot = time * 0.0032 + phase;
      const rx = (baseW * innerScale) / 2;
      const ry = (baseH * innerScale) / 2;

      for (let i = 0; i < spikeCount; i++) {
        const a = rot + (i * Math.PI * 2) / spikeCount;
        const sx = Math.cos(a) * rx;
        const sy = cy + Math.sin(a) * ry;
        const spikeReach = (i % 2 === 0 ? 5 : 3) + pulse01 * 4;
        const ex = Math.cos(a) * (rx + spikeReach);
        const ey = cy + Math.sin(a) * (ry + spikeReach * 0.45);
        const midX = (sx + ex) * 0.5 + (i % 2 === 0 ? 2 : -2);
        const midY = (sy + ey) * 0.5 - 1.5;

        gfx.lineStyle(1.5, i % 2 === 0 ? spec.ringHex : spec.accentHex, 0.9);
        gfx.beginPath();
        gfx.moveTo(sx, sy);
        gfx.lineTo(midX, midY);
        gfx.lineTo(ex, ey);
        gfx.strokePath();

        if (i % 2 === 0) {
          gfx.fillStyle(spec.ringHex, 0.95);
          gfx.fillRect(ex - 1.5, ey - 1.5, 3, 3);
        }
      }
      return;
    }

    if (stateKey === 'coding' || stateKey === 'working' || stateKey === 'active') {
      // CODING / WORKING: Fast energetic compile pulse (0.0085 rad/ms) with sawtooth wave & orbiting pixel data blocks
      const ringScale = 1 + pulse01 * 0.3;
      const waveCycle = ((time * 0.0018 + phase * 0.25) % 1 + 1) % 1;
      const echoScale = 1 + waveCycle * 0.52;

      gfx.fillStyle(spec.ringHex, 0.1 + pulse01 * 0.08);
      gfx.fillEllipse(0, cy, baseW * ringScale, baseH * ringScale);

      gfx.lineStyle(2, spec.ringHex, 0.85 + pulse01 * 0.15);
      gfx.strokeEllipse(0, cy, baseW * ringScale, baseH * ringScale);

      gfx.lineStyle(1.25, spec.accentHex, (1 - waveCycle) * 0.72);
      gfx.strokeEllipse(0, cy, baseW * echoScale, baseH * echoScale);

      // 6 orbiting pixel data blocks (fillRect) + binary tick vectors (lineTo)
      const nodeCount = 6;
      const orbitAngle = time * 0.0026 + phase;
      const rx = (baseW * ringScale) / 2 + 3;
      const ry = (baseH * ringScale) / 2 + 1.5;

      for (let i = 0; i < nodeCount; i++) {
        const a = orbitAngle + (i * Math.PI * 2) / nodeCount;
        const nx = Math.cos(a) * rx;
        const ny = cy + Math.sin(a) * ry;

        gfx.fillStyle(i % 2 === 0 ? spec.accentHex : spec.ringHex, 0.92);
        gfx.fillRect(Math.round(nx) - 1.5, Math.round(ny) - 1.5, 3, 3);

        // Short inward data tick
        const ix = Math.cos(a) * (rx - 4);
        const iy = cy + Math.sin(a) * (ry - 2);
        gfx.lineStyle(1, spec.ringHex, 0.75);
        gfx.beginPath();
        gfx.moveTo(ix, iy);
        gfx.lineTo(nx, ny);
        gfx.strokePath();
      }
      return;
    }

    if (stateKey === 'reviewing') {
      // REVIEWING: Medium analytical scanner pulse (0.0052 rad/ms) with dual counter-pulsing rings & radar crosshairs
      const primaryScale = 1 + pulse01 * 0.22;
      const counterPulse01 = 1 - pulse01;
      const secondaryScale = 1.08 + counterPulse01 * 0.28;

      gfx.fillStyle(spec.ringHex, 0.09 + pulse01 * 0.07);
      gfx.fillEllipse(0, cy, baseW * primaryScale, baseH * primaryScale);

      gfx.lineStyle(2, spec.ringHex, 0.9);
      gfx.strokeEllipse(0, cy, baseW * primaryScale, baseH * primaryScale);

      gfx.lineStyle(1.25, spec.accentHex, 0.45 + counterPulse01 * 0.4);
      gfx.strokeEllipse(0, cy, baseW * secondaryScale, baseH * secondaryScale);

      // 4 rotating analytical scanner brackets & crosshair ticks around the perimeter
      const scanAngle = -time * 0.0015 + phase;
      const rx = (baseW * secondaryScale) / 2 + 2;
      const ry = (baseH * secondaryScale) / 2 + 1;

      for (let i = 0; i < 4; i++) {
        const a = scanAngle + (i * Math.PI) / 2;
        const cxTick = Math.cos(a) * rx;
        const cyTick = cy + Math.sin(a) * ry;
        const tangentX = -Math.sin(a) * 3.5;
        const tangentY = Math.cos(a) * 1.6;

        gfx.lineStyle(1.5, spec.accentHex, 0.9);
        gfx.beginPath();
        gfx.moveTo(cxTick - tangentX, cyTick - tangentY);
        gfx.lineTo(cxTick + tangentX, cyTick + tangentY);
        gfx.strokePath();

        gfx.fillStyle(spec.ringHex, 0.9);
        gfx.fillRect(cxTick - 1, cyTick - 1, 2, 2);
      }
      return;
    }

    if (stateKey === 'docks') {
      // DOCKS: Steady cyan terminal-link dock ring (0.0038 rad/ms) with corner clamp brackets & uplink nodes
      const dockScale = 1.02 + pulse01 * 0.16;
      const rx = (baseW * dockScale) / 2;
      const ry = (baseH * dockScale) / 2;

      gfx.fillStyle(spec.ringHex, 0.14 + pulse01 * 0.08);
      gfx.fillEllipse(0, cy, baseW * dockScale, baseH * dockScale);

      gfx.lineStyle(2, spec.accentHex, 0.92);
      gfx.strokeEllipse(0, cy, baseW * dockScale, baseH * dockScale);

      // 4 corner dock lock clamp brackets using raw beginPath/moveTo/lineTo
      const bx = rx + 3;
      const by = ry + 2;
      const armX = 5;
      const armY = 3;
      const corners: Array<[number, number]> = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ];

      gfx.lineStyle(1.5, spec.ringHex, 0.95);
      for (const [sx, sy] of corners) {
        const cxCorner = sx * bx;
        const cyCorner = cy + sy * by;
        gfx.beginPath();
        gfx.moveTo(cxCorner - sx * armX, cyCorner);
        gfx.lineTo(cxCorner, cyCorner);
        gfx.lineTo(cxCorner, cyCorner - sy * armY);
        gfx.strokePath();
      }

      // Terminal uplink anchor nodes at left, right, and bottom
      gfx.fillStyle(spec.accentHex, 0.95);
      gfx.fillRect(-rx - 2, cy - 1.5, 3, 3);
      gfx.fillRect(rx - 1, cy - 1.5, 3, 3);
      gfx.fillRect(-2, cy + ry + 1, 4, 3);
      return;
    }

    if (stateKey === 'moving') {
      // MOVING: Rapid tactical lock-on pulse (0.014 rad/ms)
      const moveScale = 1.05 + pulse01 * 0.35;
      gfx.fillStyle(spec.ringHex, 0.14);
      gfx.fillEllipse(0, cy, baseW * moveScale, baseH * moveScale);
      gfx.lineStyle(2, spec.ringHex, 0.95);
      gfx.strokeEllipse(0, cy, baseW * moveScale, baseH * moveScale);
      return;
    }

    // IDLE: Slow, calm ambient standby pulse (0.0022 rad/ms)
    const idleScale = 0.98 + pulse01 * 0.1;
    const idleAlpha = 0.32 + pulse01 * 0.28;

    gfx.fillStyle(spec.ringHex, 0.04 + pulse01 * 0.04);
    gfx.fillEllipse(0, cy, baseW * idleScale, baseH * idleScale);

    gfx.lineStyle(1.5, spec.ringHex, idleAlpha);
    gfx.strokeEllipse(0, cy, baseW * idleScale, baseH * idleScale);

    // 4 subtle cardinal anchor pixels
    const rx = (baseW * idleScale) / 2;
    const ry = (baseH * idleScale) / 2;
    gfx.fillStyle(spec.ringHex, idleAlpha * 0.9);
    gfx.fillRect(-rx - 1, cy - 1, 2, 2);
    gfx.fillRect(rx - 1, cy - 1, 2, 2);
    gfx.fillRect(-1, cy - ry - 1, 2, 2);
    gfx.fillRect(-1, cy + ry - 1, 2, 2);
  }

  /**
   * True Idle 'Breathing' Animation + Active Working Cadence Layering:
   * Slightly scales and offsets each stationary character's body sprite using
   * a sine wave offset (Math.sin(time / 150 + phase) * 1.5) for vertical movement
   * and subtle width squashing so they bob and breathe dynamically on screen,
   * while layering any active Working Loop offsets or 30-frame Idle Flex offsets cleanly on top.
   */
  private updateAgentIdleBreathing(time: number) {
    this.agentContainers.forEach((container, agentId) => {
      const agent = this.agentDataMap.get(agentId);
      if (!agent || container.getData('spawningVFX')) return;

      const phase = (container.getData('breathPhase') as number) || 0;
      const isDragging = this.draggingAgentIds.has(agentId);
      const stateKey = (agent.state || 'idle').toLowerCase();

      const agentSprite = container.getByName(
        'agentSprite'
      ) as Phaser.GameObjects.Sprite | null;
      const agentShadow = container.getByName(
        'agentShadow'
      ) as Phaser.GameObjects.Ellipse | null;

      const baseScale = 1.0;

      if (agentSprite) {
        if (isDragging) {
          agentSprite.setPosition(0, -3);
          agentSprite.setScale(baseScale * 1.06, baseScale * 1.06);
          agentSprite.setAngle(0);
          container.setAngle(0);
          if (agentSprite.alpha !== 1) {
            agentSprite.setAlpha(1);
          }
          if (agentShadow) {
            agentShadow.setPosition(0, 15);
          }
        } else {
          const speedDivisor =
            stateKey === 'orchestrating' ||
            stateKey === 'working' ||
            stateKey === 'coding' ||
            stateKey === 'reviewing'
              ? 125
              : 150;
          // Quantize time to discrete 100ms steps (exactly 10 FPS) so idle motion is stepped rather than smooth analog
          const steppedTime = Math.floor(time / 100) * 100;
          const wave = Math.sin(steppedTime / speedDivisor + phase);
          const bobOffset = Math.round(wave * 1.5 * 2) / 2;
          const squashX = baseScale * (1 - Math.round(wave * 3) * 0.011);
          const stretchY = baseScale * (1 + Math.round(wave * 3) * 0.014);

          // Layer any active Idle Power Flex micro-offset, 10 FPS Character Stance pose, and Active Working cadence cleanly atop breathing
          const flexOffsetX = (container.getData('flexOffsetX') as number) || 0;
          const flexOffsetY = (container.getData('flexOffsetY') as number) || 0;
          const flexScaleX =
            (container.getData('flexScaleX') as number | undefined) ?? 1;
          const flexScaleY =
            (container.getData('flexScaleY') as number | undefined) ?? 1;

          const stanceOffsetX =
            (container.getData('stanceOffsetX') as number) || 0;
          const stanceOffsetY =
            (container.getData('stanceOffsetY') as number) || 0;
          const stanceScaleX =
            (container.getData('stanceScaleX') as number | undefined) ?? 1;
          const stanceScaleY =
            (container.getData('stanceScaleY') as number | undefined) ?? 1;
          const stanceAngle =
            (container.getData('stanceAngle') as number) || 0;
          const stanceContainerScaleX =
            (container.getData('stanceContainerScaleX') as number | undefined) ??
            1;
          const stanceContainerScaleY =
            (container.getData('stanceContainerScaleY') as number | undefined) ??
            1;
          const stanceContainerAngle =
            (container.getData('stanceContainerAngle') as number) || 0;

          const workOffsetX = (container.getData('workOffsetX') as number) || 0;
          const workOffsetY = (container.getData('workOffsetY') as number) || 0;
          const workScaleX =
            (container.getData('workScaleX') as number | undefined) ?? 1;
          const workScaleY =
            (container.getData('workScaleY') as number | undefined) ?? 1;
          const workAngle = (container.getData('workAngle') as number) || 0;

          const totalOffsetX = flexOffsetX + stanceOffsetX + workOffsetX;
          const totalOffsetY =
            bobOffset + flexOffsetY + stanceOffsetY + workOffsetY;
          const totalScaleX = Phaser.Math.Clamp(
            squashX * flexScaleX * stanceScaleX * workScaleX,
            0.82,
            1.18
          );
          const totalScaleY = Phaser.Math.Clamp(
            stretchY * flexScaleY * stanceScaleY * workScaleY,
            0.82,
            1.18
          );

          agentSprite.setPosition(totalOffsetX, totalOffsetY);
          agentSprite.setScale(totalScaleX, totalScaleY);
          agentSprite.setAngle(stanceAngle + workAngle);

          container.setScale(stanceContainerScaleX, stanceContainerScaleY);
          container.setAngle(stanceContainerAngle);

          if (agentShadow) {
            const liftDelta = flexOffsetY + stanceOffsetY + workOffsetY;
            const groundPresence = Phaser.Math.Clamp(
              1 + liftDelta * 0.024,
              0.82,
              1.16
            );
            const shadowScale =
              (1 - wave * 0.08) * (2 - flexScaleY) * groundPresence;
            agentShadow.setPosition(totalOffsetX * 0.65, 15);
            agentShadow.setScale(shadowScale, shadowScale);
            agentShadow.setAlpha(
              Phaser.Math.Clamp(
                (0.75 - wave * 0.12) * groundPresence,
                0.4,
                0.92
              )
            );
          }
        }
      }
    });
  }

  /**
   * Determines whether an agent is currently in an active working / orchestrating / executing state
   * (as opposed to idle, docked on a throne, or being dragged).
   */
  private isAgentInActiveWorkState(
    agentId: string,
    agent: ArenaAgent
  ): boolean {
    if (this.draggingAgentIds.has(agentId)) return false;
    const stateKey = (agent.state || 'idle').toLowerCase();
    if (stateKey === 'docks' || stateKey === 'idle' || stateKey === 'moving') {
      return false;
    }
    const taskState = this.agentTaskMap.get(agentId);
    const hasActiveTask = Boolean(taskState && taskState.active);
    if (
      stateKey === 'working' ||
      stateKey === 'coding' ||
      stateKey === 'reviewing' ||
      stateKey === 'active'
    ) {
      return true;
    }
    if (stateKey === 'orchestrating') {
      return hasActiveTask || agentId !== 'agent-zeus';
    }
    return hasActiveTask;
  }

  /**
   * Cleanly clears an agent's active working VFX graphics and resets its working stance offsets
   * back to neutral baseline when the agent transitions to idle, docks on a throne, is dragged, or is reset.
   */
  private cleanupAgentWorkVfx(agentId: string) {
    const container = this.agentContainers.get(agentId);
    if (!container || !container.scene) return;

    const workUnderGfx = container.getByName(
      'workUnderGfx'
    ) as Phaser.GameObjects.Graphics | null;
    if (workUnderGfx && workUnderGfx.scene) {
      workUnderGfx.clear();
    }

    const workOverGfx = container.getByName(
      'workOverGfx'
    ) as Phaser.GameObjects.Graphics | null;
    if (workOverGfx && workOverGfx.scene) {
      workOverGfx.clear();
    }

    container.setData('workOffsetX', 0);
    container.setData('workOffsetY', 0);
    container.setData('workScaleX', 1);
    container.setData('workScaleY', 1);
    container.setData('workAngle', 0);
    container.setData('lastWorkFrameRendered', -1);
    container.setData('isWorkingVfxActive', false);
  }

  /**
   * Clears all active working VFX across all agents (called on arena_reset, init_arena, and scene shutdown/destroy).
   */
  private clearAllWorkVfx() {
    this.agentContainers.forEach((_container, agentId) => {
      this.cleanupAgentWorkVfx(agentId);
    });
  }

  /**
   * Continuous ~10 FPS (100ms stepped cadence, 12-frame loop) Active Working Animation & VFX Loop
   * for all 7 Pantheon gods while an agent is actively executing a task or orchestrating.
   * Automatically pauses when docked ('docks'), idle ('idle'), or dragged.
   */
  private updateAgentActiveWorkingVfx(time: number) {
    this.agentDataMap.forEach((agent, agentId) => {
      const container = this.agentContainers.get(agentId);
      if (!container || !container.scene || !container.active) return;

      if (
        container.getData('spawningVFX') ||
        !this.isAgentInActiveWorkState(agentId, agent)
      ) {
        if (container.getData('isWorkingVfxActive')) {
          this.cleanupAgentWorkVfx(agentId);
        }
        return;
      }

      // Ensure any idle flex is stopped while actively working
      if (this.activeIdleFlexes.has(agentId)) {
        this.cleanupAgentIdleFlex(agentId);
      }

      const phaseSeed = Math.round(
        ((container.getData('breathPhase') as number) || 0) * 10
      );
      // 10 FPS discrete stepped frame (100ms per frame, 12 frames per cycle = 1.2s loop)
      const globalStep = Math.floor(time / 100);
      const workFrame = ((globalStep + phaseSeed) % 12 + 12) % 12;

      const lastRendered = container.getData('lastWorkFrameRendered') as
        | number
        | undefined;
      if (
        lastRendered === workFrame &&
        container.getData('isWorkingVfxActive')
      ) {
        return;
      }

      container.setData('lastWorkFrameRendered', workFrame);
      container.setData('isWorkingVfxActive', true);

      const workUnderGfx = container.getByName(
        'workUnderGfx'
      ) as Phaser.GameObjects.Graphics | null;
      const workOverGfx = container.getByName(
        'workOverGfx'
      ) as Phaser.GameObjects.Graphics | null;

      if (!workUnderGfx || !workOverGfx) return;

      workUnderGfx.clear();
      workOverGfx.clear();

      const godKey = this.getTextureKeyForAgent(agent);
      this.renderCharacterActiveWorkingFrame(
        godKey,
        workFrame,
        container,
        workUnderGfx,
        workOverGfx
      );
    });
  }

  /**
   * Renders one discrete 10 FPS frame (frame 0..11) of the role-matched Active Working Loop
   * for each of the 7 Pantheon agents:
   * - Zeus (Orchestrator — Imperial Gold & Arc Lightning)
   * - Athena (Strategy & Conversation — Cyan Tactical Sigils)
   * - Hephaestus (Backend & Infrastructure — Forge Ember & Hammer Sparks)
   * - Helios (Frontend & Visuals — Solar Radiance & Prismatic Pulses)
   * - Poseidon (API & Network — Tidal Current & Data Ripples)
   * - Hades (Systems & Security — Shadow Violet & Warding Runes)
   * - Hermes (Context Intel — Emerald-Gold Wind Stream & Scroll/Mail Pulses)
   */
  private renderCharacterActiveWorkingFrame(
    godKey: string,
    frame: number,
    container: Phaser.GameObjects.Container,
    underGfx: Phaser.GameObjects.Graphics,
    overGfx: Phaser.GameObjects.Graphics
  ) {
    const setWorkPose = (
      ox: number,
      oy: number,
      sx = 1,
      sy = 1,
      angle = 0
    ) => {
      container.setData('workOffsetX', ox);
      container.setData('workOffsetY', oy);
      container.setData('workScaleX', sx);
      container.setData('workScaleY', sy);
      container.setData('workAngle', angle);
    };

    const cy = 14;
    const stepAngle = (frame / 12) * Math.PI * 2;

    if (godKey === 'zeus') {
      // 1. ZEUS (Orchestrator — Imperial Gold & Arc Lightning):
      // Pulsing golden command aura ring around his feet, crackling upward/orbital arc sparks,
      // and a rhythmic command-staff / authority pulse while coordinating tasks.
      const isPulseBeat = frame % 4 === 0;
      const hoverY = isPulseBeat ? -3.5 : frame % 2 === 0 ? -2.5 : -1.5;
      const sx = isPulseBeat ? 1.04 : 1.01;
      const sy = isPulseBeat ? 1.04 : 1.01;
      setWorkPose(0, hoverY, sx, sy, 0);

      // Pulsing golden command aura rings at feet
      const outerRx = isPulseBeat ? 27 : 23 + (frame % 3);
      const outerRy = isPulseBeat ? 11 : 9.5;
      underGfx.fillStyle(0xf59e0b, isPulseBeat ? 0.24 : 0.14);
      underGfx.fillEllipse(0, cy, outerRx * 2, outerRy * 2);
      underGfx.lineStyle(2, 0xfef08a, 0.95);
      underGfx.strokeEllipse(0, cy, outerRx * 2, outerRy * 2);
      underGfx.lineStyle(1.2, 0xf59e0b, 0.8);
      underGfx.strokeEllipse(0, cy, (outerRx - 5) * 2, (outerRy - 2) * 2);

      // 4 cardinal golden command chevron nodes around the floor sigil
      for (let i = 0; i < 4; i++) {
        const a = stepAngle + (i * Math.PI) / 2;
        const nx = Math.round(Math.cos(a) * (outerRx + 2));
        const ny = Math.round(cy + Math.sin(a) * (outerRy + 1));
        underGfx.fillStyle(0xfef08a, 0.95);
        underGfx.fillRect(nx - 1.5, ny - 1.5, 3, 3);
      }

      // Crackling upward & orbital arc-lightning sparks around torso/hands
      for (let b = 0; b < 3; b++) {
        const arcAngle = stepAngle * 1.5 + (b * Math.PI * 2) / 3;
        const sx0 = Math.round(Math.cos(arcAngle) * 18);
        const sy0 = Math.round(-2 + Math.sin(arcAngle) * 10);
        const mx = sx0 + ( (frame + b) % 2 === 0 ? 4 : -4 );
        const my = sy0 - 7;
        const ex = sx0 + ( (frame + b) % 2 === 0 ? -2 : 3 );
        const ey = sy0 - 14;

        overGfx.lineStyle(2, 0xf59e0b, 0.9);
        overGfx.beginPath();
        overGfx.moveTo(sx0, sy0);
        overGfx.lineTo(mx, my);
        overGfx.lineTo(ex, ey);
        overGfx.strokePath();

        overGfx.lineStyle(1, 0xffffff, 0.95);
        overGfx.beginPath();
        overGfx.moveTo(sx0, sy0);
        overGfx.lineTo(mx, my);
        overGfx.lineTo(ex, ey);
        overGfx.strokePath();

        overGfx.fillStyle(0xfef08a, 1);
        overGfx.fillRect(ex - 1, ey - 1, 2, 2);
      }

      // Rhythmic command-staff / authority pulse overhead on beat frames
      if (isPulseBeat || frame % 4 === 1) {
        const crownR = isPulseBeat ? 14 : 19;
        overGfx.lineStyle(1.5, 0xfef08a, isPulseBeat ? 0.95 : 0.55);
        overGfx.strokeCircle(0, -20, crownR);
        overGfx.fillStyle(0xffffff, 0.95);
        overGfx.fillRect(-1.5, -22, 3, 3);
      }
      return;
    }

    if (godKey === 'athena') {
      // 2. ATHENA (Strategy & Conversation — Cyan Tactical Sigils):
      // Rotating geometric/tactical cyan holographic rings or scan pulses and composed cadence shifts.
      const shiftX = frame % 6 < 3 ? -1 : 1;
      const shiftY = frame % 2 === 0 ? -1 : 0;
      const tilt = frame % 6 < 3 ? -1.2 : 1.2;
      setWorkPose(shiftX, shiftY, 1.01, 1.01, tilt);

      // Rotating hexagonal tactical cyan sigil at feet
      const hexRx = 23;
      const hexRy = 9.5;
      underGfx.fillStyle(0x06b6d4, 0.14);
      underGfx.fillEllipse(0, cy, hexRx * 2, hexRy * 2);
      underGfx.lineStyle(1.5, 0x22d3ee, 0.92);
      underGfx.beginPath();
      for (let i = 0; i <= 6; i++) {
        const a = stepAngle + (i * Math.PI) / 3;
        const px = Math.round(Math.cos(a) * hexRx);
        const py = Math.round(cy + Math.sin(a) * hexRy);
        if (i === 0) underGfx.moveTo(px, py);
        else underGfx.lineTo(px, py);
      }
      underGfx.strokePath();

      // Tactical scan-line sweep & holographic HUD brackets around Athena
      const scanY = -18 + (frame % 6) * 4;
      overGfx.lineStyle(1.2, 0x67e8f9, 0.85);
      overGfx.lineBetween(-15, scanY, 15, scanY);

      // Left & right cyan tactical HUD brackets [ ]
      const bracketX = 18 + (frame % 2);
      overGfx.lineStyle(1.5, 0x22d3ee, 0.95);
      overGfx.beginPath();
      overGfx.moveTo(-bracketX + 4, -16);
      overGfx.lineTo(-bracketX, -16);
      overGfx.lineTo(-bracketX, 2);
      overGfx.lineTo(-bracketX + 4, 2);
      overGfx.moveTo(bracketX - 4, -16);
      overGfx.lineTo(bracketX, -16);
      overGfx.lineTo(bracketX, 2);
      overGfx.lineTo(bracketX - 4, 2);
      overGfx.strokePath();

      // 3 orbiting cyan diamond data nodes
      for (let i = 0; i < 3; i++) {
        const a = -stepAngle + (i * Math.PI * 2) / 3;
        const dx = Math.round(Math.cos(a) * 19);
        const dy = Math.round(-7 + Math.sin(a) * 8);
        overGfx.fillStyle(i === 0 ? 0xe0f2fe : 0x22d3ee, 0.95);
        overGfx.fillRect(dx - 1.5, dy - 1.5, 3, 3);
      }
      return;
    }

    if (godKey === 'hephaestus') {
      // 3. HEPHAESTUS (Backend & Infrastructure — Forge Ember & Hammer Sparks):
      // Rhythmic forward forge-strike cadence with flying hot amber/crimson anvil sparks and heat glow.
      const subStep = frame % 6; // Two 6-frame hammer cycles per 12-frame loop
      let ox = 0;
      let oy = 0;
      let sx = 1;
      let sy = 1;
      let angle = 0;

      if (subStep === 0 || subStep === 1) {
        // Hammer wind-up
        ox = -1.5;
        oy = -1.5;
        sx = 0.98;
        sy = 1.04;
        angle = -3.5;
      } else if (subStep === 2) {
        // Heavy downward anvil strike lunge!
        ox = 2.5;
        oy = 1.5;
        sx = 1.07;
        sy = 0.93;
        angle = 5;
      } else if (subStep === 3) {
        // Anvil rebound & spark burst
        ox = 1.5;
        oy = 0.5;
        sx = 1.03;
        sy = 0.97;
        angle = 2.5;
      } else {
        // Bellows recovery
        ox = 0;
        oy = -0.5;
        sx = 1;
        sy = 1;
        angle = 0;
      }
      setWorkPose(ox, oy, sx, sy, angle);

      // Molten forge heat glow ring at feet
      const isStrike = subStep === 2 || subStep === 3;
      underGfx.fillStyle(isStrike ? 0xef4444 : 0xea580c, isStrike ? 0.28 : 0.16);
      underGfx.fillEllipse(0, cy, isStrike ? 50 : 44, isStrike ? 20 : 18);
      underGfx.lineStyle(2, isStrike ? 0xfbbf24 : 0xf97316, 0.95);
      underGfx.strokeEllipse(0, cy, isStrike ? 50 : 44, isStrike ? 20 : 18);

      // Spectral anvil impact node at front-right (x = 12, y = 4)
      const anvilX = 12;
      const anvilY = 4;
      overGfx.fillStyle(0x334155, 0.9);
      overGfx.fillRect(anvilX - 5, anvilY, 10, 5);
      overGfx.fillStyle(isStrike ? 0xfef08a : 0xf97316, 0.95);
      overGfx.fillRect(anvilX - 6, anvilY - 2, 12, 3);

      // Flying hot amber/crimson/gold anvil sparks
      const sparkProgress = subStep >= 2 ? subStep - 1 : 1;
      const sparkColors = [0xfef08a, 0xfbbf24, 0xf97316, 0xef4444];
      const sparkVectors: Array<[number, number]> = [
        [-7, -10],
        [-3, -15],
        [2, -16],
        [7, -13],
        [10, -8],
        [-9, -5],
        [6, -4],
      ];
      for (let i = 0; i < sparkVectors.length; i++) {
        const [vx, vy] = sparkVectors[i];
        const spX = Math.round(anvilX + (vx * sparkProgress) / 2.2);
        const spY = Math.round(
          anvilY - 2 + (vy * sparkProgress) / 2.2 + sparkProgress * 1.2
        );
        const col = sparkColors[(i + frame) % sparkColors.length];
        overGfx.fillStyle(col, isStrike ? 1 : 0.78);
        overGfx.fillRect(spX - 1, spY - 1, isStrike && i % 2 === 0 ? 3 : 2, isStrike && i % 2 === 0 ? 3 : 2);
      }
      return;
    }

    if (godKey === 'helios') {
      // 4. HELIOS (Frontend & Visuals — Solar Radiance & Prismatic Pulses):
      // Warm golden-white solar flare pulses, rotating light motes, and crisp UI/visual cadence shifts.
      const floatY = -1.5 + Math.round(Math.sin(stepAngle) * 1.5);
      const tilt = Math.round(Math.cos(stepAngle) * 2);
      setWorkPose(0, floatY, 1.02, 1.02, tilt);

      // Solar flare starburst ring at feet
      const flareScale = 1 + (frame % 3) * 0.08;
      const rx = 22 * flareScale;
      const ry = 9 * flareScale;
      underGfx.fillStyle(0xfacc15, 0.18);
      underGfx.fillEllipse(0, cy, rx * 2, ry * 2);
      underGfx.lineStyle(1.8, 0xfef08a, 0.95);
      underGfx.strokeEllipse(0, cy, rx * 2, ry * 2);

      // 8 radial solar spikes around feet
      for (let i = 0; i < 8; i++) {
        const a = stepAngle * 0.5 + (i * Math.PI) / 4;
        const rInX = Math.cos(a) * rx;
        const rInY = cy + Math.sin(a) * ry;
        const reach = i % 2 === 0 ? 5 : 3;
        const rOutX = Math.cos(a) * (rx + reach);
        const rOutY = cy + Math.sin(a) * (ry + reach * 0.45);
        underGfx.lineStyle(1.4, i % 2 === 0 ? 0xfef08a : 0xf59e0b, 0.9);
        underGfx.lineBetween(rInX, rInY, rOutX, rOutY);
      }

      // Rotating prismatic light motes & crisp UI corner frames around Helios
      const moteColors = [0xfef08a, 0xfacc15, 0x38bdf8, 0xf59e0b, 0xffffff, 0xfde047];
      for (let i = 0; i < 6; i++) {
        const a = stepAngle + (i * Math.PI) / 3;
        const mx = Math.round(Math.cos(a) * 21);
        const my = Math.round(-7 + Math.sin(a) * 10);
        const col = moteColors[(i + frame) % moteColors.length];
        overGfx.fillStyle(col, 0.95);
        overGfx.fillRect(mx - 1.5, my - 1.5, 3, 3);
        if ((i + frame) % 2 === 0) {
          // Crisp pixel cross-sparkle (+)
          overGfx.fillRect(mx - 3, my - 0.5, 6, 1);
          overGfx.fillRect(mx - 0.5, my - 3, 1, 6);
        }
      }
      return;
    }

    if (godKey === 'poseidon') {
      // 5. POSEIDON (API & Network — Tidal Current & Data Ripples):
      // Flowing sea-cyan wave/ripple rings and surging stream particles representing data/API flow.
      const swayX = Math.round(Math.sin(stepAngle) * 2);
      const surgeY = frame % 4 < 2 ? -1.5 : 0.5;
      const tilt = Math.round(Math.sin(stepAngle) * 2.5);
      setWorkPose(swayX, surgeY, 1.01, 1.02, tilt);

      // Dual concentric expanding sea-cyan tidal ripple rings at feet
      const ripple1 = (frame % 6) / 6;
      const ripple2 = ((frame + 3) % 6) / 6;
      const r1x = 14 + ripple1 * 15;
      const r1y = 6 + ripple1 * 6;
      const r2x = 14 + ripple2 * 15;
      const r2y = 6 + ripple2 * 6;

      underGfx.fillStyle(0x06b6d4, 0.15);
      underGfx.fillEllipse(0, cy, 44, 18);
      underGfx.lineStyle(1.8, 0x38bdf8, 1 - ripple1 * 0.65);
      underGfx.strokeEllipse(0, cy, r1x * 2, r1y * 2);
      underGfx.lineStyle(1.6, 0x22d3ee, 1 - ripple2 * 0.65);
      underGfx.strokeEllipse(0, cy, r2x * 2, r2y * 2);

      // Surging tidal stream arcs & rising data-stream particles
      for (let stream = 0; stream < 2; stream++) {
        const dir = stream === 0 ? 1 : -1;
        overGfx.lineStyle(1.6, stream === 0 ? 0x38bdf8 : 0x06b6d4, 0.88);
        overGfx.beginPath();
        for (let seg = 0; seg <= 6; seg++) {
          const sy = 10 - seg * 5;
          const sx = Math.round(
            dir * Math.sin(stepAngle + seg * 0.7) * (15 + seg * 0.8)
          );
          if (seg === 0) overGfx.moveTo(sx, sy);
          else overGfx.lineTo(sx, sy);
        }
        overGfx.strokePath();
      }

      // 5 surging cyan/foam data packet droplets
      for (let i = 0; i < 5; i++) {
        const pStep = (frame + i * 2) % 12;
        const py = 11 - pStep * 2.6;
        const px = Math.round(Math.cos(stepAngle + i * 1.3) * 18);
        overGfx.fillStyle(i % 2 === 0 ? 0xe0f2fe : 0x38bdf8, 0.95);
        overGfx.fillRect(px - 1.5, Math.round(py) - 1.5, 3, 3);
      }
      return;
    }

    if (godKey === 'hades') {
      // 6. HADES (Systems & Security — Shadow Violet & Warding Runes):
      // Grounded violet/obsidian shadow-pulse ring and sharp ward/security glyphs while auditing or debugging.
      const scanShiftX = frame % 4 === 0 ? -1 : frame % 4 === 2 ? 1 : 0;
      const sentinelY = frame % 3 === 0 ? -1 : 0;
      setWorkPose(scanShiftX, sentinelY, 1.03, 1.0, 0);

      // Grounded obsidian & violet shadow-pulse ward ring at feet
      const wardPulse = frame % 2 === 0 ? 24 : 22;
      underGfx.fillStyle(0x1e1b4b, 0.55);
      underGfx.fillEllipse(0, cy, wardPulse * 2, 19);
      underGfx.lineStyle(2, 0xa855f7, 0.95);
      underGfx.strokeEllipse(0, cy, wardPulse * 2, 19);
      underGfx.lineStyle(1, 0xc084fc, 0.75);
      underGfx.strokeEllipse(0, cy, (wardPulse - 5) * 2, 14);

      // 4 orbiting diamond warding runes around perimeter
      for (let i = 0; i < 4; i++) {
        const a = stepAngle + (i * Math.PI) / 2;
        const rx = Math.round(Math.cos(a) * 20);
        const ry = Math.round(-6 + Math.sin(a) * 9);

        overGfx.fillStyle(0x3b0764, 0.9);
        overGfx.fillRect(rx - 3, ry - 3, 6, 6);
        overGfx.lineStyle(1.4, i % 2 === 0 ? 0xe9d5ff : 0xa855f7, 0.95);
        overGfx.strokeRect(rx - 3, ry - 3, 6, 6);
        overGfx.fillStyle(0xe9d5ff, 1);
        overGfx.fillRect(rx - 1, ry - 1, 2, 2);
      }

      // Sharp vertical violet security-audit scanner bar sweeping across guard zone
      const sweepPositions = [-14, -9, -4, 1, 6, 11, 14, 11, 6, 1, -4, -9];
      const beamX = sweepPositions[frame % sweepPositions.length];
      overGfx.lineStyle(1.5, 0xc084fc, 0.85);
      overGfx.lineBetween(beamX, -20, beamX, 10);
      overGfx.fillStyle(0xe9d5ff, 0.95);
      overGfx.fillRect(beamX - 1.5, -21, 3, 3);
      return;
    }

    // 7. HERMES (Context Intel — Emerald-Gold Wind Stream & Scroll/Mail Pulses):
    // Swift wind-streak gusts, emerald/gold trail particles, and crisp intel-sync pulses while fetching/processing context.
    const runnerX = frame % 4 < 2 ? 1.5 : -1;
    const runnerY = frame % 2 === 0 ? -2.5 : -0.5;
    const runnerAngle = frame % 4 < 2 ? 3 : 1;
    setWorkPose(runnerX, runnerY, 1.02, 1.02, runnerAngle);

    // Emerald-gold slipstream ring at feet
    underGfx.fillStyle(0x10b981, 0.18);
    underGfx.fillEllipse(0, cy, 46, 18);
    underGfx.lineStyle(1.8, 0x34d399, 0.95);
    underGfx.strokeEllipse(0, cy, 46, 18);
    underGfx.lineStyle(1.2, 0xfcd34d, 0.85);
    underGfx.strokeEllipse(0, cy, 34, 13);

    // Swift horizontal wind-streak gusts across Hermes's silhouette
    const windStreaks: Array<{ y: number; len: number; col: number }> = [
      { y: -16, len: 14, col: 0x34d399 },
      { y: -6, len: 18, col: 0xa7f3d0 },
      { y: 4, len: 15, col: 0xfcd34d },
      { y: 11, len: 12, col: 0x10b981 },
    ];
    for (let i = 0; i < windStreaks.length; i++) {
      const ws = windStreaks[i];
      const slide = ((frame * 5 + i * 7) % 24) - 12;
      overGfx.lineStyle(1.5, ws.col, 0.9);
      overGfx.lineBetween(slide - ws.len / 2, ws.y, slide + ws.len / 2, ws.y);
    }

    // 2 orbiting golden scroll / mail-intel packet pulses around Hermes
    for (let m = 0; m < 2; m++) {
      const a = stepAngle + m * Math.PI;
      const mx = Math.round(Math.cos(a) * 20);
      const my = Math.round(-9 + Math.sin(a) * 8);

      // Pixel scroll/mail envelope badge (7x5) with gold border & emerald seal
      overGfx.fillStyle(0x064e3b, 0.95);
      overGfx.fillRect(mx - 3, my - 2, 7, 5);
      overGfx.lineStyle(1.2, 0xfcd34d, 1);
      overGfx.strokeRect(mx - 3, my - 2, 7, 5);
      overGfx.fillStyle(0x34d399, 1);
      overGfx.fillRect(mx - 1, my - 1, 2, 2);
    }
  }

  /**
   * Returns a fresh randomized idle power-flex cooldown inside the 12,000ms – 18,000ms window
   * so multiple idle gods flex organically at staggered intervals.
   */
  private getRandomIdleCooldownMs(): number {
    return Phaser.Math.Between(12000, 18000);
  }

  /**
   * Resets an agent's 12–18 second idle stance/flex timer with a fresh randomized cooldown and immediately
   * cleans up any active 10 FPS stance stepper timers and power flex visuals. Called on spawn, dragstart,
   * drag, dragend, agent_move, arena_reset, and active/working or idle state transitions.
   */
  private resetAgentIdleTimer(agentId: string, now?: number) {
    this.cleanupAgentIdleFlex(agentId);
    const timestamp = now ?? (this.time?.now || 0);
    this.agentIdleFlexMap.set(agentId, {
      idleElapsedMs: 0,
      cooldownMs: this.getRandomIdleCooldownMs(),
      lastFlexAt: timestamp,
      isFlexing: false,
    });
  }

  /**
   * Destroys all temporary flex Graphics, text/shape nodes, 110ms stepper timers, stance tweens, and update listeners
   * for a single agent and restores its container & sprite transform properties (scaleX, scaleY, angle, x, y offsets)
   * and base texture frame 0 to a clean baseline state with zero stuck poses.
   */
  private cleanupAgentIdleFlex(agentId: string) {
    const session = this.activeIdleFlexes.get(agentId);
    if (session) {
      this.activeIdleFlexes.delete(agentId);

      for (const listener of session.updateListeners) {
        this.events.off('update', listener);
      }
      for (const timer of session.timers) {
        if (timer) {
          timer.remove(false);
        }
      }
      for (const tween of session.tweens) {
        if (tween) {
          tween.stop();
          tween.remove();
        }
      }
      for (const gfx of session.graphics) {
        if (gfx && gfx.scene) {
          this.tweens.killTweensOf(gfx);
          gfx.destroy();
        }
      }
      for (const node of session.nodes) {
        if (node && node.scene) {
          this.tweens.killTweensOf(node);
          node.destroy();
        }
      }
      if (session.restoreSprite) {
        session.restoreSprite();
      }
    }

    const container = this.agentContainers.get(agentId);
    if (container && container.scene && container.active) {
      container.setData('flexOffsetX', 0);
      container.setData('flexOffsetY', 0);
      container.setData('flexScaleX', 1);
      container.setData('flexScaleY', 1);
      container.setData('stanceOffsetX', 0);
      container.setData('stanceOffsetY', 0);
      container.setData('stanceScaleX', 1);
      container.setData('stanceScaleY', 1);
      container.setData('stanceAngle', 0);
      container.setData('stanceContainerScaleX', 1);
      container.setData('stanceContainerScaleY', 1);
      container.setData('stanceContainerAngle', 0);
      container.setAngle(0);
      if (!this.draggingAgentIds.has(agentId)) {
        container.setScale(1, 1);
        container.setAlpha(1);
      }
      const sprite = container.getByName(
        'agentSprite'
      ) as Phaser.GameObjects.Sprite | null;
      if (sprite && sprite.scene) {
        if (sprite.anims && sprite.anims.isPlaying) {
          sprite.anims.stop();
        }
        const agentData = this.agentDataMap.get(agentId);
        if (agentData) {
          const baseKey = this.getTextureKeyForAgent(agentData);
          if (this.textures.exists(baseKey) && sprite.texture.key !== baseKey) {
            sprite.setTexture(baseKey, 0);
          }
        }
        sprite.setPosition(0, 0);
        sprite.setScale(1, 1);
        sprite.setAngle(0);
        sprite.setAlpha(1);
        sprite.clearTint();
      }
      const shadow = container.getByName(
        'agentShadow'
      ) as Phaser.GameObjects.Ellipse | null;
      if (shadow && shadow.scene) {
        shadow.setPosition(0, 15);
      }
    }

    const tracker = this.agentIdleFlexMap.get(agentId);
    if (tracker) {
      tracker.isFlexing = false;
    }
  }

  /**
   * Immediately destroys all active flex/stance sessions and resets all idle timers
   * (used on arena_reset, init_arena, and scene create/shutdown).
   */
  private clearAllIdleFlexes() {
    const activeIds = Array.from(this.activeIdleFlexes.keys());
    for (const agentId of activeIds) {
      this.cleanupAgentIdleFlex(agentId);
    }
    this.activeIdleFlexes.clear();
    this.agentIdleFlexMap.clear();
  }

  /**
   * Advances each idle agent's idleElapsedMs and triggers their character-specific
   * 3.0-second (30 frames @ 10 FPS) Idle Stance + Power Flex animation after a randomized
   * 12,000ms–18,000ms cooldown while state === 'idle' and not dragging.
   * Explicitly includes Zeus alongside Athena, Hephaestus, Helios, Poseidon, Hades, and Hermes.
   */
  private updateAgentIdlePowerFlex(time: number, delta: number) {
    const dt = Math.min(Math.max(delta, 0), 100);

    this.agentDataMap.forEach((agent, agentId) => {
      const container = this.agentContainers.get(agentId);
      if (!container || !container.scene || !container.active) return;

      let tracker = this.agentIdleFlexMap.get(agentId);
      if (!tracker) {
        tracker = {
          idleElapsedMs: 0,
          cooldownMs: this.getRandomIdleCooldownMs(),
          lastFlexAt: time,
          isFlexing: false,
        };
        this.agentIdleFlexMap.set(agentId, tracker);
      }

      const stateKey = (agent.state || 'idle').toLowerCase();
      const isDragging = this.draggingAgentIds.has(agentId);
      const isWorkingNow = this.isAgentInActiveWorkState(agentId, agent);

      const isActiveState = isWorkingNow || stateKey === 'moving';

      const isEligibleIdle =
        !isWorkingNow &&
        (stateKey === 'idle' ||
          (agentId === 'agent-zeus' && stateKey === 'orchestrating'));

      if (isDragging || isActiveState || !isEligibleIdle) {
        if (tracker.isFlexing || this.activeIdleFlexes.has(agentId)) {
          this.cleanupAgentIdleFlex(agentId);
          tracker.cooldownMs = this.getRandomIdleCooldownMs();
        } else if (tracker.idleElapsedMs > 0) {
          tracker.cooldownMs = this.getRandomIdleCooldownMs();
        }
        tracker.idleElapsedMs = 0;
        tracker.lastFlexAt = time;
        return;
      }

      if (tracker.isFlexing) {
        return;
      }

      tracker.idleElapsedMs += dt;
      const sinceLastFlex = time - tracker.lastFlexAt;

      if (
        tracker.idleElapsedMs >= tracker.cooldownMs &&
        sinceLastFlex >= tracker.cooldownMs
      ) {
        tracker.idleElapsedMs = 0;
        tracker.lastFlexAt = time;
        tracker.cooldownMs = this.getRandomIdleCooldownMs();
        tracker.isFlexing = true;
        this.triggerIdlePowerFlex(agentId, agent, container);
      }
    });
  }

  /**
   * Runs a 30-frame stepped idle pose-frame sequence at exactly 10 FPS (100ms per discrete frame = 3,000ms total,
   * frameIndex 0 through 29, packed with 3 distinct sequential moves of 10 frames / 1.0s each):
   * - Zeus (0–9 hover-rise + twin orbiting plasma-gold lightning spheres in hands; 10–19 overhead sphere slam + screen-flash ring & downward bolts; 20–29 arms-crossed imperial hover descent + shoulder sparks)
   * - Athena (0–9 tactical guard stance + deploy 3 orbiting cyber-screens RPT/CHAT/LOG; 10–19 carousel rotation + rapid data bar scan & cyan holo-shield grid; 20–29 collapse screens into palm data-sigil + salute/nod & settle)
   * - Hephaestus (0–9 seismic ground stomp + molten fissures & pop-up spectral anvil core; 10–19 dual-swing forge combo: 10–14 overhead hammer slam into 15–19 horizontal backhand molten-spark sweep; 20–29 two-handed ground hammer plant + twin shoulder steam/ember plumes & stand upright)
   * - Helios (0–9 deep crouch into high launch jump & mid-air knee-tuck with hands swept back; 10–19 mid-air spin-flip into wide heroic solar-flare pose lock + radial sun-ray spikes & corona ring; 20–29 weightless solar descent with golden light ribbons & one-knee heroic landing settle)
   * - Poseidon (0–9 stomp tide-ring & raise trident/hand to whip up conical water tornado; 10–19 levitate in vortex eye while steering orbiting water-serpent/wave arcs & high-pressure spray bursts; 20–29 condense water tornado downward into crashing radial tide-wave ring & smooth landing)
   * - Hades (0–9 split into 3 horizontal VHS-glitch slices & sink halfway into obsidian shadow portal; 10–19 rapid blink-teleport between left/right shadow-afterimages with erupting violet rift spikes; 20–29 re-merge from dark-violet rift with spectral cape/aura snap & neutral settle)
   */
  private triggerCharacterIdleStance(
    agentId: string,
    godKey: string,
    container: Phaser.GameObjects.Container,
    session: ActiveIdleFlexSession
  ) {
    const sprite = container.getByName(
      'agentSprite'
    ) as Phaser.GameObjects.Sprite | null;

    // 1. Spritesheet First: If an optional *_anim.png spritesheet animation exists, play it at 10 FPS
    const animKey = `${godKey}_idle_anim`;
    if (sprite && sprite.scene && this.anims.exists(animKey)) {
      sprite.play(animKey, true);
    }

    // 2. Procedural 30-Frame Stepper (frameIndex 0..29 @ 100ms = 10 FPS = 3.0s total)
    interface DiscreteStanceFrame {
      offsetX: number;
      offsetY: number;
      scaleX: number;
      scaleY: number;
      angle: number;
      containerScaleX: number;
      containerScaleY: number;
      containerAngle: number;
    }

    const resolvePoseForFrame = (god: string, f: number): DiscreteStanceFrame => {
      if (f >= 29) {
        return {
          offsetX: 0,
          offsetY: 0,
          scaleX: 1.0,
          scaleY: 1.0,
          angle: 0,
          containerScaleX: 1.0,
          containerScaleY: 1.0,
          containerAngle: 0,
        };
      }

      if (god === 'zeus') {
        // Move 1 (0–9): Heavy hover-rise off the floor while summoning two orbiting plasma-gold lightning spheres
        if (f <= 9) {
          const hoverLifts = [1.5, 0.5, -1.5, -3.5, -5.5, -7.0, -8.0, -9.0, -9.5, -10.0];
          const sway = f % 2 === 0 ? -0.5 : 0.5;
          return {
            offsetX: sway,
            offsetY: hoverLifts[f],
            scaleX: 1.02 + f * 0.005,
            scaleY: 0.98 + f * 0.007,
            angle: sway * 1.6,
            containerScaleX: 1.0 + f * 0.004,
            containerScaleY: 1.0 + f * 0.004,
            containerAngle: 0,
          };
        }
        // Move 2 (10–19): Crosses/slams both spheres together overhead (10–12 slam clash, 13–19 lightning recoil & strike lock)
        if (f <= 19) {
          const m = f - 10; // 0..9
          if (m <= 1) {
            // Inward cross-up windup at apex
            return {
              offsetX: 0,
              offsetY: -11.5 - m,
              scaleX: 0.96,
              scaleY: 1.09,
              angle: m === 0 ? -2.5 : 2.5,
              containerScaleX: 0.99,
              containerScaleY: 1.05,
              containerAngle: 0,
            };
          }
          // Overhead sphere slam & high-voltage lightning discharge recoil
          const jolt = m % 2 === 0 ? -1.5 : 1.5;
          return {
            offsetX: jolt,
            offsetY: -10.5 + (m % 2) * 1.0,
            scaleX: 1.09,
            scaleY: 1.06,
            angle: jolt * 1.8,
            containerScaleX: 1.05,
            containerScaleY: 1.05,
            containerAngle: jolt * 0.6,
          };
        }
        // Move 3 (20–28): Commanding arms-crossed imperial hover descent with shoulder sparks before touching down
        const m3 = f - 20; // 0..8
        const descentY = [-9.0, -8.0, -6.5, -5.0, -3.5, -2.0, -1.0, -0.5, 0][m3];
        const chestBroaden = Math.max(0, (8 - m3) / 8);
        return {
          offsetX: 0,
          offsetY: descentY,
          scaleX: 1.0 + chestBroaden * 0.06,
          scaleY: 1.0 + chestBroaden * 0.03,
          angle: 0,
          containerScaleX: 1.0 + chestBroaden * 0.03,
          containerScaleY: 1.0 + chestBroaden * 0.02,
          containerAngle: 0,
        };
      }

      if (god === 'athena') {
        // Move 1 (0–9): Crisp tactical guard stance step & deploying 3 orbiting cyber-screens (RPT, CHAT, LOG)
        if (f <= 9) {
          const stepX = f <= 2 ? -2.0 : f <= 5 ? 2.5 : 1.5;
          const stepY = f <= 2 ? 1.5 : -1.5;
          return {
            offsetX: stepX,
            offsetY: stepY,
            scaleX: f <= 2 ? 1.04 : 1.02,
            scaleY: f <= 2 ? 0.96 : 1.02,
            angle: stepX * 1.2,
            containerScaleX: 1.01,
            containerScaleY: 1.01,
            containerAngle: stepX * 0.4,
          };
        }
        // Move 2 (10–19): Active carousel swipe rotation & holographic shield grid projection
        if (f <= 19) {
          const m = f - 10; // 0..9
          const swipeX = [-3.0, -1.5, 1.5, 3.5, 2.0, -1.0, -3.0, -1.0, 2.5, 1.5][m];
          return {
            offsetX: swipeX,
            offsetY: -2.0 + (m % 2) * -0.5,
            scaleX: 1.04,
            scaleY: 1.02,
            angle: swipeX * 1.5,
            containerScaleX: 1.02,
            containerScaleY: 1.02,
            containerAngle: swipeX * 0.45,
          };
        }
        // Move 3 (20–28): Collapse screens into palm data-sigil (20–23), sharp salute/nod (24–26), return to neutral (27–28)
        const m3 = f - 20; // 0..8
        if (m3 <= 3) {
          return {
            offsetX: 1.0,
            offsetY: -1.5,
            scaleX: 1.02,
            scaleY: 1.02,
            angle: 2.0,
            containerScaleX: 1.01,
            containerScaleY: 1.01,
            containerAngle: 0.5,
          };
        }
        if (m3 <= 6) {
          // Crisp tactical salute & nod
          const nodY = m3 === 5 ? 1.5 : -1.0;
          return {
            offsetX: 0,
            offsetY: nodY,
            scaleX: 0.99,
            scaleY: m3 === 5 ? 0.97 : 1.04,
            angle: m3 === 5 ? 3.5 : -1.5,
            containerScaleX: 1.0,
            containerScaleY: 1.0,
            containerAngle: 0,
          };
        }
        return {
          offsetX: 0,
          offsetY: 0,
          scaleX: 1.0,
          scaleY: 1.0,
          angle: 0,
          containerScaleX: 1.0,
          containerScaleY: 1.0,
          containerAngle: 0,
        };
      }

      if (god === 'hephaestus') {
        // Move 1 (0–9): Heavy seismic ground stomp that cracks glowing molten fissures & pops spectral anvil core up
        if (f <= 9) {
          if (f <= 2) {
            // High boot lift windup (0–2)
            return {
              offsetX: -1.5,
              offsetY: -2.0 - f * 1.5,
              scaleX: 0.96,
              scaleY: 1.06,
              angle: -4.0 - f,
              containerScaleX: 0.98,
              containerScaleY: 1.02,
              containerAngle: -1.2,
            };
          }
          if (f <= 5) {
            // Seismic boot stomp impact (3–5)
            return {
              offsetX: 0,
              offsetY: f === 3 ? 6.0 : 4.5,
              scaleX: f === 3 ? 1.12 : 1.08,
              scaleY: f === 3 ? 0.86 : 0.90,
              angle: -2.0,
              containerScaleX: 1.04,
              containerScaleY: 0.94,
              containerAngle: -0.6,
            };
          }
          // Anvil core pop-up & stance brace (6–9)
          return {
            offsetX: -1.0,
            offsetY: 1.5 - (f - 6) * 0.5,
            scaleX: 1.04,
            scaleY: 0.97,
            angle: -2.5,
            containerScaleX: 1.01,
            containerScaleY: 0.99,
            containerAngle: -0.5,
          };
        }
        // Move 2 (10–19): Dual-swing forge combo — overhead hammer slam (10–14) into horizontal backhand sweep (15–19)
        if (f <= 19) {
          if (f <= 11) {
            // Overhead hammer windup (10–11)
            const w = f - 9; // 1..2
            return {
              offsetX: -2.5 - w,
              offsetY: -2.5 - w * 1.5,
              scaleX: 0.95,
              scaleY: 1.07,
              angle: -7.0 - w * 2.0,
              containerScaleX: 0.98,
              containerScaleY: 1.03,
              containerAngle: -2.0,
            };
          }
          if (f <= 14) {
            // Overhead hammer slam impact on spectral anvil (12–14)
            return {
              offsetX: 4.5,
              offsetY: f === 12 ? 5.0 : 3.5,
              scaleX: 1.10,
              scaleY: 0.89,
              angle: 9.5,
              containerScaleX: 1.03,
              containerScaleY: 0.95,
              containerAngle: 2.5,
            };
          }
          if (f === 15) {
            // Backhand coil across torso (15)
            return {
              offsetX: 3.0,
              offsetY: 1.0,
              scaleX: 1.05,
              scaleY: 0.96,
              angle: 6.0,
              containerScaleX: 1.02,
              containerScaleY: 0.98,
              containerAngle: 1.5,
            };
          }
          // Horizontal backhand molten-spark sweep from right to left (16–19)
          const sweepStep = f - 16; // 0..3
          const sweepX = [1.0, -3.5, -5.0, -3.0][sweepStep];
          return {
            offsetX: sweepX,
            offsetY: 1.5,
            scaleX: 1.08,
            scaleY: 0.93,
            angle: [-2.0, -8.5, -10.0, -6.0][sweepStep],
            containerScaleX: 1.03,
            containerScaleY: 0.97,
            containerAngle: -2.0,
          };
        }
        // Move 3 (20–28): Plants hammer into ground with both hands (20–25), venting twin shoulder steam/ember plumes, stands upright (26–28)
        const m3 = f - 20; // 0..8
        if (m3 <= 5) {
          const ventPulse = m3 % 2 === 0 ? 0.5 : -0.5;
          return {
            offsetX: 0,
            offsetY: 3.5 + ventPulse,
            scaleX: 1.07 + (m3 % 2) * 0.02,
            scaleY: 0.92 - (m3 % 2) * 0.01,
            angle: 0,
            containerScaleX: 1.03,
            containerScaleY: 0.96,
            containerAngle: 0,
          };
        }
        const rem = 29 - f; // 3..1
        const frac = rem / 4;
        return {
          offsetX: 0,
          offsetY: Math.round(3.0 * frac * 2) / 2,
          scaleX: 1 + 0.04 * frac,
          scaleY: 1 - 0.04 * frac,
          angle: 0,
          containerScaleX: 1.0,
          containerScaleY: 1.0,
          containerAngle: 0,
        };
      }

      if (god === 'helios') {
        // Move 1 (0–9): Deep athletic crouch (0–3) into high launch jump (4–6), pulling into mid-air knee-tuck with hands swept back (7–9)
        if (f <= 9) {
          if (f <= 3) {
            const t = (f + 1) / 4;
            return {
              offsetX: 0,
              offsetY: Math.round(t * 5.0 * 2) / 2,
              scaleX: 1 + t * 0.10,
              scaleY: 1 - t * 0.13,
              angle: -t * 3.0,
              containerScaleX: 1 + t * 0.03,
              containerScaleY: 1 - t * 0.05,
              containerAngle: -t * 0.8,
            };
          }
          if (f <= 6) {
            const jumpStep = f - 3; // 1..3
            const jumpY = [-5.0, -9.5, -13.0][jumpStep - 1];
            return {
              offsetX: 0,
              offsetY: jumpY,
              scaleX: 0.92,
              scaleY: 1.11,
              angle: -4.0,
              containerScaleX: 0.97,
              containerScaleY: 1.04,
              containerAngle: -1.0,
            };
          }
          // Mid-air knee-tuck with both hands swept back (7–9)
          const tuck = f - 7; // 0..2
          return {
            offsetX: -1.5,
            offsetY: -14.0 - tuck * 0.5,
            scaleX: 1.09 + tuck * 0.02,
            scaleY: 0.84 - tuck * 0.01,
            angle: -8.0 - tuck * 2.0,
            containerScaleX: 1.03,
            containerScaleY: 0.92,
            containerAngle: -2.0,
          };
        }
        // Move 2 (10–19): Mid-air spin-flip (10–12) into wide heroic solar-flare pose lock (13–19)
        if (f <= 19) {
          if (f <= 12) {
            // Fast 3-frame aerial spin-flip whip
            const spinIdx = f - 10; // 0..2
            const spinAngles = [-14.0, 14.0, -6.0];
            const flipScaleX = [0.85, -0.88, 0.94][spinIdx];
            return {
              offsetX: spinIdx === 1 ? 1.5 : -1.5,
              offsetY: -15.0,
              scaleX: Math.abs(flipScaleX),
              scaleY: 0.90,
              angle: spinAngles[spinIdx],
              containerScaleX: 0.96,
              containerScaleY: 0.96,
              containerAngle: spinAngles[spinIdx] * 0.35,
            };
          }
          // Wide heroic solar-flare pose lock at apex (13–19)
          const lockStep = f - 13; // 0..6
          return {
            offsetX: 0,
            offsetY: -12.5 + (lockStep % 2) * 0.5,
            scaleX: 1.10,
            scaleY: 1.08,
            angle: lockStep === 0 ? 3.5 : 1.5,
            containerScaleX: 1.06,
            containerScaleY: 1.06,
            containerAngle: 0.8,
          };
        }
        // Move 3 (20–28): Weightless solar descent (20–24) into crisp one-knee heroic landing (25–26) & settle (27–28)
        const m3 = f - 20; // 0..8
        if (m3 <= 4) {
          const descentY = [-10.0, -7.5, -5.0, -2.5, -0.5][m3];
          return {
            offsetX: m3 % 2 === 0 ? 1.0 : -1.0,
            offsetY: descentY,
            scaleX: 0.97,
            scaleY: 1.04,
            angle: m3 % 2 === 0 ? 2.0 : -2.0,
            containerScaleX: 1.01,
            containerScaleY: 1.02,
            containerAngle: 0,
          };
        }
        if (m3 === 5 || m3 === 6) {
          // Crisp one-knee heroic landing compression
          return {
            offsetX: 1.0,
            offsetY: m3 === 5 ? 4.5 : 3.0,
            scaleX: m3 === 5 ? 1.10 : 1.06,
            scaleY: m3 === 5 ? 0.88 : 0.92,
            angle: 3.0,
            containerScaleX: 1.03,
            containerScaleY: 0.95,
            containerAngle: 0.8,
          };
        }
        return {
          offsetX: 0,
          offsetY: m3 === 7 ? 1.0 : 0,
          scaleX: 1.02,
          scaleY: 0.98,
          angle: 0,
          containerScaleX: 1.0,
          containerScaleY: 1.0,
          containerAngle: 0,
        };
      }

      if (god === 'poseidon') {
        // Move 1 (0–9): Stomps tide-ring onto floor (0–3) & raises trident/hand to whip up conical water tornado (4–9)
        if (f <= 9) {
          if (f <= 2) {
            return {
              offsetX: 0,
              offsetY: f === 0 ? -2.0 : 3.5,
              scaleX: f === 0 ? 0.97 : 1.08,
              scaleY: f === 0 ? 1.04 : 0.91,
              angle: f === 0 ? -2.0 : 2.0,
              containerScaleX: 1.02,
              containerScaleY: 0.97,
              containerAngle: 0,
            };
          }
          const rise = (f - 2) / 7; // 1/7 .. 1
          return {
            offsetX: f % 2 === 0 ? -1.0 : 1.0,
            offsetY: Math.round((2.0 - rise * 7.5) * 2) / 2,
            scaleX: 1.02 + rise * 0.03,
            scaleY: 0.98 + rise * 0.05,
            angle: (f % 2 === 0 ? -1 : 1) * 1.8,
            containerScaleX: 1 + rise * 0.03,
            containerScaleY: 1 + rise * 0.03,
            containerAngle: 0,
          };
        }
        // Move 2 (10–19): Levitates inside eye of vortex while steering orbiting water-serpent arcs & spray bursts
        if (f <= 19) {
          const m = f - 10; // 0..9
          const steerDir = Math.floor(m / 2) % 2 === 0 ? 2.0 : -2.0;
          return {
            offsetX: steerDir,
            offsetY: -7.5 + (m % 2) * 1.0,
            scaleX: 1.06,
            scaleY: 1.05,
            angle: steerDir * 1.4,
            containerScaleX: 1.04,
            containerScaleY: 1.04,
            containerAngle: steerDir * 0.4,
          };
        }
        // Move 3 (20–28): Condenses water tornado downward into crashing radial tide-wave ring (20–24) & smooth landing (25–28)
        const m3 = f - 20; // 0..8
        if (m3 <= 3) {
          const slamT = (m3 + 1) / 4;
          return {
            offsetX: 0,
            offsetY: Math.round((-6.0 + slamT * 9.5) * 2) / 2,
            scaleX: 1.0 + slamT * 0.09,
            scaleY: 1.04 - slamT * 0.13,
            angle: 2.0 * slamT,
            containerScaleX: 1.03,
            containerScaleY: 0.96,
            containerAngle: 0,
          };
        }
        const rem = 29 - f; // 5..1
        const frac = rem / 6;
        return {
          offsetX: 0,
          offsetY: Math.round(2.5 * frac * 2) / 2,
          scaleX: 1 + 0.04 * frac,
          scaleY: 1 - 0.04 * frac,
          angle: 0,
          containerScaleX: 1.0,
          containerScaleY: 1.0,
          containerAngle: 0,
        };
      }

      if (god === 'hermes') {
        // Hermes (Frames 0–29 — 3-Move Winged-Dash & Orbiting Golden Scroll Sequence):
        // Move 1 (0–9): Winged-sandal crouch (0–1) into rapid emerald-gold winged dash left-to-right (2–7) while unfurling a golden scroll (8–9)
        if (f <= 9) {
          if (f <= 1) {
            return {
              offsetX: -3.0,
              offsetY: 3.5 + f * 1.5,
              scaleX: 1.08,
              scaleY: 0.89,
              angle: -6.0,
              containerScaleX: 1.03,
              containerScaleY: 0.95,
              containerAngle: -1.5,
            };
          }
          const dashOffsets = [-18, -10, 16, 20, -14, 12, 4, 0];
          const dashAngles = [-12, -8, 13, 14, -10, 9, 4, 0];
          const idx = f - 2; // 0..7
          return {
            offsetX: dashOffsets[idx],
            offsetY: -3.5 - (idx % 2) * 2.0,
            scaleX: 1.05,
            scaleY: 0.96,
            angle: dashAngles[idx],
            containerScaleX: 1.02,
            containerScaleY: 0.99,
            containerAngle: dashAngles[idx] * 0.25,
          };
        }
        // Move 2 (10–19): Winged-helm aerial hover as 3 golden message scrolls orbit around him in a high-speed ring
        if (f <= 19) {
          const m = f - 10; // 0..9
          const bob = m % 2 === 0 ? -9.5 : -8.0;
          const sway = Math.round(Math.sin(m * 0.9) * 3.5);
          return {
            offsetX: sway,
            offsetY: bob,
            scaleX: 1.04,
            scaleY: 1.05,
            angle: sway * 1.1,
            containerScaleX: 1.03,
            containerScaleY: 1.03,
            containerAngle: sway * 0.3,
          };
        }
        // Move 3 (20–28): Seals golden scroll into Caduceus staff with emerald-gold data-beam burst & light winged-sandal landing
        const m3 = f - 20; // 0..8
        if (m3 <= 3) {
          return {
            offsetX: 0,
            offsetY: -6.0 + m3 * 2.0,
            scaleX: 1.06 - m3 * 0.01,
            scaleY: 1.04 - m3 * 0.02,
            angle: 0,
            containerScaleX: 1.03,
            containerScaleY: 1.02,
            containerAngle: 0,
          };
        }
        const rem = 29 - f; // 5..1
        const frac = rem / 6;
        return {
          offsetX: 0,
          offsetY: Math.round(1.5 * frac * 2) / 2,
          scaleX: 1 + 0.02 * frac,
          scaleY: 1 - 0.02 * frac,
          angle: 0,
          containerScaleX: 1.0,
          containerScaleY: 1.0,
          containerAngle: 0,
        };
      }

      // Hades (Frames 0–29 — 3-Move Shadow-Rift Sequence):
      // Move 1 (0–9): Splits into 3 horizontal VHS-glitch slices & sinks halfway into obsidian shadow portal beneath him
      if (f <= 9) {
        const sinkSteps = [0, 1.5, 3.0, 5.0, 7.0, 9.0, 10.5, 11.5, 12.0, 12.5];
        const glitchJitter = f % 2 === 0 ? -2.5 : 2.5;
        return {
          offsetX: glitchJitter,
          offsetY: sinkSteps[f],
          scaleX: 1.04 + (f % 2) * 0.04,
          scaleY: Math.max(0.82, 1.0 - f * 0.02),
          angle: glitchJitter * 1.2,
          containerScaleX: 1.02,
          containerScaleY: Math.max(0.88, 1.0 - f * 0.012),
          containerAngle: 0,
        };
      }
      // Move 2 (10–19): Rapidly blink-teleports between two flanking shadow-afterimages on left & right while violet rift spikes erupt
      if (f <= 19) {
        const m = f - 10; // 0..9
        const blinkPositions = [-15, 15, -14, 14, -16, 16, -13, 13, -15, 0];
        const bx = blinkPositions[m];
        return {
          offsetX: bx,
          offsetY: -2.0 + (m % 2) * 1.0,
          scaleX: 0.94,
          scaleY: 1.07,
          angle: bx > 0 ? 5.5 : bx < 0 ? -5.5 : 0,
          containerScaleX: 0.98,
          containerScaleY: 1.03,
          containerAngle: bx > 0 ? 1.8 : bx < 0 ? -1.8 : 0,
        };
      }
      // Move 3 (20–28): Re-merges from dark-violet rift with sharp spectral cape/aura snap (20–24) & settles back to neutral (25–28)
      const m3 = f - 20; // 0..8
      if (m3 <= 4) {
        const snapProgress = 1 - m3 / 5;
        return {
          offsetX: 0,
          offsetY: -4.5 * snapProgress,
          scaleX: 1.0 + 0.11 * snapProgress,
          scaleY: 1.0 + 0.06 * snapProgress,
          angle: (m3 % 2 === 0 ? 1 : -1) * 2.0 * snapProgress,
          containerScaleX: 1.0 + 0.05 * snapProgress,
          containerScaleY: 1.0 + 0.04 * snapProgress,
          containerAngle: 0,
        };
      }
      return {
        offsetX: 0,
        offsetY: 0,
        scaleX: 1.0,
        scaleY: 1.0,
        angle: 0,
        containerScaleX: 1.0,
        containerScaleY: 1.0,
        containerAngle: 0,
      };
    };

    // Back-layer and front-layer stepped sub-frame graphics drawn at discrete 100ms frames (10 FPS)
    const stanceUnderGfx = this.add.graphics();
    const underIdx = Math.min(3, container.length);
    container.addAt(stanceUnderGfx, underIdx);
    session.graphics.push(stanceUnderGfx);

    const stanceSubFrameGfx = this.add.graphics();
    const overIdx = Math.min(5, container.length);
    container.addAt(stanceSubFrameGfx, overIdx);
    session.graphics.push(stanceSubFrameGfx);

    // Optional compact floating tech display text labels for Athena (stored in session.nodes for instant cleanup)
    let athenaRptText: Phaser.GameObjects.Text | null = null;
    let athenaChatText: Phaser.GameObjects.Text | null = null;
    let athenaLogText: Phaser.GameObjects.Text | null = null;

    if (godKey === 'athena') {
      athenaRptText = this.add
        .text(-29, -20, 'RPT:98%', {
          fontFamily: '"JetBrains Mono", monospace',
          fontSize: '7px',
          color: '#67E8F9',
        })
        .setOrigin(0.5, 0.5)
        .setVisible(false);
      athenaChatText = this.add
        .text(29, -19, 'CHAT>>', {
          fontFamily: '"JetBrains Mono", monospace',
          fontSize: '7px',
          color: '#E0F2FE',
        })
        .setOrigin(0.5, 0.5)
        .setVisible(false);
      athenaLogText = this.add
        .text(27, 4, 'LOG:OK', {
          fontFamily: '"JetBrains Mono", monospace',
          fontSize: '6.5px',
          color: '#22D3EE',
        })
        .setOrigin(0.5, 0.5)
        .setVisible(false);

      container.add([athenaRptText, athenaChatText, athenaLogText]);
      session.nodes.push(athenaRptText, athenaChatText, athenaLogText);
    }

    const drawDiscreteSubFrame = (frameIdx: number, frame: DiscreteStanceFrame) => {
      if (!stanceSubFrameGfx.scene || !stanceUnderGfx.scene) return;
      stanceUnderGfx.clear();
      stanceSubFrameGfx.clear();

      // Frame 29 is neutral frame 0 rest
      if (frameIdx >= 29) {
        if (athenaRptText) athenaRptText.setVisible(false);
        if (athenaChatText) athenaChatText.setVisible(false);
        if (athenaLogText) athenaLogText.setVisible(false);
        return;
      }

      const ox = frame.offsetX;
      const oy = frame.offsetY;

      if (godKey === 'zeus') {
        // =========================================================================
        // ZEUS (Frames 0–29 — 3-Move Storm Sequence):
        // Move 1 (0–9): Heavy hover-rise + summoning two orbiting plasma-gold lightning spheres in hands
        // Move 2 (10–19): Crosses/slams both spheres together overhead -> white-gold flash ring + downward bolts
        // Move 3 (20–28): Arms-crossed imperial hover descent + shoulder sparks crackling
        // =========================================================================
        if (frameIdx <= 9) {
          const t = (frameIdx + 1) / 10;
          const sphereR = 3 + Math.round(t * 2.5);
          const orbitWobble = Math.sin(frameIdx * 1.1) * 2.5;
          const leftHandX = -15 + ox;
          const rightHandX = 15 + ox;
          const handY = -3 + oy - Math.round(t * 8) + orbitWobble;

          // Left & Right Plasma-Gold Lightning Spheres in hands
          for (const sx of [leftHandX, rightHandX]) {
            stanceUnderGfx.fillStyle(0xf59e0b, 0.35 + t * 0.3);
            stanceUnderGfx.fillCircle(sx, handY, sphereR + 3);
            stanceSubFrameGfx.fillStyle(0xfef08a, 0.95);
            stanceSubFrameGfx.fillCircle(sx, handY, sphereR);
            stanceSubFrameGfx.lineStyle(1.6, 0xffffff, 0.98);
            stanceSubFrameGfx.strokeCircle(sx, handY, sphereR + 1);

            // Mini orbiting plasma arc around each hand sphere
            const arcAng = frameIdx * 0.9;
            stanceSubFrameGfx.lineStyle(1.4, 0xfacc15, 0.92);
            stanceSubFrameGfx.beginPath();
            stanceSubFrameGfx.moveTo(
              sx + Math.cos(arcAng) * (sphereR + 3),
              handY + Math.sin(arcAng) * (sphereR + 3)
            );
            stanceSubFrameGfx.lineTo(
              sx + Math.cos(arcAng + 1.4) * (sphereR + 4),
              handY + Math.sin(arcAng + 1.4) * (sphereR + 4)
            );
            stanceSubFrameGfx.strokePath();
          }
        } else if (frameIdx <= 19) {
          // Move 2 (10–19): Overhead sphere slam & lightning storm discharge
          const m = frameIdx - 10; // 0..9
          const apexY = -23 + oy;

          if (m <= 1) {
            // Spheres converging rapidly overhead (frames 10–11)
            const sep = m === 0 ? 7 : 2;
            for (const dir of [-1, 1]) {
              stanceSubFrameGfx.fillStyle(0xfef08a, 1);
              stanceSubFrameGfx.fillCircle(ox + dir * sep, apexY, 5);
              stanceSubFrameGfx.lineStyle(2, 0xffffff, 1);
              stanceSubFrameGfx.strokeCircle(ox + dir * sep, apexY, 6);
            }
          } else {
            // Slammed unified plasma core overhead + raised arms V-silhouette
            const coreR = m === 2 || m === 3 ? 8 : 6;
            stanceUnderGfx.fillStyle(0xfacc15, 0.45);
            stanceUnderGfx.fillCircle(ox, apexY, coreR + 5);
            stanceSubFrameGfx.fillStyle(0xffffff, 1);
            stanceSubFrameGfx.fillCircle(ox, apexY, coreR);
            stanceSubFrameGfx.lineStyle(2.2, 0xfef08a, 1);
            stanceSubFrameGfx.strokeCircle(ox, apexY, coreR + 2);

            // Raised arms holding the slammed lightning core overhead
            stanceSubFrameGfx.lineStyle(2.2, 0xfef08a, 0.96);
            stanceSubFrameGfx.beginPath();
            stanceSubFrameGfx.moveTo(-9 + ox, -9 + oy);
            stanceSubFrameGfx.lineTo(-2 + ox, apexY + 2);
            stanceSubFrameGfx.moveTo(9 + ox, -9 + oy);
            stanceSubFrameGfx.lineTo(2 + ox, apexY + 2);
            stanceSubFrameGfx.strokePath();
          }
        } else {
          // Move 3 (20–28): Commanding arms-crossed imperial hover descent + shoulder sparks
          const m3 = frameIdx - 20; // 0..8
          const fade = Math.max(0.25, (9 - m3) / 9);

          // Crossed golden gauntlets / arms across chest
          stanceSubFrameGfx.lineStyle(2.4, 0xf59e0b, fade);
          stanceSubFrameGfx.beginPath();
          stanceSubFrameGfx.moveTo(-9 + ox, -7 + oy);
          stanceSubFrameGfx.lineTo(7 + ox, -2 + oy);
          stanceSubFrameGfx.moveTo(9 + ox, -7 + oy);
          stanceSubFrameGfx.lineTo(-7 + ox, -2 + oy);
          stanceSubFrameGfx.strokePath();

          // Crackling static sparks off left & right shoulders
          for (const sDir of [-1, 1]) {
            const shX = sDir * 13 + ox;
            const shY = -10 + oy;
            const sparkJitter = ((frameIdx + (sDir > 0 ? 1 : 0)) % 3) - 1;
            stanceSubFrameGfx.fillStyle(0xfef08a, fade);
            stanceSubFrameGfx.fillRect(shX - 2, shY - 1, 4, 2);
            stanceSubFrameGfx.lineStyle(1.5, 0xffffff, fade);
            stanceSubFrameGfx.beginPath();
            stanceSubFrameGfx.moveTo(shX, shY);
            stanceSubFrameGfx.lineTo(shX + sDir * 4, shY - 4 + sparkJitter);
            stanceSubFrameGfx.lineTo(shX + sDir * 7, shY - 2 - sparkJitter);
            stanceSubFrameGfx.strokePath();
          }
        }
      } else if (godKey === 'athena') {
        // =========================================================================
        // ATHENA (Frames 0–29 — 3-Move Tactical Sequence):
        // Move 1 (0–9): Tactical guard stance + deploys 3 orbiting cyber-screens (RPT, CHAT, LOG)
        // Move 2 (10–19): Actively swipes/rotates screens in a carousel + rapid data bars + cyan holo-shield grid
        // Move 3 (20–28): Collapses screens into glowing palm data-sigil, snaps sharp salute/nod & settles
        // =========================================================================
        const visorY = -12 + oy;
        stanceSubFrameGfx.fillStyle(0x67e8f9, 0.98);
        stanceSubFrameGfx.fillRect(-6 + ox, visorY, 12, 2);

        if (frameIdx <= 19) {
          const isDeploying = frameIdx <= 9;
          const openProgress = isDeploying
            ? Math.min(1, (frameIdx + 1) / 6)
            : 1.0;
          const panelAlpha = Phaser.Math.Clamp(openProgress * 0.96, 0.2, 0.96);

          // Carousel angle advances slowly during deploy (0–9) and whips around during carousel swipe (10–19)
          const carouselBaseAngle = isDeploying
            ? frameIdx * 0.12
            : 1.08 + (frameIdx - 9) * 0.58;

          const screenConfigs = [
            { id: 'rpt', baseA: -2.4, w: 26, h: 15, border: 0x22d3ee },
            { id: 'chat', baseA: -0.6, w: 26, h: 15, border: 0x67e8f9 },
            { id: 'log', baseA: 1.2, w: 24, h: 12, border: 0x38bdf8 },
          ];

          for (let sIdx = 0; sIdx < screenConfigs.length; sIdx++) {
            const sc = screenConfigs[sIdx];
            const ang = sc.baseA + carouselBaseAngle;
            const orbitRx = 28 * openProgress;
            const orbitRy = 14 * openProgress;
            const cxScreen = Math.round(Math.cos(ang) * orbitRx);
            const cyScreen = Math.round(-10 + Math.sin(ang) * orbitRy);
            const pw = Math.max(8, Math.round(sc.w * openProgress));
            const ph = Math.max(5, Math.round(sc.h * openProgress));
            const px = cxScreen - Math.floor(pw / 2);
            const py = cyScreen - Math.floor(ph / 2);

            const targetGfx =
              Math.sin(ang) < -0.15 ? stanceUnderGfx : stanceSubFrameGfx;

            targetGfx.fillStyle(0x090d16, panelAlpha * 0.92);
            targetGfx.fillRect(px, py, pw, ph);
            targetGfx.lineStyle(1.2, sc.border, panelAlpha);
            targetGfx.strokeRect(px, py, pw, ph);

            // Rapid-fire data bars & chat lines inside the orbiting screens
            if (openProgress >= 0.6) {
              if (sc.id === 'rpt') {
                for (let b = 0; b < 4; b++) {
                  const bh = 3 + ((frameIdx * 3 + b * 2) % 8);
                  targetGfx.fillStyle(
                    b % 2 === 0 ? 0x67e8f9 : 0x22d3ee,
                    panelAlpha
                  );
                  targetGfx.fillRect(px + 3 + b * 5, py + ph - 2 - bh, 3.5, bh);
                }
              } else if (sc.id === 'chat') {
                const w1 = 10 + ((frameIdx * 4) % 10);
                const w2 = 8 + ((frameIdx * 3 + 5) % 11);
                targetGfx.fillStyle(0x67e8f9, panelAlpha);
                targetGfx.fillRect(px + 3, py + 7, w1, 2);
                targetGfx.fillStyle(0x38bdf8, panelAlpha * 0.85);
                targetGfx.fillRect(px + 3, py + 11, w2, 2);
              } else {
                const scanW = 8 + ((frameIdx * 5) % 12);
                targetGfx.fillStyle(0x22d3ee, panelAlpha);
                targetGfx.fillRect(px + 3, py + ph - 4, scanW, 2);
              }
            }

            // Tether line from visor to screen
            stanceUnderGfx.lineStyle(1.0, 0x22d3ee, panelAlpha * 0.65);
            stanceUnderGfx.beginPath();
            stanceUnderGfx.moveTo(ox, visorY + 1);
            stanceUnderGfx.lineTo(cxScreen, cyScreen);
            stanceUnderGfx.strokePath();

            // Sync text node positions along the orbiting carousel
            const showLabels = openProgress >= 0.75;
            if (sc.id === 'rpt' && athenaRptText) {
              athenaRptText.setVisible(showLabels);
              athenaRptText.setPosition(cxScreen, py + 3.5);
              athenaRptText.setText(
                frameIdx <= 9 ? `RPT:${90 + frameIdx}%` : `SCAN#${frameIdx - 9}`
              );
              athenaRptText.setAlpha(panelAlpha);
            } else if (sc.id === 'chat' && athenaChatText) {
              athenaChatText.setVisible(showLabels);
              athenaChatText.setPosition(cxScreen, py + 4);
              athenaChatText.setText(
                frameIdx % 2 === 0 ? 'CHAT>>' : 'ACK:OK'
              );
              athenaChatText.setAlpha(panelAlpha);
            } else if (sc.id === 'log' && athenaLogText) {
              athenaLogText.setVisible(showLabels);
              athenaLogText.setPosition(cxScreen, py + 4.5);
              athenaLogText.setText(
                frameIdx <= 9 ? 'LOG:OK' : `SWIPE:${frameIdx - 9}`
              );
              athenaLogText.setAlpha(panelAlpha);
            }
          }

          // Move 2 (10–19): Project cyan holographic hexagonal/grid shield in front of Athena
          if (frameIdx >= 10) {
            const shieldAlpha = 0.82 + ((frameIdx % 2) * 0.14);
            const sx = ox;
            const sy = -1 + oy;
            stanceSubFrameGfx.lineStyle(1.8, 0x67e8f9, shieldAlpha);
            stanceSubFrameGfx.beginPath();
            stanceSubFrameGfx.moveTo(sx, sy - 11);
            stanceSubFrameGfx.lineTo(sx + 12, sy - 5);
            stanceSubFrameGfx.lineTo(sx + 12, sy + 6);
            stanceSubFrameGfx.lineTo(sx, sy + 12);
            stanceSubFrameGfx.lineTo(sx - 12, sy + 6);
            stanceSubFrameGfx.lineTo(sx - 12, sy - 5);
            stanceSubFrameGfx.closePath();
            stanceSubFrameGfx.strokePath();

            // Internal holographic shield grid crossbars
            stanceSubFrameGfx.lineStyle(1.0, 0x22d3ee, shieldAlpha * 0.65);
            stanceSubFrameGfx.beginPath();
            stanceSubFrameGfx.moveTo(sx - 11, sy);
            stanceSubFrameGfx.lineTo(sx + 11, sy);
            stanceSubFrameGfx.moveTo(sx, sy - 10);
            stanceSubFrameGfx.lineTo(sx, sy + 11);
            stanceSubFrameGfx.strokePath();
          }
        } else {
          // Move 3 (20–28): Collapse screens into glowing palm data-sigil, snap sharp salute/nod & settle
          if (athenaRptText) athenaRptText.setVisible(false);
          if (athenaChatText) athenaChatText.setVisible(false);
          if (athenaLogText) athenaLogText.setVisible(false);

          const m3 = frameIdx - 20; // 0..8
          const palmX = 12 + ox;
          const palmY = -6 + oy;

          if (m3 <= 3) {
            // Screens collapsing inward along converging vectors into palm data-sigil
            const shrink = 1 - m3 / 4;
            const r = Math.max(3, Math.round(16 * shrink));
            for (let i = 0; i < 3; i++) {
              const a = (i * Math.PI * 2) / 3 + m3 * 0.6;
              const px = palmX + Math.cos(a) * r;
              const py = palmY + Math.sin(a) * r;
              stanceSubFrameGfx.lineStyle(1.4, 0x67e8f9, 0.92);
              stanceSubFrameGfx.strokeRect(px - 3, py - 2, 6, 4);
            }
            stanceSubFrameGfx.fillStyle(0xffffff, 0.98);
            stanceSubFrameGfx.fillCircle(palmX, palmY, 3.5);
          } else if (m3 <= 6) {
            // Glowing diamond data-sigil in palm + sharp tactical salute at visor
            stanceSubFrameGfx.lineStyle(1.8, 0x67e8f9, 0.96);
            stanceSubFrameGfx.beginPath();
            stanceSubFrameGfx.moveTo(palmX, palmY - 6);
            stanceSubFrameGfx.lineTo(palmX + 5, palmY);
            stanceSubFrameGfx.lineTo(palmX, palmY + 6);
            stanceSubFrameGfx.lineTo(palmX - 5, palmY);
            stanceSubFrameGfx.closePath();
            stanceSubFrameGfx.strokePath();

            // Salute arm vector to temple/visor
            stanceSubFrameGfx.lineStyle(2.0, 0xe0f2fe, 0.96);
            stanceSubFrameGfx.beginPath();
            stanceSubFrameGfx.moveTo(8 + ox, -4 + oy);
            stanceSubFrameGfx.lineTo(13 + ox, -9 + oy);
            stanceSubFrameGfx.lineTo(6 + ox, -13 + oy);
            stanceSubFrameGfx.strokePath();
          }
        }
      } else if (godKey === 'hephaestus') {
        // =========================================================================
        // HEPHAESTUS (Frames 0–29 — 3-Move Forge Combo):
        // Move 1 (0–9): Heavy seismic ground stomp cracking molten fissures + popping spectral anvil core up in front
        // Move 2 (10–19): Dual-swing forge combo — overhead hammer slam (10–14) into horizontal backhand sweep (15–19)
        // Move 3 (20–28): Plants hammer into ground with both hands, venting twin shoulder steam/ember plumes
        // =========================================================================
        const anvilX = 14;
        const anvilY = 10;

        // Draw spectral anvil core once popped up (frames 4..19)
        if (frameIdx >= 4 && frameIdx <= 19) {
          const popOffset = frameIdx === 4 ? -3 : frameIdx === 5 ? -1 : 0;
          const ay = anvilY + popOffset;
          stanceSubFrameGfx.fillStyle(0xdc2626, 0.85);
          stanceSubFrameGfx.fillRect(anvilX - 6, ay - 2, 12, 7);
          stanceSubFrameGfx.fillStyle(0xf97316, 0.96);
          stanceSubFrameGfx.fillRect(anvilX - 8, ay - 5, 16, 4);
          stanceSubFrameGfx.lineStyle(1.4, 0xfef08a, 0.95);
          stanceSubFrameGfx.strokeRect(anvilX - 8, ay - 5, 16, 4);
        }

        if (frameIdx <= 9) {
          // Move 1 (0–9): Seismic ground stomp & molten fissures
          if (frameIdx >= 3) {
            const groundY = 15;
            const fissureReach = Math.min(28, 14 + (frameIdx - 2) * 3);
            stanceUnderGfx.lineStyle(2.4, 0xfef08a, 0.96);
            stanceUnderGfx.beginPath();
            stanceUnderGfx.moveTo(-fissureReach, groundY);
            stanceUnderGfx.lineTo(-6, groundY - 2);
            stanceUnderGfx.lineTo(4, groundY + 1);
            stanceUnderGfx.lineTo(fissureReach, groundY - 1);
            stanceUnderGfx.strokePath();

            stanceSubFrameGfx.lineStyle(1.6, 0xf97316, 0.92);
            for (let s = -2; s <= 2; s++) {
              if (s === 0) continue;
              const fx = s * 9;
              stanceSubFrameGfx.fillStyle(0xfef08a, 0.95);
              stanceSubFrameGfx.fillRect(fx - 1.5, groundY - 5, 3, 5);
            }
          }
          // Hammer braced at left flank during stomp
          stanceSubFrameGfx.lineStyle(2.2, 0xf97316, 0.95);
          stanceSubFrameGfx.beginPath();
          stanceSubFrameGfx.moveTo(ox, oy);
          stanceSubFrameGfx.lineTo(-13 + ox, -9 + oy);
          stanceSubFrameGfx.strokePath();
          stanceSubFrameGfx.fillStyle(0xfbbf24, 0.98);
          stanceSubFrameGfx.fillRect(-16 + ox, -12 + oy, 7, 5);
        } else if (frameIdx <= 14) {
          // Move 2A (10–14): Overhead Hammer Slam onto the popped-up spectral anvil
          if (frameIdx <= 11) {
            const w = frameIdx - 9; // 1..2
            const hx = -12 - w * 2;
            const hy = -15 - w * 4;
            stanceSubFrameGfx.lineStyle(2.4, 0xf97316, 0.98);
            stanceSubFrameGfx.beginPath();
            stanceSubFrameGfx.moveTo(ox, oy);
            stanceSubFrameGfx.lineTo(hx + ox, hy + oy);
            stanceSubFrameGfx.strokePath();
            stanceSubFrameGfx.fillStyle(0xffffff, 0.98);
            stanceSubFrameGfx.fillRect(hx + ox - 4, hy + oy - 3, 8, 5);
          } else {
            // Overhead Slam Impact (12–14)
            stanceUnderGfx.lineStyle(2.4, 0xf97316, 0.88);
            stanceUnderGfx.beginPath();
            stanceUnderGfx.moveTo(-12, -22);
            stanceUnderGfx.lineTo(4, -14);
            stanceUnderGfx.lineTo(anvilX, anvilY - 5);
            stanceUnderGfx.strokePath();

            stanceSubFrameGfx.lineStyle(2.4, 0xf97316, 1);
            stanceSubFrameGfx.beginPath();
            stanceSubFrameGfx.moveTo(ox, oy);
            stanceSubFrameGfx.lineTo(anvilX, anvilY - 5);
            stanceSubFrameGfx.strokePath();
            stanceSubFrameGfx.fillStyle(0xfbbf24, 1);
            stanceSubFrameGfx.fillRect(anvilX - 4, anvilY - 8, 8, 5);

            // White-hot anvil impact star
            const starR = frameIdx === 12 ? 9 : 6;
            stanceSubFrameGfx.lineStyle(2.2, 0xffffff, 1);
            stanceSubFrameGfx.beginPath();
            stanceSubFrameGfx.moveTo(anvilX - starR, anvilY - 5);
            stanceSubFrameGfx.lineTo(anvilX + starR, anvilY - 5);
            stanceSubFrameGfx.moveTo(anvilX, anvilY - 5 - starR);
            stanceSubFrameGfx.lineTo(anvilX, anvilY - 5 + starR);
            stanceSubFrameGfx.strokePath();
          }
        } else if (frameIdx <= 19) {
          // Move 2B (15–19): Horizontal Backhand Molten-Spark Sweep across the front
          const sStep = frameIdx - 15; // 0..4
          const sweepXPositions = [16, 8, -4, -16, -21];
          const sweepYPositions = [2, 0, -1, 0, 2];
          const hx = sweepXPositions[sStep] + ox;
          const hy = sweepYPositions[sStep] + oy;

          // Wide horizontal molten-arc cleave trail
          stanceSubFrameGfx.lineStyle(3.0, 0xf97316, 0.94);
          stanceSubFrameGfx.beginPath();
          stanceSubFrameGfx.moveTo(18 + ox, 3 + oy);
          stanceSubFrameGfx.lineTo(2 + ox, -3 + oy);
          stanceSubFrameGfx.lineTo(hx, hy);
          stanceSubFrameGfx.strokePath();

          stanceSubFrameGfx.lineStyle(1.6, 0xfef08a, 0.98);
          stanceSubFrameGfx.beginPath();
          stanceSubFrameGfx.moveTo(16 + ox, 2 + oy);
          stanceSubFrameGfx.lineTo(hx, hy);
          stanceSubFrameGfx.strokePath();

          // Hammer head at leading tip of horizontal sweep
          stanceSubFrameGfx.fillStyle(0xffffff, 0.98);
          stanceSubFrameGfx.fillRect(hx - 4, hy - 3, 8, 5);
        } else {
          // Move 3 (20–28): Plants hammer vertically into ground with both hands + twin shoulder steam/ember plumes
          const m3 = frameIdx - 20; // 0..8
          const fade = m3 >= 6 ? Math.max(0.25, (9 - m3) / 4) : 0.98;

          // Vertical hammer planted center-front (x = 0, head on ground y = 13, pommel at y = -4)
          stanceSubFrameGfx.lineStyle(2.6, 0xd97706, fade);
          stanceSubFrameGfx.beginPath();
          stanceSubFrameGfx.moveTo(ox, -4 + oy);
          stanceSubFrameGfx.lineTo(ox, 13);
          stanceSubFrameGfx.strokePath();
          stanceSubFrameGfx.fillStyle(0xfbbf24, fade);
          stanceSubFrameGfx.fillRect(ox - 5, 10, 10, 5);

          // Twin steam & ember plumes venting upward from left & right shoulders (frames 20–26)
          if (m3 <= 6) {
            for (const dir of [-1, 1]) {
              const shX = dir * 12 + ox;
              const shY = -9 + oy;
              const plumeH = 6 + (m3 % 3) * 4;
              stanceSubFrameGfx.lineStyle(2.2, 0xfef08a, 0.92);
              stanceSubFrameGfx.beginPath();
              stanceSubFrameGfx.moveTo(shX, shY);
              stanceSubFrameGfx.lineTo(shX + dir * 5, shY - plumeH * 0.6);
              stanceSubFrameGfx.lineTo(shX + dir * 9, shY - plumeH);
              stanceSubFrameGfx.strokePath();

              // Rising steam/ember pixel puffs
              stanceSubFrameGfx.fillStyle(
                m3 % 2 === 0 ? 0xf97316 : 0xffffff,
                0.94
              );
              stanceSubFrameGfx.fillRect(
                shX + dir * (4 + (m3 % 3) * 2),
                shY - plumeH - 3,
                3,
                3
              );
            }
          }
        }
      } else if (godKey === 'helios') {
        // =========================================================================
        // HELIOS (Frames 0–29 — 3-Move Aerial Solar Combo):
        // Move 1 (0–9): Deep athletic crouch (0–3) -> high launch jump (4–6) -> mid-air knee-tuck with hands swept back (7–9)
        // Move 2 (10–19): Mid-air spin-flip (10–12) -> wide heroic solar-flare pose lock (13–19)
        // Move 3 (20–28): Controlled weightless solar descent with trailing golden light ribbons (20–24) & one-knee landing (25–28)
        // =========================================================================
        if (frameIdx <= 3) {
          const rx = 28 - frameIdx * 2;
          stanceUnderGfx.lineStyle(1.6, 0xf59e0b, 0.6 + frameIdx * 0.08);
          stanceUnderGfx.strokeEllipse(0, 14, rx, 9);
        } else if (frameIdx <= 6) {
          // High launch jump vertical speed streaks
          stanceUnderGfx.lineStyle(1.8, 0xfde047, 0.95);
          stanceUnderGfx.beginPath();
          stanceUnderGfx.moveTo(-7, 14);
          stanceUnderGfx.lineTo(-7, -2);
          stanceUnderGfx.moveTo(0, 15);
          stanceUnderGfx.lineTo(0, -5);
          stanceUnderGfx.moveTo(7, 14);
          stanceUnderGfx.lineTo(7, -2);
          stanceUnderGfx.strokePath();
        } else if (frameIdx <= 9) {
          // Mid-air knee-tuck & both hands swept back charging solar fists (7–9)
          stanceSubFrameGfx.fillStyle(0xf59e0b, 0.96);
          stanceSubFrameGfx.fillRect(-7 + ox, 1 + oy, 5, 5);
          stanceSubFrameGfx.fillRect(2 + ox, 1 + oy, 5, 5);
          stanceSubFrameGfx.lineStyle(1.6, 0xfef08a, 0.98);
          stanceSubFrameGfx.strokeRect(-7 + ox, 1 + oy, 5, 5);
          stanceSubFrameGfx.strokeRect(2 + ox, 1 + oy, 5, 5);

          const pullBackX = 15;
          stanceSubFrameGfx.lineStyle(2.0, 0xfde047, 0.96);
          stanceSubFrameGfx.beginPath();
          stanceSubFrameGfx.moveTo(-6 + ox, -4 + oy);
          stanceSubFrameGfx.lineTo(-pullBackX + ox, -1 + oy);
          stanceSubFrameGfx.moveTo(6 + ox, -4 + oy);
          stanceSubFrameGfx.lineTo(pullBackX + ox, -1 + oy);
          stanceSubFrameGfx.strokePath();

          stanceSubFrameGfx.fillStyle(0xffffff, 0.98);
          stanceSubFrameGfx.fillCircle(-pullBackX + ox, -1 + oy, 3.5);
          stanceSubFrameGfx.fillCircle(pullBackX + ox, -1 + oy, 3.5);
        } else if (frameIdx <= 12) {
          // Move 2A (10–12): Mid-air 360 spin-flip golden wheel rings
          const spinA = (frameIdx - 10) * 2.1;
          stanceSubFrameGfx.lineStyle(2.4, 0xfef08a, 0.98);
          stanceSubFrameGfx.strokeCircle(ox, oy, 13);
          stanceSubFrameGfx.lineStyle(1.8, 0xf59e0b, 0.92);
          stanceSubFrameGfx.beginPath();
          stanceSubFrameGfx.moveTo(
            ox + Math.cos(spinA) * 15,
            oy + Math.sin(spinA) * 15
          );
          stanceSubFrameGfx.lineTo(
            ox - Math.cos(spinA) * 15,
            oy - Math.sin(spinA) * 15
          );
          stanceSubFrameGfx.strokePath();
        } else if (frameIdx <= 19) {
          // Move 2B (13–19): Wide Heroic Solar-Flare Pose Lock!
          const crownY = -20 + oy;
          stanceSubFrameGfx.fillStyle(0xffffff, 1.0);
          stanceSubFrameGfx.fillRect(-2 + ox, crownY - 5, 4, 4);
          stanceSubFrameGfx.fillStyle(0xfde047, 0.98);
          stanceSubFrameGfx.fillRect(-11 + ox, crownY - 2, 3, 3);
          stanceSubFrameGfx.fillRect(8 + ox, crownY - 2, 3, 3);
          stanceSubFrameGfx.fillRect(-7 + ox, crownY - 4, 3, 3);
          stanceSubFrameGfx.fillRect(4 + ox, crownY - 4, 3, 3);

          // Wide heroic open-arm solar wingspan
          stanceSubFrameGfx.lineStyle(2.4, 0xfef08a, 1.0);
          stanceSubFrameGfx.beginPath();
          stanceSubFrameGfx.moveTo(-19 + ox, -11 + oy);
          stanceSubFrameGfx.lineTo(-7 + ox, -5 + oy);
          stanceSubFrameGfx.moveTo(7 + ox, -5 + oy);
          stanceSubFrameGfx.lineTo(19 + ox, -11 + oy);
          stanceSubFrameGfx.strokePath();
        } else {
          // Move 3 (20–28): Weightless solar descent with trailing golden light ribbons & one-knee heroic landing
          const m3 = frameIdx - 20; // 0..8
          if (m3 <= 4) {
            // Trailing golden light ribbons rising above his shoulders as he floats down
            for (const dir of [-1, 1]) {
              const rx = dir * 11 + ox;
              const wave = ((frameIdx + (dir > 0 ? 1 : 0)) % 2 === 0 ? 3 : -3);
              stanceUnderGfx.lineStyle(2.0, 0xfde047, 0.92);
              stanceUnderGfx.beginPath();
              stanceUnderGfx.moveTo(rx, -6 + oy);
              stanceUnderGfx.lineTo(rx + wave, -16 + oy);
              stanceUnderGfx.lineTo(rx - wave, -26 + oy);
              stanceUnderGfx.strokePath();
            }
          } else {
            // One-knee heroic landing impact ring & planted fist spark on the dais (25–28)
            const fade = Math.max(0.25, (9 - m3) / 4);
            stanceUnderGfx.lineStyle(2.0, 0xfef08a, fade);
            stanceUnderGfx.strokeEllipse(0, 14, 28 + (m3 - 5) * 6, 10);
            stanceSubFrameGfx.fillStyle(0xffffff, fade);
            stanceSubFrameGfx.fillRect(4 + ox, 10 + oy, 4, 4);
          }
        }
      } else if (godKey === 'poseidon') {
        // =========================================================================
        // POSEIDON (Frames 0–29 — 3-Move Abyssal Vortex Sequence):
        // Move 1 (0–9): Stomps tide-ring onto floor & raises trident/hand to whip up conical water tornado
        // Move 2 (10–19): Levitates inside eye of vortex while steering orbiting water-serpent/wave arcs & spray bursts
        // Move 3 (20–28): Condenses entire water tornado downward into crashing radial tide-wave ring at feet & lands
        // =========================================================================
        const isSpinUp = frameIdx <= 9;
        const isLevitate = frameIdx >= 10 && frameIdx <= 19;
        const activeRingCount = isSpinUp
          ? Math.min(4, Math.floor(frameIdx / 2) + 1)
          : isLevitate
          ? 4
          : Math.max(1, 4 - Math.floor((frameIdx - 20) / 2));

        const condenseShiftY =
          frameIdx >= 20 ? Math.min(18, (frameIdx - 19) * 3) : 0;
        const vortexAlpha =
          frameIdx >= 24 ? Math.max(0.2, (29 - frameIdx) / 6) : 0.95;
        const spinPhase = frameIdx * 0.72;

        const vortexRings = [
          { y: 14, rx: 15, ry: 5.5, color: 0x0284c7, width: 1.8 },
          { y: 5 + condenseShiftY * 0.4, rx: 20, ry: 7.0, color: 0x38bdf8, width: 2.0 },
          { y: -5 + condenseShiftY * 0.7, rx: 25, ry: 8.5, color: 0x22d3ee, width: 2.2 },
          { y: -15 + condenseShiftY, rx: 30, ry: 9.5, color: 0x67e8f9, width: 1.8 },
        ];

        for (let r = 0; r < activeRingCount; r++) {
          const ring = vortexRings[r];
          const rot = spinPhase + r * 0.75;

          stanceUnderGfx.lineStyle(ring.width, ring.color, vortexAlpha * 0.85);
          stanceUnderGfx.beginPath();
          for (let seg = 0; seg <= 6; seg++) {
            const a = Math.PI + (seg / 6) * Math.PI;
            const px = Math.cos(a + rot * 0.25) * ring.rx;
            const py = ring.y + Math.sin(a) * ring.ry;
            if (seg === 0) stanceUnderGfx.moveTo(px, py);
            else stanceUnderGfx.lineTo(px, py);
          }
          stanceUnderGfx.strokePath();

          stanceSubFrameGfx.lineStyle(ring.width, ring.color, vortexAlpha);
          stanceSubFrameGfx.beginPath();
          const startA = ((frameIdx + r) % 2) * 0.22;
          for (let seg = 0; seg <= 5; seg++) {
            const a = startA + (seg / 6) * (Math.PI - 0.3);
            const px = Math.cos(a) * ring.rx;
            const py = ring.y + Math.sin(a) * ring.ry;
            if (seg === 0) stanceSubFrameGfx.moveTo(px, py);
            else stanceSubFrameGfx.lineTo(px, py);
          }
          stanceSubFrameGfx.strokePath();
        }

        // Move 2 (10–19): Orbiting Water-Serpent / Wave Arcs & high-pressure outward spray bursts
        if (isLevitate) {
          for (const dir of [-1, 1]) {
            const serpentX = dir * (26 + ((frameIdx % 3) * 2));
            const serpentY = -8 + oy + (dir > 0 ? 2 : -2);
            stanceSubFrameGfx.lineStyle(2.2, 0x67e8f9, 0.96);
            stanceSubFrameGfx.beginPath();
            stanceSubFrameGfx.moveTo(dir * 14, 6);
            stanceSubFrameGfx.lineTo(serpentX, serpentY + 6);
            stanceSubFrameGfx.lineTo(serpentX + dir * 5, serpentY - 4);
            stanceSubFrameGfx.strokePath();

            // Serpent crest head & high-pressure spray burst pixels
            stanceSubFrameGfx.fillStyle(0xffffff, 0.98);
            stanceSubFrameGfx.fillRect(serpentX + dir * 4 - 2, serpentY - 6, 4, 3);
            stanceSubFrameGfx.fillStyle(0x38bdf8, 0.92);
            stanceSubFrameGfx.fillRect(serpentX + dir * 9, serpentY - 8, 2, 2);
            stanceSubFrameGfx.fillRect(serpentX + dir * 11, serpentY - 3, 2, 2);
          }
        }

        // Move 3 (20–28): Crashing radial tide-wave ring expanding at his feet
        if (frameIdx >= 20) {
          const m3 = frameIdx - 20; // 0..8
          const crashRx = 18 + m3 * 5;
          const crashRy = 7 + m3 * 1.8;
          stanceSubFrameGfx.lineStyle(2.4, 0x67e8f9, vortexAlpha);
          stanceSubFrameGfx.strokeEllipse(0, 14, crashRx * 2, crashRy * 2);
          // Crashing foam teeth around the expanding tide ring
          for (let t = 0; t < 8; t++) {
            const ta = (t * Math.PI) / 4 + m3 * 0.2;
            const fx = Math.cos(ta) * crashRx;
            const fy = 14 + Math.sin(ta) * crashRy;
            stanceSubFrameGfx.fillStyle(0xe0f2fe, vortexAlpha);
            stanceSubFrameGfx.fillRect(fx - 1.5, fy - 3, 3, 4);
          }
        }

        // Commanding Trident in Poseidon's hand
        const tx = -14 + ox;
        const ty = -14 + oy;
        stanceSubFrameGfx.lineStyle(2.0, 0x67e8f9, vortexAlpha);
        stanceSubFrameGfx.beginPath();
        stanceSubFrameGfx.moveTo(tx, ty + 24);
        stanceSubFrameGfx.lineTo(tx, ty - 4);
        stanceSubFrameGfx.moveTo(tx - 4, ty);
        stanceSubFrameGfx.lineTo(tx + 4, ty);
        stanceSubFrameGfx.moveTo(tx - 4, ty);
        stanceSubFrameGfx.lineTo(tx - 4, ty - 4);
        stanceSubFrameGfx.moveTo(tx + 4, ty);
        stanceSubFrameGfx.lineTo(tx + 4, ty - 4);
        stanceSubFrameGfx.strokePath();
      } else if (godKey === 'hermes') {
        // =========================================================================
        // HERMES (Frames 0–29 — 3-Move Winged-Dash & Orbiting Golden Scroll Sequence):
        // Move 1 (0–9): Winged-sandal crouch & rapid emerald-gold afterimage dash while unfurling a golden scroll
        // Move 2 (10–19): Hovers in winged-helm flight as 3 golden/emerald message scrolls orbit around him
        // Move 3 (20–28): Seals golden scroll into Caduceus staff with emerald-gold data-beam burst & light landing
        // =========================================================================
        if (frameIdx <= 9) {
          // Move 1 (0–9): Emerald-gold winged speed streaks, ghost afterimage & unfurling golden scroll
          for (let trail = 1; trail <= 2; trail++) {
            const ghostX = -ox * (0.45 * trail);
            const ghostY = oy;
            stanceUnderGfx.fillStyle(
              trail === 1 ? 0x10b981 : 0xf59e0b,
              0.42 / trail
            );
            stanceUnderGfx.fillRect(ghostX - 9, ghostY - 14, 18, 28);
          }

          // Horizontal winged speed lines
          for (let s = 0; s < 4; s++) {
            const sy = -12 + s * 7 + oy;
            stanceSubFrameGfx.lineStyle(
              1.8,
              s % 2 === 0 ? 0xfef08a : 0x34d399,
              0.92
            );
            stanceSubFrameGfx.lineBetween(ox - 22, sy, ox + 22, sy);
          }

          // Unfurling golden scroll in front of Hermes on frames 6..9
          if (frameIdx >= 6) {
            const scrollW = 10 + (frameIdx - 5) * 2;
            stanceSubFrameGfx.fillStyle(0xfef08a, 0.95);
            stanceSubFrameGfx.fillRect(ox - scrollW / 2, oy - 6, scrollW, 8);
            stanceSubFrameGfx.lineStyle(1.4, 0xd97706, 1);
            stanceSubFrameGfx.strokeRect(ox - scrollW / 2, oy - 6, scrollW, 8);
          }
        } else if (frameIdx <= 19) {
          // Move 2 (10–19): 3 orbiting golden-and-emerald message scrolls in a high-speed ring + winged-sandal sparks
          const m = frameIdx - 10; // 0..9
          const baseOrbit = m * 0.68;
          const orbitRx = 26;
          const orbitRy = 12;

          // Emerald-gold orbital ring path
          stanceUnderGfx.lineStyle(1.5, 0x10b981, 0.65);
          stanceUnderGfx.strokeEllipse(ox, oy - 2, orbitRx * 2, orbitRy * 2);

          for (let i = 0; i < 3; i++) {
            const a = baseOrbit + (i * Math.PI * 2) / 3;
            const sx = Math.round(ox + Math.cos(a) * orbitRx);
            const sy = Math.round(oy - 2 + Math.sin(a) * orbitRy);

            // Golden parchment scroll with emerald SEEN seal & rolled edges
            stanceSubFrameGfx.fillStyle(0xfde047, 0.96);
            stanceSubFrameGfx.fillRect(sx - 6, sy - 4, 12, 8);
            stanceSubFrameGfx.fillStyle(0xd97706, 1);
            stanceSubFrameGfx.fillRect(sx - 7, sy - 5, 2, 10);
            stanceSubFrameGfx.fillRect(sx + 5, sy - 5, 2, 10);
            // Emerald wax/intel seal & micro text lines
            stanceSubFrameGfx.fillStyle(0x10b981, 1);
            stanceSubFrameGfx.fillRect(sx - 1.5, sy - 1.5, 3, 3);
            stanceSubFrameGfx.fillStyle(0x064e3b, 0.9);
            stanceSubFrameGfx.fillRect(sx - 4, sy - 2, 8, 1);
            stanceSubFrameGfx.fillRect(sx - 4, sy + 2, 6, 1);
          }

          // Winged Talaria boot feather sparks
          stanceSubFrameGfx.fillStyle(0xffffff, 0.95);
          stanceSubFrameGfx.fillRect(ox - 11, oy + 12, 4, 2);
          stanceSubFrameGfx.fillRect(ox + 7, oy + 12, 4, 2);
        } else {
          // Move 3 (20–28): Seals golden scroll into Caduceus staff with crisp emerald-gold data-beam burst
          const m3 = frameIdx - 20; // 0..8
          const fade = Math.max(0.2, (9 - m3) / 9);
          const staffX = ox + 12;

          // Vertical Caduceus emerald-gold uplink beam
          stanceUnderGfx.fillStyle(0x10b981, fade * 0.45);
          stanceUnderGfx.fillRect(staffX - 4, -28 + oy, 8, 42);
          stanceSubFrameGfx.lineStyle(2.2, 0xfef08a, fade);
          stanceSubFrameGfx.lineBetween(staffX, -30 + oy, staffX, 14);

          // Caduceus winged crest flash at staff top
          const wingW = 10 + (m3 % 2) * 3;
          stanceSubFrameGfx.lineStyle(2.0, 0xffffff, fade);
          stanceSubFrameGfx.beginPath();
          stanceSubFrameGfx.moveTo(staffX - wingW, -18 + oy);
          stanceSubFrameGfx.lineTo(staffX, -14 + oy);
          stanceSubFrameGfx.lineTo(staffX + wingW, -18 + oy);
          stanceSubFrameGfx.strokePath();
        }
      } else if (godKey === 'hades') {
        // =========================================================================
        // HADES (Frames 0–29 — 3-Move Shadow-Rift Sequence):
        // Move 1 (0–9): Splits into 3 horizontal VHS-glitch slices & sinks halfway into obsidian shadow portal beneath him
        // Move 2 (10–19): Rapidly blink-teleports between two flanking shadow-afterimages on left & right + violet rift spikes
        // Move 3 (20–28): Re-merges from dark-violet rift with sharp spectral cape/aura snap & settles
        // =========================================================================
        if (frameIdx <= 9) {
          // Obsidian shadow portal opening on the floor beneath Hades
          const portalRx = 14 + frameIdx * 2.2;
          const portalRy = 5 + frameIdx * 0.7;
          stanceUnderGfx.fillStyle(0x05080f, 0.95);
          stanceUnderGfx.fillEllipse(0, 14, portalRx * 2, portalRy * 2);
          stanceUnderGfx.lineStyle(2.0, 0x9333ea, 0.96);
          stanceUnderGfx.strokeEllipse(0, 14, portalRx * 2, portalRy * 2);

          // 3 distinct horizontal VHS-glitch slices shearing left/right across Hades's body as he sinks
          const sliceOffsets = [
            (frameIdx % 2 === 0 ? -1 : 1) * (4 + Math.floor(frameIdx / 2)),
            (frameIdx % 2 === 0 ? 1 : -1) * (6 + Math.floor(frameIdx / 2)),
            (frameIdx % 2 === 0 ? -1 : 1) * (5 + Math.floor(frameIdx / 2)),
          ];
          const sliceYs = [-12 + oy, -3 + oy, 5 + oy];
          for (let s = 0; s < 3; s++) {
            const sx = sliceOffsets[s];
            const sy = sliceYs[s];
            stanceSubFrameGfx.fillStyle(
              s === 1 ? 0xc084fc : 0x7e22ce,
              0.92
            );
            stanceSubFrameGfx.fillRect(sx - 12, sy, 24, 3);
            stanceSubFrameGfx.fillStyle(0xe9d5ff, 0.95);
            stanceSubFrameGfx.fillRect(sx - 12, sy, 6, 1.5);
          }
        } else if (frameIdx <= 19) {
          // Move 2 (10–19): Rapid blink-teleport between two flanking shadow-afterimages at x = -16 and x = +16
          for (const flankX of [-16, 16]) {
            const isCurrentSide =
              (ox < 0 && flankX < 0) || (ox > 0 && flankX > 0);
            const ghostAlpha = isCurrentSide ? 0.45 : 0.92;
            stanceUnderGfx.fillStyle(0x1e1b4b, ghostAlpha * 0.75);
            stanceUnderGfx.fillRect(flankX - 8, -14, 16, 25);
            stanceSubFrameGfx.lineStyle(1.6, 0xa855f7, ghostAlpha);
            stanceSubFrameGfx.strokeRect(flankX - 8, -14, 16, 25);
            // Glowing violet phantom eyes on each flanking shadow-afterimage
            stanceSubFrameGfx.fillStyle(0xe9d5ff, ghostAlpha);
            stanceSubFrameGfx.fillRect(flankX - 4, -10, 3, 2);
            stanceSubFrameGfx.fillRect(flankX + 1, -10, 3, 2);
          }

          // Horizontal blink-warp scanline connecting left & right afterimages
          stanceSubFrameGfx.lineStyle(1.5, 0xd8b4fe, 0.9);
          stanceSubFrameGfx.beginPath();
          stanceSubFrameGfx.moveTo(-20, -4 + ((frameIdx % 3) - 1) * 4);
          stanceSubFrameGfx.lineTo(20, -4 + ((frameIdx % 3) - 1) * 4);
          stanceSubFrameGfx.strokePath();
        } else {
          // Move 3 (20–28): Re-merges from dark-violet rift with a sharp spectral cape/aura wing-snap
          const m3 = frameIdx - 20; // 0..8
          const fade = Math.max(0.2, (9 - m3) / 9);
          const wingSpan = m3 <= 2 ? 22 + m3 * 3 : Math.max(10, 28 - (m3 - 2) * 3);

          stanceUnderGfx.fillStyle(0x3b0764, fade * 0.85);
          stanceUnderGfx.lineStyle(2.0, 0xc084fc, fade);
          stanceUnderGfx.beginPath();
          stanceUnderGfx.moveTo(0, -14 + oy);
          stanceUnderGfx.lineTo(-wingSpan, -6 + oy);
          stanceUnderGfx.lineTo(-wingSpan + 5, 11 + oy);
          stanceUnderGfx.lineTo(0, 6 + oy);
          stanceUnderGfx.lineTo(wingSpan - 5, 11 + oy);
          stanceUnderGfx.lineTo(wingSpan, -6 + oy);
          stanceUnderGfx.closePath();
          stanceUnderGfx.fillPath();
          stanceUnderGfx.strokePath();
        }
      }
    };

    const applyDiscreteFrame = (idx: number) => {
      if (
        !this.isCreated ||
        !container.scene ||
        !container.active ||
        this.draggingAgentIds.has(agentId) ||
        this.activeIdleFlexes.get(agentId) !== session
      ) {
        return;
      }

      const clampedIdx = Math.min(idx, 29);
      const frame = resolvePoseForFrame(godKey, clampedIdx);

      container.setData('stanceOffsetX', frame.offsetX);
      container.setData('stanceOffsetY', frame.offsetY);
      container.setData('stanceScaleX', frame.scaleX);
      container.setData('stanceScaleY', frame.scaleY);
      container.setData('stanceAngle', frame.angle);
      container.setData('stanceContainerScaleX', frame.containerScaleX);
      container.setData('stanceContainerScaleY', frame.containerScaleY);
      container.setData('stanceContainerAngle', frame.containerAngle);

      drawDiscreteSubFrame(clampedIdx, frame);
    };

    // Apply Frame 0 immediately, then step through Frames 1..29 at exactly 100ms intervals (10 FPS = 3,000ms total)
    let stepIndex = 0;
    applyDiscreteFrame(0);

    const frameStepperTimer = this.time.addEvent({
      delay: 100,
      repeat: 28,
      callback: () => {
        stepIndex += 1;
        applyDiscreteFrame(stepIndex);
      },
    });
    session.timers.push(frameStepperTimer);
  }

  /**
   * 30-Frame / 3.0-Second Stepped Idle Power Flex at exactly 10 FPS (100ms per frame, frameIndex 0..29 = 3,000ms total):
   * Maps all 30 discrete frames cleanly across each god's multi-phase VFX choreography with zero dead air
   * or premature cutoff before returning to neutral idle breathing at 3,000ms.
   */
  private triggerIdlePowerFlex(
    agentId: string,
    agent: ArenaAgent,
    container: Phaser.GameObjects.Container
  ) {
    // Guarantee zero leftover flex graphics/timers before starting
    this.cleanupAgentIdleFlex(agentId);

    const tracker = this.agentIdleFlexMap.get(agentId);
    if (tracker) {
      tracker.isFlexing = true;
    }

    const sprite = container.getByName(
      'agentSprite'
    ) as Phaser.GameObjects.Sprite | null;

    const session: ActiveIdleFlexSession = {
      graphics: [],
      nodes: [],
      timers: [],
      tweens: [],
      updateListeners: [],
      restoreSprite: () => {
        if (container.scene && container.active) {
          container.setData('flexOffsetX', 0);
          container.setData('flexOffsetY', 0);
          container.setData('flexScaleX', 1);
          container.setData('flexScaleY', 1);
          container.setData('stanceOffsetX', 0);
          container.setData('stanceOffsetY', 0);
          container.setData('stanceScaleX', 1);
          container.setData('stanceScaleY', 1);
          container.setData('stanceAngle', 0);
          container.setData('stanceContainerScaleX', 1);
          container.setData('stanceContainerScaleY', 1);
          container.setData('stanceContainerAngle', 0);
          container.setAngle(0);
          if (!this.draggingAgentIds.has(agentId)) {
            container.setScale(1, 1);
            container.setAlpha(1);
          }
        }
        if (sprite && sprite.scene) {
          if (sprite.anims && sprite.anims.isPlaying) {
            sprite.anims.stop();
          }
          const baseKey = this.getTextureKeyForAgent(agent);
          if (this.textures.exists(baseKey) && sprite.texture.key !== baseKey) {
            sprite.setTexture(baseKey, 0);
          }
          sprite.setPosition(0, 0);
          sprite.setScale(1, 1);
          sprite.setAngle(0);
          sprite.setAlpha(1);
          sprite.clearTint();
        }
      },
    };
    this.activeIdleFlexes.set(agentId, session);

    const setFlexPose = (
      offsetX: number,
      offsetY: number,
      scaleX = 1,
      scaleY = 1,
      alpha = 1
    ) => {
      if (container.scene && container.active) {
        container.setData('flexOffsetX', offsetX);
        container.setData('flexOffsetY', offsetY);
        container.setData('flexScaleX', scaleX);
        container.setData('flexScaleY', scaleY);
      }
      if (sprite && sprite.scene) {
        sprite.setAlpha(alpha);
      }
    };

    const attachLocalGraphics = (insertIndex: number) => {
      const gfx = this.add.graphics();
      const clampedIdx = Math.min(insertIndex, container.length);
      container.addAt(gfx, clampedIdx);
      session.graphics.push(gfx);
      return gfx;
    };

    const run30FrameVfxStepper = (onFrame: (frameIdx: number) => void) => {
      let currentFrame = 0;
      onFrame(0);

      const vfxTimer = this.time.addEvent({
        delay: 100,
        repeat: 28,
        callback: () => {
          if (
            !this.isCreated ||
            !container.scene ||
            !container.active ||
            this.draggingAgentIds.has(agentId) ||
            this.activeIdleFlexes.get(agentId) !== session
          ) {
            return;
          }
          currentFrame += 1;
          onFrame(currentFrame);
        },
      });
      session.timers.push(vfxTimer);

      const endTimer = this.time.delayedCall(3000, () => {
        if (this.activeIdleFlexes.get(agentId) === session) {
          this.cleanupAgentIdleFlex(agentId);
          const completedTracker = this.agentIdleFlexMap.get(agentId);
          if (completedTracker) {
            completedTracker.idleElapsedMs = 0;
            completedTracker.lastFlexAt = this.time?.now || 0;
            completedTracker.cooldownMs = this.getRandomIdleCooldownMs();
          }
        }
      });
      session.timers.push(endTimer);
    };

    const godKey = this.getTextureKeyForAgent(agent);

    // Trigger the character-specific 10 FPS (30 frames @ 100ms = 3,000ms) physical stance / pose animation
    this.triggerCharacterIdleStance(agentId, godKey, container, session);

    if (godKey === 'zeus') {
      // =========================================================================
      // ZEUS (Orchestrator) — 30 discrete frames @ 100ms (10 FPS = 3,000ms total)
      // Move 1 (0–9): Heavy hover-rise + contracting gold/white static feeder arcs into hand spheres
      // Move 2 (10–19): Overhead sphere slam -> sharp white-gold screen-flash ring & jagged downward lightning bolts striking the dais
      // Move 3 (20–29): Commanding arms-crossed imperial hover descent + shoulder sparks crackling
      // =========================================================================
      const underGfx = attachLocalGraphics(3);
      const overGfx = attachLocalGraphics(5);

      const drawZeusMove1Hover = (step: number) => {
        if (!underGfx.scene || !overGfx.scene) return;
        underGfx.clear();
        overGfx.clear();

        const t = (step + 1) / 10;
        const outerR = Math.round(30 - t * 10);
        const alpha = 0.65 + t * 0.3;

        // Levitation hover rings expanding on the dais floor beneath Zeus
        underGfx.lineStyle(1.8, 0xfacc15, alpha);
        underGfx.strokeEllipse(0, 14, outerR * 1.6, outerR * 0.6);

        // Static feeder arcs drawing upward toward his left & right hands (-15, +15)
        for (let i = 0; i < 6; i++) {
          const a = (i * Math.PI * 2) / 6 + step * 0.45;
          const sx = Math.cos(a) * outerR;
          const sy = Math.sin(a) * outerR * 0.75 + 2;
          const targetX = i % 2 === 0 ? -15 : 15;
          const targetY = -5 - t * 6;
          const mx = (sx + targetX) * 0.5 + (i % 2 === 0 ? -3 : 3);
          const my = (sy + targetY) * 0.5;

          overGfx.lineStyle(1.5, i % 2 === 0 ? 0xfef08a : 0xffffff, alpha);
          overGfx.beginPath();
          overGfx.moveTo(sx, sy);
          overGfx.lineTo(mx, my);
          overGfx.lineTo(targetX, targetY);
          overGfx.strokePath();
        }
      };

      const drawZeusMove2Slam = (m: number) => {
        if (!underGfx.scene || !overGfx.scene) return;
        underGfx.clear();
        overGfx.clear();

        if (m <= 1) {
          // High-tension overhead convergence arcs right before the clash
          overGfx.lineStyle(2.0, 0xffffff, 0.95);
          overGfx.strokeCircle(0, -28, 12 - m * 4);
          return;
        }

        const strikeStep = m - 2; // 0..7
        const pulse = strikeStep % 2 === 0 ? 0.98 : 0.85;

        // Sharp white-gold screen-flash ring expanding from the overhead slam
        const flashR = 22 + strikeStep * 6;
        overGfx.lineStyle(strikeStep <= 2 ? 3.0 : 1.8, 0xffffff, Math.max(0.25, 1 - strikeStep * 0.11));
        overGfx.strokeCircle(0, -24, flashR);

        // Dais strike shock rings at his feet
        underGfx.fillStyle(0xfef08a, pulse * 0.3);
        underGfx.fillEllipse(0, 14, 52 + (strikeStep % 3) * 4, 19);
        underGfx.lineStyle(2.4, 0xffffff, pulse);
        underGfx.strokeEllipse(0, 14, 50 + (strikeStep % 4) * 3, 18);

        // 4 Jagged downward lightning bolts striking the dais around him from overhead (y = -26 down to y = 14)
        const strikeLandingXs = [-24, -12, 12, 24];
        for (let b = 0; b < strikeLandingXs.length; b++) {
          const endX = strikeLandingXs[b] + ((strikeStep + b) % 2 === 0 ? 2 : -2);
          const endY = 13 + (b % 2) * 2;
          const j1 = ((strikeStep + b) % 2 === 0 ? -4 : 4);
          const j2 = ((strikeStep + b) % 2 === 0 ? 5 : -5);

          overGfx.lineStyle(2.8, b % 2 === 0 ? 0xfacc15 : 0xfef08a, 0.98);
          overGfx.beginPath();
          overGfx.moveTo(0, -26);
          overGfx.lineTo(endX * 0.4 + j1, -12);
          overGfx.lineTo(endX * 0.75 + j2, 1);
          overGfx.lineTo(endX, endY);
          overGfx.strokePath();

          overGfx.lineStyle(1.3, 0xffffff, 1);
          overGfx.beginPath();
          overGfx.moveTo(0, -26);
          overGfx.lineTo(endX * 0.4 + j1, -12);
          overGfx.lineTo(endX * 0.75 + j2, 1);
          overGfx.lineTo(endX, endY);
          overGfx.strokePath();

          // Ground strike impact spark on the dais
          overGfx.fillStyle(0xffffff, 1);
          overGfx.fillRect(endX - 2, endY - 2, 4, 4);
        }
      };

      const drawZeusMove3Descent = (m3: number) => {
        if (!underGfx.scene || !overGfx.scene) return;
        underGfx.clear();
        overGfx.clear();

        const frac = (9 - m3) / 9;
        const alpha = frac * 0.88;

        underGfx.lineStyle(1.6, 0xfef08a, alpha * 0.75);
        underGfx.strokeEllipse(0, 14, 34 + m3, 13);

        // Static sparks crackling off his left & right shoulders during imperial descent
        for (const dir of [-1, 1]) {
          const sx = dir * 14;
          const sy = -11 - frac * 7;
          const reach = 7 + (m3 % 3) * 3;
          overGfx.lineStyle(1.8, 0xfef08a, alpha);
          overGfx.beginPath();
          overGfx.moveTo(sx, sy);
          overGfx.lineTo(sx + dir * (reach * 0.6), sy - 4 + (m3 % 2) * 3);
          overGfx.lineTo(sx + dir * reach, sy + 1);
          overGfx.strokePath();

          overGfx.fillStyle(0xffffff, alpha);
          overGfx.fillRect(sx + dir * reach - 1, sy, 2, 2);
        }
      };

      run30FrameVfxStepper((f) => {
        if (f <= 9) {
          // Move 1 (0–9): Heavy hover-rise & orbiting lightning spheres in hands
          setFlexPose(0, -0.5, 1.02, 0.99, 1);
          drawZeusMove1Hover(f);
        } else if (f <= 19) {
          // Move 2 (10–19): Overhead sphere slam + white-gold screen-flash ring & downward lightning strikes
          if ((f === 12 || f === 15) && this.cameras?.main) {
            this.cameras.main.shake(100, 0.0035);
          }
          const jolt = f % 2 === 0 ? -1 : 1;
          setFlexPose(jolt, -1.2, 0.98, 1.04, 1);
          drawZeusMove2Slam(f - 10);
        } else if (f <= 28) {
          // Move 3 (20–28): Arms-crossed imperial hover descent with shoulder sparks
          setFlexPose(0, 0, 1, 1, 1);
          drawZeusMove3Descent(f - 20);
        } else {
          setFlexPose(0, 0, 1, 1, 1);
          underGfx.clear();
          overGfx.clear();
        }
      });
      return;
    }

    if (godKey === 'athena') {
      // =========================================================================
      // ATHENA (Conversational / Chat) — 30 discrete frames @ 100ms (10 FPS = 3,000ms total)
      // Move 1 (0–9): Tactical guard stance + HUD bracket lock-on & 3 screen deployment
      // Move 2 (10–19): Carousel screen swipe rotation + rapid data scan-bars & cyan holo-shield grid
      // Move 3 (20–29): Collapse screens into glowing palm data-sigil, sharp salute/nod & settle
      // =========================================================================
      const gfx = attachLocalGraphics(4);

      const drawAthenaHud = (
        halfW: number,
        halfH: number,
        arm: number,
        scanY: number | null,
        locked: boolean,
        alpha: number
      ) => {
        if (!gfx.scene) return;
        gfx.clear();

        const left = -halfW;
        const right = halfW;
        const top = -halfH - 2;
        const bottom = halfH - 2;

        gfx.lineStyle(locked ? 2.0 : 1.4, locked ? 0x67e8f9 : 0x22d3ee, alpha);
        gfx.beginPath();
        gfx.moveTo(left, top + arm);
        gfx.lineTo(left, top);
        gfx.lineTo(left + arm, top);
        gfx.strokePath();
        gfx.beginPath();
        gfx.moveTo(right - arm, top);
        gfx.lineTo(right, top);
        gfx.lineTo(right, top + arm);
        gfx.strokePath();
        gfx.beginPath();
        gfx.moveTo(right, bottom - arm);
        gfx.lineTo(right, bottom);
        gfx.lineTo(right - arm, bottom);
        gfx.strokePath();
        gfx.beginPath();
        gfx.moveTo(left + arm, bottom);
        gfx.lineTo(left, bottom);
        gfx.lineTo(left, bottom - arm);
        gfx.strokePath();

        gfx.fillStyle(locked ? 0xffffff : 0x22d3ee, alpha);
        gfx.fillRect(left - 1.5, top - 1.5, 3, 3);
        gfx.fillRect(right - 1.5, top - 1.5, 3, 3);
        gfx.fillRect(left - 1.5, bottom - 1.5, 3, 3);
        gfx.fillRect(right - 1.5, bottom - 1.5, 3, 3);

        if (scanY !== null) {
          gfx.fillStyle(0x67e8f9, alpha * 0.92);
          gfx.fillRect(left + 2, scanY, halfW * 2 - 4, 2);
          gfx.fillStyle(0x22d3ee, alpha * 0.55);
          gfx.fillRect(left + 3, scanY - 5, halfW * 2 - 6, 1);
          gfx.fillRect(left + 3, scanY + 6, halfW * 2 - 6, 1);
        }
      };

      run30FrameVfxStepper((f) => {
        if (f <= 9) {
          // Move 1 (0–9): Guard stance & deploying 3 orbiting screens
          const t = f / 9;
          const hw = Math.round(25 - t * 9);
          const hh = Math.round(27 - t * 8);
          setFlexPose(0, 0.5 - t * 0.8, 1.02, 0.98, 0.95);
          drawAthenaHud(hw, hh, 6, f >= 5 ? -12 + (f - 5) * 4 : null, f >= 5, 0.65 + t * 0.33);
        } else if (f <= 19) {
          // Move 2 (10–19): Carousel swipe rotation, rapid scan-bars & holographic shield grid
          const m = f - 10; // 0..9
          const scanPositions = [-14, -7, 0, 7, 12, 5, -2, -9, -13, 0];
          const flickerAlpha = m % 4 === 0 ? 0.68 : 1.0;
          setFlexPose(0, -0.8, 0.99, 1.02, flickerAlpha);
          drawAthenaHud(17, 19, 6, scanPositions[m], true, 0.98);
        } else if (f <= 28) {
          // Move 3 (20–28): Collapse screens into palm data-sigil & salute/nod
          const m3 = f - 20; // 0..8
          const frac = (9 - m3) / 9;
          setFlexPose(0, 0, 1, 1, 1.0);
          if (!gfx.scene) return;
          gfx.clear();
          // Glowing palm sigil pulse ring & crisp tactical salute flash
          const palmX = 12;
          const palmY = -6;
          gfx.lineStyle(1.8, 0x67e8f9, frac * 0.95);
          gfx.strokeCircle(palmX, palmY, 5 + m3 * 1.5);
          if (m3 >= 4 && m3 <= 6) {
            gfx.fillStyle(0xffffff, 0.95);
            gfx.fillRect(4, -15, 6, 2);
          }
        } else {
          setFlexPose(0, 0, 1, 1, 1.0);
          gfx.clear();
        }
      });
      return;
    }

    if (godKey === 'hephaestus') {
      // =========================================================================
      // HEPHAESTUS (Database & Backend) — 30 discrete frames @ 100ms (10 FPS = 3,000ms total)
      // Move 1 (0–9): Heavy seismic ground stomp cracking glowing molten fissures & popping spectral anvil core up
      // Move 2 (10–19): Dual-swing forge combo — overhead hammer slam (10–14) into horizontal backhand molten-spark sweep (15–19)
      // Move 3 (20–29): Plants hammer into ground with both hands, venting twin steam/ember plumes from shoulders
      // =========================================================================
      const baseGfx = attachLocalGraphics(3);
      const sparkGfx = attachLocalGraphics(5);
      const sparkColors = [0xfef08a, 0xfbbf24, 0xf97316, 0xef4444, 0xdc2626];

      const drawMove1SeismicStomp = (f: number) => {
        if (!baseGfx.scene || !sparkGfx.scene) return;
        baseGfx.clear();
        sparkGfx.clear();

        if (f <= 2) {
          // Boot lift charge aura
          const r = 28 - f * 3;
          baseGfx.lineStyle(1.8, 0xf97316, 0.75);
          baseGfx.strokeEllipse(0, 14, r, r * 0.36);
          return;
        }

        // Seismic stomp molten fissure cracks & anvil core pop-up ring (frames 3–9)
        const expand = 1.0 + Math.min(0.4, (f - 2) * 0.08);
        baseGfx.fillStyle(0xdc2626, 0.36);
        baseGfx.fillEllipse(0, 14, 44 * expand, 16 * expand);
        baseGfx.lineStyle(2.6, 0xf97316, 0.96);
        baseGfx.strokeEllipse(0, 14, 44 * expand, 16 * expand);

        // Glowing molten fissure lines radiating across the floor
        for (let i = 0; i < 6; i++) {
          const a = (i * Math.PI) / 3 + 0.25;
          const r1 = 6;
          const r2 = 22 * expand;
          baseGfx.lineStyle(2.0, i % 2 === 0 ? 0xfef08a : 0xf97316, 0.95);
          baseGfx.beginPath();
          baseGfx.moveTo(Math.cos(a) * r1, 14 + Math.sin(a) * (r1 * 0.38));
          baseGfx.lineTo(Math.cos(a) * r2, 14 + Math.sin(a) * (r2 * 0.38));
          baseGfx.strokePath();
        }
      };

      const drawMove2DualForgeCombo = (f: number) => {
        if (!baseGfx.scene || !sparkGfx.scene) return;
        baseGfx.clear();
        sparkGfx.clear();

        if (f <= 14) {
          // Swing 1 (10–14): Overhead Hammer Slam onto spectral anvil at (14, 10)
          const step = Math.max(0, f - 11); // 0..3
          baseGfx.fillStyle(0xf97316, 0.34);
          baseGfx.fillEllipse(0, 14, 44, 16);
          if (f >= 12) {
            baseGfx.lineStyle(2.4, 0xffffff, 0.98);
            baseGfx.strokeCircle(14, 8, 9 + (f - 12) * 4);
            for (let i = 0; i < 8; i++) {
              const sx = 6 + (i - 3) * 4;
              const sy = 8 - (f - 11) * (4 + (i % 3) * 2);
              sparkGfx.fillStyle(sparkColors[i % sparkColors.length], 0.96);
              sparkGfx.fillRect(sx, sy, 3, 3);
            }
          } else {
            baseGfx.lineStyle(1.8, 0xfef08a, 0.88 - step * 0.1);
            baseGfx.strokeEllipse(0, 14, 34, 12);
          }
        } else {
          // Swing 2 (15–19): Horizontal Backhand Molten-Spark Sweep with stepped ember fan
          const sStep = f - 15; // 0..4
          baseGfx.lineStyle(2.4, 0xf97316, 0.95);
          baseGfx.strokeEllipse(0, 2, 48, 16);

          // Fan of 10 stepped molten embers spraying horizontally from right (+20) to left (-26)
          for (let i = 0; i < 10; i++) {
            const ex = 18 - sStep * 8 - i * 2.5;
            const ey = -4 + ((i % 4) - 1.5) * 4;
            sparkGfx.fillStyle(sparkColors[(i + sStep) % sparkColors.length], 0.96);
            sparkGfx.fillRect(Math.round(ex), Math.round(ey), 3, 3);
          }
        }
      };

      const drawMove3GroundPlantVent = (m3: number) => {
        if (!baseGfx.scene || !sparkGfx.scene) return;
        baseGfx.clear();
        sparkGfx.clear();

        const fade = Math.max(0.2, (9 - m3) / 9);
        baseGfx.fillStyle(0xf97316, fade * 0.3);
        baseGfx.fillEllipse(0, 14, 38 + m3 * 2, 14);
        baseGfx.lineStyle(2.0, 0xfef08a, fade);
        baseGfx.strokeEllipse(0, 14, 38 + m3 * 2, 14);

        // Rising shoulder ember ticks accompanying the twin steam plumes
        if (m3 <= 6) {
          for (const dir of [-1, 1]) {
            for (let e = 0; e < 3; e++) {
              const ex = dir * (13 + e * 3 + (m3 % 2) * 2);
              const ey = -14 - m3 * 2.5 - e * 4;
              sparkGfx.fillStyle(e === 0 ? 0xffffff : 0xfef08a, 0.92);
              sparkGfx.fillRect(ex, Math.round(ey), 2.5, 2.5);
            }
          }
        }
      };

      run30FrameVfxStepper((f) => {
        if (f <= 9) {
          // Move 1 (0–9): Heavy seismic ground stomp & anvil core pop-up
          setFlexPose(0, f === 3 || f === 4 ? 1.8 : 0.4, f === 3 ? 1.06 : 1.01, f === 3 ? 0.92 : 0.99, 1);
          drawMove1SeismicStomp(f);
        } else if (f <= 19) {
          // Move 2 (10–19): Dual-swing forge combo (10–14 overhead slam -> 15–19 horizontal backhand sweep)
          setFlexPose(f >= 16 ? -1.5 : 1.0, 0.8, 1.04, 0.96, 1);
          drawMove2DualForgeCombo(f);
        } else if (f <= 28) {
          // Move 3 (20–28): Two-handed ground hammer plant + twin shoulder steam/ember plumes
          setFlexPose(0, 0, 1, 1, 1);
          drawMove3GroundPlantVent(f - 20);
        } else {
          setFlexPose(0, 0, 1, 1, 1);
          baseGfx.clear();
          sparkGfx.clear();
        }
      });
      return;
    }

    if (godKey === 'helios') {
      // =========================================================================
      // HELIOS (Frontend) — 30 discrete frames @ 100ms (10 FPS = 3,000ms total)
      // Move 1 (0–9): Deep crouch into high launch jump & mid-air knee-tuck with hands swept back
      // Move 2 (10–19): Mid-air spin-flip (10–12) into wide heroic solar-flare pose lock (13–19) firing radial sun-ray spikes & blazing corona ring
      // Move 3 (20–29): Controlled weightless solar descent with trailing golden light ribbons & one-knee heroic landing
      // =========================================================================
      const gfx = attachLocalGraphics(4);
      const rayCount = 8;

      const drawHeliosMove1Launch = (f: number) => {
        if (!gfx.scene) return;
        gfx.clear();

        if (f <= 3) {
          const r = 24 - f * 2;
          gfx.lineStyle(1.6, 0xf59e0b, 0.55 + f * 0.1);
          gfx.strokeEllipse(0, 14, r, 8);
        } else if (f <= 6) {
          gfx.lineStyle(1.6, 0xfde047, 0.85 - (f - 4) * 0.2);
          gfx.strokeEllipse(0, 14, 22 + (f - 4) * 5, 9);
        } else {
          // Frames 7–9: Mid-air knee-tuck solar core condensing tightly
          const ringR = 12 - (f - 7) * 2;
          gfx.lineStyle(2.0, 0xfde047, 0.92);
          gfx.strokeCircle(0, -14, ringR);
          gfx.fillStyle(0xfef08a, 0.35);
          gfx.fillCircle(0, -14, ringR - 2);
        }
      };

      const drawHeliosPeak = (
        innerR: number,
        majorReach: number,
        minorReach: number,
        ringR: number,
        angleOffset: number,
        alpha: number,
        showTips: boolean
      ) => {
        if (!gfx.scene) return;
        gfx.clear();

        const cy = -12;
        gfx.fillStyle(0xf59e0b, alpha * 0.24);
        gfx.fillCircle(0, cy, ringR);
        gfx.lineStyle(2.4, 0xfef08a, alpha * 0.98);
        gfx.strokeCircle(0, cy, ringR);

        for (let i = 0; i < rayCount; i++) {
          const isMajor = i % 2 === 0;
          const angle = (i * Math.PI * 2) / rayCount + angleOffset;
          const outerR = isMajor ? majorReach : minorReach;

          const x0 = Math.cos(angle) * innerR;
          const y0 = Math.sin(angle) * innerR * 0.9 + cy;
          const x1 = Math.cos(angle) * outerR;
          const y1 = Math.sin(angle) * outerR * 0.9 + cy;

          const perpX = -Math.sin(angle) * (isMajor ? 2.5 : 1.5);
          const perpY = Math.cos(angle) * (isMajor ? 2.5 : 1.5);

          gfx.fillStyle(isMajor ? 0xfde047 : 0xf59e0b, alpha * 0.94);
          gfx.beginPath();
          gfx.moveTo(x0 + perpX, y0 + perpY);
          gfx.lineTo(x1, y1);
          gfx.lineTo(x0 - perpX, y0 - perpY);
          gfx.closePath();
          gfx.fillPath();

          gfx.lineStyle(isMajor ? 1.8 : 1.2, isMajor ? 0xffffff : 0xfef08a, alpha);
          gfx.beginPath();
          gfx.moveTo(x0, y0);
          gfx.lineTo(x1, y1);
          gfx.strokePath();

          if (showTips) {
            gfx.fillStyle(0xffffff, alpha);
            gfx.fillRect(Math.round(x1) - 1.5, Math.round(y1) - 1.5, 3, 3);
          }
        }
      };

      run30FrameVfxStepper((f) => {
        if (f <= 9) {
          // Move 1 (0–9): Crouch -> launch jump -> mid-air knee-tuck
          setFlexPose(0, f <= 3 ? 0.8 : -1.2, 1.03, 0.94, 1);
          drawHeliosMove1Launch(f);
        } else if (f <= 12) {
          // Move 2A (10–12): Mid-air spin-flip solar wheel flash
          if (!gfx.scene) return;
          gfx.clear();
          gfx.lineStyle(2.4, 0xffffff, 0.95);
          gfx.strokeCircle(0, -15, 16 + (f - 10) * 3);
          setFlexPose(0, -1.5, 0.95, 0.95, 1);
        } else if (f <= 19) {
          // Move 2B (13–19): Wide heroic solar-flare pose lock firing radial sun-ray spikes & blazing corona ring
          const step = f - 13; // 0..6
          const majorReaches = [38, 44, 40, 45, 39, 43, 37];
          const minorReaches = [24, 31, 27, 32, 26, 30, 24];
          const ringRadii = [20, 24, 22, 25, 21, 23, 19];
          setFlexPose(0, -1.4, 1.05, 1.05, 1);
          drawHeliosPeak(
            12,
            majorReaches[step],
            minorReaches[step],
            ringRadii[step],
            (step % 2) * 0.09,
            0.98,
            true
          );
        } else if (f <= 28) {
          // Move 3 (20–28): Weightless solar descent with trailing golden ribbons & one-knee landing settle
          const m3 = f - 20; // 0..8
          const frac = (9 - m3) / 9;
          setFlexPose(0, 0, 1, 1, 1);
          if (!gfx.scene) return;
          gfx.clear();
          if (m3 <= 4) {
            // Trailing golden solar ribbons & floating motes during weightless descent
            gfx.lineStyle(1.6, 0xfef08a, 0.88);
            gfx.strokeCircle(0, -10 + m3 * 2, 15 - m3);
            for (let i = 0; i < 4; i++) {
              const mx = -14 + i * 9;
              const my = -20 + m3 * 2 + (i % 2) * 4;
              gfx.fillStyle(0xfde047, 0.92);
              gfx.fillRect(mx, my, 3, 3);
            }
          } else {
            // Heroic one-knee landing solar shockwave ring on the floor
            gfx.lineStyle(2.0, 0xf59e0b, frac * 0.95);
            gfx.strokeEllipse(0, 14, 34 + (m3 - 4) * 7, 12);
          }
        } else {
          setFlexPose(0, 0, 1, 1, 1);
          gfx.clear();
        }
      });
      return;
    }

    if (godKey === 'poseidon') {
      // =========================================================================
      // POSEIDON (API & Network) — 30 discrete frames @ 100ms (10 FPS = 3,000ms total)
      // Move 1 (0–9): Stomps tide-ring onto floor & raises trident/hand to whip up conical water tornado
      // Move 2 (10–19): Levitates inside eye of vortex while steering orbiting water-serpent/wave arcs & high-pressure spray bursts
      // Move 3 (20–29): Condenses water tornado downward into crashing radial tide-wave ring at feet & lands smoothly
      // =========================================================================
      const gfx = attachLocalGraphics(4);
      const baseY = 14;
      const barPalette = [0x0284c7, 0x38bdf8, 0x22d3ee, 0xbae6fd];

      const drawPoseidonMove1StompTornado = (f: number) => {
        if (!gfx.scene) return;
        gfx.clear();

        // Stomped tide-ring expanding on the floor (frames 0–4) + inward vortex spin-up bars
        const stompRx = f <= 3 ? 16 + f * 7 : 36 - (f - 3) * 2;
        gfx.lineStyle(2.0, 0x38bdf8, 0.92);
        gfx.strokeEllipse(0, baseY, stompRx * 2, 12);

        for (let i = -3; i <= 3; i++) {
          const bx = i * 4 - 1;
          const bh = 3 + Math.min(8, f);
          gfx.fillStyle(0x22d3ee, 0.9);
          gfx.fillRect(bx, baseY - Math.floor(bh / 2), 2.5, bh);
        }
      };

      const drawPoseidonMove2LevitateVortex = (m: number) => {
        if (!gfx.scene) return;
        gfx.clear();

        const barCount = 11;
        const barWidth = 3;
        const barGap = 2;
        const totalWidth = barCount * barWidth + (barCount - 1) * barGap;
        const startX = -Math.floor(totalWidth / 2);
        const centerIdx = Math.floor(barCount / 2);

        gfx.lineStyle(1.6, 0x0284c7, 0.85);
        gfx.strokeEllipse(0, baseY, 44 + (m % 3) * 4, 15);

        for (let i = 0; i < barCount; i++) {
          const distFromCenter = Math.abs(i - centerIdx);
          const phaseVal = Math.abs(Math.cos((distFromCenter - m * 1.1) * 0.9));
          const barH = Math.max(4, Math.round(5 + phaseVal * 13));
          const bx = startX + i * (barWidth + barGap);
          const by = baseY - Math.floor(barH / 2);
          const color = barPalette[(i + m) % barPalette.length];

          gfx.fillStyle(color, 0.95);
          gfx.fillRect(bx, by, barWidth, barH);
        }

        // High-pressure spray bursts firing outward left & right from the vortex eye
        for (const dir of [-1, 1]) {
          const burstX = dir * (24 + (m % 3) * 4);
          gfx.lineStyle(1.8, 0xe0f2fe, 0.95);
          gfx.beginPath();
          gfx.moveTo(dir * 16, -4);
          gfx.lineTo(burstX, -8 - (m % 2) * 3);
          gfx.strokePath();
        }
      };

      const drawPoseidonMove3TideCrash = (m3: number) => {
        if (!gfx.scene) return;
        gfx.clear();

        const fade = Math.max(0.2, (9 - m3) / 9);
        const crashW = 36 + m3 * 8;
        const crashH = 13 + m3 * 2.5;

        gfx.fillStyle(0x0284c7, fade * 0.25);
        gfx.fillEllipse(0, baseY, crashW, crashH);
        gfx.lineStyle(2.4, 0x22d3ee, fade);
        gfx.strokeEllipse(0, baseY, crashW, crashH);
      };

      run30FrameVfxStepper((f) => {
        if (f <= 9) {
          // Move 1 (0–9): Stomp tide-ring & whip up conical water tornado
          setFlexPose(0, f <= 2 ? 1.0 : -0.5, 1.02, 0.98, 1);
          drawPoseidonMove1StompTornado(f);
        } else if (f <= 19) {
          // Move 2 (10–19): Levitate inside vortex eye & steer water-serpent arcs
          setFlexPose(0, -1.2, 0.99, 1.03, 1);
          drawPoseidonMove2LevitateVortex(f - 10);
        } else if (f <= 28) {
          // Move 3 (20–28): Condense water tornado downward into crashing radial tide-wave ring
          setFlexPose(0, 0, 1, 1, 1);
          drawPoseidonMove3TideCrash(f - 20);
        } else {
          setFlexPose(0, 0, 1, 1, 1);
          gfx.clear();
        }
      });
      return;
    }

    // =========================================================================
    // HERMES (Messenger & Context Intel) — 30 discrete frames @ 100ms (10 FPS = 3,000ms total)
    // Move 1 (0–9): Emerald-gold winged sandal dash trails & rising Caduceus courier ring
    // Move 2 (10–19): Twin orbiting golden scrolls / READ-mail context dispatches & telemetry bursts
    // Move 3 (20–29): Caduceus seal pulse & landing shock ring
    // =========================================================================
    if (godKey === 'hermes') {
      const gfx = attachLocalGraphics(5);

      run30FrameVfxStepper((f: number) => {
        if (!gfx.scene) return;
        gfx.clear();

        if (f <= 9) {
          // Move 1 (0–9): Winged sandal dash trails & rising emerald aura ring
          const dashDir = f % 2 === 0 ? -1 : 1;
          setFlexPose(dashDir * 2.5, -1.5, 1.03, 0.98, 1);

          gfx.lineStyle(2, 0x10b981, 0.92);
          gfx.strokeEllipse(0, 13, 36 + f * 2, 12);
          gfx.fillStyle(0xfcd34d, 0.95);
          gfx.fillRect(dashDir * -16 - 4, 8, 8, 2);
          gfx.fillRect(dashDir * -20 - 3, 12, 6, 2);
        } else if (f <= 19) {
          // Move 2 (10–19): Orbiting golden scroll dispatches & emerald telemetry halo
          const m = f - 10;
          setFlexPose(0, -2.5, 1.02, 1.04, 1);
          const angle = (m / 10) * Math.PI * 2;
          const rx = Math.cos(angle) * 26;
          const ry = Math.sin(angle) * 10 - 6;

          gfx.lineStyle(1.8, 0x34d399, 0.9);
          gfx.strokeEllipse(0, -6, 52, 20);

          // Golden scroll icon 1
          gfx.fillStyle(0xfef08a, 0.98);
          gfx.fillRect(rx - 5, ry - 3, 10, 6);
          gfx.lineStyle(1.2, 0xf59e0b, 1);
          gfx.strokeRect(rx - 5, ry - 3, 10, 6);

          // Opposite scroll icon 2
          gfx.fillStyle(0x6ee7b7, 0.95);
          gfx.fillRect(-rx - 4, -ry - 14, 8, 5);
        } else if (f <= 28) {
          // Move 3 (20–28): Caduceus seal pulse & landing shock ring
          const m = f - 20;
          setFlexPose(0, 0, 1, 1, 1);
          const expand = m * 3.5;
          const alpha = Math.max(0.15, 0.95 - m * 0.09);
          gfx.lineStyle(2.2, 0xfcd34d, alpha);
          gfx.strokeEllipse(0, 13, 34 + expand, 12 + expand * 0.32);
          gfx.lineStyle(1.5, 0x10b981, alpha);
          gfx.strokeCircle(0, -18, 10 + m * 1.5);
        } else {
          setFlexPose(0, 0, 1, 1, 1);
          gfx.clear();
        }
      });
      return;
    }

    // =========================================================================
    // HADES (Systems & Security) — 30 discrete frames @ 100ms (10 FPS = 3,000ms total)
    // Move 1 (0–9): Splits into 3 horizontal VHS-glitch slices & sinks halfway into obsidian shadow portal beneath him
    // Move 2 (10–19): Rapidly blink-teleports between two flanking shadow-afterimages on left & right + erupting violet rift spikes
    // Move 3 (20–29): Re-merges from dark-violet rift with sharp spectral cape/aura snap & settles
    // =========================================================================
    const underGfx = attachLocalGraphics(3);
    const overGfx = attachLocalGraphics(5);
    const tearPalette = [0x090d16, 0x3b0764, 0x581c87, 0x7e22ce, 0xa855f7];

    const drawHadesMove1PortalSink = (f: number) => {
      if (!underGfx.scene || !overGfx.scene) return;
      underGfx.clear();
      overGfx.clear();

      const t = (f + 1) / 10;
      const portalW = 28 + f * 3;
      const portalH = 10 + f * 1.2;

      // Obsidian shadow portal opening on the floor
      underGfx.fillStyle(0x05080f, 0.96);
      underGfx.fillEllipse(0, 14, portalW, portalH);
      underGfx.lineStyle(2.2, 0xa855f7, 0.96);
      underGfx.strokeEllipse(0, 14, portalW, portalH);

      // 3 horizontal VHS-glitch slices shearing across his silhouette as he sinks
      const sliceYs = [-11 + f * 0.8, -2 + f * 0.8, 6 + f * 0.6];
      for (let s = 0; s < 3; s++) {
        const dir = (s + f) % 2 === 0 ? 1 : -1;
        const shift = dir * (4 + Math.floor(f / 2));
        overGfx.fillStyle(tearPalette[(s + f) % tearPalette.length], 0.95);
        overGfx.fillRect(shift - 15, sliceYs[s], 30, 3);
        overGfx.fillStyle(0xe9d5ff, 0.95);
        overGfx.fillRect(shift + (dir > 0 ? 10 : -15), sliceYs[s], 5, 1.5);
      }

      setFlexPose(f % 2 === 0 ? -1.5 : 1.5, 1.5 * t, 1.03, 0.94, 0.92 - t * 0.25);
    };

    const drawHadesMove2BlinkRiftSpikes = (m: number) => {
      if (!underGfx.scene || !overGfx.scene) return;
      underGfx.clear();
      overGfx.clear();

      const blinkSide = m % 2 === 0 ? -1 : 1;
      const spikeReach = 22 + (m % 3) * 4;

      // Jagged violet rift spikes erupting upward from the floor around him
      const spikeXs = [-22, -11, 0, 11, 22];
      for (let i = 0; i < spikeXs.length; i++) {
        const sx = spikeXs[i];
        const sh = (i % 2 === 0 ? spikeReach : spikeReach * 0.72) * (i === 2 ? 1.15 : 1);
        underGfx.fillStyle(i % 2 === 0 ? 0x3b0764 : 0x581c87, 0.94);
        underGfx.lineStyle(1.6, 0xc084fc, 0.98);
        underGfx.beginPath();
        underGfx.moveTo(sx - 4, 14);
        underGfx.lineTo(sx + (i % 2 === 0 ? 1 : -1), 14 - sh);
        underGfx.lineTo(sx + 4, 14);
        underGfx.closePath();
        underGfx.fillPath();
        underGfx.strokePath();
      }

      // VHS teleport tear bars snapping between left & right shadow-afterimages
      for (let i = 0; i < 4; i++) {
        const ty = -16 + i * 8;
        const tx = blinkSide * 8 - 18;
        overGfx.fillStyle(i % 2 === 0 ? 0xa855f7 : 0x3b0764, 0.92);
        overGfx.fillRect(tx, ty, 36, 2.5);
      }

      setFlexPose(blinkSide * 2.5, -0.8, 0.96, 1.05, m % 2 === 0 ? 0.58 : 0.78);
    };

    const drawHadesMove3CapeSnap = (m3: number) => {
      if (!underGfx.scene || !overGfx.scene) return;
      underGfx.clear();
      overGfx.clear();

      const frac = (9 - m3) / 9;
      const alpha = frac * 0.92;
      const auraW = m3 <= 2 ? 26 + m3 * 4 : Math.max(10, 34 - (m3 - 2) * 4);

      underGfx.fillStyle(0x3b0764, alpha * 0.65);
      underGfx.lineStyle(2.2, 0xe9d5ff, alpha);
      underGfx.beginPath();
      underGfx.moveTo(0, -22);
      underGfx.lineTo(auraW, -4);
      underGfx.lineTo(0, 16);
      underGfx.lineTo(-auraW, -4);
      underGfx.closePath();
      underGfx.fillPath();
      underGfx.strokePath();

      setFlexPose(0, 0, 1, 1, 1.0);
    };

    run30FrameVfxStepper((f) => {
      if (f <= 9) {
        // Move 1 (0–9): 3 VHS-glitch slices & half-sink into obsidian shadow portal
        drawHadesMove1PortalSink(f);
      } else if (f <= 19) {
        // Move 2 (10–19): Rapid blink-teleport between flanking afterimages + erupting violet rift spikes
        drawHadesMove2BlinkRiftSpikes(f - 10);
      } else if (f <= 28) {
        // Move 3 (20–28): Re-merge from dark-violet rift with sharp spectral cape/aura snap
        drawHadesMove3CapeSnap(f - 20);
      } else {
        setFlexPose(0, 0, 1, 1, 1.0);
        underGfx.clear();
        overGfx.clear();
      }
    });
  }

  /**
   * Advances the 3-5 second simulated task progress bar positioned above each agent's roleTag.
   * When the bar reaches 100%, it clears the bar and snaps the agent's visual state back to 'idle'
   * (unless the agent has been docked to the terminal).
   */
  private updateAgentTaskProgressBars(delta: number, time = 0) {
    const dt = Math.min(Math.max(delta, 4), 100);

    this.agentTaskMap.forEach((taskState, agentId) => {
      const container = this.agentContainers.get(agentId);
      const agent = this.agentDataMap.get(agentId);
      if (!container || !agent) return;

      const taskBarGraphics = container.getByName(
        'taskProgressBar'
      ) as Phaser.GameObjects.Graphics | null;
      if (!taskBarGraphics) return;

      taskBarGraphics.clear();

      if (!taskState.active || agent.state === 'docks') {
        taskState.active = false;
        container.setData('taskProgress01', 0);
        this.cleanupAgentWorkVfx(agentId);
        return;
      }

      taskState.elapsedMs += dt;
      const progress = Phaser.Math.Clamp(
        taskState.elapsedMs / taskState.durationMs,
        0,
        1
      );
      container.setData('taskProgress01', progress);

      if (progress < 1) {
        const phase = (container.getData('breathPhase') as number) || 0;
        const floatBob = Math.sin(time * 0.0042 + phase) * 1.4;
        this.drawPixelTaskProgressBar(
          taskBarGraphics,
          progress,
          taskState.barColorHex,
          time,
          phase,
          floatBob
        );
      } else {
        // Task execution finished: clear bar, stop active working VFX loop, play task success chime, and snap agent state back to 'idle'
        taskState.active = false;
        container.setData('taskProgress01', 0);
        taskBarGraphics.clear();
        this.cleanupAgentWorkVfx(agentId);
        playTaskSuccessSound();

        const idleAgent: ArenaAgent = {
          ...agent,
          state: 'idle',
        };
        this.agentDataMap.set(agentId, idleAgent);
        this.applyAgentStateVisuals(container, 'idle');
        this.resetAgentIdleTimer(agentId);

        if (this.onAgentStateChange) {
          this.onAgentStateChange(agentId, 'idle');
        }
      }
    });

    // For any agent in an active working state without an active timed entry in agentTaskMap,
    // render a continuous live indeterminate shimmer bar so active tasks always display live progress feedback.
    this.agentDataMap.forEach((agent, agentId) => {
      const container = this.agentContainers.get(agentId);
      if (!container) return;

      const taskState = this.agentTaskMap.get(agentId);
      if (taskState && taskState.active) return;

      const taskBarGraphics = container.getByName(
        'taskProgressBar'
      ) as Phaser.GameObjects.Graphics | null;
      if (!taskBarGraphics) return;

      if (this.isAgentInActiveWorkState(agentId, agent)) {
        const phase = (container.getData('breathPhase') as number) || 0;
        const cycle01 =
          (((time * 0.00045 + phase * 0.2) % 1) + 1) % 1;
        const smoothProgress = 0.18 + 0.76 * (0.5 - 0.5 * Math.cos(cycle01 * Math.PI * 2));
        container.setData('taskProgress01', smoothProgress);
        const agentColorNum = Phaser.Display.Color.HexStringToColor(
          agent.color || '#10B981'
        ).color;
        const floatBob = Math.sin(time * 0.0042 + phase) * 1.4;
        taskBarGraphics.clear();
        this.drawPixelTaskProgressBar(
          taskBarGraphics,
          smoothProgress,
          agentColorNum,
          time,
          phase,
          floatBob
        );
      } else {
        container.setData('taskProgress01', 0);
      }
    });
  }

  /**
   * Draws an enhanced live horizontal progress bar directly beneath the floating status badge (y = -58)
   * featuring segmented pixel cells, sub-segment smooth energy fill, scanning shimmer wave, and leading spark.
   */
  private drawPixelTaskProgressBar(
    g: Phaser.GameObjects.Graphics,
    progress: number,
    barColorHex: number,
    time = 0,
    phase = 0,
    floatOffsetY = 0
  ) {
    const barWidth = 52;
    const barHeight = 6;
    const x = -Math.floor(barWidth / 2);
    const y = Math.round((-58 + floatOffsetY) * 2) / 2;

    const pulse01 = (Math.sin(time * 0.009 + phase) + 1) * 0.5;

    // Outer ambient glow halo
    g.fillStyle(barColorHex, 0.12 + pulse01 * 0.14);
    g.fillRect(x - 3, y - 2, barWidth + 6, barHeight + 4);

    // Obsidian track chassis & pulsing border
    g.fillStyle(0x05080f, 0.96);
    g.fillRect(x - 1, y - 1, barWidth + 2, barHeight + 2);
    g.lineStyle(1, barColorHex, 0.55 + pulse01 * 0.4);
    g.strokeRect(x - 1, y - 1, barWidth + 2, barHeight + 2);

    // Inner dark trough
    g.fillStyle(0x0f172a, 0.96);
    g.fillRect(x, y, barWidth, barHeight);

    const clamped = Phaser.Math.Clamp(progress, 0.04, 1);
    const totalSegments = 13;
    const exactSegments = clamped * totalSegments;
    const fullSegments = Math.max(1, Math.floor(exactSegments));
    const segWidth = 3;
    const segGap = 1;

    // Shimmer wave position sweeping left-to-right across filled segments
    const shimmerNorm = (((time * 0.0024 + phase * 0.3) % 1) + 1) % 1;
    const shimmerSegIdx = shimmerNorm * fullSegments;

    for (let i = 0; i < totalSegments; i++) {
      const segX = x + 1 + i * (segWidth + segGap);
      if (i < fullSegments) {
        const distFromShimmer = Math.abs(i - shimmerSegIdx);
        const isShimmerPeak = distFromShimmer < 1.35;
        g.fillStyle(isShimmerPeak ? 0xffffff : barColorHex, isShimmerPeak ? 0.98 : 0.92);
        g.fillRect(segX, y + 1, segWidth, barHeight - 2);

        // Top specular 1px highlight strip
        g.fillStyle(0xffffff, isShimmerPeak ? 0.85 : 0.35);
        g.fillRect(segX, y + 1, segWidth, 1);
      } else {
        // Unfilled subtle grid cell
        g.fillStyle(0x1e293b, 0.65);
        g.fillRect(segX, y + 1, segWidth, barHeight - 2);
      }
    }

    // Leading energy head spark at the frontier of the progress bar
    const headX = x + 1 + Math.min(totalSegments - 1, fullSegments - 1) * (segWidth + segGap) + segWidth - 1;
    g.fillStyle(0xffffff, 0.85 + pulse01 * 0.15);
    g.fillRect(headX, y, 2, barHeight);
  }

  /**
   * Renders and animates the floating status badge (`statusBadgeGfx` + `statusBadgeText`)
   * and synchronizes subtle vertical pulse float on `roleTag` and `nameTag` above each agent.
   * Displays live status icons, pulsing beacon indicators, and live task completion percentages
   * during active specialist tasks (`working`, `coding`, `reviewing`, `orchestrating`).
   */
  private updateAgentFloatingStatusBadges(time: number) {
    this.agentContainers.forEach((container, agentId) => {
      const agent = this.agentDataMap.get(agentId);
      if (!agent || !container.scene || !container.active) return;

      const badgeGfx = container.getByName(
        'statusBadgeGfx'
      ) as Phaser.GameObjects.Graphics | null;
      const badgeText = container.getByName(
        'statusBadgeText'
      ) as Phaser.GameObjects.Text | null;
      const roleTag = container.getByName(
        'roleTag'
      ) as Phaser.GameObjects.Text | null;
      const nameTag = container.getByName(
        'nameTag'
      ) as Phaser.GameObjects.Text | null;

      if (!badgeGfx || !badgeText) return;

      const phase = (container.getData('breathPhase') as number) || 0;
      const isDragging = this.draggingAgentIds.has(agentId);
      const isWorking = this.isAgentInActiveWorkState(agentId, agent);
      const rawStateKey = isDragging
        ? 'moving'
        : ((container.getData('statusState') as string) ||
            agent.state ||
            'idle'
          ).toLowerCase();

      const spec = this.getStateVisualSpec(rawStateKey);
      const agentColorNum = Phaser.Display.Color.HexStringToColor(
        agent.color || '#F59E0B'
      ).color;

      const pulseWave = Math.sin(time * spec.pulseSpeed + phase);
      const pulse01 = (pulseWave + 1) * 0.5;

      // Vertical floating bob (more pronounced during active specialist work)
      const floatSpeed = isWorking ? 0.0042 : 0.0024;
      const floatAmp = isWorking ? 1.4 : 0.65;
      const floatBob = Math.sin(time * floatSpeed + phase) * floatAmp;

      // Synchronize subtle micro-float and scale pulse on roleTag and nameTag
      if (roleTag) {
        roleTag.setPosition(0, Math.round((-46 + floatBob * 0.55) * 2) / 2);
        roleTag.setColor(isWorking ? '#E2E8F0' : '#94A3B8');
      }
      if (nameTag) {
        nameTag.setPosition(0, Math.round((-31 + floatBob * 0.35) * 2) / 2);
        const nameScale = isWorking ? 1 + pulse01 * 0.035 : 1;
        nameTag.setScale(nameScale);
      }

      // Compute live status label and progress percentage
      const taskState = this.agentTaskMap.get(agentId);
      const storedProgress =
        (container.getData('taskProgress01') as number | undefined) ?? 0;
      const hasLiveProgress =
        isWorking && ((taskState && taskState.active) || storedProgress > 0);
      const pct = Phaser.Math.Clamp(
        Math.round(
          (taskState && taskState.active
            ? taskState.elapsedMs / Math.max(1, taskState.durationMs)
            : storedProgress) * 100
        ),
        1,
        99
      );

      let statusLabel = '';
      if (isDragging || rawStateKey === 'moving') {
        statusLabel = `${spec.symbol} REPOSITION`;
      } else if (rawStateKey === 'docks') {
        statusLabel = `${spec.symbol} DOCKED`;
      } else if (isWorking) {
        const stateTitle =
          rawStateKey === 'orchestrating'
            ? 'ORCHESTRATING'
            : rawStateKey === 'coding'
              ? 'CODING'
              : rawStateKey === 'reviewing'
                ? 'REVIEWING'
                : 'WORKING';
        statusLabel = hasLiveProgress
          ? `${spec.symbol} ${stateTitle} · ${pct}%`
          : `${spec.symbol} ${stateTitle}`;
      } else if (rawStateKey === 'orchestrating' && agentId === 'agent-zeus') {
        statusLabel = '⚡ COMMAND READY';
      } else {
        statusLabel = '● STANDBY';
      }

      if (badgeText.text !== statusLabel) {
        badgeText.setText(statusLabel);
      }
      badgeText.setColor(
        isWorking || isDragging || rawStateKey === 'docks'
          ? spec.textHex
          : agentId === 'agent-zeus'
            ? '#FDE047'
            : '#94A3B8'
      );

      // Position badge above the progress bar when actively working (y = -69) or directly above roleTag when idle (y = -61)
      const baseBadgeY = isWorking ? -69 : -61;
      const badgeY = Math.round((baseBadgeY + floatBob) * 2) / 2;

      // Leave 7px on the left inside the badge pill for the live pulsing status beacon dot
      const beaconLeadPx = 5;
      const badgeScale = isWorking ? 1 + pulse01 * 0.04 : 1;
      badgeText.setPosition(beaconLeadPx, badgeY);
      badgeText.setScale(badgeScale);

      const textW = Math.ceil(badgeText.width * badgeScale);
      const textH = Math.ceil(badgeText.height * badgeScale);
      const pillW = Math.max(48, textW + 18);
      const pillH = Math.max(13, textH + 4);
      const pillX = -Math.round(pillW / 2);
      const pillY = Math.round(badgeY - pillH / 2);

      badgeGfx.clear();

      const primaryHex =
        isWorking || isDragging || rawStateKey === 'docks'
          ? spec.ringHex
          : agentColorNum;

      // Outer pulsing aura halo when actively working or dragging
      if (isWorking || isDragging) {
        const haloExpand = 2 + pulse01 * 2.5;
        badgeGfx.fillStyle(primaryHex, 0.1 + pulse01 * 0.14);
        badgeGfx.fillRect(
          pillX - haloExpand,
          pillY - haloExpand * 0.6,
          pillW + haloExpand * 2,
          pillH + haloExpand * 1.2
        );
        badgeGfx.lineStyle(1, spec.accentHex, 0.25 + pulse01 * 0.45);
        badgeGfx.strokeRect(
          pillX - 1.5,
          pillY - 1.5,
          pillW + 3,
          pillH + 3
        );
      }

      // Main obsidian badge plate
      badgeGfx.fillStyle(0x060a12, isWorking ? 0.95 : 0.88);
      badgeGfx.fillRect(pillX, pillY, pillW, pillH);

      // Crisp state-tinted border with smooth alpha pulse
      const borderAlpha = isWorking
        ? 0.65 + pulse01 * 0.35
        : rawStateKey === 'docks'
          ? 0.55 + pulse01 * 0.25
          : 0.35 + pulse01 * 0.2;
      badgeGfx.lineStyle(isWorking ? 1.25 : 1, primaryHex, borderAlpha);
      badgeGfx.strokeRect(pillX, pillY, pillW, pillH);

      // Left & right cyber corner bracket accents during active tasks
      if (isWorking) {
        badgeGfx.fillStyle(spec.accentHex, 0.85 + pulse01 * 0.15);
        badgeGfx.fillRect(pillX, pillY, 2, 2);
        badgeGfx.fillRect(pillX, pillY + pillH - 2, 2, 2);
        badgeGfx.fillRect(pillX + pillW - 2, pillY, 2, 2);
        badgeGfx.fillRect(pillX + pillW - 2, pillY + pillH - 2, 2, 2);
      }

      // Live pulsing status beacon indicator inside the left edge of the badge
      const dotX = pillX + 6;
      const dotY = badgeY;
      if (isWorking || isDragging) {
        // Expanding sonar pulse ring around the beacon dot
        const ringRadius = 2.2 + pulse01 * 2.6;
        badgeGfx.lineStyle(1, primaryHex, (1 - pulse01) * 0.85);
        badgeGfx.strokeCircle(dotX, dotY, ringRadius);

        badgeGfx.fillStyle(primaryHex, 0.95);
        badgeGfx.fillCircle(dotX, dotY, 2.2);
        badgeGfx.fillStyle(0xffffff, 0.75 + pulse01 * 0.25);
        badgeGfx.fillRect(dotX - 0.5, dotY - 0.5, 1, 1);
      } else {
        badgeGfx.fillStyle(
          rawStateKey === 'docks' ? 0x22d3ee : primaryHex,
          0.45 + pulse01 * 0.45
        );
        badgeGfx.fillCircle(dotX, dotY, 1.8);
      }
    });
  }

  /**
   * Starts a 3-5 second simulated work execution timer ('coding' or 'reviewing')
   * and renders the progress bar above the agent's role tag before snapping to 'idle'.
   */
  private startAgentWorkExecution(
    agentId: string,
    workState: AgentState,
    agentColorHex: number
  ) {
    const durationMs = Phaser.Math.Between(3000, 5000);
    this.agentTaskMap.set(agentId, {
      active: true,
      elapsedMs: 0,
      durationMs,
      barColorHex: agentColorHex,
      activeState: workState,
    });
  }

  public isSceneReady(): boolean {
    return this.isCreated;
  }

  private getStateVisualSpec(state: string): StateVisualSpec {
    const key = (state || 'idle').toLowerCase();
    return STATE_VISUAL_CONFIG[key] || STATE_VISUAL_CONFIG.idle;
  }

  private applyAgentStateVisuals(
    container: Phaser.GameObjects.Container,
    state: AgentState | string
  ) {
    const normalizedState = (state || 'idle').toLowerCase();
    container.setData('statusState', normalizedState);

    const statePulseRing = container.getByName(
      'statePulseRing'
    ) as Phaser.GameObjects.Graphics | null;
    if (statePulseRing) {
      const phase = (container.getData('breathPhase') as number) || 0;
      this.drawStatusRingPrimitives(
        statePulseRing,
        normalizedState,
        this.time?.now || 0,
        phase
      );
    }
  }

  private clampCoordinatesToArena(
    relX: number,
    relY: number
  ): { x: number; y: number } {
    const dist = Math.hypot(relX, relY);
    if (dist > MAX_AGENT_RADIUS && dist > 0) {
      const scale = MAX_AGENT_RADIUS / dist;
      return {
        x: Math.round(relX * scale),
        y: Math.round(relY * scale),
      };
    }
    return {
      x: Math.round(relX),
      y: Math.round(relY),
    };
  }

  /**
   * Strict Drag-and-Drop Movement with Terminal Dock Snap:
   * Dropping an agent near the terminal container snaps it into a 'docks' state;
   * dropping it inside the circular arena constrains it to MAX_AGENT_RADIUS.
   */
  private registerDragAndDropListeners() {
    this.input.on(
      'dragstart',
      (
        _pointer: Phaser.Input.Pointer,
        gameObject: Phaser.GameObjects.Container
      ) => {
        const agentId = gameObject.getData('agentId') as string | undefined;
        if (!agentId) return;

        this.draggingAgentIds.add(agentId);
        this.cleanupAgentWorkVfx(agentId);
        this.resetAgentIdleTimer(agentId);
        this.selectedId = agentId;
        this.tweens.killTweensOf(gameObject);
        gameObject.setDepth(20);
        gameObject.setAlpha(1);
        gameObject.setScale(1.08);
        gameObject.setData(
          'wasNearDock',
          this.isNearTerminalDock(gameObject.x, gameObject.y)
        );

        this.applyAgentStateVisuals(gameObject, 'moving');
        this.drawDragOverlayZones(agentId, gameObject.x, gameObject.y);

        this.drawSelectionHighlight();
        if (this.onAgentSelect) {
          this.onAgentSelect(agentId);
        }
      }
    );

    this.input.on(
      'drag',
      (
        _pointer: Phaser.Input.Pointer,
        gameObject: Phaser.GameObjects.Container,
        dragX: number,
        dragY: number
      ) => {
        const agentId = gameObject.getData('agentId') as string | undefined;
        if (!agentId) return;

        if (this.activeIdleFlexes.has(agentId)) {
          this.cleanupAgentIdleFlex(agentId);
        }
        const idleTracker = this.agentIdleFlexMap.get(agentId);
        if (idleTracker) {
          idleTracker.idleElapsedMs = 0;
          idleTracker.lastFlexAt = this.time?.now || 0;
        }

        const wasNearDock = Boolean(gameObject.getData('wasNearDock'));
        const nowNearDock = this.isNearTerminalDock(dragX, dragY);
        if (nowNearDock && !wasNearDock) {
          playDockProximityTick();
        }
        gameObject.setData('wasNearDock', nowNearDock);

        gameObject.setPosition(dragX, dragY);
        this.drawDragOverlayZones(agentId, dragX, dragY);
        this.drawSelectionHighlight();
      }
    );

    this.input.on(
      'dragend',
      (
        _pointer: Phaser.Input.Pointer,
        gameObject: Phaser.GameObjects.Container
      ) => {
        const agentId = gameObject.getData('agentId') as string | undefined;
        if (!agentId) return;

        this.draggingAgentIds.delete(agentId);
        this.activeDragState = null;
        this.resetAgentIdleTimer(agentId);
        this.dragConstraintRing.clear();
        gameObject.setDepth(5);
        gameObject.setScale(1);
        gameObject.setData('wasNearDock', false);

        const existing = this.agentDataMap.get(agentId);
        const shouldDock = this.isNearTerminalDock(gameObject.x, gameObject.y);

        if (existing && shouldDock) {
          // Snap agent into 'docks' state on its dedicated Cyber-Pantheon Throne
          playDockSnapSound();
          const activeTask = this.agentTaskMap.get(agentId);
          if (activeTask) {
            activeTask.active = false;
          }
          this.cleanupAgentWorkVfx(agentId);
          const taskBarGraphics = gameObject.getByName(
            'taskProgressBar'
          ) as Phaser.GameObjects.Graphics | null;
          if (taskBarGraphics) {
            taskBarGraphics.clear();
          }

          const dockedPreview: ArenaAgent = {
            ...existing,
            state: 'docks',
          };
          this.agentDataMap.set(agentId, dockedPreview);

          const slot = this.computeTerminalDockSlot(agentId);
          gameObject.setPosition(slot.screenX, slot.screenY);

          const updatedAgent: ArenaAgent = {
            ...existing,
            state: 'docks',
            x: slot.relX,
            y: slot.relY,
          };
          this.agentDataMap.set(agentId, updatedAgent);
          this.syncDockedAgentPositions();
          this.renderCyberPantheonThrones(this.time?.now || 0);
          this.drawSelectionHighlight();

          this.applyAgentStateVisuals(gameObject, 'docks');
          this.triggerClickRipple(slot.screenX, slot.screenY, 0x22d3ee);

          if (this.onAgentStateChange) {
            this.onAgentStateChange(agentId, 'docks');
          }
          if (this.onAgentDragEnd) {
            this.onAgentDragEnd(updatedAgent);
          }
          return;
        }

        const rawRelX = gameObject.x - this.center.x;
        const rawRelY = gameObject.y - this.center.y;
        const clamped = this.clampCoordinatesToArena(rawRelX, rawRelY);

        const finalScreenX = this.center.x + clamped.x;
        const finalScreenY = this.center.y + clamped.y;

        gameObject.setPosition(finalScreenX, finalScreenY);
        this.drawSelectionHighlight();

        const colorNum = Phaser.Display.Color.HexStringToColor(
          existing?.color || '#F59E0B'
        ).color;

        if (existing) {
          if (existing.state === 'docks') {
            playUndockSound();
          }
          const activeTask = this.agentTaskMap.get(agentId);
          const restoredState: AgentState =
            activeTask && activeTask.active
              ? activeTask.activeState
              : 'idle';

          const updatedAgent: ArenaAgent = {
            ...existing,
            state: restoredState,
            x: clamped.x,
            y: clamped.y,
          };
          this.agentDataMap.set(agentId, updatedAgent);
          this.syncDockedAgentPositions();
          this.renderCyberPantheonThrones(this.time?.now || 0);

          this.applyAgentStateVisuals(gameObject, restoredState);
          this.triggerClickRipple(finalScreenX, finalScreenY, colorNum);

          if (this.onAgentStateChange) {
            this.onAgentStateChange(agentId, restoredState);
          }
          if (this.onAgentDragEnd) {
            this.onAgentDragEnd(updatedAgent);
          }
        }
      }
    );
  }

  /**
   * Resolves the preloaded external texture key ('zeus', 'athena', 'hephaestus',
   * 'helios', 'poseidon', 'hades', 'hermes') for the given agent.
   */
  private getTextureKeyForAgent(agent: ArenaAgent): string {
    const idNorm = (agent.id || '').toLowerCase();
    const nameNorm = (agent.name || '').toLowerCase();
    const colorNorm = (agent.color || '').toLowerCase();

    if (
      idNorm.includes('hermes') ||
      nameNorm.includes('hermes') ||
      colorNorm.includes('10b981') ||
      colorNorm.includes('34d399')
    ) {
      return 'hermes';
    }
    if (
      idNorm.includes('zeus') ||
      nameNorm.includes('zeus') ||
      colorNorm.includes('fef08a') ||
      colorNorm.includes('ffffff')
    ) {
      return 'zeus';
    }
    if (
      idNorm.includes('athena') ||
      nameNorm.includes('athena') ||
      colorNorm.includes('22d3ee') ||
      colorNorm.includes('06b6d4')
    ) {
      return 'athena';
    }
    if (
      idNorm.includes('hades') ||
      nameNorm.includes('hades') ||
      colorNorm.includes('a855f7') ||
      colorNorm.includes('9333ea')
    ) {
      return 'hades';
    }
    if (
      idNorm.includes('helios') ||
      nameNorm.includes('helios') ||
      colorNorm.includes('eab308') ||
      colorNorm.includes('ffd700')
    ) {
      return 'helios';
    }
    if (
      idNorm.includes('poseidon') ||
      nameNorm.includes('poseidon') ||
      colorNorm.includes('38bdf8') ||
      colorNorm.includes('0ea5e9')
    ) {
      return 'poseidon';
    }
    return 'hephaestus';
  }

  /**
   * Renders the static 16-bit Mount Olympus Pantheon Sanctum architectural layers:
   * - Back Layer (depth -10): Deep astral stratosphere (#050811 to #0D1528), pixel star clusters,
   *   constellations, and diagonal celestial god-rays (alpha ~0.05-0.09) descending onto the dais.
   * - Mid Layer (depth -8): Multi-tiered, solid shaded 16-bit Mount Olympus cliffs and marble temple
   *   architecture (#0D1528, #16223D, #1F3054) with warm gold (#F59E0B) and cyan (#38BDF8) edge highlights,
   *   plus grand framing marble colonnades / fluted Greek pillars anchoring the left and right edges of the viewport.
   */
  private renderCyberOlympusStaticLayers() {
    if (!this.skyVoidGraphics || !this.acropolisGraphics) return;

    const width = Math.max(320, this.scale.width || window.innerWidth);
    const height = Math.max(320, this.scale.height || window.innerHeight);
    const { x: cx, y: cy } = this.center;
    const horizonY = Math.round(cy - ARENA_RADIUS * 0.26);
    const astrolabeCy = Math.round(cy - 54);

    // =========================================================================
    // 1. DEEP STRATOSPHERE, CONSTELLATIONS & CELESTIAL GOD-RAYS (depth -10)
    // =========================================================================
    const sky = this.skyVoidGraphics;
    sky.clear();

    // Rich stepped 16-bit stratosphere bands (#050811 zenith -> #0B1224 mid sky -> #131D36 horizon glow -> #090E1C abyss)
    const skyBands: Array<{ ratioStart: number; ratioEnd: number; hex: number }> = [
      { ratioStart: 0.0, ratioEnd: 0.09, hex: 0x050811 },
      { ratioStart: 0.09, ratioEnd: 0.19, hex: 0x070b18 },
      { ratioStart: 0.19, ratioEnd: 0.30, hex: 0x091021 },
      { ratioStart: 0.30, ratioEnd: 0.42, hex: 0x0d1528 },
      { ratioStart: 0.42, ratioEnd: 0.56, hex: 0x131d36 },
      { ratioStart: 0.56, ratioEnd: 0.72, hex: 0x0f182d },
      { ratioStart: 0.72, ratioEnd: 0.86, hex: 0x0b1222 },
      { ratioStart: 0.86, ratioEnd: 1.0, hex: 0x070b16 },
    ];

    for (let i = 0; i < skyBands.length; i++) {
      const band = skyBands[i];
      const y0 = Math.floor(height * band.ratioStart);
      const y1 = Math.ceil(height * band.ratioEnd);
      sky.fillStyle(band.hex, 1);
      sky.fillRect(0, y0, width, y1 - y0 + 1);

      // 16-bit stepped pixel dither transition between sky bands
      if (i > 0) {
        sky.fillStyle(band.hex, 0.85);
        for (let dx = 0; dx < width; dx += 20) {
          sky.fillRect(dx, y0 - 3, 12, 3);
          sky.fillRect(dx + 12, y0 - 6, 6, 3);
        }
      }
    }

    // Layered volumetric celestial glow behind the Mount Olympus Parthenon crest
    const sanctumGlows = [
      { r: ARENA_RADIUS + 290, color: 0x131d36, alpha: 0.55 },
      { r: ARENA_RADIUS + 220, color: 0x1c2b4d, alpha: 0.45 },
      { r: ARENA_RADIUS + 155, color: 0x283c68, alpha: 0.34 },
      { r: ARENA_RADIUS + 95, color: 0xf59e0b, alpha: 0.08 },
    ];
    for (const glow of sanctumGlows) {
      sky.fillStyle(glow.color, glow.alpha);
      sky.fillCircle(cx, horizonY - 10, glow.r);
    }

    // Crisp 16-bit Constellation Vectors & Star Clusters
    const constellations: Array<{
      color: number;
      alpha: number;
      points: Array<[number, number]>;
    }> = [
      {
        color: 0x38bdf8,
        alpha: 0.28,
        points: [
          [0.11, 0.09],
          [0.16, 0.06],
          [0.22, 0.10],
          [0.20, 0.17],
          [0.13, 0.15],
          [0.11, 0.09],
        ],
      },
      {
        color: 0xf59e0b,
        alpha: 0.32,
        points: [
          [0.27, 0.06],
          [0.33, 0.10],
          [0.30, 0.14],
          [0.37, 0.20],
          [0.34, 0.25],
        ],
      },
      {
        color: 0xf59e0b,
        alpha: 0.3,
        points: [
          [0.43, 0.07],
          [0.47, 0.04],
          [0.50, 0.08],
          [0.53, 0.04],
          [0.57, 0.07],
        ],
      },
      {
        color: 0x38bdf8,
        alpha: 0.28,
        points: [
          [0.64, 0.18],
          [0.68, 0.11],
          [0.73, 0.07],
          [0.68, 0.11],
          [0.65, 0.06],
          [0.68, 0.11],
          [0.71, 0.14],
        ],
      },
      {
        color: 0xf59e0b,
        alpha: 0.28,
        points: [
          [0.78, 0.10],
          [0.85, 0.07],
          [0.90, 0.11],
          [0.87, 0.17],
          [0.80, 0.16],
          [0.78, 0.10],
        ],
      },
    ];

    for (const c of constellations) {
      sky.lineStyle(1.5, c.color, c.alpha);
      sky.beginPath();
      for (let i = 0; i < c.points.length; i++) {
        const px = Math.round(width * c.points[i][0]);
        const py = Math.round(height * c.points[i][1]);
        if (i === 0) {
          sky.moveTo(px, py);
        } else {
          sky.lineTo(px, py);
        }
      }
      sky.strokePath();

      for (const [rx, ry] of c.points) {
        const px = Math.round(width * rx);
        const py = Math.round(height * ry);
        sky.fillStyle(c.color, 0.5);
        sky.fillRect(px - 3, py - 3, 6, 6);
        sky.fillStyle(0xf8fafc, 0.95);
        sky.fillRect(px - 1, py - 1, 2, 2);
      }
    }

    // 16-bit Stepped Pixel Starfield across the upper vault
    const starPalette = [0xf8fafc, 0x38bdf8, 0xfef08a, 0x94a3b8, 0xf59e0b];
    for (let i = 0; i < 110; i++) {
      const seedA = (i * 1664525 + 1013904223) >>> 0;
      const seedB = (seedA * 22695477 + 1) >>> 0;
      const sx = Math.round(((seedA % 1000) / 1000) * width);
      const sy = Math.round(((seedB % 1000) / 1000) * (height * 0.54));
      const starType = i % 8;
      const color = starPalette[i % starPalette.length];

      if (starType === 0) {
        sky.fillStyle(color, 0.38);
        sky.fillRect(sx - 2, sy - 2, 5, 5);
        sky.fillStyle(color, 0.9);
        sky.fillRect(sx - 3, sy, 7, 1);
        sky.fillRect(sx, sy - 3, 1, 7);
        sky.fillStyle(0xffffff, 1);
        sky.fillRect(sx, sy, 1, 1);
      } else if (starType === 1 || starType === 2) {
        sky.fillStyle(color, 0.75);
        sky.fillRect(sx - 1, sy, 3, 1);
        sky.fillRect(sx, sy - 1, 1, 3);
      } else {
        sky.fillStyle(color, 0.52);
        sky.fillRect(sx, sy, 2, 2);
      }
    }

    // Diagonal Celestial Light Shafts / God-Rays (alpha ~0.05-0.09) descending from upper astrolabe onto the dais
    const godRayDefs: Array<{
      topOffsetX: number;
      topW: number;
      bottomOffsetX: number;
      bottomW: number;
      color: number;
      alpha: number;
    }> = [
      {
        topOffsetX: -210,
        topW: 36,
        bottomOffsetX: -125,
        bottomW: 110,
        color: 0xf59e0b,
        alpha: 0.065,
      },
      {
        topOffsetX: -105,
        topW: 48,
        bottomOffsetX: -38,
        bottomW: 145,
        color: 0x38bdf8,
        alpha: 0.075,
      },
      {
        topOffsetX: -12,
        topW: 64,
        bottomOffsetX: 42,
        bottomW: 175,
        color: 0xf59e0b,
        alpha: 0.088,
      },
      {
        topOffsetX: 96,
        topW: 44,
        bottomOffsetX: 155,
        bottomW: 130,
        color: 0x38bdf8,
        alpha: 0.068,
      },
      {
        topOffsetX: 185,
        topW: 32,
        bottomOffsetX: 245,
        bottomW: 96,
        color: 0xf59e0b,
        alpha: 0.055,
      },
    ];

    const rayTopY = Math.max(0, astrolabeCy - ARENA_RADIUS - 140);
    const rayBottomY = cy + ARENA_RADIUS + 40;
    for (const ray of godRayDefs) {
      sky.fillStyle(ray.color, ray.alpha);
      sky.beginPath();
      sky.moveTo(cx + ray.topOffsetX - ray.topW * 0.5, rayTopY);
      sky.lineTo(cx + ray.topOffsetX + ray.topW * 0.5, rayTopY);
      sky.lineTo(cx + ray.bottomOffsetX + ray.bottomW * 0.5, rayBottomY);
      sky.lineTo(cx + ray.bottomOffsetX - ray.bottomW * 0.5, rayBottomY);
      sky.closePath();
      sky.fillPath();
    }

    // =========================================================================
    // 2. SOLID SHADED MOUNT OLYMPUS ACROPOLIS, TEMPLES & FRAMING COLONNADES (depth -8)
    // =========================================================================
    const acr = this.acropolisGraphics;
    acr.clear();

    // 2A. Multi-Tiered Solid Shaded Mount Olympus Crags & Marble Cliff Massifs (#0D1528, #16223D, #1F3054)
    const drawMountainRangeTier = (
      baseY: number,
      maxPeakH: number,
      stepW: number,
      shadowHex: number,
      midStoneHex: number,
      litStoneHex: number,
      highlightHex: number,
      highlightAlpha: number,
      seedOffset: number
    ) => {
      const numCols = Math.ceil(width / stepW) + 2;
      for (let i = 0; i < numCols; i++) {
        const colX = i * stepW - Math.round(stepW * 0.5);
        const normX = (colX + stepW * 0.5 - cx) / Math.max(1, width * 0.5);
        const absNorm = Math.abs(normX);

        // Central Olympus peak + twin flank acropolis ridges
        const centralMass = Math.max(0, 1 - absNorm * 1.05) * maxPeakH;
        const wingMass =
          absNorm > 0.25 && absNorm < 0.92
            ? Math.sin(((absNorm - 0.25) / 0.67) * Math.PI) * (maxPeakH * 0.68)
            : 0;
        const steppedCrag =
          (((i + seedOffset) * 29) % 5) * Math.round(stepW * 0.22);

        const topY = Math.round(
          baseY - centralMass - wingMass + steppedCrag
        );
        const colH = Math.max(36, height - topY);

        // Base deep shadow stone body (#0D1528)
        acr.fillStyle(shadowHex, 1);
        acr.fillRect(colX, topY, stepW + 2, colH);

        // Shaded mid-tone stone face on the sunward side (#16223D)
        const sunSideW = Math.max(8, Math.round(stepW * 0.64));
        const sunOffsetX = normX <= 0 ? stepW - sunSideW : 0;
        acr.fillStyle(midStoneHex, 1);
        acr.fillRect(colX + sunOffsetX, topY + 3, sunSideW, colH - 3);

        // Thick lit marble upper cliff crown (#1F3054)
        acr.fillStyle(litStoneHex, 1);
        acr.fillRect(colX, topY, stepW, 8);
        acr.fillRect(colX + sunOffsetX, topY + 8, Math.round(sunSideW * 0.7), 14);

        // Horizontal stepped cliff strata bands inside the rock mass
        for (let sy = topY + 24; sy < baseY + 80; sy += 28) {
          acr.fillStyle(litStoneHex, 0.75);
          acr.fillRect(colX + 2, sy, stepW - 4, 4);
          acr.fillStyle(shadowHex, 0.95);
          acr.fillRect(colX + 2, sy + 4, stepW - 4, 3);
        }

        // Warm Gold (#F59E0B) & Cyan (#38BDF8) edge highlights along top cliff bevels
        acr.fillStyle(highlightHex, highlightAlpha);
        acr.fillRect(colX, topY, stepW, 2);
      }
    };

    // 2A-0. Distant Snow-and-Gold-Lit Mount Olympus Summit Peaks rising into the upper astral sky
    const snowPeaks = [
      { xOff: 0, baseY: horizonY - 94, w: 340, h: 118, isCentral: true },
      { xOff: -185, baseY: horizonY - 82, w: 240, h: 92, isCentral: false },
      { xOff: 185, baseY: horizonY - 82, w: 240, h: 92, isCentral: false },
      { xOff: -340, baseY: horizonY - 68, w: 210, h: 76, isCentral: false },
      { xOff: 340, baseY: horizonY - 68, w: 210, h: 76, isCentral: false },
    ];

    for (const pk of snowPeaks) {
      const px = cx + pk.xOff;
      if (px + pk.w / 2 < 0 || px - pk.w / 2 > width) continue;
      const steps = 11;
      const stepH = Math.max(6, Math.round(pk.h / steps));
      for (let s = 0; s < steps; s++) {
        const ratio = s / steps;
        const rowW = Math.max(12, Math.round(pk.w * (1 - ratio * 0.86)));
        const rowX = px - Math.round(rowW / 2);
        const rowY = pk.baseY - s * stepH;

        const isSnowCap = ratio >= 0.52;
        const isGlacierMid = ratio >= 0.34 && ratio < 0.52;

        // Deep mountain shadow flank (#0D1528)
        acr.fillStyle(0x0d1528, 1);
        acr.fillRect(rowX, rowY, rowW, stepH + 2);

        // Sun-lit stone or snow-capped marble summit face
        const sunW = Math.round(rowW * 0.62);
        const sunX = pk.xOff <= 0 ? rowX + (rowW - sunW) : rowX;
        acr.fillStyle(
          isSnowCap ? 0xdbeafe : isGlacierMid ? 0x38bdf8 : 0x1f3054,
          isSnowCap ? 0.88 : isGlacierMid ? 0.45 : 0.95
        );
        acr.fillRect(sunX, rowY, sunW, stepH + 1);

        // Snow-cap shadow side (#93C5FD / #283C68) & warm golden alpenglow rim (#F59E0B / #FEF08A)
        if (isSnowCap) {
          acr.fillStyle(0x60a5fa, 0.35);
          acr.fillRect(rowX, rowY, rowW - sunW, stepH);
          acr.fillStyle(0xf59e0b, 0.85);
          acr.fillRect(sunX, rowY, sunW, 2);
          acr.fillStyle(0xfef08a, 0.92);
          acr.fillRect(sunX + 2, rowY, Math.max(4, Math.round(sunW * 0.45)), 1);
        } else {
          acr.fillStyle(0xf59e0b, 0.42);
          acr.fillRect(sunX, rowY, sunW, 1);
        }
      }
    }

    // Far Olympus Summit Crags
    drawMountainRangeTier(
      horizonY - 46,
      118,
      44,
      0x0d1528,
      0x16223d,
      0x1f3054,
      0x38bdf8,
      0.42,
      3
    );

    // Mid Olympus Escarpment Cliffs
    drawMountainRangeTier(
      horizonY - 8,
      78,
      36,
      0x0a1020,
      0x131d36,
      0x1c2b4d,
      0xf59e0b,
      0.48,
      11
    );

    // 2B-0. Grand Upper Parthenon Citadel Summit Citadel Wall (above horizonY - 58)
    const upperCitadelBaseY = horizonY - 118;
    const upperCitadelW = Math.min(width * 0.48, 440);
    const upperCitadelLeft = Math.round(cx - upperCitadelW / 2);
    acr.fillStyle(0x090e1c, 1);
    acr.fillRect(upperCitadelLeft - 4, upperCitadelBaseY, upperCitadelW + 8, 62);
    acr.fillStyle(0x0d1528, 1);
    acr.fillRect(upperCitadelLeft, upperCitadelBaseY, upperCitadelW, 60);
    acr.fillStyle(0x16223d, 1);
    acr.fillRect(upperCitadelLeft + 4, upperCitadelBaseY + 4, upperCitadelW - 8, 52);
    acr.fillStyle(0x1f3054, 1);
    acr.fillRect(upperCitadelLeft - 6, upperCitadelBaseY - 3, upperCitadelW + 12, 6);
    acr.fillStyle(0xf59e0b, 0.9);
    acr.fillRect(upperCitadelLeft - 4, upperCitadelBaseY - 3, upperCitadelW + 8, 2);
    acr.fillStyle(0x38bdf8, 0.78);
    acr.fillRect(upperCitadelLeft + 6, upperCitadelBaseY + 2, upperCitadelW - 12, 2);

    // Layered Marble Summit Stairways ascending from the main Parthenon terrace (horizonY - 58) to the Upper Citadel
    for (const stairDir of [-1, 1]) {
      const stairCenter = cx + stairDir * 142;
      for (let s = 0; s < 7; s++) {
        const sy = upperCitadelBaseY + 8 + s * 7;
        const sw = 46 + s * 6;
        const sx = stairCenter - Math.round(sw / 2);
        acr.fillStyle(0x0d1528, 1);
        acr.fillRect(sx, sy, sw, 7);
        acr.fillStyle(s % 2 === 0 ? 0x1f3054 : 0x16223d, 1);
        acr.fillRect(sx, sy, sw, 3);
        acr.fillStyle(0xf59e0b, 0.78);
        acr.fillRect(stairCenter - 6, sy, 12, 2);
        acr.fillStyle(0x38bdf8, 0.7);
        acr.fillRect(sx + 2, sy, 3, 7);
        acr.fillRect(sx + sw - 5, sy, 3, 7);
      }
    }

    // 2B. Solid Ashlar Stone Retaining Walls & Multi-Tiered Acropolis Terraces
    const drawAshlarTerraceWall = (
      centerX: number,
      topY: number,
      wallW: number,
      wallH: number,
      primaryTrimHex: number,
      secondaryTrimHex: number
    ) => {
      const leftX = Math.round(centerX - wallW / 2);

      // Deep foundation shadow (#090E1C)
      acr.fillStyle(0x090e1c, 1);
      acr.fillRect(leftX - 4, topY + 4, wallW + 8, wallH);

      // Main retaining wall body (#0D1528)
      acr.fillStyle(0x0d1528, 1);
      acr.fillRect(leftX, topY, wallW, wallH);

      // Shaded 16-bit Ashlar stone blocks (#16223D body + #1F3054 top/left bevel)
      const blockW = 32;
      const blockH = 14;
      const rows = Math.max(1, Math.floor((wallH - 8) / blockH));
      for (let rIdx = 0; rIdx < rows; rIdx++) {
        const by = topY + 8 + rIdx * blockH;
        const rowShift = (rIdx % 2) * 16;
        for (
          let bx = leftX + rowShift;
          bx < leftX + wallW - 8;
          bx += blockW
        ) {
          const clampedW = Math.min(blockW - 2, leftX + wallW - bx - 2);
          if (clampedW <= 4) continue;
          // Stone block mid fill (#16223D)
          acr.fillStyle(0x16223d, 1);
          acr.fillRect(bx, by, clampedW, blockH - 2);
          // Stone block lit top & left bevel (#1F3054)
          acr.fillStyle(0x1f3054, 1);
          acr.fillRect(bx, by, clampedW, 2);
          acr.fillRect(bx, by, 2, blockH - 2);
        }
      }

      // Heavy overhanging marble cornice ledge at top of terrace
      acr.fillStyle(0x1f3054, 1);
      acr.fillRect(leftX - 6, topY - 4, wallW + 12, 8);
      acr.fillStyle(0x283c68, 1);
      acr.fillRect(leftX - 6, topY - 4, wallW + 12, 3);

      // Bold Gold & Cyan divine-tech trim rails embedded in the cornice
      acr.fillStyle(primaryTrimHex, 0.88);
      acr.fillRect(leftX - 4, topY - 4, wallW + 8, 2);
      acr.fillStyle(secondaryTrimHex, 0.72);
      acr.fillRect(leftX + 4, topY + 2, wallW - 8, 2);

      // Buttress pilasters with glowing vertical energy channels every 96px
      for (let px = leftX + 24; px <= leftX + wallW - 36; px += 96) {
        acr.fillStyle(0x090e1c, 0.9);
        acr.fillRect(px - 2, topY + 4, 18, wallH - 4);
        acr.fillStyle(0x16223d, 1);
        acr.fillRect(px, topY + 2, 14, wallH - 2);
        acr.fillStyle(0x1f3054, 1);
        acr.fillRect(px, topY + 2, 4, wallH - 2);
        // Glowing conduit channel inside buttress
        acr.fillStyle(primaryTrimHex, 0.85);
        acr.fillRect(px + 6, topY + 4, 2, wallH - 8);
        acr.fillStyle(0xfef08a, 0.95);
        acr.fillRect(px + 5, topY + 6, 4, 4);
      }
    };

    // Upper Grand Parthenon Terrace Retaining Wall
    drawAshlarTerraceWall(
      cx,
      horizonY - 58,
      Math.min(width * 0.72, 680),
      56,
      0xf59e0b,
      0x38bdf8
    );

    // Mid Acropolis Wing Sanctuary Terrace Retaining Wall
    drawAshlarTerraceWall(
      cx,
      horizonY - 12,
      Math.min(width * 0.88, 920),
      64,
      0x38bdf8,
      0xf59e0b
    );

    // Lower Pantheon Citadel Foundation Wall
    drawAshlarTerraceWall(
      cx,
      horizonY + 38,
      width,
      Math.max(96, cy - horizonY + 40),
      0xf59e0b,
      0x38bdf8
    );

    // 2C. Grand Shaded 16-Bit Marble Doric Temples (Solid Filled Stone Mass + Gold/Cyan Highlights)
    const drawSolidMarbleTemple = (
      tx: number,
      baseY: number,
      templeW: number,
      colCount: number,
      colH: number,
      pedimentH: number,
      primaryAccentHex: number,
      secondaryAccentHex: number
    ) => {
      const halfW = Math.round(templeW / 2);
      const left = tx - halfW;

      // 3-Tiered Solid Shaded Marble Crepidoma (Stepped Platform)
      for (let s = 0; s < 3; s++) {
        const expand = (2 - s) * 8;
        const sy = baseY - s * 5;
        const sw = templeW + expand * 2;
        const sx = left - expand;

        acr.fillStyle(0x0d1528, 1);
        acr.fillRect(sx, sy, sw, 5);
        acr.fillStyle(0x16223d, 1);
        acr.fillRect(sx, sy, sw - 2, 4);
        acr.fillStyle(0x1f3054, 1);
        acr.fillRect(sx, sy, sw - 2, 2);
        acr.fillStyle(primaryAccentHex, 0.65);
        acr.fillRect(sx + 2, sy, sw - 4, 1);
      }

      const stylobateTopY = baseY - 10;
      const colTopY = stylobateTopY - colH;

      // Solid Shaded Inner Sanctuary Cella Wall (#0D1528 recessed stone + #16223D pilasters + glowing central portal)
      acr.fillStyle(0x090e1c, 1);
      acr.fillRect(left + 6, colTopY + 2, templeW - 12, colH - 2);
      acr.fillStyle(0x0d1528, 1);
      acr.fillRect(left + 10, colTopY + 4, templeW - 20, colH - 4);

      // Inner Cella Masonry Courses
      for (let cyRow = colTopY + 10; cyRow < stylobateTopY - 4; cyRow += 8) {
        acr.fillStyle(0x16223d, 0.85);
        acr.fillRect(left + 12, cyRow, templeW - 24, 2);
      }

      // Glowing Divine Sanctuary Portal at the heart of the Cella
      const portalW = Math.max(18, Math.round(templeW * 0.18));
      const portalH = Math.round(colH * 0.68);
      const portalX = tx - Math.round(portalW / 2);
      const portalY = stylobateTopY - portalH;
      acr.fillStyle(0x050811, 1);
      acr.fillRect(portalX - 3, portalY - 3, portalW + 6, portalH + 3);
      acr.fillStyle(primaryAccentHex, 0.25);
      acr.fillRect(portalX, portalY, portalW, portalH);
      acr.lineStyle(2, primaryAccentHex, 0.85);
      acr.strokeRect(portalX - 1, portalY - 1, portalW + 2, portalH + 1);
      acr.fillStyle(secondaryAccentHex, 0.75);
      acr.fillRect(tx - 2, portalY + 4, 4, portalH - 8);

      // Volumetric 3D-Shaded Fluted Doric Marble Columns
      const colW = Math.max(10, Math.round((templeW - 16) / (colCount * 1.75)));
      const colSpacing =
        colCount > 1 ? (templeW - 12 - colW) / (colCount - 1) : 0;

      for (let c = 0; c < colCount; c++) {
        const cxCol = Math.round(left + 6 + c * colSpacing);

        // Column drop shadow onto cella
        acr.fillStyle(0x050811, 0.85);
        acr.fillRect(cxCol + 3, colTopY + 4, colW, colH - 4);

        // Column shadow side (#0D1528)
        acr.fillStyle(0x0d1528, 1);
        acr.fillRect(cxCol, colTopY + 4, colW, colH - 4);

        // Column mid-tone marble cylinder (#16223D)
        acr.fillStyle(0x16223d, 1);
        acr.fillRect(
          cxCol,
          colTopY + 4,
          Math.max(4, Math.round(colW * 0.72)),
          colH - 4
        );

        // Column lit left marble face (#1F3054) & specular flute edge (#283C68)
        acr.fillStyle(0x1f3054, 1);
        acr.fillRect(
          cxCol,
          colTopY + 4,
          Math.max(3, Math.round(colW * 0.42)),
          colH - 4
        );
        acr.fillStyle(0x283c68, 1);
        acr.fillRect(cxCol + 1, colTopY + 4, 2, colH - 4);

        // Column Base Torus Molding
        acr.fillStyle(0x1f3054, 1);
        acr.fillRect(cxCol - 2, stylobateTopY - 3, colW + 4, 3);
        acr.fillStyle(primaryAccentHex, 0.75);
        acr.fillRect(cxCol - 1, stylobateTopY - 3, colW + 2, 1);

        // Carved Doric Echinus & Abacus Capital
        acr.fillStyle(0x16223d, 1);
        acr.fillRect(cxCol - 2, colTopY + 2, colW + 4, 3);
        acr.fillStyle(0x1f3054, 1);
        acr.fillRect(cxCol - 3, colTopY, colW + 6, 3);
        acr.fillStyle(primaryAccentHex, 0.88);
        acr.fillRect(cxCol - 3, colTopY, colW + 6, 1);

        // Glowing Vertical Energy Conduit inside the central column flute
        const conduitHex = c % 2 === 0 ? primaryAccentHex : secondaryAccentHex;
        const fluteX = cxCol + Math.floor(colW * 0.5);
        acr.fillStyle(conduitHex, 0.75);
        acr.fillRect(fluteX, colTopY + 6, 2, colH - 10);
        acr.fillStyle(0xfef08a, 0.92);
        acr.fillRect(fluteX - 1, colTopY + 4, 4, 2);
      }

      // Heavy Shaded Marble Entablature (Architrave + Triglyph/Metope Frieze + Geison Cornice)
      const friezeH = 14;
      const friezeTopY = colTopY - friezeH;
      acr.fillStyle(0x0d1528, 1);
      acr.fillRect(left - 6, friezeTopY, templeW + 12, friezeH);
      acr.fillStyle(0x16223d, 1);
      acr.fillRect(left - 6, friezeTopY, templeW + 12, friezeH - 3);
      acr.fillStyle(0x1f3054, 1);
      acr.fillRect(left - 8, friezeTopY, templeW + 16, 3);

      // Gold & Cyan Architrave Energy Bus + Carved Triglyph Blocks
      acr.fillStyle(primaryAccentHex, 0.85);
      acr.fillRect(left - 6, friezeTopY + friezeH - 3, templeW + 12, 2);
      acr.fillStyle(secondaryAccentHex, 0.75);
      acr.fillRect(left - 8, friezeTopY, templeW + 16, 1);

      for (let txTick = left + 2; txTick < left + templeW - 6; txTick += 14) {
        acr.fillStyle(0x1f3054, 1);
        acr.fillRect(txTick, friezeTopY + 3, 6, 7);
        acr.fillStyle(secondaryAccentHex, 0.85);
        acr.fillRect(txTick + 1, friezeTopY + 4, 1, 5);
        acr.fillRect(txTick + 4, friezeTopY + 4, 1, 5);
      }

      // Solid Shaded Triangular Marble Pediment
      const apexX = tx;
      const apexY = friezeTopY - pedimentH;
      const pedLeft = left - 12;
      const pedRight = left + templeW + 12;

      // Outer pediment stone body (#1F3054 lit frame)
      acr.fillStyle(0x1f3054, 1);
      acr.beginPath();
      acr.moveTo(pedLeft, friezeTopY);
      acr.lineTo(apexX, apexY);
      acr.lineTo(pedRight, friezeTopY);
      acr.closePath();
      acr.fillPath();

      // Recessed inner tympanum stone panel (#0D1528 / #16223D)
      acr.fillStyle(0x0d1528, 1);
      acr.beginPath();
      acr.moveTo(pedLeft + 10, friezeTopY - 3);
      acr.lineTo(apexX, apexY + 5);
      acr.lineTo(pedRight - 10, friezeTopY - 3);
      acr.closePath();
      acr.fillPath();

      acr.fillStyle(0x16223d, 1);
      acr.beginPath();
      acr.moveTo(pedLeft + 14, friezeTopY - 4);
      acr.lineTo(apexX, apexY + 7);
      acr.lineTo(apexX, friezeTopY - 4);
      acr.closePath();
      acr.fillPath();

      // Thick Gold & Cyan Raking Cornice Highlights
      acr.lineStyle(2.5, primaryAccentHex, 0.9);
      acr.beginPath();
      acr.moveTo(pedLeft, friezeTopY);
      acr.lineTo(apexX, apexY);
      acr.lineTo(pedRight, friezeTopY);
      acr.strokePath();

      // Central Pediment Sunburst / Aegis Relief Emblem
      const coreY = Math.round(friezeTopY - pedimentH * 0.44);
      acr.fillStyle(primaryAccentHex, 0.9);
      acr.fillRect(apexX - 5, coreY - 5, 10, 10);
      acr.fillStyle(secondaryAccentHex, 0.95);
      acr.fillRect(apexX - 3, coreY - 3, 6, 6);
      acr.fillStyle(0xfef08a, 1);
      acr.fillRect(apexX - 1, coreY - 1, 2, 2);

      // Wing relief circuit conduits inside the tympanum
      acr.fillStyle(primaryAccentHex, 0.78);
      acr.fillRect(
        apexX - Math.round(templeW * 0.28),
        coreY - 1,
        Math.round(templeW * 0.56),
        2
      );

      // Golden Acroterion Crown at Pediment Apex & Corners
      acr.fillStyle(primaryAccentHex, 0.95);
      acr.fillRect(apexX - 3, apexY - 7, 6, 7);
      acr.fillRect(apexX - 6, apexY - 4, 12, 3);
      acr.fillRect(pedLeft - 2, friezeTopY - 5, 5, 5);
      acr.fillRect(pedRight - 3, friezeTopY - 5, 5, 5);
    };

    // Central Grand Cyber-Parthenon Sanctum crowning Mount Olympus
    drawSolidMarbleTemple(
      cx,
      horizonY - 58,
      236,
      8,
      54,
      32,
      0xf59e0b,
      0x38bdf8
    );

    // Grand Upper Parthenon Citadel crowning the Acropolis Summit above and behind the main Parthenon
    drawSolidMarbleTemple(
      cx,
      horizonY - 120,
      192,
      8,
      38,
      24,
      0xf59e0b,
      0x38bdf8
    );

    // Carved Pediment Relief Sculpture (Solar Shield, Crossed Spears & Stepped Marble Figures) inside the Upper Citadel Pediment
    const upperPedimentY = horizonY - 120 - 10 - 38 - 14;
    acr.fillStyle(0xf59e0b, 0.92);
    acr.fillCircle(cx, upperPedimentY - 10, 6);
    acr.fillStyle(0xfef08a, 0.98);
    acr.fillRect(cx - 2, upperPedimentY - 12, 4, 4);
    // Flanking carved marble relief statues inside tympanum
    for (const dir of [-1, 1]) {
      acr.fillStyle(0x283c68, 0.95);
      acr.fillRect(cx + dir * 16 - 3, upperPedimentY - 12, 6, 9);
      acr.fillRect(cx + dir * 30 - 3, upperPedimentY - 9, 6, 6);
      acr.fillStyle(0xf59e0b, 0.82);
      acr.fillRect(cx + dir * 16 - 2, upperPedimentY - 13, 4, 2);
      acr.lineStyle(1.5, 0x38bdf8, 0.85);
      acr.lineBetween(
        cx + dir * 10,
        upperPedimentY - 4,
        cx + dir * 26,
        upperPedimentY - 14
      );
    }

    // Left & Right Upper Citadel Watch-Sanctums flanking the summit
    drawSolidMarbleTemple(
      cx - 148,
      horizonY - 118,
      92,
      4,
      26,
      16,
      0x38bdf8,
      0xf59e0b
    );
    drawSolidMarbleTemple(
      cx + 148,
      horizonY - 118,
      92,
      4,
      26,
      16,
      0x38bdf8,
      0xf59e0b
    );

    // Left Wing Athena/Hephaestus Marble Sanctum
    drawSolidMarbleTemple(
      cx - Math.round(Math.min(width * 0.29, 268)),
      horizonY - 12,
      154,
      6,
      42,
      24,
      0x38bdf8,
      0xf59e0b
    );

    // Right Wing Helios/Poseidon Marble Sanctum
    drawSolidMarbleTemple(
      cx + Math.round(Math.min(width * 0.29, 268)),
      horizonY - 12,
      154,
      6,
      42,
      24,
      0xf59e0b,
      0x38bdf8
    );

    // Grand Stepped Marble Processional Staircase descending from the Central Parthenon to the Arena Dais
    const stairTopY = horizonY - 56;
    const stairSteps = 10;
    const stairStepH = 9;
    for (let s = 0; s < stairSteps; s++) {
      const sy = stairTopY + s * stairStepH;
      const sw = 104 + s * 10;
      const sx = cx - Math.round(sw / 2);

      // Step riser shadow (#0D1528) & lit marble tread (#1F3054 / #16223D)
      acr.fillStyle(0x0d1528, 1);
      acr.fillRect(sx, sy, sw, stairStepH);
      acr.fillStyle(s % 2 === 0 ? 0x1f3054 : 0x16223d, 1);
      acr.fillRect(sx, sy, sw, 4);

      // Gold center carpet runner & cyan step-edge conduits
      acr.fillStyle(0xf59e0b, 0.72);
      acr.fillRect(cx - 12, sy, 24, 3);
      acr.fillStyle(0x38bdf8, 0.65);
      acr.fillRect(sx + 6, sy, 4, stairStepH);
      acr.fillRect(sx + sw - 10, sy, 4, stairStepH);
    }

    // =========================================================================
    // 2C-2. STONE AQUEDUCT CHANNELS, FORESTED CYPRESS/OLIVE TERRACES, TEMPLE BANNERS & CARVED STATUES
    // =========================================================================
    // Stone Aqueduct Spillway Channels carved into the cliff ledges (static masonry frames for the dynamic waterfalls)
    const aqueductOffsets = [
      { x: cx - 122, topY: horizonY - 116, dropH: 104, isGold: false },
      { x: cx + 122, topY: horizonY - 116, dropH: 104, isGold: true },
      {
        x: cx - Math.round(Math.min(width * 0.29, 268)) + 92,
        topY: horizonY - 56,
        dropH: 94,
        isGold: true,
      },
      {
        x: cx + Math.round(Math.min(width * 0.29, 268)) - 92,
        topY: horizonY - 56,
        dropH: 94,
        isGold: false,
      },
    ];

    for (const aq of aqueductOffsets) {
      if (aq.x < 40 || aq.x > width - 40) continue;
      const trimHex = aq.isGold ? 0xf59e0b : 0x38bdf8;
      // Carved stone spillway basin at top ledge
      acr.fillStyle(0x090e1c, 1);
      acr.fillRect(aq.x - 14, aq.topY - 4, 28, aq.dropH + 8);
      acr.fillStyle(0x16223d, 1);
      acr.fillRect(aq.x - 16, aq.topY - 6, 32, 6);
      acr.fillStyle(0x1f3054, 1);
      acr.fillRect(aq.x - 16, aq.topY - 6, 4, aq.dropH + 10);
      acr.fillRect(aq.x + 12, aq.topY - 6, 4, aq.dropH + 10);
      acr.fillStyle(trimHex, 0.85);
      acr.fillRect(aq.x - 16, aq.topY - 6, 32, 2);
    }

    // Helper: 16-Bit Dark-Emerald & Cyan-Lit Sacred Cypress Tree
    const draw16BitCypressTree = (
      treeX: number,
      ledgeY: number,
      treeH: number,
      litRight: boolean
    ) => {
      if (treeX < 28 || treeX > width - 28) return;
      // Trunk
      acr.fillStyle(0x1e1b18, 1);
      acr.fillRect(treeX - 2, ledgeY - 6, 4, 6);

      // Stepped Tapered Cypress Spire (#052E2B deep shadow -> #064E3B emerald -> #0D9488 teal -> #38BDF8 / #F59E0B rim)
      const tiers = 5;
      const tierStepH = Math.max(4, Math.round((treeH - 4) / tiers));
      for (let t = 0; t < tiers; t++) {
        const w = Math.max(4, 16 - t * 3);
        const ty = ledgeY - 6 - (t + 1) * tierStepH;
        const tx = treeX - Math.round(w / 2);

        acr.fillStyle(0x042f2e, 1);
        acr.fillRect(tx, ty, w, tierStepH + 1);

        const midW = Math.max(2, Math.round(w * 0.68));
        const midX = litRight ? tx + (w - midW) : tx;
        acr.fillStyle(0x065f46, 1);
        acr.fillRect(midX, ty, midW, tierStepH);

        const rimX = litRight ? tx + w - 2 : tx;
        acr.fillStyle(0x14b8a6, 0.92);
        acr.fillRect(rimX, ty, 2, tierStepH);

        // Cyan/Gold divine sanctuary bioluminescent leaf tips
        acr.fillStyle(t % 2 === 0 ? 0x38bdf8 : 0xf59e0b, 0.78);
        acr.fillRect(rimX, ty, 2, 2);
      }
    };

    // Helper: 16-Bit Sacred Olive Tree with gnarled trunk & layered emerald-cyan canopy
    const draw16BitOliveTree = (
      treeX: number,
      ledgeY: number,
      canopyW: number
    ) => {
      if (treeX < 36 || treeX > width - 36) return;
      // Gnarled 16-bit trunk & root base
      acr.fillStyle(0x1c1917, 1);
      acr.fillRect(treeX - 3, ledgeY - 10, 6, 10);
      acr.fillStyle(0x44403c, 1);
      acr.fillRect(treeX - 2, ledgeY - 10, 2, 10);

      const halfW = Math.round(canopyW / 2);
      // Lower shadow foliage (#042F2E)
      acr.fillStyle(0x042f2e, 1);
      acr.fillRect(treeX - halfW, ledgeY - 18, canopyW, 9);
      // Mid emerald olive canopy (#065F46)
      acr.fillStyle(0x065f46, 1);
      acr.fillRect(treeX - halfW + 2, ledgeY - 23, canopyW - 4, 8);
      // Upper crown foliage (#0F766E)
      acr.fillStyle(0x0f766e, 1);
      acr.fillRect(treeX - halfW + 5, ledgeY - 27, canopyW - 10, 5);
      // Cyan & Gold lit upper leaf cluster highlights
      acr.fillStyle(0x38bdf8, 0.75);
      acr.fillRect(treeX - halfW + 5, ledgeY - 27, canopyW - 10, 2);
      acr.fillStyle(0xf59e0b, 0.72);
      acr.fillRect(treeX - halfW + 2, ledgeY - 23, 5, 2);
      acr.fillRect(treeX + halfW - 7, ledgeY - 23, 5, 2);
    };

    // Helper: Hanging Royal Crimson/Gold & Cyan/Navy Swallowtail Temple Banners along terrace walls
    const drawHangingTempleBanner = (
      bx: number,
      topY: number,
      bannerW: number,
      bannerH: number,
      primaryHex: number,
      trimHex: number
    ) => {
      if (bx < 30 || bx > width - 30) return;
      const left = bx - Math.round(bannerW / 2);
      // Drop shadow on Ashlar wall
      acr.fillStyle(0x04070f, 0.85);
      acr.fillRect(left + 2, topY + 2, bannerW, bannerH);

      // Golden crossbar rod
      acr.fillStyle(0xf59e0b, 1);
      acr.fillRect(left - 2, topY, bannerW + 4, 2);

      // Main banner cloth body
      acr.fillStyle(primaryHex, 0.96);
      acr.fillRect(left, topY + 2, bannerW, bannerH - 6);
      // Swallowtail bottom pennants
      const legW = Math.max(3, Math.floor(bannerW / 2) - 1);
      acr.fillRect(left, topY + bannerH - 4, legW, 5);
      acr.fillRect(left + bannerW - legW, topY + bannerH - 4, legW, 5);

      // Gold/Cyan border trim & inner Greek emblem stripe
      acr.fillStyle(trimHex, 0.92);
      acr.fillRect(left + 1, topY + 3, 2, bannerH - 6);
      acr.fillRect(left + bannerW - 3, topY + 3, 2, bannerH - 6);
      acr.fillRect(bx - 2, topY + 6, 4, bannerH - 12);
      acr.fillStyle(0xfef08a, 0.95);
      acr.fillRect(bx - 3, topY + 8, 6, 3);
    };

    // Helper: Carved Marble Hoplite / Deity Guardian Statue on a Stepped Plinth
    const drawCarvedGuardianStatue = (
      sx: number,
      ledgeY: number,
      facingRight: boolean,
      accentHex: number
    ) => {
      if (sx < 36 || sx > width - 36) return;
      // Stepped marble plinth
      acr.fillStyle(0x0d1528, 1);
      acr.fillRect(sx - 8, ledgeY - 8, 16, 8);
      acr.fillStyle(0x1f3054, 1);
      acr.fillRect(sx - 8, ledgeY - 8, 16, 3);
      acr.fillStyle(accentHex, 0.85);
      acr.fillRect(sx - 6, ledgeY - 5, 12, 1);

      // Carved Marble Torso & Draped Chiton (#16223D shadow + #283C68 / #93C5FD lit marble)
      acr.fillStyle(0x16223d, 1);
      acr.fillRect(sx - 4, ledgeY - 24, 8, 16);
      acr.fillStyle(0x283c68, 1);
      acr.fillRect(facingRight ? sx - 1 : sx - 4, ledgeY - 24, 5, 16);

      // Crested Corinthian Helmet & Head
      acr.fillStyle(0x1f3054, 1);
      acr.fillRect(sx - 3, ledgeY - 30, 6, 6);
      acr.fillStyle(accentHex, 0.92);
      acr.fillRect(sx - 4, ledgeY - 33, 8, 3);

      // Round Hoplite Shield & Glowing Vertical Spear
      const spearX = facingRight ? sx + 6 : sx - 7;
      const shieldX = facingRight ? sx - 6 : sx + 2;
      acr.fillStyle(0x1f3054, 1);
      acr.fillRect(shieldX, ledgeY - 23, 5, 10);
      acr.fillStyle(accentHex, 0.88);
      acr.fillRect(shieldX + 1, ledgeY - 21, 3, 6);

      acr.fillStyle(0xf59e0b, 0.9);
      acr.fillRect(spearX, ledgeY - 38, 2, 30);
      acr.fillStyle(0xfef08a, 1);
      acr.fillRect(spearX - 1, ledgeY - 41, 4, 4);
    };

    // Populate Upper Parthenon Terrace Ledge (horizonY - 58) with Cypress Groves, Statues & Banners
    const upperCypressPositions = [-256, -234, -138, -110, 110, 138, 234, 256];
    for (const offX of upperCypressPositions) {
      draw16BitCypressTree(
        cx + offX,
        horizonY - 58,
        28 + (Math.abs(offX) % 3) * 4,
        offX < 0
      );
    }
    draw16BitOliveTree(cx - 188, horizonY - 58, 26);
    draw16BitOliveTree(cx + 188, horizonY - 58, 26);

    drawCarvedGuardianStatue(cx - 102, horizonY - 58, true, 0xf59e0b);
    drawCarvedGuardianStatue(cx + 102, horizonY - 58, false, 0xf59e0b);

    // Hanging Temple Banners along the Upper & Mid Retaining Walls
    const upperBannerOffsets = [-210, -156, -78, 78, 156, 210];
    for (let i = 0; i < upperBannerOffsets.length; i++) {
      const bOff = upperBannerOffsets[i];
      const isCrimsonGold = i % 2 === 0;
      drawHangingTempleBanner(
        cx + bOff,
        horizonY - 52,
        14,
        28,
        isCrimsonGold ? 0x7f1d1d : 0x0c4a6e,
        isCrimsonGold ? 0xf59e0b : 0x38bdf8
      );
    }

    // Populate Mid Sanctuary Terrace Ledge (horizonY - 12) with Cypress & Olive Groves, Statues & Banners
    const wingSpan = Math.round(Math.min(width * 0.29, 268));
    const midCypressOffsets = [
      -wingSpan - 96,
      -wingSpan - 76,
      -wingSpan + 94,
      -156,
      -134,
      134,
      156,
      wingSpan - 94,
      wingSpan + 76,
      wingSpan + 96,
    ];
    for (const offX of midCypressOffsets) {
      draw16BitCypressTree(
        cx + offX,
        horizonY - 12,
        32 + (Math.abs(offX) % 2) * 5,
        offX < 0
      );
    }
    draw16BitOliveTree(cx - 172, horizonY - 12, 28);
    draw16BitOliveTree(cx + 172, horizonY - 12, 28);

    drawCarvedGuardianStatue(cx - 94, horizonY - 12, true, 0x38bdf8);
    drawCarvedGuardianStatue(cx + 94, horizonY - 12, false, 0x38bdf8);
    drawCarvedGuardianStatue(
      cx - wingSpan - 64,
      horizonY - 12,
      true,
      0xf59e0b
    );
    drawCarvedGuardianStatue(
      cx + wingSpan + 64,
      horizonY - 12,
      false,
      0xf59e0b
    );

    const midBannerOffsets = [-320, -220, -118, 118, 220, 320];
    for (let i = 0; i < midBannerOffsets.length; i++) {
      const bOff = midBannerOffsets[i];
      const isGold = i % 2 === 1;
      drawHangingTempleBanner(
        cx + bOff,
        horizonY - 6,
        16,
        32,
        isGold ? 0x78350f : 0x1e3a8a,
        isGold ? 0xf59e0b : 0x38bdf8
      );
    }

    // =========================================================================
    // 2D. GRAND FRAMING MARBLE COLONNADES / FLUTED GREEK PILLARS (Left & Right Viewport Anchors)
    // =========================================================================
    const drawGrandFramingPillar = (
      pillarCenterX: number,
      shaftW: number,
      topCeilingY: number,
      baseFloorY: number,
      isLeftEdge: boolean,
      primaryAccent: number,
      secondaryAccent: number
    ) => {
      const leftX = Math.round(pillarCenterX - shaftW / 2);
      const capitalH = 38;
      const pedestalH = 68;
      const shaftTopY = topCeilingY + capitalH;
      const shaftBottomY = baseFloorY - pedestalH;
      const shaftH = Math.max(80, shaftBottomY - shaftTopY);

      // 1. Pillar Drop Shadow toward arena interior
      const shadowShift = isLeftEdge ? 8 : -8;
      acr.fillStyle(0x04070f, 0.85);
      acr.fillRect(
        leftX + shadowShift,
        topCeilingY,
        shaftW + 4,
        baseFloorY - topCeilingY
      );

      // 2. Stepped Monumental Marble Pedestal at Bottom
      const pedW0 = shaftW + 30;
      const pedW1 = shaftW + 20;
      const pedW2 = shaftW + 10;

      // Lower plinth block
      acr.fillStyle(0x0d1528, 1);
      acr.fillRect(
        pillarCenterX - Math.round(pedW0 / 2),
        baseFloorY - 24,
        pedW0,
        24
      );
      acr.fillStyle(0x16223d, 1);
      acr.fillRect(
        pillarCenterX - Math.round(pedW0 / 2),
        baseFloorY - 24,
        pedW0 - 4,
        18
      );
      acr.fillStyle(0x1f3054, 1);
      acr.fillRect(
        pillarCenterX - Math.round(pedW0 / 2),
        baseFloorY - 24,
        pedW0,
        4
      );

      // Middle carved dado block with recessed Greek key panel
      acr.fillStyle(0x0d1528, 1);
      acr.fillRect(
        pillarCenterX - Math.round(pedW1 / 2),
        baseFloorY - 52,
        pedW1,
        28
      );
      acr.fillStyle(0x16223d, 1);
      acr.fillRect(
        pillarCenterX - Math.round(pedW1 / 2) + 3,
        baseFloorY - 49,
        pedW1 - 6,
        22
      );
      acr.lineStyle(1.5, primaryAccent, 0.82);
      acr.strokeRect(
        pillarCenterX - Math.round(pedW1 / 2) + 5,
        baseFloorY - 47,
        pedW1 - 10,
        18
      );
      acr.fillStyle(secondaryAccent, 0.78);
      acr.fillRect(pillarCenterX - 6, baseFloorY - 41, 12, 6);

      // Upper torus molding collar
      acr.fillStyle(0x1f3054, 1);
      acr.fillRect(
        pillarCenterX - Math.round(pedW2 / 2),
        shaftBottomY,
        pedW2,
        16
      );
      acr.fillStyle(primaryAccent, 0.9);
      acr.fillRect(
        pillarCenterX - Math.round(pedW2 / 2),
        shaftBottomY + 2,
        pedW2,
        2
      );

      // 3. Fluted Marble Column Shaft with 3-Tone Volumetric Stone Shading
      // Base dark stone shadow (#0D1528)
      acr.fillStyle(0x0d1528, 1);
      acr.fillRect(leftX, shaftTopY, shaftW, shaftH);

      // Mid stone cylindrical mass (#16223D)
      const midW = Math.round(shaftW * 0.76);
      const midX = isLeftEdge ? leftX + (shaftW - midW) : leftX;
      acr.fillStyle(0x16223d, 1);
      acr.fillRect(midX, shaftTopY, midW, shaftH);

      // Lit inner face turned toward the central arena (#1F3054 & #283C68 highlight)
      const litW = Math.round(shaftW * 0.42);
      const litX = isLeftEdge ? leftX + shaftW - litW : leftX;
      acr.fillStyle(0x1f3054, 1);
      acr.fillRect(litX, shaftTopY, litW, shaftH);
      acr.fillStyle(0x283c68, 1);
      acr.fillRect(
        isLeftEdge ? leftX + shaftW - 6 : leftX + 2,
        shaftTopY,
        4,
        shaftH
      );

      // Vertical carved Greek flutes + glowing Cyan & Gold energy conduits running inside the flutes
      const fluteCount = 5;
      const flutePitch = Math.floor((shaftW - 10) / fluteCount);
      for (let f = 0; f < fluteCount; f++) {
        const fx = leftX + 6 + f * flutePitch;
        // Recessed stone flute channel
        acr.fillStyle(0x090e1c, 0.92);
        acr.fillRect(fx, shaftTopY + 6, Math.max(3, flutePitch - 3), shaftH - 12);
        // Stone flute arris highlight
        acr.fillStyle(0x283c68, 0.75);
        acr.fillRect(fx - 1, shaftTopY + 6, 1, shaftH - 12);

        // Glowing divine energy conduit embedded inside the flute
        if (f === 1 || f === 3) {
          const conduitColor = f === 1 ? primaryAccent : secondaryAccent;
          acr.fillStyle(conduitColor, 0.85);
          acr.fillRect(fx + 1, shaftTopY + 10, 2, shaftH - 20);
        }
      }

      // Horizontal Gold & Cyan Necking Rings along the shaft
      const ringOffsets = [0.22, 0.5, 0.78];
      for (const ratio of ringOffsets) {
        const ry = Math.round(shaftTopY + shaftH * ratio);
        acr.fillStyle(0x1f3054, 1);
        acr.fillRect(leftX - 2, ry - 3, shaftW + 4, 6);
        acr.fillStyle(primaryAccent, 0.9);
        acr.fillRect(leftX - 2, ry - 1, shaftW + 4, 2);
      }

      // 4. Carved Monumental Capital at Top (Abacus + Echinus + Volute Circuit Relief)
      const capW0 = shaftW + 28;
      const capW1 = shaftW + 18;
      const capW2 = shaftW + 8;

      // Top heavy abacus slab
      acr.fillStyle(0x16223d, 1);
      acr.fillRect(
        pillarCenterX - Math.round(capW0 / 2),
        topCeilingY,
        capW0,
        14
      );
      acr.fillStyle(0x1f3054, 1);
      acr.fillRect(
        pillarCenterX - Math.round(capW0 / 2),
        topCeilingY,
        capW0,
        4
      );
      acr.fillStyle(primaryAccent, 0.92);
      acr.fillRect(
        pillarCenterX - Math.round(capW0 / 2) + 2,
        topCeilingY + 11,
        capW0 - 4,
        2
      );

      // Middle echinus cushion & carved gold scrolls
      acr.fillStyle(0x0d1528, 1);
      acr.fillRect(
        pillarCenterX - Math.round(capW1 / 2),
        topCeilingY + 14,
        capW1,
        14
      );
      acr.fillStyle(0x1f3054, 1);
      acr.fillRect(
        pillarCenterX - Math.round(capW1 / 2) + 2,
        topCeilingY + 15,
        capW1 - 4,
        10
      );
      acr.fillStyle(secondaryAccent, 0.88);
      acr.fillRect(
        pillarCenterX - Math.round(capW1 / 2) + 4,
        topCeilingY + 18,
        capW1 - 8,
        3
      );

      // Lower astragal necking ring
      acr.fillStyle(0x16223d, 1);
      acr.fillRect(
        pillarCenterX - Math.round(capW2 / 2),
        topCeilingY + 28,
        capW2,
        10
      );
      acr.fillStyle(primaryAccent, 0.85);
      acr.fillRect(
        pillarCenterX - Math.round(capW2 / 2),
        topCeilingY + 35,
        capW2,
        2
      );
    };

    // Outer Left & Right Grand Framing Marble Pillars anchoring the viewport edges
    const outerPillarMargin = Math.max(26, Math.min(44, Math.round(width * 0.032)));
    const outerPillarW = Math.max(46, Math.min(62, Math.round(width * 0.048)));
    drawGrandFramingPillar(
      outerPillarMargin,
      outerPillarW,
      0,
      height,
      true,
      0xf59e0b,
      0x38bdf8
    );
    drawGrandFramingPillar(
      width - outerPillarMargin,
      outerPillarW,
      0,
      height,
      false,
      0xf59e0b,
      0x38bdf8
    );

    // Secondary Inner Framing Colonnade Pillars on medium/wide viewports
    if (width >= 760) {
      const innerPillarX = Math.max(
        outerPillarMargin + outerPillarW + 46,
        Math.min(148, Math.round(width * 0.115))
      );
      const innerPillarW = Math.max(34, Math.round(outerPillarW * 0.72));
      drawGrandFramingPillar(
        innerPillarX,
        innerPillarW,
        0,
        height - 18,
        true,
        0x38bdf8,
        0xf59e0b
      );
      drawGrandFramingPillar(
        width - innerPillarX,
        innerPillarW,
        0,
        height - 18,
        false,
        0x38bdf8,
        0xf59e0b
      );

      // Overarching Temple Architrave Lintels spanning between the outer & inner framing pillars at top
      const lintelSpanW = innerPillarX + Math.round(innerPillarW * 0.8);
      // Left Sanctuary Lintel
      acr.fillStyle(0x0d1528, 1);
      acr.fillRect(0, 0, lintelSpanW, 24);
      acr.fillStyle(0x16223d, 1);
      acr.fillRect(0, 0, lintelSpanW - 4, 19);
      acr.fillStyle(0x1f3054, 1);
      acr.fillRect(0, 16, lintelSpanW, 5);
      acr.fillStyle(0xf59e0b, 0.85);
      acr.fillRect(0, 21, lintelSpanW, 2);

      // Right Sanctuary Lintel
      acr.fillStyle(0x0d1528, 1);
      acr.fillRect(width - lintelSpanW, 0, lintelSpanW, 24);
      acr.fillStyle(0x16223d, 1);
      acr.fillRect(width - lintelSpanW + 4, 0, lintelSpanW - 4, 19);
      acr.fillStyle(0x1f3054, 1);
      acr.fillRect(width - lintelSpanW, 16, lintelSpanW, 5);
      acr.fillStyle(0xf59e0b, 0.85);
      acr.fillRect(width - lintelSpanW, 21, lintelSpanW, 2);
    }
  }

  /**
   * Renders the active, living 10 FPS (100ms step) layers of the Mount Olympus Pantheon Sanctum:
   * - Celestial Astrolabe / Orbital Decree Rings (depth -9)
   * - Far Parallax Cloud Sea Layer + Floating Monolithic Server-Obelisks (depth -7)
   * - Near Billowing Parallax Cloud Sea Layer (#131D36, #1C2B4D, #283C68 with warm golden upper rims
   *   and cool cyan under-shadows) + 6 Sacred Cyber-Brazier Tripods flickering at 10 FPS with stepped
   *   gold/cyan flames & rising pixel embers + framing pillar conduit pulses (depth -6)
   * - Subtle Data-Lightning / Divine Energy Arcs pulsing periodically along the outer Greek key ring
   *   and pylon conduits toward the center dais (depth -2)
   */
  private renderCyberOlympusDynamicLayers(time: number) {
    if (
      !this.astrolabeGraphics ||
      !this.obeliskGraphics ||
      !this.cloudBanksGraphics
    ) {
      return;
    }

    const width = Math.max(320, this.scale.width || window.innerWidth);
    const height = Math.max(320, this.scale.height || window.innerHeight);
    const { x: cx, y: cy } = this.center;
    const horizonY = Math.round(cy - ARENA_RADIUS * 0.26);
    const astrolabeCy = Math.round(cy - 54);

    // 10 FPS discrete frame counter (100ms per step)
    const stepFrame = Math.floor(time / 100);
    const steppedSec = stepFrame * 0.1;

    // =========================================================================
    // 1. SLOW-ROTATING CELESTIAL ASTROLABE / ORBITAL DECREE RINGS (depth -9)
    // =========================================================================
    const astro = this.astrolabeGraphics;
    astro.clear();

    const outerR = ARENA_RADIUS + 196;
    const midR = ARENA_RADIUS + 146;
    const innerR = ARENA_RADIUS + 98;

    const rotOuter = steppedSec * 0.032;
    const rotMid = -steppedSec * 0.048;
    const rotInner = steppedSec * 0.068;

    // Solid-shaded celestial astrolabe ring band (not just a 1px line)
    astro.lineStyle(5, 0x16223d, 0.45);
    astro.strokeCircle(cx, astrolabeCy, outerR);
    astro.lineStyle(2, 0xf59e0b, 0.26);
    astro.strokeCircle(cx, astrolabeCy, outerR - 2);
    astro.lineStyle(1, 0x38bdf8, 0.2);
    astro.strokeCircle(cx, astrolabeCy, outerR + 4);

    const outerTicks = 36;
    for (let i = 0; i < outerTicks; i++) {
      const ang = rotOuter + (i * Math.PI * 2) / outerTicks;
      const isMajor = i % 3 === 0;
      const r0 = outerR - (isMajor ? 9 : 4);
      const r1 = outerR + (isMajor ? 9 : 4);
      const x0 = Math.round(cx + Math.cos(ang) * r0);
      const y0 = Math.round(astrolabeCy + Math.sin(ang) * r0);
      const x1 = Math.round(cx + Math.cos(ang) * r1);
      const y1 = Math.round(astrolabeCy + Math.sin(ang) * r1);

      astro.lineStyle(
        isMajor ? 2 : 1,
        isMajor ? 0xf59e0b : 0x38bdf8,
        isMajor ? 0.34 : 0.18
      );
      astro.lineBetween(x0, y0, x1, y1);

      if (isMajor) {
        astro.fillStyle(0x1f3054, 0.85);
        astro.fillRect(x1 - 3, y1 - 3, 6, 6);
        astro.fillStyle(0xf59e0b, 0.55);
        astro.fillRect(x1 - 2, y1 - 2, 4, 4);
      }
    }

    // Middle Counter-Rotating Cyan Astrolabe Band with Greek Meander Teeth
    astro.lineStyle(4, 0x0d1528, 0.5);
    astro.strokeCircle(cx, astrolabeCy, midR);
    astro.lineStyle(1.5, 0x38bdf8, 0.25);
    astro.strokeCircle(cx, astrolabeCy, midR);

    const midSegments = 24;
    for (let i = 0; i < midSegments; i++) {
      const a0 = rotMid + (i * Math.PI * 2) / midSegments;
      const a1 = a0 + Math.PI / midSegments;
      const toothR = i % 2 === 0 ? midR + 7 : midR - 7;

      const x0 = Math.round(cx + Math.cos(a0) * midR);
      const y0 = Math.round(astrolabeCy + Math.sin(a0) * midR);
      const x1 = Math.round(cx + Math.cos(a0) * toothR);
      const y1 = Math.round(astrolabeCy + Math.sin(a0) * toothR);
      const x2 = Math.round(cx + Math.cos(a1) * toothR);
      const y2 = Math.round(astrolabeCy + Math.sin(a1) * toothR);

      astro.lineStyle(1.5, 0x38bdf8, 0.24);
      astro.lineBetween(x0, y0, x1, y1);
      astro.lineBetween(x1, y1, x2, y2);
    }

    // Inner Armillary Ring & Octagram Chords
    astro.lineStyle(1.5, 0xf59e0b, 0.22);
    astro.strokeCircle(cx, astrolabeCy, innerR);

    for (let i = 0; i < 8; i++) {
      const a0 = rotInner + (i * Math.PI) / 4;
      const a1 = rotInner + ((i + 3) * Math.PI) / 4;
      const x0 = Math.round(cx + Math.cos(a0) * innerR);
      const y0 = Math.round(astrolabeCy + Math.sin(a0) * innerR);
      const x1 = Math.round(cx + Math.cos(a1) * innerR);
      const y1 = Math.round(astrolabeCy + Math.sin(a1) * innerR);

      astro.lineStyle(1, i % 2 === 0 ? 0xf59e0b : 0x38bdf8, 0.13);
      astro.lineBetween(x0, y0, x1, y1);
      astro.fillStyle(i % 2 === 0 ? 0xf59e0b : 0x38bdf8, 0.42);
      astro.fillRect(x0 - 2, y0 - 2, 5, 5);
    }

    // =========================================================================
    // 2. FAR PARALLAX CLOUD SEA LAYER & FLOATING MONOLITHIC OBELISKS (depth -7)
    // =========================================================================
    const obGfx = this.obeliskGraphics;
    obGfx.clear();

    // Helper to draw a voluminous, multi-lobed 16-bit stepped cloud formation
    // using #131D36, #1C2B4D, #283C68 with warm golden upper rims and cool cyan under-shadows
    const drawBillowing16BitCloud = (
      g: Phaser.GameObjects.Graphics,
      baseX: number,
      baseY: number,
      baseW: number,
      tierH: number,
      alphaScale: number
    ) => {
      const w0 = baseW;
      const w1 = Math.round(baseW * 0.82);
      const w2 = Math.round(baseW * 0.58);
      const w3 = Math.round(baseW * 0.32);

      const x0 = baseX;
      const x1 = baseX + Math.round((w0 - w1) * 0.42);
      const x2 = baseX + Math.round((w0 - w2) * 0.46);
      const x3 = baseX + Math.round((w0 - w3) * 0.5);

      // Cool Cyan Under-Shadow Belly (#38BDF8 rim + #0D1528 deep base)
      g.fillStyle(0x0d1528, 0.94 * alphaScale);
      g.fillRect(x0 + 6, baseY + tierH, w0 - 12, tierH);
      g.fillStyle(0x38bdf8, 0.34 * alphaScale);
      g.fillRect(x0 + 10, baseY + tierH * 2 - 2, w0 - 20, 2);

      // Lower Cloud Stratum (#131D36)
      g.fillStyle(0x131d36, 0.96 * alphaScale);
      g.fillRect(x0, baseY, w0, tierH + 2);

      // Mid-Lower Shaded Cloud Body (#1C2B4D)
      g.fillStyle(0x1c2b4d, 0.96 * alphaScale);
      g.fillRect(x1, baseY - tierH, w1, tierH + 2);
      // Secondary side cloud lobe
      g.fillRect(
        x0 + 8,
        baseY - Math.round(tierH * 0.6),
        Math.round(w0 * 0.35),
        tierH
      );

      // Upper Lit Cloud Billow (#283C68)
      g.fillStyle(0x283c68, 0.96 * alphaScale);
      g.fillRect(x2, baseY - tierH * 2, w2, tierH + 2);

      // Crown Cumulus Crest (#283C68 + #334C82)
      g.fillStyle(0x334c82, 0.95 * alphaScale);
      g.fillRect(x3, baseY - tierH * 3, w3, tierH + 1);

      // Warm Golden Upper Rims (#F59E0B & #FDE68A) along all upper stepped edges
      g.fillStyle(0xf59e0b, 0.82 * alphaScale);
      g.fillRect(x3, baseY - tierH * 3, w3, 3);
      g.fillRect(x2, baseY - tierH * 2, x3 - x2, 3);
      g.fillRect(x3 + w3, baseY - tierH * 2, x2 + w2 - (x3 + w3), 3);
      g.fillRect(x1, baseY - tierH, x2 - x1, 2);
      g.fillRect(x2 + w2, baseY - tierH, x1 + w1 - (x2 + w2), 2);
      g.fillRect(x0, baseY, x1 - x0, 2);
      g.fillRect(x1 + w1, baseY, x0 + w0 - (x1 + w1), 2);

      // Specular 2px bright gold highlight on the highest crest
      g.fillStyle(0xfef08a, 0.75 * alphaScale);
      g.fillRect(x3 + 3, baseY - tierH * 3, Math.max(8, w3 - 6), 2);
    };

    // 2A-0. Animated 10 FPS Glowing Cyan/Gold Aqueduct & Divine Energy Waterfalls cascading down the cliff ledges
    const waterfalls = [
      {
        x: cx - 122,
        topY: horizonY - 116,
        dropH: 104,
        primaryHex: 0x38bdf8,
        coreHex: 0xe0f2fe,
        seed: 0,
      },
      {
        x: cx + 122,
        topY: horizonY - 116,
        dropH: 104,
        primaryHex: 0xf59e0b,
        coreHex: 0xfef08a,
        seed: 2,
      },
      {
        x: cx - Math.round(Math.min(width * 0.29, 268)) + 92,
        topY: horizonY - 56,
        dropH: 94,
        primaryHex: 0xf59e0b,
        coreHex: 0xfef08a,
        seed: 4,
      },
      {
        x: cx + Math.round(Math.min(width * 0.29, 268)) - 92,
        topY: horizonY - 56,
        dropH: 94,
        primaryHex: 0x38bdf8,
        coreHex: 0xe0f2fe,
        seed: 1,
      },
    ];

    for (const wf of waterfalls) {
      if (wf.x < 40 || wf.x > width - 40) continue;
      // Deep glowing energy stream column
      obGfx.fillStyle(wf.primaryHex, 0.35);
      obGfx.fillRect(wf.x - 10, wf.topY, 20, wf.dropH);
      obGfx.fillStyle(wf.primaryHex, 0.75);
      obGfx.fillRect(wf.x - 7, wf.topY, 14, wf.dropH);

      // 10 FPS Stepped Cascading Foam & Energy Ribbons
      const segStep = 12;
      const numSegs = Math.floor(wf.dropH / segStep);
      for (let s = 0; s < numSegs; s++) {
        const flowOffset = ((stepFrame * 3 + wf.seed * 2) % segStep);
        const segY = wf.topY + s * segStep + flowOffset;
        if (segY + 6 > wf.topY + wf.dropH) continue;

        obGfx.fillStyle(wf.coreHex, 0.92);
        obGfx.fillRect(wf.x - 5 + ((s % 2) * 2), segY, 4, 7);
        obGfx.fillRect(wf.x + 1 - ((s % 2) * 2), segY + 3, 4, 6);
      }

      // Spillway crest highlight at top lip
      obGfx.fillStyle(wf.coreHex, 0.95);
      obGfx.fillRect(wf.x - 9, wf.topY - 2, 18, 4);

      // Plunge pool splash mist & rising spray pixels at bottom of cascade
      const poolY = wf.topY + wf.dropH;
      const splashPulse = (stepFrame + wf.seed) % 3;
      obGfx.fillStyle(wf.primaryHex, 0.45);
      obGfx.fillRect(wf.x - 18 - splashPulse * 2, poolY - 4, 36 + splashPulse * 4, 8);
      obGfx.fillStyle(wf.coreHex, 0.9);
      obGfx.fillRect(wf.x - 12, poolY - 6 - (splashPulse % 2) * 2, 24, 5);
    }

    // 2A. Far Parallax Cloud Sea Layer (denser multi-layered golden-rimmed cloud banks drifting at 7–9 px/sec)
    const farWrapSpan = width + 420;
    const farClouds = [
      { seed: 0.04, yOff: 18, w: 280, th: 10, speed: 7.5 },
      { seed: 0.16, yOff: 30, w: 260, th: 9, speed: 7.1 },
      { seed: 0.28, yOff: 42, w: 330, th: 11, speed: 6.8 },
      { seed: 0.41, yOff: 12, w: 260, th: 9, speed: 8.2 },
      { seed: 0.52, yOff: 26, w: 300, th: 10, speed: 7.4 },
      { seed: 0.64, yOff: 38, w: 310, th: 11, speed: 7.0 },
      { seed: 0.77, yOff: 16, w: 290, th: 10, speed: 8.0 },
      { seed: 0.89, yOff: 46, w: 340, th: 11, speed: 6.5 },
    ];

    for (const fc of farClouds) {
      const rawX =
        (fc.seed * farWrapSpan + steppedSec * fc.speed) % farWrapSpan;
      const cloudX = Math.round(rawX - 210);
      const cloudY = horizonY + fc.yOff;
      drawBillowing16BitCloud(obGfx, cloudX, cloudY, fc.w, fc.th, 0.92);
    }

    // 2B. Floating Shaded Marble-Obsidian Server-Obelisks flanking the Acropolis
    const sideSpanPrimary = Math.max(
      ARENA_RADIUS + 82,
      Math.min(width * 0.34, 390)
    );
    const obelisks = [
      {
        baseX: Math.round(cx - sideSpanPrimary),
        baseY: horizonY - 24,
        w: 32,
        h: 118,
        accentHex: 0x38bdf8,
        secondaryHex: 0xf59e0b,
        phase: 0.0,
      },
      {
        baseX: Math.round(cx + sideSpanPrimary),
        baseY: horizonY - 24,
        w: 32,
        h: 118,
        accentHex: 0xf59e0b,
        secondaryHex: 0x38bdf8,
        phase: 2.2,
      },
    ];

    for (const ob of obelisks) {
      if (ob.baseX < 40 || ob.baseX > width - 40) continue;
      const ox = ob.baseX + Math.round(Math.sin(steppedSec * 0.8 + ob.phase) * 3);
      const oy = ob.baseY + Math.round(Math.cos(steppedSec * 1.2 + ob.phase) * 5);
      const halfW = Math.round(ob.w / 2);
      const topY = oy - Math.round(ob.h / 2);
      const bottomY = oy + Math.round(ob.h / 2);
      const apexH = Math.round(ob.w * 0.78);

      // Anchor energy beam descending into the cloud sea
      obGfx.fillStyle(ob.accentHex, 0.22);
      obGfx.fillRect(ox - 4, bottomY + 4, 8, 36);
      obGfx.fillStyle(ob.accentHex, 0.65);
      obGfx.fillRect(ox - 1, bottomY + 2, 2, 40);

      // Solid 3-tone shaded stone obelisk body (#0D1528, #16223D, #1F3054)
      obGfx.fillStyle(0x0d1528, 1);
      obGfx.fillRect(ox - halfW, topY, ob.w, ob.h);
      obGfx.fillStyle(0x16223d, 1);
      obGfx.fillRect(ox - halfW, topY, Math.round(ob.w * 0.7), ob.h);
      obGfx.fillStyle(0x1f3054, 1);
      obGfx.fillRect(ox - halfW, topY, 5, ob.h);

      // Shaded Pyramidion Apex
      obGfx.fillStyle(0x16223d, 1);
      obGfx.beginPath();
      obGfx.moveTo(ox - halfW, topY);
      obGfx.lineTo(ox, topY - apexH);
      obGfx.lineTo(ox + halfW, topY);
      obGfx.closePath();
      obGfx.fillPath();

      obGfx.fillStyle(0x1f3054, 1);
      obGfx.beginPath();
      obGfx.moveTo(ox - halfW, topY);
      obGfx.lineTo(ox, topY - apexH);
      obGfx.lineTo(ox, topY);
      obGfx.closePath();
      obGfx.fillPath();

      obGfx.lineStyle(2, ob.accentHex, 0.88);
      obGfx.beginPath();
      obGfx.moveTo(ox - halfW, topY);
      obGfx.lineTo(ox, topY - apexH);
      obGfx.lineTo(ox + halfW, topY);
      obGfx.closePath();
      obGfx.strokePath();

      // Glowing server blades & central circuit spine
      obGfx.fillStyle(ob.accentHex, 0.72);
      obGfx.fillRect(ox - 1, topY + 8, 2, ob.h - 16);
      const rackCount = Math.floor((ob.h - 20) / 12);
      for (let rIdx = 0; rIdx < rackCount; rIdx++) {
        const ry = topY + 10 + rIdx * 12;
        const activeRow = (stepFrame + rIdx) % rackCount === 0;
        obGfx.fillStyle(
          activeRow ? 0xfef08a : rIdx % 2 === 0 ? ob.accentHex : ob.secondaryHex,
          activeRow ? 1 : 0.78
        );
        obGfx.fillRect(ox - halfW + 5, ry, ob.w - 10, 3);
      }
    }

    // =========================================================================
    // 3. NEAR BILLOWING PARALLAX CLOUD SEA & 10 FPS SACRED CYBER-BRAZIERS (depth -6)
    // =========================================================================
    const clouds = this.cloudBanksGraphics;
    clouds.clear();

    // 3A. Near Parallax Cloud Sea rolling across the lower horizon & chasm (denser golden-rimmed banks: 14–19 px/sec)
    const nearWrapSpan = width + 460;
    const nearClouds = [
      { seed: 0.06, yOff: 62, w: 310, th: 12, speed: 16.5 },
      { seed: 0.18, yOff: 78, w: 290, th: 11, speed: 15.2 },
      { seed: 0.29, yOff: 94, w: 360, th: 13, speed: 14.8 },
      { seed: 0.42, yOff: 56, w: 280, th: 11, speed: 18.2 },
      { seed: 0.55, yOff: 74, w: 330, th: 12, speed: 16.1 },
      { seed: 0.67, yOff: 88, w: 340, th: 12, speed: 15.6 },
      { seed: 0.81, yOff: 60, w: 310, th: 11, speed: 17.4 },
      { seed: 0.94, yOff: 98, w: 370, th: 13, speed: 14.2 },
      // Deep chasm cloud billows framing the bottom left, center & right of the dais
      {
        seed: 0.12,
        yOff: ARENA_RADIUS + 58,
        w: 380,
        th: 13,
        speed: 19.0,
      },
      {
        seed: 0.44,
        yOff: ARENA_RADIUS + 70,
        w: 360,
        th: 12,
        speed: 16.8,
      },
      {
        seed: 0.74,
        yOff: ARENA_RADIUS + 66,
        w: 400,
        th: 13,
        speed: 17.8,
      },
    ];

    for (const nc of nearClouds) {
      const rawX =
        (nc.seed * nearWrapSpan + steppedSec * nc.speed) % nearWrapSpan;
      const cloudX = Math.round(rawX - 230);
      const cloudY = horizonY + nc.yOff;
      drawBillowing16BitCloud(clouds, cloudX, cloudY, nc.w, nc.th, 0.98);
    }

    // 3A-2. Slow-Drifting Golden Dust Motes & Rising Sanctuary Embers across the Temple Air (10 FPS stepped)
    const moteCount = 34;
    const verticalSpan = Math.max(260, height - 100);
    for (let m = 0; m < moteCount; m++) {
      const baseMoteX = ((m * 173 + 61) % Math.max(240, width - 96)) + 48;
      const swayX = Math.round(Math.sin(steppedSec * 0.9 + m * 1.1) * 8);
      const riseSpeed = 10 + (m % 4) * 3.5;
      const rawMoteY =
        (m * 97 - steppedSec * riseSpeed) % verticalSpan;
      const moteY = Math.round(
        56 + (rawMoteY < 0 ? rawMoteY + verticalSpan : rawMoteY)
      );
      const moteX = baseMoteX + swayX;

      const twinklePhase = (stepFrame + m * 3) % 8;
      const isCyanMote = m % 5 === 0;
      const moteHex = isCyanMote
        ? 0x38bdf8
        : twinklePhase < 3
        ? 0xfef08a
        : 0xf59e0b;
      const moteAlpha =
        twinklePhase === 0 ? 0.92 : twinklePhase < 5 ? 0.68 : 0.36;
      const moteSize = m % 3 === 0 ? 3 : 2;

      // Subtle warm glow halo on bright golden motes
      if (twinklePhase === 0 && !isCyanMote) {
        clouds.fillStyle(0xf59e0b, 0.22);
        clouds.fillRect(moteX - 2, moteY - 2, moteSize + 4, moteSize + 4);
      }

      clouds.fillStyle(moteHex, moteAlpha);
      clouds.fillRect(moteX, moteY, moteSize, moteSize);
    }

    // 3B. 6 Sacred Cyber-Brazier Tripods flickering at 10 FPS with stepped Gold/Cyan flames & rising embers
    const drawSacredCyberBrazier = (
      bx: number,
      by: number,
      primaryFlameHex: number,
      secondaryFlameHex: number,
      brazierSeed: number
    ) => {
      if (bx < 16 || bx > width - 16) return;

      // Stepped stone pedestal base
      clouds.fillStyle(0x0d1528, 1);
      clouds.fillRect(bx - 13, by - 4, 26, 6);
      clouds.fillStyle(0x1f3054, 1);
      clouds.fillRect(bx - 13, by - 4, 26, 2);

      // 3 Clawed Bronze-and-Obsidian Tripod Legs
      clouds.lineStyle(2.5, 0x0d1528, 1);
      clouds.lineBetween(bx - 7, by - 16, bx - 11, by - 4);
      clouds.lineBetween(bx + 7, by - 16, bx + 11, by - 4);
      clouds.lineBetween(bx, by - 16, bx, by - 4);

      clouds.lineStyle(1.5, 0xd97706, 0.95);
      clouds.lineBetween(bx - 6, by - 16, bx - 10, by - 4);
      clouds.lineBetween(bx + 6, by - 16, bx + 10, by - 4);
      clouds.lineBetween(bx, by - 16, bx, by - 4);

      // Shaded Bronze & Obsidian Brazier Fire Bowl
      clouds.fillStyle(0x0d1528, 1);
      clouds.fillRect(bx - 12, by - 22, 24, 7);
      clouds.fillStyle(0x16223d, 1);
      clouds.fillRect(bx - 14, by - 25, 28, 5);
      clouds.fillStyle(0xf59e0b, 0.95);
      clouds.fillRect(bx - 15, by - 26, 30, 2);
      clouds.fillStyle(0x38bdf8, 0.85);
      clouds.fillRect(bx - 10, by - 22, 20, 2);

      // 10 FPS Stepped Sacred Flame Halo & Flickering Pixel Fire Tongues
      const fStep = (stepFrame + brazierSeed) % 6;
      const flameReach = [18, 22, 16, 24, 19, 21][fStep];
      const swayX = [-2, 0, 2, 1, -1, 0][fStep];

      // Ambient firelight aura around the brazier bowl
      clouds.fillStyle(primaryFlameHex, 0.16 + (fStep % 2) * 0.05);
      clouds.fillCircle(bx, by - 32, 22 + (fStep % 3) * 2);

      // Outer base flame body (warm gold #F59E0B or cyan #38BDF8)
      clouds.fillStyle(primaryFlameHex, 0.92);
      clouds.fillRect(bx - 10, by - 31, 20, 6);
      clouds.fillRect(bx - 8 + swayX, by - 36, 16, 6);
      clouds.fillRect(
        bx - 5 + swayX,
        by - 26 - Math.round(flameReach * 0.75),
        10,
        Math.round(flameReach * 0.55)
      );
      clouds.fillRect(bx - 2 + swayX, by - 26 - flameReach, 4, 6);

      // Side flickering flame tongues
      const leftTongueH = 8 + ((fStep * 3) % 7);
      const rightTongueH = 8 + (((fStep + 2) * 3) % 7);
      clouds.fillStyle(secondaryFlameHex, 0.9);
      clouds.fillRect(bx - 9, by - 26 - leftTongueH, 4, leftTongueH);
      clouds.fillRect(bx + 5, by - 26 - rightTongueH, 4, rightTongueH);

      // Bright white-gold core (#FEF08A / #FFFFFF)
      clouds.fillStyle(0xfef08a, 0.98);
      clouds.fillRect(bx - 5, by - 32, 10, 6);
      clouds.fillRect(
        bx - 3 + swayX,
        by - 26 - Math.round(flameReach * 0.6),
        6,
        Math.round(flameReach * 0.45)
      );
      clouds.fillStyle(0xffffff, 0.95);
      clouds.fillRect(bx - 2, by - 30, 4, 4);

      // 3 Stepped Rising Pixel Embers snapping upward at 10 FPS
      for (let e = 0; e < 3; e++) {
        const emberStep = (stepFrame + brazierSeed * 2 + e * 3) % 8;
        const emberY = by - 34 - emberStep * 5;
        const emberX =
          bx + ((e - 1) * 6 + ((emberStep + e) % 3) * 2 - 2);
        const emberAlpha = Math.max(0.25, 1 - emberStep * 0.11);
        const emberHex =
          e % 2 === 0 ? 0xfef08a : secondaryFlameHex;
        clouds.fillStyle(emberHex, emberAlpha);
        clouds.fillRect(
          emberX,
          emberY,
          emberStep < 4 ? 3 : 2,
          emberStep < 4 ? 3 : 2
        );
      }
    };

    const wingTempleOffsetX = Math.round(Math.min(width * 0.29, 268));
    // 1 & 2: Two Sacred Braziers flanking the Grand Processional Staircase entrance above the arena
    drawSacredCyberBrazier(cx - 74, horizonY - 12, 0xf59e0b, 0x38bdf8, 0);
    drawSacredCyberBrazier(cx + 74, horizonY - 12, 0xf59e0b, 0x38bdf8, 3);

    // 3 & 4: Two Sacred Braziers on the Left & Right Wing Temple Terraces
    drawSacredCyberBrazier(
      cx - wingTempleOffsetX - 52,
      horizonY - 12,
      0x38bdf8,
      0xf59e0b,
      1
    );
    drawSacredCyberBrazier(
      cx + wingTempleOffsetX + 52,
      horizonY - 12,
      0x38bdf8,
      0xf59e0b,
      4
    );

    // 5 & 6: Two Foreground Sanctuary Braziers flanking the left and right approaches to the Dais
    const flankBrazierSpan = Math.min(
      Math.round(width * 0.41),
      ARENA_RADIUS + 108
    );
    drawSacredCyberBrazier(
      cx - flankBrazierSpan,
      cy - 18,
      0xf59e0b,
      0x38bdf8,
      2
    );
    drawSacredCyberBrazier(
      cx + flankBrazierSpan,
      cy - 18,
      0xf59e0b,
      0x38bdf8,
      5
    );

    // 3C. Active Energy Packets traveling along the Framing Marble Pillar Flutes
    const outerPillarMargin = Math.max(
      26,
      Math.min(44, Math.round(width * 0.032))
    );
    const pulseTravelY =
      90 + ((stepFrame * 28) % Math.max(160, height - 180));
    const counterTravelY =
      height - 90 - ((stepFrame * 28) % Math.max(160, height - 180));

    clouds.fillStyle(0xfef08a, 0.92);
    clouds.fillRect(outerPillarMargin - 6, pulseTravelY, 4, 14);
    clouds.fillRect(width - outerPillarMargin + 2, pulseTravelY, 4, 14);

    clouds.fillStyle(0x38bdf8, 0.92);
    clouds.fillRect(outerPillarMargin + 4, counterTravelY, 4, 14);
    clouds.fillRect(width - outerPillarMargin - 8, counterTravelY, 4, 14);

    // =========================================================================
    // 4. LIVING ARENA DATA-LIGHTNING & PYLON CONDUIT ARCS (depth -2)
    // =========================================================================
    if (this.arenaEnergyGraphics) {
      const eg = this.arenaEnergyGraphics;
      eg.clear();

      const r = ARENA_RADIUS;
      const meanderR = r + 3;
      const rOuterZone = Math.round(r * 0.84);
      const rMidZone = Math.round(r * 0.68);
      const rCoreZone = Math.round(r * 0.24);

      // 4A. Traveling Divine Data-Lightning Arcs pulsing along the outer Greek Key Meander Ring
      const activeArcCount = 4;
      for (let a = 0; a < activeArcCount; a++) {
        const baseAngle =
          steppedSec * 0.85 + (a * Math.PI * 2) / activeArcCount;
        const arcColor = a % 2 === 0 ? 0xfef08a : 0x38bdf8;
        const glowColor = a % 2 === 0 ? 0xf59e0b : 0x0ea5e9;

        eg.lineStyle(3, glowColor, 0.35);
        eg.beginPath();
        const segSteps = 6;
        for (let s = 0; s <= segSteps; s++) {
          const theta = baseAngle + s * 0.065;
          const jitterR =
            meanderR + (((stepFrame + s + a) % 3) - 1) * 2.5;
          const px = cx + Math.cos(theta) * jitterR;
          const py = cy + Math.sin(theta) * jitterR;
          if (s === 0) {
            eg.moveTo(px, py);
          } else {
            eg.lineTo(px, py);
          }
        }
        eg.strokePath();

        eg.lineStyle(1.5, arcColor, 0.88);
        eg.beginPath();
        for (let s = 0; s <= segSteps; s++) {
          const theta = baseAngle + s * 0.065;
          const jitterR =
            meanderR + (((stepFrame + s + a) % 3) - 1) * 2.5;
          const px = cx + Math.cos(theta) * jitterR;
          const py = cy + Math.sin(theta) * jitterR;
          if (s === 0) {
            eg.moveTo(px, py);
          } else {
            eg.lineTo(px, py);
          }
        }
        eg.strokePath();
      }

      // 4B. Periodic Pylon-to-Center Conduit Surges & Jagged Data-Lightning Forks
      for (let i = 0; i < 8; i++) {
        const angle = (i * Math.PI) / 4;
        const isGold = i % 2 === 0;
        const pylonColor = isGold ? 0xf59e0b : 0x38bdf8;
        const coreColor = isGold ? 0xfef08a : 0xe0f2fe;

        // Pylon crystal 10 FPS pulse halo
        const px = Math.round(cx + Math.cos(angle) * (r + 6));
        const py = Math.round(cy + Math.sin(angle) * (r + 6));
        const pulsePhase = (stepFrame + i * 2) % 8;
        if (pulsePhase < 4) {
          eg.fillStyle(pylonColor, 0.22);
          eg.fillRect(px - 7, py - 12, 14, 14);
          eg.fillStyle(coreColor, 0.95);
          eg.fillRect(px - 2, py - 7, 4, 4);
        }

        // Traveling energy packet inward along the pylon spoke toward the center dais
        const packetProgress = ((stepFrame + i * 3) % 12) / 12;
        const packetR = Phaser.Math.Linear(r + 2, rCoreZone, packetProgress);
        const packX = Math.round(cx + Math.cos(angle) * packetR);
        const packY = Math.round(cy + Math.sin(angle) * packetR);

        eg.fillStyle(pylonColor, 0.45);
        eg.fillRect(packX - 2, packY - 2, 5, 5);
        eg.fillStyle(coreColor, 0.85);
        eg.fillRect(packX - 1, packY - 1, 3, 3);

        // Every few beats, fire a crisp stepped data-lightning arc from the active pylon to rMidZone
        if ((stepFrame + i * 3) % 16 === 0 || (stepFrame + i * 3) % 16 === 1) {
          const perpX = -Math.sin(angle);
          const perpY = Math.cos(angle);
          const rStart = r + 2;
          const rMid1 = Math.round((r + rOuterZone) * 0.5);
          const rMid2 = rOuterZone;
          const rEnd = rMidZone;

          const j1 = (stepFrame % 2 === 0 ? 1 : -1) * 5;
          const j2 = (stepFrame % 2 === 0 ? -1 : 1) * 4;

          eg.lineStyle(1.5, coreColor, 0.72);
          eg.beginPath();
          eg.moveTo(
            cx + Math.cos(angle) * rStart,
            cy + Math.sin(angle) * rStart
          );
          eg.lineTo(
            cx + Math.cos(angle) * rMid1 + perpX * j1,
            cy + Math.sin(angle) * rMid1 + perpY * j1
          );
          eg.lineTo(
            cx + Math.cos(angle) * rMid2 + perpX * j2,
            cy + Math.sin(angle) * rMid2 + perpY * j2
          );
          eg.lineTo(
            cx + Math.cos(angle) * rEnd,
            cy + Math.sin(angle) * rEnd
          );
          eg.strokePath();
        }
      }
    }
  }

  /**
   * Renders the foreground Sacred Obsidian & Gold Meander Arena Dais (depth -3):
   * - Solid shaded obsidian-and-marble stone slabs with beveled 2.5D depth (#0D1528, #16223D, #1F3054)
   * - Engraved golden Greek meander border around the raised marble-obsidian curb
   * - 8 glowing gold/cyan rune pylons around the perimeter
   * - Low-contrast etched runes and central Zeus thunderbolt/star emblem (alpha ~0.18-0.32)
   *   so the 16-bit gods, their 30-frame animations, and drag hitboxes (-45, -65, 90, 110) pop cleanly.
   */
  public renderCircularArena() {
    const { x: cx, y: cy } = this.center;
    const r = ARENA_RADIUS;

    const g = this.arenaGraphics;
    g.clear();

    // 1. 2.5D Abyssal Drop Shadow & Multi-Tiered Shaded Stone Under-Structure
    g.fillStyle(0x03050b, 0.94);
    g.fillCircle(cx, cy + 32, r + 36);

    // Lower stepped basalt-marble foundation drum (#0D1528 base + #16223D stone wall + #1F3054 rim)
    g.fillStyle(0x0d1528, 1);
    g.fillCircle(cx, cy + 22, r + 20);
    g.lineStyle(3, 0x1f3054, 1);
    g.strokeCircle(cx, cy + 22, r + 20);

    // Glowing cyan/gold energy conduit ring around the lower pedestal base
    g.lineStyle(2, 0x38bdf8, 0.36);
    g.strokeCircle(cx, cy + 24, r + 21);

    // Solid 3D-shaded stone support blocks & vertical energy channels around the front 2.5D cliff (+22px drop)
    for (let angleDeg = 10; angleDeg <= 170; angleDeg += 10) {
      const rad = Phaser.Math.DegToRad(angleDeg);
      const px = Math.round(cx + Math.cos(rad) * (r + 16));
      const pyTop = Math.round(cy + Math.sin(rad) * (r + 12));
      const pyBottom = Math.round(cy + 22 + Math.sin(rad) * (r + 16));
      const blockH = Math.max(6, pyBottom - pyTop);

      // Shaded stone pillar block on cliff face
      g.fillStyle(0x090e1c, 0.95);
      g.fillRect(px - 4, pyTop, 8, blockH);
      g.fillStyle(0x16223d, 1);
      g.fillRect(px - 2, pyTop, 5, blockH);
      g.fillStyle(0x1f3054, 1);
      g.fillRect(px - 2, pyTop, 2, blockH);

      if (angleDeg % 30 === 0) {
        g.fillStyle(0xf59e0b, 0.65);
        g.fillRect(px, pyTop + 2, 2, blockH - 4);
      }
    }

    // 2. Outer Raised Marble-Obsidian Bevel Ring (#0D1528, #16223D, #1F3054, #283C68)
    g.fillStyle(0x0d1528, 1);
    g.fillCircle(cx, cy, r + 18);
    g.fillStyle(0x16223d, 1);
    g.fillCircle(cx, cy, r + 15);
    g.lineStyle(3, 0x283c68, 1);
    g.strokeCircle(cx, cy, r + 16);
    g.lineStyle(2, 0xf59e0b, 0.72);
    g.strokeCircle(cx, cy, r + 14);

    // Recessed dark stone channel for the Greek Meander border
    g.fillStyle(0x090e1c, 1);
    g.fillCircle(cx, cy, r + 10);
    g.lineStyle(2, 0x1f3054, 1);
    g.strokeCircle(cx, cy, r + 10);

    // 3. Solid Shaded Obsidian-and-Marble Paved Stone Slab Floor
    // Outer stone slab ring (#111B30)
    g.fillStyle(0x111b30, 1);
    g.fillCircle(cx, cy, r - 2);

    const rOuterZone = Math.round(r * 0.84);
    const rMidZone = Math.round(r * 0.66);
    const rInnerZone = Math.round(r * 0.44);
    const rCoreZone = Math.round(r * 0.24);

    // Concentric stone slab courses with beveled 2.5D stone depth
    const slabCourses = [
      { radius: r - 2, fillHex: 0x111b30, bevelHex: 0x1f3054, shadowHex: 0x070b14 },
      { radius: rOuterZone, fillHex: 0x0e172a, bevelHex: 0x1c2b4d, shadowHex: 0x060a12 },
      { radius: rMidZone, fillHex: 0x121d35, bevelHex: 0x1f3054, shadowHex: 0x070b14 },
      { radius: rInnerZone, fillHex: 0x0d1528, bevelHex: 0x1c2b4d, shadowHex: 0x050811 },
      { radius: rCoreZone, fillHex: 0x14203a, bevelHex: 0x283c68, shadowHex: 0x070b14 },
    ];

    for (const course of slabCourses) {
      g.fillStyle(course.fillHex, 1);
      g.fillCircle(cx, cy, course.radius);
      // Dark chiseled stone seam
      g.lineStyle(2.5, course.shadowHex, 0.95);
      g.strokeCircle(cx, cy, course.radius);
      // Lit inner stone bevel highlight
      g.lineStyle(1.25, course.bevelHex, 0.85);
      g.strokeCircle(cx, cy, course.radius - 2);
    }

    // Radial Chiseled Stone Slab Joints + 1px Lit Bevel Edges (creates solid wedged stone slabs)
    const slabSectors = 16;
    for (let i = 0; i < slabSectors; i++) {
      const ang = (i * Math.PI * 2) / slabSectors;
      const isCardinal = i % 4 === 0;
      const isOrdinal = i % 2 === 0 && !isCardinal;
      const innerStart = isCardinal
        ? rCoreZone
        : isOrdinal
          ? rInnerZone
          : rMidZone;
      const outerEnd = r - 3;

      const x0 = cx + Math.cos(ang) * innerStart;
      const y0 = cy + Math.sin(ang) * innerStart;
      const x1 = cx + Math.cos(ang) * outerEnd;
      const y1 = cy + Math.sin(ang) * outerEnd;

      // Dark stone mortar joint
      g.lineStyle(2, 0x060a14, 0.9);
      g.lineBetween(x0, y0, x1, y1);

      // Adjacent lit stone slab bevel
      const bevelAng = ang + 0.012;
      g.lineStyle(1, 0x1f3054, 0.72);
      g.lineBetween(
        cx + Math.cos(bevelAng) * (innerStart + 2),
        cy + Math.sin(bevelAng) * (innerStart + 2),
        cx + Math.cos(bevelAng) * (outerEnd - 2),
        cy + Math.sin(bevelAng) * (outerEnd - 2)
      );
    }

    // 4. Bold Engraved Golden Greek Key (Meander) Border around the Perimeter Rim
    const meanderOuterR = r + 8;
    const meanderMidR = r + 3.5;
    const meanderInnerR = r - 1;
    const meanderCount = 36;

    g.lineStyle(1.75, 0xf59e0b, 0.68);
    g.strokeCircle(cx, cy, meanderOuterR + 1.5);
    g.strokeCircle(cx, cy, meanderInnerR - 1.5);

    for (let i = 0; i < meanderCount; i++) {
      const aStart = (i * Math.PI * 2) / meanderCount;
      const aSpan = (Math.PI * 2) / meanderCount;
      const a1 = aStart + aSpan * 0.26;
      const a2 = aStart + aSpan * 0.58;
      const a3 = aStart + aSpan * 0.84;

      const p0x = cx + Math.cos(aStart) * meanderInnerR;
      const p0y = cy + Math.sin(aStart) * meanderInnerR;
      const p1x = cx + Math.cos(aStart) * meanderOuterR;
      const p1y = cy + Math.sin(aStart) * meanderOuterR;
      const p2x = cx + Math.cos(a2) * meanderOuterR;
      const p2y = cy + Math.sin(a2) * meanderOuterR;
      const p3x = cx + Math.cos(a2) * meanderMidR;
      const p3y = cy + Math.sin(a2) * meanderMidR;
      const p4x = cx + Math.cos(a1) * meanderMidR;
      const p4y = cy + Math.sin(a1) * meanderMidR;
      const p5x = cx + Math.cos(a3) * meanderInnerR;
      const p5y = cy + Math.sin(a3) * meanderInnerR;

      // Dark engraved shadow offset
      g.lineStyle(2.5, 0x050811, 0.9);
      g.beginPath();
      g.moveTo(p0x + 1, p0y + 1);
      g.lineTo(p1x + 1, p1y + 1);
      g.lineTo(p2x + 1, p2y + 1);
      g.lineTo(p3x + 1, p3y + 1);
      g.lineTo(p4x + 1, p4y + 1);
      g.strokePath();

      // Golden Greek meander key relief
      g.lineStyle(1.75, i % 2 === 0 ? 0xf59e0b : 0xfbbf24, 0.72);
      g.beginPath();
      g.moveTo(p0x, p0y);
      g.lineTo(p1x, p1y);
      g.lineTo(p2x, p2y);
      g.lineTo(p3x, p3y);
      g.lineTo(p4x, p4y);
      g.strokePath();

      if (i % 2 === 0) {
        g.fillStyle(0x38bdf8, 0.52);
        g.fillRect(Math.round(p5x) - 1, Math.round(p5y) - 1, 3, 3);
      }
    }

    // 5. Low-Contrast Etched Runes, Circuit Rings & Central Zeus Thunderbolt Emblem (alpha ~0.18-0.32)
    g.lineStyle(1.5, 0xf59e0b, 0.24);
    g.strokeCircle(cx, cy, rOuterZone - 4);
    g.lineStyle(1.25, 0x38bdf8, 0.22);
    g.strokeCircle(cx, cy, rMidZone - 4);
    g.lineStyle(1.5, 0xf59e0b, 0.26);
    g.strokeCircle(cx, cy, rInnerZone - 4);
    g.lineStyle(1.25, 0x38bdf8, 0.24);
    g.strokeCircle(cx, cy, rCoreZone - 3);

    // Subtle etched Greek rune glyphs inside the stone ring between rInnerZone and rMidZone
    const runeRadius = Math.round((rInnerZone + rMidZone) * 0.5);
    for (let i = 0; i < 12; i++) {
      const ang = (i * Math.PI * 2) / 12 + Math.PI / 12;
      const rx = Math.round(cx + Math.cos(ang) * runeRadius);
      const ry = Math.round(cy + Math.sin(ang) * runeRadius);
      const runeColor = i % 2 === 0 ? 0xf59e0b : 0x38bdf8;

      g.lineStyle(1.25, runeColor, 0.22);
      g.strokeRect(rx - 4, ry - 4, 8, 8);
      g.fillStyle(runeColor, 0.24);
      g.fillRect(rx - 1, ry - 1, 2, 2);
    }

    // Central 8-Point Olympian Star Compass & Zeus Thunderbolt Core Emblem (low-contrast alpha ~0.20-0.32)
    const starOuter = Math.round(rCoreZone * 0.86);
    const starMid = Math.round(rCoreZone * 0.54);
    const starInner = Math.round(rCoreZone * 0.26);

    g.lineStyle(1.5, 0xf59e0b, 0.26);
    g.beginPath();
    for (let i = 0; i < 16; i++) {
      const ang = (i * Math.PI) / 8 - Math.PI / 2;
      const radPt =
        i % 2 === 0 ? (i % 4 === 0 ? starOuter : starMid) : starInner;
      const sx = cx + Math.cos(ang) * radPt;
      const sy = cy + Math.sin(ang) * radPt;
      if (i === 0) {
        g.moveTo(sx, sy);
      } else {
        g.lineTo(sx, sy);
      }
    }
    g.closePath();
    g.strokePath();

    // Stylized 16-bit Zeus Thunderbolt Core Inlay
    const boltPoints: Array<[number, number]> = [
      [4, -22],
      [-10, -2],
      [-1, -2],
      [-6, 22],
      [11, 1],
      [2, 1],
    ];
    g.fillStyle(0xf59e0b, 0.2);
    g.lineStyle(1.5, 0xfef08a, 0.32);
    g.beginPath();
    for (let i = 0; i < boltPoints.length; i++) {
      const bx = cx + boltPoints[i][0];
      const by = cy + boltPoints[i][1];
      if (i === 0) {
        g.moveTo(bx, by);
      } else {
        g.lineTo(bx, by);
      }
    }
    g.closePath();
    g.fillPath();
    g.strokePath();

    // 6. 8 Monumental Shaded Stone & Gold/Cyan Rune Pylons around the Dais Perimeter
    for (let i = 0; i < 8; i++) {
      const angle = (i * Math.PI) / 4;
      const isGoldPylon = i % 2 === 0;
      const pylonAccent = isGoldPylon ? 0xf59e0b : 0x38bdf8;
      const pylonCore = isGoldPylon ? 0xfef08a : 0xe0f2fe;
      const px = Math.round(cx + Math.cos(angle) * (r + 6));
      const py = Math.round(cy + Math.sin(angle) * (r + 6));

      // Radial power conduit channel into the dais
      const inX = Math.round(cx + Math.cos(angle) * (r - 14));
      const inY = Math.round(cy + Math.sin(angle) * (r - 14));
      g.lineStyle(3, 0x050811, 0.9);
      g.lineBetween(inX, inY, px, py);
      g.lineStyle(1.75, pylonAccent, 0.45);
      g.lineBetween(inX, inY, px, py);

      // 2.5D Pylon Drop Shadow
      g.fillStyle(0x03050b, 0.94);
      g.fillRect(px - 11, py - 6, 22, 22);

      // Solid Shaded Marble-Obsidian Pylon Base (#0D1528, #16223D, #1F3054)
      g.fillStyle(0x0d1528, 1);
      g.fillRect(px - 10, py - 11, 20, 20);
      g.fillStyle(0x16223d, 1);
      g.fillRect(px - 9, py - 11, 16, 17);
      g.fillStyle(0x1f3054, 1);
      g.fillRect(px - 9, py - 11, 16, 4);
      g.lineStyle(1.5, 0x283c68, 1);
      g.strokeRect(px - 10, py - 11, 20, 20);

      // Raised Gold/Cyan Beveled Crown Frame
      g.fillStyle(0x090e1c, 1);
      g.fillRect(px - 7, py - 13, 14, 14);
      g.lineStyle(1.5, pylonAccent, 0.95);
      g.strokeRect(px - 7, py - 13, 14, 14);

      // Glowing Rune Crystal Core
      g.fillStyle(pylonAccent, 0.95);
      g.fillRect(px - 4, py - 10, 8, 8);
      g.fillStyle(pylonCore, 1);
      g.fillRect(px - 2, py - 8, 4, 4);
    }

    this.renderGridOverlay();
  }

  /**
   * Renders a subtle, low-opacity dot-grid overlay across the entire Phaser arena
   * (both the full viewport spatial field and the elevated circular plinth) using a
   * foreshortened 2.5D spatial lattice (24px X by 18px Y pitch + isometric sub-nodes)
   * to visualize the 2.5D spatial coordinate system.
   */
  private renderGridOverlay() {
    const { x: cx, y: cy } = this.center;
    const r = ARENA_RADIUS;
    const width = this.scale.width || window.innerWidth;
    const height = this.scale.height || window.innerHeight;
    const gg = this.gridGraphics;
    gg.clear();

    if (!this.showGrid) return;

    // 2.5D foreshortened spatial grid step (4:3 X-to-Y ratio reinforces the 2.5D camera tilt)
    const stepX = 24;
    const stepY = 18;
    const majorMultiple = 3; // Major coordinate nodes every 72px (X) x 54px (Y)

    const maxCols = Math.ceil(width / (2 * stepX)) + 2;
    const maxRows = Math.ceil(height / (2 * stepY)) + 2;
    const maxViewportRadius = Math.max(1, Math.hypot(width * 0.5, height * 0.5));

    // 1. Full-arena 2.5D coordinate dot-grid (covering the entire Phaser viewport & plinth)
    for (let col = -maxCols; col <= maxCols; col++) {
      const px = cx + col * stepX;
      if (px < -stepX || px > width + stepX) continue;

      for (let row = -maxRows; row <= maxRows; row++) {
        const py = cy + row * stepY;
        if (py < -stepY || py > height + stepY) continue;

        const dx = px - cx;
        const dy = py - cy;
        const distFromCenter = Math.hypot(dx, dy);
        const insidePlinth = distFromCenter <= r - 8;
        const onPlinthRim =
          distFromCenter > r - 8 && distFromCenter <= r + 14;

        // 2.5D depth attenuation: slightly brighter toward foreground (lower Y) and arena center
        const depthGradient = Phaser.Math.Clamp(
          0.72 + (py / Math.max(1, height)) * 0.42,
          0.65,
          1.15
        );
        const radialFade = insidePlinth
          ? 1
          : Phaser.Math.Clamp(
              1 - (distFromCenter - r) / (maxViewportRadius * 0.95),
              0.32,
              0.85
            );

        const isOrigin = col === 0 && row === 0;
        const isPrincipalAxis = col === 0 || row === 0;
        const isMajorNode =
          col % majorMultiple === 0 && row % majorMultiple === 0;

        if (isOrigin) {
          // Central (0, 0, 0) 2.5D origin beacon & crosshair dot cluster
          gg.fillStyle(0xf59e0b, 0.42);
          gg.fillRect(px - 4, py, 9, 1);
          gg.fillRect(px, py - 4, 1, 9);
          gg.fillStyle(0x38bdf8, 0.55);
          gg.fillRect(px - 1, py - 1, 3, 3);
        } else if (isMajorNode && !onPlinthRim) {
          // Major 2.5D coordinate lattice node (subtle 5px micro-crosshair + center dot)
          const baseAlpha = insidePlinth ? 0.22 : 0.13;
          const alpha = baseAlpha * depthGradient * radialFade;
          const color = isPrincipalAxis ? 0x38bdf8 : 0x64748b;

          gg.fillStyle(color, alpha * 0.75);
          gg.fillRect(px - 2, py, 5, 1);
          gg.fillRect(px, py - 2, 1, 5);

          gg.fillStyle(0x38bdf8, Math.min(0.34, alpha * 1.25));
          gg.fillRect(px, py, 1, 1);
        } else if (!onPlinthRim) {
          // Standard 2.5D coordinate dot
          const baseAlpha = isPrincipalAxis
            ? insidePlinth
              ? 0.2
              : 0.12
            : insidePlinth
              ? 0.14
              : 0.085;
          const alpha = baseAlpha * depthGradient * radialFade;
          const dotColor = isPrincipalAxis
            ? 0x38bdf8
            : insidePlinth
              ? 0x94a3b8
              : 0x64748b;

          gg.fillStyle(dotColor, alpha);
          gg.fillRect(px - 1, py - 1, 2, 2);
        }

        // Staggered isometric diamond sub-dot at half-step (visualizes 2.5D diagonal projection planes)
        const isoX = px + stepX * 0.5;
        const isoY = py + stepY * 0.5;
        const isoDist = Math.hypot(isoX - cx, isoY - cy);
        if (isoDist <= r - 12 || isoDist > r + 16) {
          const isoInside = isoDist <= r - 12;
          const isoAlpha =
            (isoInside ? 0.085 : 0.048) * depthGradient * radialFade;
          gg.fillStyle(isoInside ? 0x38bdf8 : 0x475569, isoAlpha);
          gg.fillRect(Math.round(isoX), Math.round(isoY), 1, 1);
        }
      }
    }

    // 2. Dotted principal axis sub-ticks (X = 0 and Y = 0 coordinate rails across the full arena)
    const axisTickStepX = 8;
    for (let x = cx % axisTickStepX; x < width; x += axisTickStepX) {
      if (Math.abs(x - cx) % stepX === 0) continue;
      const dist = Math.abs(x - cx);
      const inside = dist <= r - 8;
      gg.fillStyle(0x38bdf8, inside ? 0.12 : 0.055);
      gg.fillRect(Math.round(x), cy, 1, 1);
    }

    const axisTickStepY = 6;
    for (let y = cy % axisTickStepY; y < height; y += axisTickStepY) {
      if (Math.abs(y - cy) % stepY === 0) continue;
      const dist = Math.abs(y - cy);
      const inside = dist <= r - 8;
      gg.fillStyle(0x38bdf8, inside ? 0.12 : 0.055);
      gg.fillRect(cx, Math.round(y), 1, 1);
    }

    // 3. Concentric radial coordinate dot-rings (inner zones + outer spatial horizon ring)
    const ringRadii = [
      { radius: Math.round(r * 0.38), stepDeg: 10, color: 0x38bdf8, alpha: 0.16 },
      { radius: Math.round(r * 0.72), stepDeg: 6, color: 0x38bdf8, alpha: 0.14 },
      { radius: MAX_AGENT_RADIUS, stepDeg: 5, color: 0xf59e0b, alpha: 0.16 },
      { radius: r + 38, stepDeg: 5, color: 0x38bdf8, alpha: 0.1 },
    ];

    for (const ring of ringRadii) {
      for (let deg = 0; deg < 360; deg += ring.stepDeg) {
        const rad = Phaser.Math.DegToRad(deg);
        const rx = Math.round(cx + Math.cos(rad) * ring.radius);
        const ry = Math.round(cy + Math.sin(rad) * ring.radius);
        const isCardinal = deg % 45 === 0;
        gg.fillStyle(ring.color, isCardinal ? ring.alpha * 1.45 : ring.alpha);
        gg.fillRect(
          rx - (isCardinal ? 1 : 0),
          ry - (isCardinal ? 1 : 0),
          isCardinal ? 2 : 1,
          isCardinal ? 2 : 1
        );
      }
    }

    // 4. 2.5D vertical Z-axis elevation dot-columns along the front extruded plinth cliff (+18px drop)
    for (let angleDeg = 20; angleDeg <= 160; angleDeg += 10) {
      const rad = Phaser.Math.DegToRad(angleDeg);
      const rimX = Math.round(cx + Math.cos(rad) * (r + 8));
      const rimTopY = Math.round(cy + Math.sin(rad) * (r + 4));
      for (let dz = 3; dz <= 15; dz += 4) {
        gg.fillStyle(0x38bdf8, 0.13);
        gg.fillRect(rimX, rimTopY + dz, 1, 1);
      }
    }
  }

  private triggerClickRipple(
    worldX: number,
    worldY: number,
    hexColor = 0xf59e0b
  ) {
    const ripple = this.add.circle(worldX, worldY, 4, hexColor, 0);
    ripple.setStrokeStyle(1.5, hexColor, 0.8);
    this.tweens.add({
      targets: ripple,
      radius: 20,
      alpha: 0,
      duration: 240,
      ease: 'Cubic.easeOut',
      onComplete: () => ripple.destroy(),
    });
  }

  /**
   * Plays a multi-ring radial pulse ('ping') animation on the Phaser scene
   * whenever an agent is dispatched or when the Terminal displays a new message.
   */
  private triggerActivityPing(
    worldX: number,
    worldY: number,
    hexColor = 0xf59e0b,
    variant: 'dispatch' | 'terminal' = 'dispatch'
  ) {
    const primaryRing = this.add
      .circle(
        worldX,
        worldY,
        10,
        hexColor,
        variant === 'terminal' ? 0.22 : 0.16
      )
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

    const coreBeacon = this.add
      .circle(worldX, worldY, 9, hexColor, 0.45)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setDepth(15);

    this.tweens.add({
      targets: coreBeacon,
      scaleX: 2.3,
      scaleY: 2.3,
      alpha: 0,
      duration: 340,
      ease: 'Sine.easeOut',
      onComplete: () => coreBeacon.destroy(),
    });
  }

  public setGridVisibility(visible: boolean) {
    this.showGrid = visible;
    this.renderGridOverlay();
  }

  public setSelectedAgent(agentId: string | null) {
    this.selectedId = agentId;
    this.drawSelectionHighlight();
  }

  private drawSelectionHighlight() {
    if (!this.selectionRing) return;
    this.selectionRing.clear();
    if (!this.selectedId) return;
    const container = this.agentContainers.get(this.selectedId);
    const agent = this.agentDataMap.get(this.selectedId);
    if (!container) return;

    const ringHex = agent?.color
      ? Phaser.Display.Color.HexStringToColor(agent.color).color
      : 0xf59e0b;

    this.selectionRing.lineStyle(2, ringHex, 0.95);
    this.selectionRing.strokeCircle(container.x, container.y + 2, 23);
  }

  public handleServerEvent(payload: ArenaWebSocketEvent) {
    if (!this.isCreated) return;

    if (payload.type === 'init_arena' && Array.isArray(payload.agents)) {
      this.clearAllIdleFlexes();
      this.clearAllWorkVfx();
      this.agentContainers.forEach((c) => c.destroy());
      this.agentContainers.clear();
      this.agentDataMap.clear();
      this.agentTaskMap.clear();
      this.clearAllOutputBubbles();
      payload.agents.forEach((agent) => this.upsertAgent(agent, 'agent_spawn'));
    } else if (
      (payload.type === 'agent_spawn' ||
        payload.type === 'agent_move' ||
        payload.type === 'agent_state') &&
      payload.agent
    ) {
      this.upsertAgent(payload.agent, payload.type);
    } else if (payload.type === 'task_output') {
      let targetContainer: Phaser.GameObjects.Container | undefined;
      let resolvedColorHex = payload.color || '#22D3EE';
      let resolvedAgentName =
        payload.agentName || payload.agent?.name || 'Athena';
      let resolvedAgentKey =
        payload.agentId || payload.agent?.id || resolvedAgentName.toLowerCase();

      const targetId = payload.agentId || payload.agent?.id;
      if (targetId && this.agentContainers.has(targetId)) {
        targetContainer = this.agentContainers.get(targetId);
        resolvedAgentKey = targetId;
        const agentData = this.agentDataMap.get(targetId);
        if (agentData?.name) {
          resolvedAgentName = agentData.name;
        }
        if (!payload.color && agentData?.color) {
          resolvedColorHex = agentData.color;
        }
      } else if (payload.agentName) {
        const nameLower = payload.agentName.toLowerCase();
        this.agentDataMap.forEach((ag, id) => {
          if (!targetContainer && ag.name.toLowerCase() === nameLower) {
            targetContainer = this.agentContainers.get(id);
            resolvedAgentKey = id;
            resolvedAgentName = ag.name;
            if (!payload.color && ag.color) {
              resolvedColorHex = ag.color;
            }
          }
        });
      }

      const pingX = targetContainer ? targetContainer.x : this.center.x;
      const pingY = targetContainer ? targetContainer.y : this.center.y;
      const colorNum = Phaser.Display.Color.HexStringToColor(
        resolvedColorHex
      ).color;

      this.triggerActivityPing(pingX, pingY, colorNum, 'terminal');

      if (payload.output) {
        this.spawnFloatingOutputBubble(
          resolvedAgentKey,
          pingX,
          pingY,
          payload.output,
          resolvedAgentName,
          resolvedColorHex,
          targetContainer
        );
      }
    } else if (payload.type === 'arena_reset') {
      this.clearAllIdleFlexes();
      this.clearAllWorkVfx();
      this.activeDragState = null;
      this.agentContainers.forEach((c) => c.destroy());
      this.agentContainers.clear();
      this.agentDataMap.clear();
      this.agentTaskMap.clear();
      this.clearAllOutputBubbles();
      this.selectionRing.clear();
      this.dragConstraintRing.clear();
      this.selectedId = null;
      this.renderCyberPantheonThrones(this.time?.now || 0);
    }
  }

  private getRoleLabelForAgent(agent: ArenaAgent): string {
    if (agent.role && agent.role.trim().length > 0) {
      return agent.role.trim();
    }
    const idNorm = (agent.id || '').toLowerCase();
    const nameNorm = (agent.name || '').toLowerCase();
    if (idNorm.includes('zeus') || nameNorm.includes('zeus')) {
      return 'Orchestrator';
    }
    if (idNorm.includes('athena') || nameNorm.includes('athena')) {
      return 'Conversational / Chat';
    }
    if (idNorm.includes('hephaestus') || nameNorm.includes('hephaestus')) {
      return 'Database & Backend';
    }
    if (idNorm.includes('helios') || nameNorm.includes('helios')) {
      return 'Frontend';
    }
    if (idNorm.includes('hades') || nameNorm.includes('hades')) {
      return 'Systems & Security';
    }
    if (idNorm.includes('poseidon') || nameNorm.includes('poseidon')) {
      return 'API & Network';
    }
    if (idNorm.includes('hermes') || nameNorm.includes('hermes')) {
      return 'Messenger & Context Intel';
    }
    return 'Specialist';
  }

  /**
   * Resolves the initial 3-5s simulated work state ('coding' or 'reviewing') on spawn.
   */
  private resolveWorkExecutionState(agent: ArenaAgent): AgentState {
    const idNorm = (agent.id || '').toLowerCase();
    const stateNorm = (agent.state || '').toLowerCase();
    if (stateNorm === 'working') {
      return 'working';
    }
    if (idNorm.includes('zeus') || stateNorm === 'orchestrating') {
      return 'orchestrating';
    }
    if (
      stateNorm === 'reviewing' ||
      idNorm.includes('hades') ||
      idNorm.includes('athena') ||
      idNorm.includes('hermes')
    ) {
      return 'reviewing';
    }
    return 'coding';
  }

  /**
   * Spawns or updates an agent statically in the arena using preloaded external PNG textures.
   */
  private upsertAgent(
    agent: ArenaAgent,
    eventType: 'agent_spawn' | 'agent_move' | 'agent_state'
  ) {
    if (this.draggingAgentIds.has(agent.id) && eventType === 'agent_move') {
      return;
    }

    const activeState: AgentState =
      eventType === 'agent_spawn'
        ? this.resolveWorkExecutionState(agent)
        : agent.state;

    const resolvedCoords =
      activeState === 'docks'
        ? (() => {
            const slot = this.computeTerminalDockSlot(agent.id);
            return { x: slot.relX, y: slot.relY };
          })()
        : this.clampCoordinatesToArena(agent.x, agent.y);

    const prevAgent = this.agentDataMap.get(agent.id);
    const updatedAgent: ArenaAgent = {
      ...agent,
      role: this.getRoleLabelForAgent(agent),
      state: activeState,
      x: resolvedCoords.x,
      y: resolvedCoords.y,
    };
    this.agentDataMap.set(agent.id, updatedAgent);

    const targetScreenX = this.center.x + resolvedCoords.x;
    const targetScreenY = this.center.y + resolvedCoords.y;
    const agentColorNum = Phaser.Display.Color.HexStringToColor(
      updatedAgent.color || '#F59E0B'
    ).color;

    if (this.agentContainers.has(agent.id)) {
      const container = this.agentContainers.get(agent.id)!;
      container.setPosition(targetScreenX, targetScreenY);

      const stateChanged = prevAgent?.state !== updatedAgent.state;
      const isActiveState =
        updatedAgent.state === 'orchestrating' ||
        updatedAgent.state === 'working' ||
        updatedAgent.state === 'coding' ||
        updatedAgent.state === 'reviewing' ||
        updatedAgent.state === 'moving';

      if (
        eventType === 'agent_spawn' ||
        eventType === 'agent_move' ||
        isActiveState ||
        stateChanged
      ) {
        this.resetAgentIdleTimer(agent.id);
      }

      if (updatedAgent.state === 'idle' || updatedAgent.state === 'docks') {
        const activeTask = this.agentTaskMap.get(agent.id);
        if (activeTask) {
          activeTask.active = false;
        }
        this.cleanupAgentWorkVfx(agent.id);
      }

      const existingRoleTag = container.getByName(
        'roleTag'
      ) as Phaser.GameObjects.Text | null;
      if (existingRoleTag) {
        existingRoleTag.setText(updatedAgent.role);
      }

      const existingNameTag = container.getByName(
        'nameTag'
      ) as Phaser.GameObjects.Text | null;
      if (existingNameTag) {
        existingNameTag.setText(updatedAgent.name);
        existingNameTag.setColor(updatedAgent.color || '#F8FAFC');
      }

      this.applyAgentStateVisuals(container, updatedAgent.state);

      if (eventType === 'agent_spawn') {
        playAgentSpawnSound(updatedAgent.name || updatedAgent.id);
        this.triggerActivityPing(
          targetScreenX,
          targetScreenY,
          agentColorNum,
          'dispatch'
        );
        this.playSpawnVFX(
          targetScreenX,
          targetScreenY,
          updatedAgent.name || updatedAgent.id,
          container
        );
        this.startAgentWorkExecution(agent.id, activeState, agentColorNum);
      } else if (
        eventType === 'agent_state' &&
        (updatedAgent.state === 'orchestrating' ||
          updatedAgent.state === 'working' ||
          updatedAgent.state === 'coding' ||
          updatedAgent.state === 'reviewing')
      ) {
        playToolTransitionSound('dispatch');
        this.triggerActivityPing(
          targetScreenX,
          targetScreenY,
          agentColorNum,
          'dispatch'
        );
        this.startAgentWorkExecution(
          agent.id,
          updatedAgent.state,
          agentColorNum
        );
      }

      if (this.selectedId === agent.id) {
        this.drawSelectionHighlight();
      }
      return;
    }

    playAgentSpawnSound(updatedAgent.name || updatedAgent.id);
    this.triggerActivityPing(
      targetScreenX,
      targetScreenY,
      agentColorNum,
      'dispatch'
    );

    const shadow = this.add
      .ellipse(0, 15, 28, 10, 0x05080f, 0.8)
      .setName('agentShadow');

    const statePulseRing = this.add
      .graphics()
      .setName('statePulseRing');

    const colorPedestal = this.add
      .ellipse(0, 14, 24, 9, agentColorNum, 0.28)
      .setStrokeStyle(1.5, agentColorNum, 0.85);

    const workUnderGfx = this.add
      .graphics()
      .setName('workUnderGfx');

    const spriteKey = this.getTextureKeyForAgent(updatedAgent);
    const sprite = this.add
      .sprite(0, 0, spriteKey)
      .setScale(1.0)
      .setName('agentSprite');

    const workOverGfx = this.add
      .graphics()
      .setName('workOverGfx');

    // Live pixel-art progress bar positioned directly beneath the floating status badge (y = -58)
    const taskProgressBar = this.add
      .graphics()
      .setName('taskProgressBar');

    // Floating status badge frame & live telemetry text positioned above the roleTag (y = -61 / -69)
    const statusBadgeGfx = this.add
      .graphics()
      .setName('statusBadgeGfx');

    const statusBadgeText = this.add
      .text(0, -61, '● STANDBY', {
        fontFamily: '"JetBrains Mono", monospace',
        fontSize: '8.5px',
        fontStyle: 'bold',
        color: '#94A3B8',
      })
      .setOrigin(0.5)
      .setName('statusBadgeText');

    // Compact, strictly aesthetic Role and Name labels (no coordinate numbers)
    const roleTag = this.add
      .text(0, -46, updatedAgent.role, {
        fontFamily: '"JetBrains Mono", monospace',
        fontSize: '9px',
        color: '#94A3B8',
        backgroundColor: '#090D16E6',
        padding: { x: 4, y: 1 },
      })
      .setOrigin(0.5)
      .setName('roleTag');

    const nameTag = this.add
      .text(0, -31, updatedAgent.name, {
        fontFamily: '"JetBrains Mono", monospace',
        fontSize: '11px',
        color: updatedAgent.color || '#F8FAFC',
        backgroundColor: '#0B0F17EB',
        padding: { x: 5, y: 1.5 },
      })
      .setOrigin(0.5)
      .setName('nameTag');

    // Compute deterministic per-agent phase offset so idle breathing cycles asynchronously
    let phaseSeed = 0;
    for (let i = 0; i < updatedAgent.id.length; i++) {
      phaseSeed = (phaseSeed * 31 + updatedAgent.id.charCodeAt(i)) % 628;
    }
    const breathPhase = phaseSeed / 100;

    const container = this.add.container(targetScreenX, targetScreenY, [
      shadow,
      statePulseRing,
      colorPedestal,
      workUnderGfx,
      sprite,
      workOverGfx,
      taskProgressBar,
      statusBadgeGfx,
      statusBadgeText,
      roleTag,
      nameTag,
    ]);
    container.setDepth(5);
    container.setData('agentId', updatedAgent.id);
    container.setData('breathPhase', breathPhase);

    container.setInteractive({
      hitArea: new Phaser.Geom.Rectangle(-45, -65, 90, 110),
      hitAreaCallback: Phaser.Geom.Rectangle.Contains,
      draggable: true,
      useHandCursor: true,
    });
    this.input.setDraggable(container);

    container.on('pointerdown', () => {
      this.selectedId = updatedAgent.id;
      this.drawSelectionHighlight();
      if (this.onAgentSelect) {
        this.onAgentSelect(updatedAgent.id);
      }
    });

    this.agentContainers.set(agent.id, container);
    this.resetAgentIdleTimer(agent.id);

    this.applyAgentStateVisuals(container, updatedAgent.state);
    this.playSpawnVFX(
      targetScreenX,
      targetScreenY,
      updatedAgent.name || updatedAgent.id,
      container
    );
    if (
      updatedAgent.state === 'orchestrating' ||
      updatedAgent.state === 'working' ||
      updatedAgent.state === 'coding' ||
      updatedAgent.state === 'reviewing'
    ) {
      this.startAgentWorkExecution(agent.id, activeState, agentColorNum);
    }

    this.selectedId = agent.id;
    this.drawSelectionHighlight();
  }

  /**
   * Spawn VFX Router:
   * Uses raw this.add.graphics() with fillRect and lineTo math to render jagged,
   * choppy character-specific effects without particle emitters or smooth tweens.
   */
  private playSpawnVFX(
    x: number,
    y: number,
    agentName: string,
    container?: Phaser.GameObjects.Container
  ) {
    const key = (agentName || '').toLowerCase();

    if (container) {
      this.tweens.killTweensOf(container);
      container.setScale(1, 1);
      container.setAlpha(1);
    }

    if (key.includes('athena')) {
      // Athena (Wireframe Snap):
      // Draw jagged cyan wireframe boxes around her that randomly offset by 5-10 pixels every single frame for 200ms
      const gfx = this.add.graphics({ x, y }).setDepth(17);
      const colors = [0x22d3ee, 0x06b6d4, 0x67e8f9];

      const drawWireframeSnap = () => {
        if (!gfx.scene) return;
        gfx.clear();

        for (let i = 0; i < 3; i++) {
          const offsetX =
            (Math.random() < 0.5 ? -1 : 1) * Phaser.Math.Between(5, 10);
          const offsetY =
            (Math.random() < 0.5 ? -1 : 1) * Phaser.Math.Between(5, 10);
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

          // Corner anchor squares via raw fillRect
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
      // Hades (VHS Tear):
      // Loop 5-8 random horizontal black and purple rectangles (fillRect) across his coordinates
      // with varying widths and random X offsets, flashing for exactly 100ms to simulate screen tearing
      const gfx = this.add.graphics({ x, y }).setDepth(17);
      const palette = [0x000000, 0x581c87, 0x090d16, 0x9333ea, 0x3b0764];

      const renderVHSTear = () => {
        if (!gfx.scene) return;
        gfx.clear();
        const barCount = Phaser.Math.Between(5, 8);
        for (let i = 0; i < barCount; i++) {
          const width = Phaser.Math.Between(36, 92);
          const height = Phaser.Math.Between(3, 8);
          const offsetX =
            Phaser.Math.Between(-30, 30) - Math.floor(width / 2);
          const sliceY = -28 + i * 8 + Phaser.Math.Between(-2, 2);
          const color = palette[i % palette.length];

          gfx.fillStyle(color, 0.95);
          gfx.fillRect(offsetX, sliceY, width, height);
        }
      };

      renderVHSTear();
      this.time.delayedCall(50, renderVHSTear);
      this.time.delayedCall(100, () => {
        gfx.destroy();
      });
      return;
    }

    if (key.includes('helios')) {
      // Helios (Broken Glass):
      // Use beginPath() and lineTo() to draw 6 jagged, asymmetrical gold polygons shooting outward.
      // Do not use tweens; flash them on and off over 4 frames so it looks choppy.
      const gfx = this.add.graphics({ x, y }).setDepth(17);
      const shardColors = [0xfbbf24, 0xf59e0b, 0xfef08a, 0xd97706];

      const renderShards = (reachBoost: number) => {
        if (!gfx.scene) return;
        gfx.clear();
        for (let i = 0; i < 6; i++) {
          const baseAngle = (i * Math.PI * 2) / 6 + (i % 2 === 0 ? 0.14 : -0.19);
          const innerR = 6 + (i % 3) * 3;
          const outerR = 30 + (i % 2) * 14 + reachBoost;
          const sideA = baseAngle - 0.22 - (i % 2) * 0.08;
          const sideB = baseAngle + 0.17 + ((i + 1) % 2) * 0.11;
          const jagAngle = baseAngle + 0.06;

          const x0 = Math.cos(baseAngle) * innerR;
          const y0 = Math.sin(baseAngle) * innerR;
          const x1 = Math.cos(sideA) * (outerR * 0.62);
          const y1 = Math.sin(sideA) * (outerR * 0.62);
          const x2 = Math.cos(jagAngle) * outerR;
          const y2 = Math.sin(jagAngle) * outerR;
          const x3 = Math.cos(sideB) * (outerR * 0.48);
          const y3 = Math.sin(sideB) * (outerR * 0.48);

          gfx.fillStyle(shardColors[i % shardColors.length], 0.92);
          gfx.lineStyle(1.5, 0xfef08a, 1);
          gfx.beginPath();
          gfx.moveTo(x0, y0);
          gfx.lineTo(x1, y1);
          gfx.lineTo(x2, y2);
          gfx.lineTo(x3, y3);
          gfx.lineTo(x0, y0);
          gfx.fillPath();
          gfx.strokePath();
        }
      };

      // Frame 0: ON
      renderShards(0);
      let frame = 0;
      const stepFrames = () => {
        frame += 1;
        if (!gfx.scene) {
          this.events.off('update', stepFrames);
          return;
        }
        if (frame === 1) {
          // Frame 1: OFF
          gfx.clear();
        } else if (frame === 2) {
          // Frame 2: ON (further outward)
          renderShards(14);
        } else if (frame === 3) {
          // Frame 3: OFF
          gfx.clear();
        } else {
          // Frame 4: Flash & destroy
          this.events.off('update', stepFrames);
          gfx.destroy();
        }
      };

      this.events.on('update', stepFrames);
      return;
    }

    if (key.includes('poseidon')) {
      // Poseidon (Hex Glitch):
      // Generate a clustered grid of 8x8 cyan squares that render with randomized alpha values
      // and jaggedly snap out of existence.
      const gfx = this.add.graphics({ x, y }).setDepth(17);
      const cyanShades = [0x06b6d4, 0x22d3ee, 0x38bdf8, 0x0284c7];
      const cells: Array<{ gx: number; gy: number; color: number; active: boolean }> = [];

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
          const randomAlpha = Phaser.Math.FloatBetween(0.25, 1.0);
          gfx.fillStyle(cell.color, randomAlpha);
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
          // Jaggedly snap random cells out of existence
          for (const cell of cells) {
            if (cell.active && Math.random() < 0.45) {
              cell.active = false;
            }
          }
          renderHexGrid();
        },
      });
      return;
    }

    if (key.includes('zeus')) {
      // Zeus (Lightning Strike):
      // Jagged vertical yellow/white bolt using lineTo and fillRect + camera shake
      const bolt = this.add.graphics({ x, y }).setDepth(18);
      const drawBolt = (jitter: number) => {
        if (!bolt.scene) return;
        bolt.clear();
        bolt.lineStyle(6, 0xfacc15, 0.9);
        bolt.beginPath();
        bolt.moveTo(0, -320);
        bolt.lineTo(-10 + jitter, -220);
        bolt.lineTo(9 - jitter, -130);
        bolt.lineTo(-8 + jitter, -55);
        bolt.lineTo(0, 14);
        bolt.strokePath();

        bolt.lineStyle(2.5, 0xffffff, 1);
        bolt.beginPath();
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

    // Hephaestus (Block Drop):
    // Draw heavy red and orange squares that snap downward in raw 10-pixel increments.
    // Absolutely no smooth tweens.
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
        gfx.lineStyle(1, 0x090d16, 0.9);
        gfx.beginPath();
        gfx.moveTo(b.bx, b.by);
        gfx.lineTo(b.bx + b.size, b.by);
        gfx.lineTo(b.bx + b.size, b.by + b.size);
        gfx.lineTo(b.bx, b.by + b.size);
        gfx.lineTo(b.bx, b.by);
        gfx.strokePath();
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
        // Snap downward in raw 10-pixel increments
        for (const b of blocks) {
          b.by += 10;
        }
        renderBlocks();
      },
    });
  }
}

export const PhaserArena = forwardRef<PhaserArenaHandle, PhaserArenaProps>(
  (
    {
      onAgentDragMove,
      onAgentStateChange,
      onSelectAgent,
      selectedAgentId,
      onSceneReady,
    },
    ref
  ) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const gameRef = useRef<Phaser.Game | null>(null);
    const pendingEventsRef = useRef<ArenaWebSocketEvent[]>([]);
    const callbacksRef = useRef({
      onAgentDragMove,
      onAgentStateChange,
      onSelectAgent,
      onSceneReady,
    });

    useEffect(() => {
      callbacksRef.current = {
        onAgentDragMove,
        onAgentStateChange,
        onSelectAgent,
        onSceneReady,
      };
    }, [onAgentDragMove, onAgentStateChange, onSelectAgent, onSceneReady]);

    useEffect(() => {
      if (!containerRef.current || gameRef.current) return;

      const arenaScene = new TartarusArenaScene({
        onAgentDragEnd: (agent: ArenaAgent) =>
          callbacksRef.current.onAgentDragMove(agent),
        onAgentStateChange: (agentId: string, newState: AgentState) =>
          callbacksRef.current.onAgentStateChange?.(agentId, newState),
        onAgentSelect: (id: string) =>
          callbacksRef.current.onSelectAgent(id),
        onReadyCallback: () => {
          if (pendingEventsRef.current.length > 0) {
            const queued = [...pendingEventsRef.current];
            pendingEventsRef.current = [];
            queued.forEach((ev) => arenaScene.handleServerEvent(ev));
          }
          if (callbacksRef.current.onSceneReady) {
            callbacksRef.current.onSceneReady();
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
        input: {
          keyboard: false,
        },
        scale: {
          mode: Phaser.Scale.RESIZE,
          autoCenter: Phaser.Scale.CENTER_BOTH,
        },
        scene: [arenaScene],
      });

      gameRef.current = game;

      const syncCanvasSize = () => {
        if (!gameRef.current || !containerRef.current) return;
        const w =
          containerRef.current.clientWidth ||
          window.innerWidth ||
          1280;
        const h =
          containerRef.current.clientHeight ||
          window.innerHeight ||
          720;
        if (w > 0 && h > 0) {
          gameRef.current.scale.resize(w, h);
        }
      };

      const resizeObserver =
        typeof ResizeObserver !== 'undefined'
          ? new ResizeObserver(() => syncCanvasSize())
          : null;
      if (resizeObserver && containerRef.current) {
        resizeObserver.observe(containerRef.current);
      }

      window.addEventListener('resize', syncCanvasSize);
      document.addEventListener('fullscreenchange', syncCanvasSize);

      return () => {
        window.removeEventListener('resize', syncCanvasSize);
        document.removeEventListener('fullscreenchange', syncCanvasSize);
        if (resizeObserver) {
          resizeObserver.disconnect();
        }
        if (gameRef.current) {
          gameRef.current.destroy(true);
          gameRef.current = null;
        }
      };
    }, []);

    useEffect(() => {
      const scene = gameRef.current?.scene?.getScene(
        'TartarusArenaScene'
      ) as TartarusArenaScene | undefined;
      if (scene && scene.isSceneReady()) {
        scene.setSelectedAgent(selectedAgentId);
      }
    }, [selectedAgentId]);

    useImperativeHandle(ref, () => ({
      dispatchEventToScene: (event: ArenaWebSocketEvent) => {
        const scene = gameRef.current?.scene?.getScene(
          'TartarusArenaScene'
        ) as TartarusArenaScene | undefined;
        if (scene && scene.isSceneReady()) {
          scene.handleServerEvent(event);
        } else {
          pendingEventsRef.current.push(event);
        }
      },
      setZoom: (zoom: number) => {
        const scene = gameRef.current?.scene?.getScene(
          'TartarusArenaScene'
        ) as TartarusArenaScene | undefined;
        if (scene && scene.cameras?.main) {
          scene.cameras.main.setZoom(zoom);
        }
      },
      resetCamera: () => {
        const scene = gameRef.current?.scene?.getScene(
          'TartarusArenaScene'
        ) as TartarusArenaScene | undefined;
        if (scene && scene.cameras?.main) {
          scene.cameras.main.setZoom(1);
          scene.cameras.main.centerOn(
            scene.scale.width / 2,
            scene.scale.height / 2
          );
        }
      },
      setGridVisible: (visible: boolean) => {
        const scene = gameRef.current?.scene?.getScene(
          'TartarusArenaScene'
        ) as TartarusArenaScene | undefined;
        if (scene && scene.isSceneReady()) {
          scene.setGridVisibility(visible);
        }
      },
    }));

    return (
      <div
        ref={containerRef}
        className="w-full h-full bg-[#0B0F17] overflow-hidden select-none"
        aria-label="Project Tartarus 2.5D Circular Arena Canvas"
      />
    );
  }
);
