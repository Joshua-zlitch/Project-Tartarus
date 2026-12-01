import React, { useEffect, useRef, useImperativeHandle, forwardRef } from 'react';
import Phaser from 'phaser';
import { AgentState, ArenaAgent, ArenaWebSocketEvent } from '../types/arena';
import {
  playDockProximityTick,
  playDockSnapSound,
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
  private olympusBg!: Phaser.GameObjects.Image;
  private olympusClouds!: Phaser.GameObjects.TileSprite;
  private arenaGraphics!: Phaser.GameObjects.Graphics;
  private gridGraphics!: Phaser.GameObjects.Graphics;
  private selectionRing!: Phaser.GameObjects.Graphics;
  private dragConstraintRing!: Phaser.GameObjects.Graphics;
  private agentContainers: Map<string, Phaser.GameObjects.Container> = new Map();
  private agentDataMap: Map<string, ArenaAgent> = new Map();
  private draggingAgentIds: Set<string> = new Set();
  private agentTaskMap: Map<string, AgentTaskExecutionState> = new Map();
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

    this.agentContainers.clear();
    this.agentDataMap.clear();
    this.draggingAgentIds.clear();
    this.agentTaskMap.clear();
    this.clearAllOutputBubbles();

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
    this.gridGraphics = this.add.graphics().setDepth(1);
    this.dragConstraintRing = this.add.graphics().setDepth(2);
    this.selectionRing = this.add.graphics().setDepth(3);

    this.renderCircularArena();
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

  private fitBackgroundToViewport(viewWidth: number, viewHeight: number) {
    if (!this.olympusBg || !this.olympusBg.width || !this.olympusBg.height) {
      return;
    }
    const scaleX = viewWidth / this.olympusBg.width;
    const scaleY = viewHeight / this.olympusBg.height;
    const coverScale = Math.max(scaleX, scaleY);
    this.olympusBg.setScale(coverScale);
  }

  update(time: number, delta: number) {
    if (!this.isCreated) return;

    // Slowly increment tilePositionX of the cloud TileSprite every frame
    if (this.olympusClouds) {
      this.olympusClouds.tilePositionX += delta * 0.018;
    }

    this.syncDockedAgentPositions();
    this.updateAgentTaskProgressBars(delta);
    this.updateAgentIdleBreathing(time);
    this.updateAgentStatusRings(time);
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
          (bubble.getData('floatOffsetY') as number | undefined) ?? -72;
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

    const startOffsetY = -64;
    const restOffsetY = -72;
    const exitOffsetY = -86;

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
   * Determines whether a canvas coordinate (screenX, screenY) is near the terminal container.
   */
  private isNearTerminalDock(screenX: number, screenY: number): boolean {
    const bounds = this.getTerminalBoundsInCanvas();
    const snapMarginX = 85;
    const snapMarginTop = 95;
    const snapMarginBottom = 50;

    return (
      screenX >= bounds.left - snapMarginX &&
      screenX <= bounds.right + snapMarginX &&
      screenY >= bounds.top - snapMarginTop &&
      screenY <= bounds.bottom + snapMarginBottom
    );
  }

  /**
   * Computes a neat dock slot along the top edge of the terminal container for a docked agent.
   */
  private computeTerminalDockSlot(agentId: string): {
    screenX: number;
    screenY: number;
    relX: number;
    relY: number;
  } {
    const bounds = this.getTerminalBoundsInCanvas();
    const dockedIds: string[] = [];

    this.agentDataMap.forEach((ag, id) => {
      if (ag.state === 'docks') {
        dockedIds.push(id);
      }
    });

    if (!dockedIds.includes(agentId)) {
      dockedIds.push(agentId);
    }

    const slotIndex = Math.max(0, dockedIds.indexOf(agentId));
    const slotSpacing = 62;
    const maxSlotsPerRow = Math.max(3, Math.floor((bounds.width - 36) / slotSpacing));
    const col = slotIndex % maxSlotsPerRow;
    const row = Math.floor(slotIndex / maxSlotsPerRow);

    const screenX = Math.round(bounds.left + 40 + col * slotSpacing);
    const screenY = Math.round(Math.max(66, bounds.top - 26 - row * 54));

    return {
      screenX,
      screenY,
      relX: Math.round(screenX - this.center.x),
      relY: Math.round(screenY - this.center.y),
    };
  }

  /**
   * Keeps any agents in the 'docks' state smoothly aligned to the terminal container
   * (e.g., when the terminal expands or collapses).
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
   * Draws the circular arena constraint ring and the Terminal Dock snap target zone while dragging.
   */
  private drawDragOverlayZones(
    agentId: string,
    dragX: number,
    dragY: number
  ) {
    this.dragConstraintRing.clear();

    // 1. Arena boundary ring
    this.dragConstraintRing.lineStyle(1.5, 0xf59e0b, 0.45);
    this.dragConstraintRing.strokeCircle(
      this.center.x,
      this.center.y,
      MAX_AGENT_RADIUS
    );

    // 2. Terminal Dock Snap Zone indicator above the terminal header
    const bounds = this.getTerminalBoundsInCanvas();
    const nearDock = this.isNearTerminalDock(dragX, dragY);
    const slot = this.computeTerminalDockSlot(agentId);

    const railLeft = bounds.left + 8;
    const railWidth = Math.max(120, bounds.width - 16);
    const railTop = Math.max(40, bounds.top - 52);
    const railHeight = 46;

    this.dragConstraintRing.fillStyle(
      nearDock ? 0x06b6d4 : 0x1e293b,
      nearDock ? 0.18 : 0.1
    );
    this.dragConstraintRing.fillRect(railLeft, railTop, railWidth, railHeight);

    this.dragConstraintRing.lineStyle(
      nearDock ? 2 : 1.25,
      nearDock ? 0x22d3ee : 0x38bdf8,
      nearDock ? 0.95 : 0.45
    );
    this.dragConstraintRing.strokeRect(
      railLeft,
      railTop,
      railWidth,
      railHeight
    );

    // Target dock slot reticle
    this.dragConstraintRing.lineStyle(
      nearDock ? 2 : 1,
      nearDock ? 0x22d3ee : 0x06b6d4,
      nearDock ? 0.95 : 0.55
    );
    this.dragConstraintRing.strokeEllipse(slot.screenX, slot.screenY + 12, 36, 14);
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

    if (stateKey === 'coding' || stateKey === 'active') {
      // CODING: Fast energetic compile pulse (0.0085 rad/ms) with sawtooth wave & orbiting pixel data blocks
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
   * True Idle 'Breathing' Animation:
   * Slightly scales and offsets each stationary character's body sprite using
   * a sine wave offset (Math.sin(time / 150 + phase) * 1.5) for vertical movement
   * and subtle width squashing so they bob and breathe dynamically on screen.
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
        } else {
          const speedDivisor =
            stateKey === 'orchestrating' ||
            stateKey === 'coding' ||
            stateKey === 'reviewing'
              ? 125
              : 150;
          const wave = Math.sin(time / speedDivisor + phase);
          const bobOffset = wave * 1.5;
          const squashX = baseScale * (1 - wave * 0.032);
          const stretchY = baseScale * (1 + wave * 0.042);

          agentSprite.setPosition(0, bobOffset);
          agentSprite.setScale(squashX, stretchY);

          if (agentShadow) {
            const shadowScale = 1 - wave * 0.08;
            agentShadow.setScale(shadowScale, shadowScale);
            agentShadow.setAlpha(0.75 - wave * 0.12);
          }
        }
      }
    });
  }

  /**
   * Advances the 3-5 second simulated task progress bar positioned above each agent's roleTag.
   * When the bar reaches 100%, it clears the bar and snaps the agent's visual state back to 'idle'
   * (unless the agent has been docked to the terminal).
   */
  private updateAgentTaskProgressBars(delta: number) {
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
        return;
      }

      taskState.elapsedMs += dt;
      const progress = Phaser.Math.Clamp(
        taskState.elapsedMs / taskState.durationMs,
        0,
        1
      );

      if (progress < 1) {
        this.drawPixelTaskProgressBar(
          taskBarGraphics,
          progress,
          taskState.barColorHex
        );
      } else {
        // Task execution finished: clear bar and snap agent state back to 'idle'
        taskState.active = false;
        taskBarGraphics.clear();

        const idleAgent: ArenaAgent = {
          ...agent,
          state: 'idle',
        };
        this.agentDataMap.set(agentId, idleAgent);
        this.applyAgentStateVisuals(container, 'idle');

        if (this.onAgentStateChange) {
          this.onAgentStateChange(agentId, 'idle');
        }
      }
    });
  }

  /**
   * Draws a crisp horizontal progress bar above the agent's roleTag (y = -62).
   */
  private drawPixelTaskProgressBar(
    g: Phaser.GameObjects.Graphics,
    progress: number,
    barColorHex: number
  ) {
    const barWidth = 38;
    const barHeight = 6;
    const x = -Math.floor(barWidth / 2);
    const y = -62;

    g.fillStyle(0x090d16, 0.95);
    g.fillRect(x - 1, y - 1, barWidth + 2, barHeight + 2);
    g.lineStyle(1, 0x334155, 0.95);
    g.strokeRect(x - 1, y - 1, barWidth + 2, barHeight + 2);

    g.fillStyle(0x111827, 0.95);
    g.fillRect(x, y, barWidth, barHeight);

    const totalSegments = 9;
    const filledSegments = Math.max(
      1,
      Math.round(Phaser.Math.Clamp(progress, 0, 1) * totalSegments)
    );
    const segWidth = 3;
    const segGap = 1;

    for (let i = 0; i < filledSegments; i++) {
      const segX = x + 1 + i * (segWidth + segGap);
      g.fillStyle(barColorHex, 1);
      g.fillRect(segX, y + 1, segWidth, barHeight - 2);
    }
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
        this.dragConstraintRing.clear();
        gameObject.setDepth(5);
        gameObject.setScale(1);
        gameObject.setData('wasNearDock', false);

        const existing = this.agentDataMap.get(agentId);
        const shouldDock = this.isNearTerminalDock(gameObject.x, gameObject.y);

        if (existing && shouldDock) {
          // Snap agent into 'docks' state near the terminal container
          playDockSnapSound();
          const activeTask = this.agentTaskMap.get(agentId);
          if (activeTask) {
            activeTask.active = false;
          }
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
              : existing.id === 'agent-zeus' &&
                  existing.state === 'orchestrating'
                ? 'orchestrating'
                : 'idle';

          const updatedAgent: ArenaAgent = {
            ...existing,
            state: restoredState,
            x: clamped.x,
            y: clamped.y,
          };
          this.agentDataMap.set(agentId, updatedAgent);
          this.syncDockedAgentPositions();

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
   * 'helios', 'poseidon', 'hades') for the given agent.
   */
  private getTextureKeyForAgent(agent: ArenaAgent): string {
    const idNorm = (agent.id || '').toLowerCase();
    const nameNorm = (agent.name || '').toLowerCase();
    const colorNorm = (agent.color || '').toLowerCase();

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

  public renderCircularArena() {
    const { x: cx, y: cy } = this.center;
    const r = ARENA_RADIUS;
    const width = this.scale.width;
    const height = this.scale.height;

    const g = this.arenaGraphics;
    g.clear();

    // Subtle 2.5D perspective horizon rays in deep background behind the obsidian plinth
    g.lineStyle(1, 0x38bdf8, 0.028);
    const maxRay = Math.hypot(width, height);
    for (let i = 0; i < 12; i++) {
      const angle = (i * Math.PI) / 6;
      g.lineBetween(
        cx + Math.cos(angle) * (r + 18),
        cy + Math.sin(angle) * (r + 18),
        cx + Math.cos(angle) * maxRay,
        cy + Math.sin(angle) * maxRay
      );
    }

    // 2.5D Drop shadow & extruded stone plinth
    g.fillStyle(0x05080f, 0.85);
    g.fillCircle(cx, cy + 26, r + 26);

    g.fillStyle(0x0d1322, 1);
    g.fillCircle(cx, cy + 18, r + 10);
    g.lineStyle(2, 0x1e293b, 1);
    g.strokeCircle(cx, cy + 18, r + 10);

    g.lineStyle(2, 0x1e293b, 0.75);
    for (let angleDeg = 15; angleDeg <= 165; angleDeg += 15) {
      const rad = Phaser.Math.DegToRad(angleDeg);
      const px = cx + Math.cos(rad) * (r + 8);
      const pyTop = cy + Math.sin(rad) * (r + 4);
      const pyBottom = cy + 18 + Math.sin(rad) * (r + 8);
      g.lineBetween(px, pyTop, px, pyBottom);
    }

    g.fillStyle(0x1e293b, 1);
    g.fillCircle(cx, cy, r + 10);
    g.lineStyle(3, 0x334155, 1);
    g.strokeCircle(cx, cy, r + 10);

    g.fillStyle(0x111827, 1);
    g.fillCircle(cx, cy, r);

    g.fillStyle(0x0f172a, 1);
    g.fillCircle(cx, cy, Math.round(r * 0.72));

    g.fillStyle(0x131c31, 1);
    g.fillCircle(cx, cy, Math.round(r * 0.38));

    g.lineStyle(2, 0xf59e0b, 0.35);
    g.strokeCircle(cx, cy, r - 6);

    for (let i = 0; i < 8; i++) {
      const angle = (i * Math.PI) / 4;
      const px = Math.round(cx + Math.cos(angle) * (r + 2));
      const py = Math.round(cy + Math.sin(angle) * (r + 2));

      g.fillStyle(0x05080f, 0.9);
      g.fillRect(px - 7, py - 4, 14, 14);
      g.fillStyle(0x334155, 1);
      g.fillRect(px - 6, py - 8, 12, 12);
      g.fillStyle(0xf59e0b, 0.9);
      g.fillRect(px - 2, py - 4, 4, 4);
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
      this.agentContainers.forEach((c) => c.destroy());
      this.agentContainers.clear();
      this.agentDataMap.clear();
      this.agentTaskMap.clear();
      this.clearAllOutputBubbles();
      this.selectionRing.clear();
      this.dragConstraintRing.clear();
      this.selectedId = null;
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
    return 'Specialist';
  }

  /**
   * Resolves the initial 3-5s simulated work state ('coding' or 'reviewing') on spawn.
   */
  private resolveWorkExecutionState(agent: ArenaAgent): AgentState {
    const idNorm = (agent.id || '').toLowerCase();
    const stateNorm = (agent.state || '').toLowerCase();
    if (idNorm.includes('zeus') || stateNorm === 'orchestrating') {
      return 'orchestrating';
    }
    if (
      stateNorm === 'reviewing' ||
      idNorm.includes('hades') ||
      idNorm.includes('athena')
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
        if (agent.id !== 'agent-zeus') {
          this.startAgentWorkExecution(agent.id, activeState, agentColorNum);
        }
      } else if (
        eventType === 'agent_state' &&
        (updatedAgent.state === 'orchestrating' ||
          updatedAgent.state === 'coding' ||
          updatedAgent.state === 'reviewing')
      ) {
        this.triggerActivityPing(
          targetScreenX,
          targetScreenY,
          agentColorNum,
          'dispatch'
        );
        if (agent.id !== 'agent-zeus') {
          this.startAgentWorkExecution(
            agent.id,
            updatedAgent.state,
            agentColorNum
          );
        }
      }

      if (this.selectedId === agent.id) {
        this.drawSelectionHighlight();
      }
      return;
    }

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

    const spriteKey = this.getTextureKeyForAgent(updatedAgent);
    const sprite = this.add
      .sprite(0, 0, spriteKey)
      .setScale(1.0)
      .setName('agentSprite');

    // Minimal pixel-art progress bar positioned directly above the roleTag (y = -62)
    const taskProgressBar = this.add
      .graphics()
      .setName('taskProgressBar');

    // Compact, strictly aesthetic Role and Name labels (no coordinate numbers)
    const roleTag = this.add
      .text(0, -48, updatedAgent.role, {
        fontFamily: '"JetBrains Mono", monospace',
        fontSize: '9px',
        color: '#94A3B8',
        backgroundColor: '#090D16E6',
        padding: { x: 4, y: 1 },
      })
      .setOrigin(0.5)
      .setName('roleTag');

    const nameTag = this.add
      .text(0, -32, updatedAgent.name, {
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
      sprite,
      taskProgressBar,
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

    this.applyAgentStateVisuals(container, updatedAgent.state);
    this.playSpawnVFX(
      targetScreenX,
      targetScreenY,
      updatedAgent.name || updatedAgent.id,
      container
    );
    if (agent.id !== 'agent-zeus') {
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

      return () => {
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
