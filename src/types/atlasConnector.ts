/**
 * Project Tartarus — ATLAS Connector & Chain of Balance Types
 * Strictly isolated from internal Pantheon arena WebSocket events (ws://127.0.0.1:8000/ws).
 */

export type AtlasConnectorStatus =
  | 'Disabled'
  | 'Enabling'
  | 'Enabled — waiting for ATLAS'
  | 'Connected'
  | 'Reconnecting'
  | 'Disconnected'
  | 'Error';

export type AssignmentLifecycleState =
  | 'RECEIVED'
  | 'VALIDATING'
  | 'ACCEPTED'
  | 'QUEUED'
  | 'RUNNING'
  | 'AWAITING_INPUT'
  | 'REVIEW_REQUIRED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type PantheonAgentRoleKey =
  | 'zeus'
  | 'athena'
  | 'hephaestus'
  | 'helios'
  | 'poseidon'
  | 'hades'
  | 'hermes';

export interface ConnectedAtlasIdentity {
  instanceId: string;
  appName: string;
  version: string;
  protocolVersion: string;
  loopbackEndpoint: string;
  authenticatedAt: string;
  mutualOptInConfirmed: boolean;
}

export interface TartarusDiscoveryManifest {
  schemaVersion: '1.0.0';
  productId: 'com.tartarus.workspace';
  appName: 'Project Tartarus';
  exePath: string;
  installDirectory: string;
  appVersion: string;
  connectorAvailable: boolean;
  connectorEnabled: boolean;
  chainOfBalanceProtocolVersion: string;
  loopbackTransport: {
    host: '127.0.0.1';
    httpPort: number;
    handshakePath: '/api/atlas-connector/handshake';
    assignmentPath: '/api/atlas-connector/assignments';
    heartbeatPath: '/api/atlas-connector/heartbeat';
    requiresLoopbackAuth: true;
  };
  capabilities: {
    zeusOrchestration: boolean;
    pantheonAgents: PantheonAgentRoleKey[];
    workspaceBoundaryEnforcement: boolean;
    boundedWorkspaceInspection: boolean;
    autonomousFileMutation: boolean;
    autonomousGitOperations: false;
  };
  launchInfo: {
    executable: string;
    args: string[];
    workingDirectory: string;
  };
  updatedAt: string;
}

export interface WorkspaceSecurityCheckResult {
  valid: boolean;
  canonicalWorkspaceRoot: string | null;
  validatedTargetPaths: string[];
  blockedPaths: Array<{ path: string; reason: string }>;
  blockedCommands: Array<{ command: string; reason: string }>;
  errorReason?: string;
}

export interface SandboxedFileEditRequest {
  relativePath: string;
  content: string;
}

export interface ChainOfBalanceAssignmentRequest {
  assignmentId: string;
  correlationId: string;
  idempotencyKey: string;
  protocolVersion: string;
  atlasInstanceId: string;
  workspaceRoot: string;
  objective: string;
  targetFiles?: string[];
  fileEdits?: SandboxedFileEditRequest[];
  proposedCommands?: string[];
  constraints?: {
    readOnly?: boolean;
    requireReviewBeforeApply?: boolean;
    timeoutMs?: number;
  };
  timestamp: string;
}

export interface StructuredChangedFileReport {
  relativePath: string;
  status:
    | 'inspected'
    | 'created'
    | 'modified'
    | 'proposed_only'
    | 'unchanged'
    | 'blocked';
  existsOnDisk: boolean;
  sizeBytes?: number;
  note: string;
}

export interface ChainOfBalanceImplementationResult {
  assignmentId: string;
  correlationId: string;
  idempotencyKey: string;
  finalState: AssignmentLifecycleState;
  orchestrator: 'zeus';
  assignedAgents: PantheonAgentRoleKey[];
  executionMode:
    | 'orchestration_and_bounded_inspection'
    | 'sandboxed_workspace_write'
    | 'rejected_by_boundary_guard'
    | 'cancelled_by_operator';
  summary: string;
  zeusAnalysisOutput: string;
  changedFiles: StructuredChangedFileReport[];
  inspectedFilesCount: number;
  diffs: string[];
  commandsExecuted: string[];
  commandsBlocked: Array<{ command: string; reason: string }>;
  realFileMutationPerformed?: boolean;
  reviewRequired: boolean;
  followUpRecommendations: string[];
  unverifiedOrBlockedCapabilities: string[];
  startedAt: string;
  completedAt: string;
}

export interface TrackedAssignmentRecord {
  assignmentId: string;
  correlationId: string;
  idempotencyKey: string;
  atlasInstanceId: string;
  workspaceRoot: string;
  canonicalWorkspaceRoot: string | null;
  objective: string;
  state: AssignmentLifecycleState;
  stateHistory: Array<{
    state: AssignmentLifecycleState;
    timestamp: string;
    note?: string;
  }>;
  assignedAgents: PantheonAgentRoleKey[];
  securityCheck: WorkspaceSecurityCheckResult;
  result?: ChainOfBalanceImplementationResult;
  createdAt: string;
  updatedAt: string;
}

export interface AtlasConnectorSettingsState {
  enabled: boolean;
  status: AtlasConnectorStatus;
  integrationVersion: string;
  protocolVersion: string;
  atlasIdentity: ConnectedAtlasIdentity | null;
  lastConnectionTime: string | null;
  lastHeartbeatTime: string | null;
  lastTaskExchangeTime: string | null;
  lastError: string | null;
  discoveryManifestPath: string;
  discoveryManifest: TartarusDiscoveryManifest;
  activeAssignmentsCount: number;
  completedAssignmentsCount: number;
  assignments: TrackedAssignmentRecord[];
  capabilityAudit: {
    protocolIsolationVerified: boolean;
    loopbackOnlyVerified: boolean;
    workspaceBoundaryGuardVerified: boolean;
    gitMutationBlocked: boolean;
    realFileMutationAvailable: boolean;
    honestCapabilityNote: string;
  };
}
