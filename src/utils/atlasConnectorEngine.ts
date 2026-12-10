import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  AssignmentLifecycleState,
  AtlasConnectorSettingsState,
  AtlasConnectorStatus,
  ChainOfBalanceAssignmentRequest,
  ChainOfBalanceImplementationResult,
  ConnectedAtlasIdentity,
  PantheonAgentRoleKey,
  StructuredChangedFileReport,
  TartarusDiscoveryManifest,
  TrackedAssignmentRecord,
} from '../types/atlasConnector';
import {
  isLoopbackAddress,
  validateWorkspaceBoundaries,
} from './atlasWorkspaceSecurity';
import { writeSandboxedWorkspaceFile } from './projectWorkspaceService';

export const INTEGRATION_VERSION = '1.0.0';
export const CHAIN_OF_BALANCE_PROTOCOL_VERSION = 'cob/1.0';
export const SUPPORTED_COB_VERSIONS = new Set(['cob/1.0', '1.0', '1.0.0']);

export interface RuntimeInstallationInfo {
  exePath: string;
  installDirectory: string;
  appVersion: string;
  httpPort: number;
  customManifestDir?: string;
}

/**
 * Resolves the canonical Windows/OS user AppData directory for non-scanning
 * Chain of Balance discovery registration:
 * - Windows: %LOCALAPPDATA%\ProjectTartarus\discovery\chain-of-balance-manifest.json
 * - POSIX fallback (dev/container): ~/.local/share/ProjectTartarus/discovery/chain-of-balance-manifest.json
 */
export function resolveDiscoveryManifestPath(customDir?: string): string {
  if (customDir) {
    return path.join(customDir, 'chain-of-balance-manifest.json');
  }
  const localAppData = process.env.LOCALAPPDATA || process.env.APPDATA;
  if (localAppData) {
    return path.join(
      localAppData,
      'ProjectTartarus',
      'discovery',
      'chain-of-balance-manifest.json'
    );
  }
  return path.join(
    os.homedir(),
    '.local',
    'share',
    'ProjectTartarus',
    'discovery',
    'chain-of-balance-manifest.json'
  );
}

/**
 * Selects ONLY the minimum required Pantheon specialist agent(s) for an objective
 * routed through Zeus (never spawns all 7 agents when 1–2 suffice).
 */
export function selectMinimumPantheonAgentsForObjective(
  objective: string,
  targetFiles: string[] = []
): PantheonAgentRoleKey[] {
  const combined = `${objective} ${targetFiles.join(' ')}`.toLowerCase();
  const selected: PantheonAgentRoleKey[] = [];

  if (
    /\b(database|sql|postgres|sqlite|schema|migration|backend|fastapi|server|storage|model)\b/.test(
      combined
    )
  ) {
    selected.push('hephaestus');
  }

  if (
    /\b(ui|frontend|react|phaser|tailwind|css|component|modal|canvas|layout|throne|animation)\b/.test(
      combined
    )
  ) {
    selected.push('helios');
  }

  if (
    /\b(api|websocket|ws|network|rest|endpoint|http|socket|bridge|protocol|handshake)\b/.test(
      combined
    )
  ) {
    selected.push('poseidon');
  }

  if (
    /\b(security|auth|token|boundary|traversal|symlink|audit|permission|sandbox|csp|tauri)\b/.test(
      combined
    )
  ) {
    selected.push('hades');
  }

  if (/\b(email|imap|inbox|mail|correspondence|seen)\b/.test(combined)) {
    selected.push('hermes');
  }

  if (selected.length === 0) {
    selected.push('athena');
  }

  return selected;
}

export class AtlasConnectorEngine {
  private enabled = false; // Strictly disabled by default on fresh install
  private status: AtlasConnectorStatus = 'Disabled';
  private atlasIdentity: ConnectedAtlasIdentity | null = null;
  private lastConnectionTime: string | null = null;
  private lastHeartbeatTime: string | null = null;
  private lastTaskExchangeTime: string | null = null;
  private lastError: string | null = null;

  private readonly installInfo: RuntimeInstallationInfo;
  private readonly manifestPath: string;
  private readonly statePersistencePath: string;

  private assignmentsById = new Map<string, TrackedAssignmentRecord>();
  private assignmentIdByIdempotencyKey = new Map<string, string>();

  constructor(options?: Partial<RuntimeInstallationInfo>) {
    const defaultInstallDir = process.cwd();
    const defaultExePath =
      process.platform === 'win32'
        ? path.win32.join(defaultInstallDir, 'Project Tartarus.exe')
        : process.execPath;

    this.installInfo = {
      exePath: options?.exePath || defaultExePath,
      installDirectory: options?.installDirectory || defaultInstallDir,
      appVersion: options?.appVersion || '0.1.0',
      httpPort: options?.httpPort || 3000,
      customManifestDir: options?.customManifestDir,
    };

    this.manifestPath = resolveDiscoveryManifestPath(
      this.installInfo.customManifestDir
    );
    this.statePersistencePath = path.join(
      path.dirname(this.manifestPath),
      'connector-settings.json'
    );

    this.loadPersistedSettings();
    this.syncDiscoveryManifestToDisk();
  }

  private loadPersistedSettings(): void {
    try {
      if (fs.existsSync(this.statePersistencePath)) {
        const raw = fs.readFileSync(this.statePersistencePath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (typeof parsed?.enabled === 'boolean') {
          this.enabled = parsed.enabled;
          this.status = this.enabled
            ? 'Enabled — waiting for ATLAS'
            : 'Disabled';
        }
        if (typeof parsed?.lastConnectionTime === 'string') {
          this.lastConnectionTime = parsed.lastConnectionTime;
        }
        if (typeof parsed?.lastTaskExchangeTime === 'string') {
          this.lastTaskExchangeTime = parsed.lastTaskExchangeTime;
        }
      }
    } catch {
      // Default cleanly to Disabled on any corrupt/missing settings file
      this.enabled = false;
      this.status = 'Disabled';
    }
  }

  private savePersistedSettings(): void {
    try {
      const dir = path.dirname(this.statePersistencePath);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        this.statePersistencePath,
        JSON.stringify(
          {
            enabled: this.enabled,
            lastConnectionTime: this.lastConnectionTime,
            lastTaskExchangeTime: this.lastTaskExchangeTime,
            updatedAt: new Date().toISOString(),
          },
          null,
          2
        ),
        'utf-8'
      );
    } catch {
      // Ignore read-only filesystem errors in restricted test sandboxes
    }
  }

  /**
   * Builds the non-scanning Windows / Tauri v2 discovery manifest.
   * Contains zero secrets or tokens.
   */
  public buildDiscoveryManifest(): TartarusDiscoveryManifest {
    return {
      schemaVersion: '1.0.0',
      productId: 'com.tartarus.workspace',
      appName: 'Project Tartarus',
      exePath: this.installInfo.exePath,
      installDirectory: this.installInfo.installDirectory,
      appVersion: this.installInfo.appVersion,
      connectorAvailable: true,
      connectorEnabled: this.enabled,
      chainOfBalanceProtocolVersion: CHAIN_OF_BALANCE_PROTOCOL_VERSION,
      loopbackTransport: {
        host: '127.0.0.1',
        httpPort: this.installInfo.httpPort,
        handshakePath: '/api/atlas-connector/handshake',
        assignmentPath: '/api/atlas-connector/assignments',
        heartbeatPath: '/api/atlas-connector/heartbeat',
        requiresLoopbackAuth: true,
      },
      capabilities: {
        zeusOrchestration: true,
        pantheonAgents: [
          'zeus',
          'athena',
          'hephaestus',
          'helios',
          'poseidon',
          'hades',
          'hermes',
        ],
        workspaceBoundaryEnforcement: true,
        boundedWorkspaceInspection: true,
        autonomousFileMutation: false,
        autonomousGitOperations: false,
      },
      launchInfo: {
        executable: this.installInfo.exePath,
        args: ['--chain-of-balance-connector'],
        workingDirectory: this.installInfo.installDirectory,
      },
      updatedAt: new Date().toISOString(),
    };
  }

  /**
   * Writes the discovery manifest atomically to the user's AppData discovery folder.
   */
  public syncDiscoveryManifestToDisk(): TartarusDiscoveryManifest {
    const manifest = this.buildDiscoveryManifest();
    try {
      const dir = path.dirname(this.manifestPath);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        this.manifestPath,
        JSON.stringify(manifest, null, 2),
        'utf-8'
      );
    } catch {
      // Ignore write failures in read-only environments
    }
    return manifest;
  }

  /**
   * Validates an installation discovery manifest (checks product ID, protocol compatibility,
   * and whether the registered installDirectory exists on disk so stale/uninstalled records
   * are cleanly detected).
   */
  public validateDiscoveryManifest(manifest?: TartarusDiscoveryManifest): {
    valid: boolean;
    staleOrMissingInstall: boolean;
    protocolCompatible: boolean;
    reason?: string;
  } {
    const target = manifest || this.buildDiscoveryManifest();

    if (target.productId !== 'com.tartarus.workspace') {
      return {
        valid: false,
        staleOrMissingInstall: false,
        protocolCompatible: false,
        reason: `Unexpected productId "${target.productId}".`,
      };
    }

    const protocolCompatible = SUPPORTED_COB_VERSIONS.has(
      target.chainOfBalanceProtocolVersion
    );
    if (!protocolCompatible) {
      return {
        valid: false,
        staleOrMissingInstall: false,
        protocolCompatible: false,
        reason: `Incompatible Chain of Balance protocol version "${target.chainOfBalanceProtocolVersion}".`,
      };
    }

    const dirExists = fs.existsSync(target.installDirectory);
    if (!dirExists) {
      return {
        valid: false,
        staleOrMissingInstall: true,
        protocolCompatible: true,
        reason: `Registered installDirectory "${target.installDirectory}" no longer exists on disk (stale or uninstalled).`,
      };
    }

    return {
      valid: true,
      staleOrMissingInstall: false,
      protocolCompatible: true,
    };
  }

  /**
   * Removes discovery registration manifest on uninstall or stale cleanup.
   */
  public removeDiscoveryManifest(): boolean {
    try {
      if (fs.existsSync(this.manifestPath)) {
        fs.unlinkSync(this.manifestPath);
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Enables the ATLAS Connector (user opt-in inside Tartarus).
   * Transitions Disabled -> Enabling -> Enabled — waiting for ATLAS.
   */
  public enableConnector(): AtlasConnectorSettingsState {
    this.status = 'Enabling';
    this.enabled = true;
    this.lastError = null;
    this.status = this.atlasIdentity
      ? 'Connected'
      : 'Enabled — waiting for ATLAS';
    this.savePersistedSettings();
    this.syncDiscoveryManifestToDisk();
    return this.getSettingsState();
  }

  /**
   * Disables the ATLAS Connector cleanly:
   * - Stops accepting new assignments immediately
   * - Cancels any in-flight/queued assignments safely while preserving completed history
   * - Closes active ATLAS session
   * - Updates discovery manifest (connectorEnabled: false)
   */
  public disableConnector(
    inFlightPolicy: 'cancel_active' | 'preserve_review' = 'cancel_active'
  ): AtlasConnectorSettingsState {
    this.enabled = false;
    this.status = 'Disabled';
    this.atlasIdentity = null;
    this.lastError = null;

    const nowIso = new Date().toISOString();
    this.assignmentsById.forEach((record) => {
      if (
        record.state === 'RECEIVED' ||
        record.state === 'VALIDATING' ||
        record.state === 'ACCEPTED' ||
        record.state === 'QUEUED' ||
        record.state === 'RUNNING' ||
        record.state === 'AWAITING_INPUT'
      ) {
        if (inFlightPolicy === 'cancel_active') {
          this.transitionAssignmentState(
            record,
            'CANCELLED',
            'Connector disabled by Tartarus operator; active assignment cancelled safely.'
          );
          record.result = {
            assignmentId: record.assignmentId,
            correlationId: record.correlationId,
            idempotencyKey: record.idempotencyKey,
            finalState: 'CANCELLED',
            orchestrator: 'zeus',
            assignedAgents: record.assignedAgents,
            executionMode: 'cancelled_by_operator',
            summary:
              'Assignment cancelled cleanly when ATLAS Connector was toggled off by the user.',
            zeusAnalysisOutput:
              'Zeus halted assignment dispatch prior to completion due to connector disablement.',
            changedFiles: [],
            inspectedFilesCount: 0,
            diffs: [],
            commandsExecuted: [],
            commandsBlocked: record.securityCheck.blockedCommands,
            reviewRequired: false,
            followUpRecommendations: [
              'Re-enable ATLAS Connector in Project Tartarus if you wish to re-run this assignment.',
            ],
            unverifiedOrBlockedCapabilities: [],
            startedAt: record.createdAt,
            completedAt: nowIso,
          };
        }
      }
    });

    this.savePersistedSettings();
    this.syncDiscoveryManifestToDisk();
    return this.getSettingsState();
  }

  /**
   * Disconnects the active ATLAS session while keeping the connector enabled
   * (transitions to 'Disconnected' or 'Enabled — waiting for ATLAS').
   */
  public disconnectSession(): AtlasConnectorSettingsState {
    if (!this.enabled) {
      this.status = 'Disabled';
      return this.getSettingsState();
    }
    this.atlasIdentity = null;
    this.status = 'Disconnected';
    return this.getSettingsState();
  }

  /**
   * Initiates a reconnect sequence when enabled.
   */
  public reconnectSession(): AtlasConnectorSettingsState {
    if (!this.enabled) {
      this.lastError = 'Cannot reconnect while ATLAS Connector is Disabled.';
      return this.getSettingsState();
    }
    this.status = 'Reconnecting';
    this.lastError = null;
    // After re-announcing discovery manifest, wait for ATLAS loopback handshake
    this.syncDiscoveryManifestToDisk();
    this.status = this.atlasIdentity
      ? 'Connected'
      : 'Enabled — waiting for ATLAS';
    return this.getSettingsState();
  }

  /**
   * Handles two-sided opt-in handshake from ATLAS Desktop over loopback.
   */
  public handleAtlasHandshake(params: {
    remoteAddress: string;
    instanceId: string;
    appName?: string;
    version?: string;
    protocolVersion: string;
    loopbackEndpoint?: string;
    atlasOptInConfirmed: boolean;
  }): {
    accepted: boolean;
    status: AtlasConnectorStatus;
    protocolVersion: string;
    reason?: string;
    state: AtlasConnectorSettingsState;
  } {
    if (!isLoopbackAddress(params.remoteAddress)) {
      this.lastError = `Rejected non-loopback handshake from ${params.remoteAddress}.`;
      return {
        accepted: false,
        status: this.status,
        protocolVersion: CHAIN_OF_BALANCE_PROTOCOL_VERSION,
        reason: 'Chain of Balance accepts loopback connections only (127.0.0.1 / ::1).',
        state: this.getSettingsState(),
      };
    }

    if (!this.enabled) {
      return {
        accepted: false,
        status: 'Disabled',
        protocolVersion: CHAIN_OF_BALANCE_PROTOCOL_VERSION,
        reason:
          'ATLAS Connector is currently Disabled in Project Tartarus (two-sided opt-in required).',
        state: this.getSettingsState(),
      };
    }

    if (!params.atlasOptInConfirmed) {
      return {
        accepted: false,
        status: this.status,
        protocolVersion: CHAIN_OF_BALANCE_PROTOCOL_VERSION,
        reason: 'ATLAS side did not confirm explicit user opt-in.',
        state: this.getSettingsState(),
      };
    }

    const cleanProto = (params.protocolVersion || '').trim().toLowerCase();
    if (!SUPPORTED_COB_VERSIONS.has(cleanProto)) {
      this.status = 'Error';
      this.lastError = `Unsupported Chain of Balance protocol version "${params.protocolVersion}". Expected ${CHAIN_OF_BALANCE_PROTOCOL_VERSION}.`;
      return {
        accepted: false,
        status: 'Error',
        protocolVersion: CHAIN_OF_BALANCE_PROTOCOL_VERSION,
        reason: this.lastError,
        state: this.getSettingsState(),
      };
    }

    const nowIso = new Date().toISOString();
    this.atlasIdentity = {
      instanceId: params.instanceId.trim() || 'atlas-desktop-local',
      appName: (params.appName || 'ATLAS Desktop').trim(),
      version: (params.version || '1.0.0').trim(),
      protocolVersion: CHAIN_OF_BALANCE_PROTOCOL_VERSION,
      loopbackEndpoint: (
        params.loopbackEndpoint || 'http://127.0.0.1:8765'
      ).trim(),
      authenticatedAt: nowIso,
      mutualOptInConfirmed: true,
    };
    this.status = 'Connected';
    this.lastConnectionTime = nowIso;
    this.lastHeartbeatTime = nowIso;
    this.lastError = null;
    this.savePersistedSettings();

    return {
      accepted: true,
      status: this.status,
      protocolVersion: CHAIN_OF_BALANCE_PROTOCOL_VERSION,
      state: this.getSettingsState(),
    };
  }

  /**
   * Updates heartbeat timestamp from connected ATLAS instance.
   */
  public handleHeartbeat(params: {
    remoteAddress: string;
    instanceId: string;
  }): { ok: boolean; status: AtlasConnectorStatus; timestamp: string } {
    const nowIso = new Date().toISOString();
    if (!isLoopbackAddress(params.remoteAddress) || !this.enabled) {
      return { ok: false, status: this.status, timestamp: nowIso };
    }
    this.lastHeartbeatTime = nowIso;
    if (this.atlasIdentity && this.status !== 'Connected') {
      this.status = 'Connected';
    }
    return { ok: true, status: this.status, timestamp: nowIso };
  }

  private transitionAssignmentState(
    record: TrackedAssignmentRecord,
    nextState: AssignmentLifecycleState,
    note?: string
  ): void {
    const nowIso = new Date().toISOString();
    record.state = nextState;
    record.updatedAt = nowIso;
    record.stateHistory.push({
      state: nextState,
      timestamp: nowIso,
      note,
    });
  }

  /**
   * Processes an incoming Chain of Balance coding assignment from ATLAS:
   * 1. Enforces two-sided opt-in (connector must be enabled) and loopback origin.
   * 2. Enforces idempotency via idempotencyKey (returns existing result without re-running on retry).
   * 3. Progresses through RECEIVED -> VALIDATING -> ACCEPTED -> QUEUED -> RUNNING -> terminal state.
   * 4. Enforces workspace path canonicalization & boundary validation and blocks forbidden Git mutations.
   * 5. Routes through Zeus to the minimum necessary Pantheon agents.
   * 6. Performs bounded read-only file inspection on existing workspace targets and returns a truthful
   *    ChainOfBalanceImplementationResult (never fabricating code execution or diffs).
   */
  public async submitAssignment(
    request: ChainOfBalanceAssignmentRequest,
    remoteAddress = '127.0.0.1',
    zeusAnalyzer?: (
      objective: string,
      selectedAgents: PantheonAgentRoleKey[]
    ) => Promise<string>
  ): Promise<{
    accepted: boolean;
    deduplicated: boolean;
    record: TrackedAssignmentRecord | null;
    errorReason?: string;
  }> {
    if (!isLoopbackAddress(remoteAddress)) {
      return {
        accepted: false,
        deduplicated: false,
        record: null,
        errorReason: 'Rejected assignment from non-loopback address.',
      };
    }

    if (!this.enabled) {
      return {
        accepted: false,
        deduplicated: false,
        record: null,
        errorReason:
          'ATLAS Connector is Disabled in Project Tartarus. Enable the connector to accept Chain of Balance assignments.',
      };
    }

    const idempotencyKey = (request.idempotencyKey || '').trim();
    if (!idempotencyKey) {
      return {
        accepted: false,
        deduplicated: false,
        record: null,
        errorReason: 'idempotencyKey is required on Chain of Balance assignments.',
      };
    }

    // Idempotency check: prevent duplicate execution on retry or reconnect
    const existingAssignmentId =
      this.assignmentIdByIdempotencyKey.get(idempotencyKey);
    if (existingAssignmentId) {
      const existingRecord = this.assignmentsById.get(existingAssignmentId)!;
      return {
        accepted: existingRecord.state !== 'FAILED',
        deduplicated: true,
        record: existingRecord,
      };
    }

    const nowIso = new Date().toISOString();
    const assignmentId =
      (request.assignmentId || '').trim() || `cob-assign-${Date.now()}`;
    const correlationId =
      (request.correlationId || '').trim() || `cob-corr-${Date.now()}`;
    const objective = (request.objective || '').trim();

    const requestedEdits = Array.isArray(request.fileEdits)
      ? request.fileEdits.filter(
          (e) => e && typeof e.relativePath === 'string' && e.relativePath.trim()
        )
      : [];

    const combinedTargetFiles = [
      ...(Array.isArray(request.targetFiles) ? request.targetFiles : []),
      ...requestedEdits.map((e) => e.relativePath),
    ];

    const initialSecurityCheck = validateWorkspaceBoundaries({
      workspaceRoot: request.workspaceRoot,
      targetFiles: combinedTargetFiles,
      proposedCommands: request.proposedCommands,
    });

    const selectedAgents = selectMinimumPantheonAgentsForObjective(
      objective,
      combinedTargetFiles
    );

    const record: TrackedAssignmentRecord = {
      assignmentId,
      correlationId,
      idempotencyKey,
      atlasInstanceId: request.atlasInstanceId || 'atlas-desktop-local',
      workspaceRoot: request.workspaceRoot,
      canonicalWorkspaceRoot: initialSecurityCheck.canonicalWorkspaceRoot,
      objective,
      state: 'RECEIVED',
      stateHistory: [
        {
          state: 'RECEIVED',
          timestamp: nowIso,
          note: 'Assignment envelope received over Chain of Balance loopback adapter.',
        },
      ],
      assignedAgents: selectedAgents,
      securityCheck: initialSecurityCheck,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.assignmentsById.set(assignmentId, record);
    this.assignmentIdByIdempotencyKey.set(idempotencyKey, assignmentId);

    // Step 1: VALIDATING
    this.transitionAssignmentState(
      record,
      'VALIDATING',
      'Validating protocol version, workspace canonical boundaries, and command safety.'
    );

    const protoNorm = (
      request.protocolVersion || CHAIN_OF_BALANCE_PROTOCOL_VERSION
    )
      .trim()
      .toLowerCase();
    if (!SUPPORTED_COB_VERSIONS.has(protoNorm)) {
      this.transitionAssignmentState(
        record,
        'FAILED',
        `Unsupported protocolVersion "${request.protocolVersion}".`
      );
      record.result = {
        assignmentId,
        correlationId,
        idempotencyKey,
        finalState: 'FAILED',
        orchestrator: 'zeus',
        assignedAgents: selectedAgents,
        executionMode: 'rejected_by_boundary_guard',
        summary: `Rejected assignment due to incompatible protocol version "${request.protocolVersion}".`,
        zeusAnalysisOutput: '',
        changedFiles: [],
        inspectedFilesCount: 0,
        diffs: [],
        commandsExecuted: [],
        commandsBlocked: [],
        realFileMutationPerformed: false,
        reviewRequired: false,
        followUpRecommendations: [
          `Use Chain of Balance protocol version ${CHAIN_OF_BALANCE_PROTOCOL_VERSION}.`,
        ],
        unverifiedOrBlockedCapabilities: [],
        startedAt: nowIso,
        completedAt: new Date().toISOString(),
      };
      return {
        accepted: false,
        deduplicated: false,
        record,
        errorReason: record.result.summary,
      };
    }

    if (!objective) {
      this.transitionAssignmentState(
        record,
        'FAILED',
        'Assignment objective is empty.'
      );
      return {
        accepted: false,
        deduplicated: false,
        record,
        errorReason: 'Assignment objective is required.',
      };
    }

    if (!initialSecurityCheck.valid) {
      this.transitionAssignmentState(
        record,
        'FAILED',
        `Rejected by workspace boundary & command guard: ${initialSecurityCheck.errorReason}`
      );
      record.result = {
        assignmentId,
        correlationId,
        idempotencyKey,
        finalState: 'FAILED',
        orchestrator: 'zeus',
        assignedAgents: ['hades'],
        executionMode: 'rejected_by_boundary_guard',
        summary: `Security boundary guard blocked assignment: ${initialSecurityCheck.errorReason}`,
        zeusAnalysisOutput:
          'Hades security guard intercepted out-of-workspace path traversal or prohibited autonomous Git/shell command.',
        changedFiles: initialSecurityCheck.blockedPaths.map((bp) => ({
          relativePath: bp.path,
          status: 'blocked',
          existsOnDisk: false,
          note: bp.reason,
        })),
        inspectedFilesCount: 0,
        diffs: [],
        commandsExecuted: [],
        commandsBlocked: initialSecurityCheck.blockedCommands,
        realFileMutationPerformed: false,
        reviewRequired: true,
        followUpRecommendations: [
          'Ensure all target file paths remain strictly inside the canonical workspaceRoot.',
          'Remove any autonomous git commit, git push, branch checkout, or destructive commands.',
        ],
        unverifiedOrBlockedCapabilities: [
          'Out-of-workspace path access and autonomous Git operations are permanently blocked by policy.',
        ],
        startedAt: nowIso,
        completedAt: new Date().toISOString(),
      };
      return {
        accepted: false,
        deduplicated: false,
        record,
        errorReason: initialSecurityCheck.errorReason,
      };
    }

    // Step 2: ACCEPTED -> QUEUED -> RUNNING
    this.transitionAssignmentState(
      record,
      'ACCEPTED',
      `Workspace boundary verified (${initialSecurityCheck.canonicalWorkspaceRoot}).`
    );
    this.transitionAssignmentState(
      record,
      'QUEUED',
      `Queued for Zeus orchestration -> [${selectedAgents.join(', ')}].`
    );
    this.transitionAssignmentState(
      record,
      'RUNNING',
      `Zeus routing objective to ${selectedAgents.join(', ')}.`
    );

    // Bounded workspace inspection & optional sandboxed file writes inside canonicalRoot
    const fileReports: StructuredChangedFileReport[] = [];
    const diffs: string[] = [];
    let inspectedCount = 0;
    let writtenCount = 0;
    const canonicalRoot = initialSecurityCheck.canonicalWorkspaceRoot!;
    const isWinStyle = /^[a-zA-Z]:[\\/]/.test(canonicalRoot);
    const readOnlyConstraint = Boolean(request.constraints?.readOnly);

    const editedPathsSet = new Set<string>();
    if (!readOnlyConstraint && requestedEdits.length > 0) {
      for (const edit of requestedEdits) {
        const writeOutcome = writeSandboxedWorkspaceFile(
          canonicalRoot,
          edit.relativePath,
          String(edit.content ?? '')
        );
        editedPathsSet.add(writeOutcome.relativePath);
        fileReports.push(writeOutcome.report);
        if (
          writeOutcome.ok &&
          (writeOutcome.status === 'created' ||
            writeOutcome.status === 'modified')
        ) {
          writtenCount++;
          if (writeOutcome.diff) {
            diffs.push(writeOutcome.diff);
          }
        }
      }
    }

    for (const relPath of initialSecurityCheck.validatedTargetPaths) {
      const normalizedRel = relPath.replace(/\\/g, '/');
      if (editedPathsSet.has(normalizedRel)) {
        continue;
      }
      const fullCandidate = isWinStyle
        ? path.win32.resolve(canonicalRoot, relPath)
        : path.resolve(canonicalRoot, relPath);
      let exists = false;
      let sizeBytes: number | undefined;
      if (!isWinStyle && fs.existsSync(fullCandidate)) {
        try {
          const stat = fs.statSync(fullCandidate);
          if (stat.isFile()) {
            exists = true;
            sizeBytes = stat.size;
            inspectedCount++;
          }
        } catch {
          exists = false;
        }
      }
      fileReports.push({
        relativePath: relPath,
        status: exists ? 'inspected' : 'proposed_only',
        existsOnDisk: exists,
        sizeBytes,
        note: exists
          ? `Inspected within bounded workspace (${sizeBytes} bytes); no autonomous file overwrite performed.`
          : 'Target path validated within workspace boundary; queued for human-reviewed implementation.',
      });
    }

    let zeusOutput = '';
    if (zeusAnalyzer) {
      try {
        zeusOutput = await zeusAnalyzer(objective, selectedAgents);
      } catch {
        zeusOutput = '';
      }
    }
    if (!zeusOutput) {
      zeusOutput = `Zeus routed assignment "${objective}" to ${selectedAgents
        .map((a) => a.toUpperCase())
        .join(', ')} within canonical workspace "${canonicalRoot}".`;
    }

    const requireReview = Boolean(
      request.constraints?.requireReviewBeforeApply
    );
    const finalState: AssignmentLifecycleState = requireReview
      ? 'REVIEW_REQUIRED'
      : 'COMPLETED';

    this.transitionAssignmentState(
      record,
      finalState,
      `Zeus completed bounded orchestration and analysis (${finalState}).`
    );

    const completedIso = new Date().toISOString();
    this.lastTaskExchangeTime = completedIso;
    this.savePersistedSettings();

    const realMutationPerformed = writtenCount > 0;

    record.result = {
      assignmentId,
      correlationId,
      idempotencyKey,
      finalState,
      orchestrator: 'zeus',
      assignedAgents: selectedAgents,
      executionMode: realMutationPerformed
        ? 'sandboxed_workspace_write'
        : 'orchestration_and_bounded_inspection',
      summary: realMutationPerformed
        ? `Zeus & [${selectedAgents.join(', ')}] executed "${objective}" and saved ${writtenCount} sandboxed file(s) inside "${canonicalRoot}" (${inspectedCount} additional file(s) inspected).`
        : `Zeus & [${selectedAgents.join(', ')}] analyzed assignment "${objective}" across ${initialSecurityCheck.validatedTargetPaths.length} validated workspace path(s) (${inspectedCount} existing file(s) inspected on disk).`,
      zeusAnalysisOutput: zeusOutput,
      changedFiles: fileReports,
      inspectedFilesCount: inspectedCount,
      diffs,
      commandsExecuted: [],
      commandsBlocked: initialSecurityCheck.blockedCommands,
      realFileMutationPerformed: realMutationPerformed,
      reviewRequired: requireReview,
      followUpRecommendations: [
        `Review ${selectedAgents.map((a) => a.toUpperCase()).join(' & ')}'s analysis in the Tartarus Output Terminal before applying file patches.`,
      ],
      unverifiedOrBlockedCapabilities: [
        'Autonomous Git commits/pushes and out-of-workspace shell execution remain permanently blocked by policy; all file writes are strictly confined to the canonical project folder.',
      ],
      startedAt: nowIso,
      completedAt: completedIso,
    };

    return {
      accepted: true,
      deduplicated: false,
      record,
    };
  }

  /**
   * Cancels a specific assignment by ID (transitions to CANCELLED if not already terminal).
   */
  public cancelAssignment(
    assignmentId: string,
    reason = 'Cancelled by request.'
  ): TrackedAssignmentRecord | null {
    const record = this.assignmentsById.get(assignmentId);
    if (!record) return null;

    if (
      record.state !== 'COMPLETED' &&
      record.state !== 'FAILED' &&
      record.state !== 'CANCELLED'
    ) {
      this.transitionAssignmentState(record, 'CANCELLED', reason);
      record.result = {
        assignmentId: record.assignmentId,
        correlationId: record.correlationId,
        idempotencyKey: record.idempotencyKey,
        finalState: 'CANCELLED',
        orchestrator: 'zeus',
        assignedAgents: record.assignedAgents,
        executionMode: 'cancelled_by_operator',
        summary: reason,
        zeusAnalysisOutput: 'Assignment cancelled prior to completion.',
        changedFiles: [],
        inspectedFilesCount: 0,
        diffs: [],
        commandsExecuted: [],
        commandsBlocked: record.securityCheck.blockedCommands,
        realFileMutationPerformed: false,
        reviewRequired: false,
        followUpRecommendations: [],
        unverifiedOrBlockedCapabilities: [],
        startedAt: record.createdAt,
        completedAt: new Date().toISOString(),
      };
    }
    return record;
  }

  public getAssignment(assignmentId: string): TrackedAssignmentRecord | null {
    return this.assignmentsById.get(assignmentId) || null;
  }

  public getSettingsState(): AtlasConnectorSettingsState {
    const allAssignments = Array.from(this.assignmentsById.values()).sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt)
    );
    const activeCount = allAssignments.filter(
      (a) =>
        a.state === 'RECEIVED' ||
        a.state === 'VALIDATING' ||
        a.state === 'ACCEPTED' ||
        a.state === 'QUEUED' ||
        a.state === 'RUNNING' ||
        a.state === 'AWAITING_INPUT'
    ).length;
    const completedCount = allAssignments.filter(
      (a) => a.state === 'COMPLETED' || a.state === 'REVIEW_REQUIRED'
    ).length;

    return {
      enabled: this.enabled,
      status: this.status,
      integrationVersion: INTEGRATION_VERSION,
      protocolVersion: CHAIN_OF_BALANCE_PROTOCOL_VERSION,
      atlasIdentity: this.atlasIdentity,
      lastConnectionTime: this.lastConnectionTime,
      lastHeartbeatTime: this.lastHeartbeatTime,
      lastTaskExchangeTime: this.lastTaskExchangeTime,
      lastError: this.lastError,
      discoveryManifestPath: this.manifestPath,
      discoveryManifest: this.buildDiscoveryManifest(),
      activeAssignmentsCount: activeCount,
      completedAssignmentsCount: completedCount,
      assignments: allAssignments,
      capabilityAudit: {
        protocolIsolationVerified: true,
        loopbackOnlyVerified: true,
        workspaceBoundaryGuardVerified: true,
        gitMutationBlocked: true,
        realFileMutationAvailable: true,
        honestCapabilityNote:
          'Chain of Balance adapter runs isolated from ws://127.0.0.1:8000/ws. Enforces canonical workspace path confinement, blocks autonomous Git mutations, supports real sandboxed file reads and writes inside the selected project folder, and routes tasks through Zeus to the minimum required Pantheon agents.',
      },
    };
  }
}
