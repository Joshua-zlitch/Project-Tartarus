import React, { useState, useEffect, useCallback } from 'react';
import {
  Shield,
  Link2,
  Unlink,
  RefreshCw,
  CheckCircle2,
  Lock,
  Cpu,
  Play,
  Ban,
  FileCheck2,
  Clock,
  Terminal,
  FolderOpen,
  FileCode,
  Save,
} from 'lucide-react';
import {
  AtlasConnectorSettingsState,
  AtlasConnectorStatus,
  AssignmentLifecycleState,
  TrackedAssignmentRecord,
} from '../types/atlasConnector';
import { resolveApiUrl } from '../utils/apiBaseUrl';

const LOCAL_STORAGE_ENABLED_KEY = 'tartarus_atlas_connector_enabled_v1';
export const LOCAL_STORAGE_PROJECT_FOLDER_KEY =
  'tartarus_selected_project_folder_v1';

interface AtlasConnectorPanelProps {
  activeProjectFolder?: string;
  onProjectFolderChange?: (nextFolder: string) => void;
  onZeusArenaDispatch?: (
    objective: string,
    assignedAgents: string[],
    summary: string
  ) => void;
}

const DEFAULT_FALLBACK_STATE: AtlasConnectorSettingsState = {
  enabled: false,
  status: 'Disabled',
  integrationVersion: '1.0.0',
  protocolVersion: 'cob/1.0',
  atlasIdentity: null,
  lastConnectionTime: null,
  lastHeartbeatTime: null,
  lastTaskExchangeTime: null,
  lastError: null,
  discoveryManifestPath:
    '%LOCALAPPDATA%\\ProjectTartarus\\discovery\\chain-of-balance-manifest.json',
  discoveryManifest: {
    schemaVersion: '1.0.0',
    productId: 'com.tartarus.workspace',
    appName: 'Project Tartarus',
    exePath: 'C:\\Program Files\\Project Tartarus\\Project Tartarus.exe',
    installDirectory: '.',
    appVersion: '0.1.0',
    connectorAvailable: true,
    connectorEnabled: false,
    chainOfBalanceProtocolVersion: 'cob/1.0',
    loopbackTransport: {
      host: '127.0.0.1',
      httpPort: 3000,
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
      executable: 'C:\\Program Files\\Project Tartarus\\Project Tartarus.exe',
      args: ['--chain-of-balance-connector'],
      workingDirectory: '.',
    },
    updatedAt: new Date().toISOString(),
  },
  activeAssignmentsCount: 0,
  completedAssignmentsCount: 0,
  assignments: [],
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

function getStatusBadgeClasses(status: AtlasConnectorStatus): string {
  switch (status) {
    case 'Connected':
      return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50 shadow-[0_0_12px_rgba(16,185,129,0.25)]';
    case 'Enabled — waiting for ATLAS':
      return 'bg-amber-500/20 text-amber-300 border-amber-500/50';
    case 'Enabling':
    case 'Reconnecting':
      return 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50 animate-pulse';
    case 'Disconnected':
      return 'bg-slate-800 text-slate-300 border-slate-600';
    case 'Error':
      return 'bg-rose-500/20 text-rose-300 border-rose-500/50';
    case 'Disabled':
    default:
      return 'bg-slate-900/90 text-slate-400 border-slate-700/80';
  }
}

function getLifecycleBadgeClasses(state: AssignmentLifecycleState): string {
  switch (state) {
    case 'COMPLETED':
      return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
    case 'REVIEW_REQUIRED':
    case 'AWAITING_INPUT':
      return 'bg-amber-500/20 text-amber-300 border-amber-500/40';
    case 'RUNNING':
    case 'VALIDATING':
    case 'ACCEPTED':
    case 'QUEUED':
    case 'RECEIVED':
      return 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40';
    case 'CANCELLED':
      return 'bg-slate-800 text-slate-400 border-slate-700';
    case 'FAILED':
    default:
      return 'bg-rose-500/20 text-rose-300 border-rose-500/40';
  }
}

export const AtlasConnectorPanel: React.FC<AtlasConnectorPanelProps> = ({
  onZeusArenaDispatch,
}) => {
  const [connectorState, setConnectorState] =
    useState<AtlasConnectorSettingsState>(DEFAULT_FALLBACK_STATE);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Verification / Assignment Dispatch form state
  const [testObjective, setTestObjective] = useState<string>(
    'Inspect package.json and src/App.tsx to audit Pantheon agent routing and verify workspace boundary rules.'
  );
  const [testTargetFiles, setTestTargetFiles] = useState<string>(
    'package.json, src/App.tsx'
  );
  const [testIdempotencyKey, setTestIdempotencyKey] = useState<string>(
    () => `idem-cob-${Date.now().toString(36)}`
  );
  const [dispatchToArenaOnRun, setDispatchToArenaOnRun] =
    useState<boolean>(true);

  const fetchConnectorStatus = useCallback(async () => {
    try {
      const res = await fetch(resolveApiUrl('/api/atlas-connector/status'));
      if (res.ok) {
        const data: AtlasConnectorSettingsState = await res.json();
        setConnectorState(data);
        localStorage.setItem(
          LOCAL_STORAGE_ENABLED_KEY,
          data.enabled ? 'true' : 'false'
        );
      }
    } catch {
      // Keep local fallback state if server is unreachable
    }
  }, []);

  useEffect(() => {
    fetchConnectorStatus();
  }, [fetchConnectorStatus]);

  const handleToggleConnector = async (nextEnabled: boolean) => {
    setIsLoading(true);
    setStatusMessage(null);
    if (nextEnabled) {
      setConnectorState((prev) => ({
        ...prev,
        status: 'Enabling',
      }));
    }

    try {
      const res = await fetch(resolveApiUrl('/api/atlas-connector/toggle'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (res.ok) {
        const data: AtlasConnectorSettingsState = await res.json();
        setConnectorState(data);
        localStorage.setItem(
          LOCAL_STORAGE_ENABLED_KEY,
          data.enabled ? 'true' : 'false'
        );
        setStatusMessage(
          nextEnabled
            ? 'ATLAS Connector enabled. Waiting for local ATLAS Desktop opt-in handshake on loopback.'
            : 'ATLAS Connector disabled. Active assignments cancelled cleanly; completed history preserved.'
        );
      }
    } catch {
      setConnectorState((prev) => ({
        ...prev,
        enabled: nextEnabled,
        status: nextEnabled ? 'Enabled — waiting for ATLAS' : 'Disabled',
        atlasIdentity: nextEnabled ? prev.atlasIdentity : null,
      }));
      localStorage.setItem(
        LOCAL_STORAGE_ENABLED_KEY,
        nextEnabled ? 'true' : 'false'
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleDisconnect = async () => {
    setIsLoading(true);
    setStatusMessage(null);
    try {
      const res = await fetch(
        resolveApiUrl('/api/atlas-connector/disconnect'),
        {
          method: 'POST',
        }
      );
      if (res.ok) {
        const data: AtlasConnectorSettingsState = await res.json();
        setConnectorState(data);
        setStatusMessage('Disconnected from ATLAS Desktop instance.');
      }
    } catch {
      setConnectorState((prev) => ({
        ...prev,
        status: prev.enabled ? 'Disconnected' : 'Disabled',
        atlasIdentity: null,
      }));
    } finally {
      setIsLoading(false);
    }
  };

  const handleReconnect = async () => {
    setIsLoading(true);
    setStatusMessage(null);
    setConnectorState((prev) => ({
      ...prev,
      status: prev.enabled ? 'Reconnecting' : 'Disabled',
    }));
    try {
      const res = await fetch(resolveApiUrl('/api/atlas-connector/reconnect'), {
        method: 'POST',
      });
      if (res.ok) {
        const data: AtlasConnectorSettingsState = await res.json();
        setConnectorState(data);
        setStatusMessage(
          data.status === 'Connected'
            ? 'Reconnected to ATLAS Desktop instance on loopback.'
            : 'Connector ready — waiting for ATLAS Desktop loopback handshake.'
        );
      }
    } catch {
      // Fallback
    } finally {
      setIsLoading(false);
    }
  };

  const handleSimulateAtlasHandshake = async () => {
    setIsLoading(true);
    setStatusMessage(null);
    try {
      const res = await fetch(resolveApiUrl('/api/atlas-connector/handshake'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceId: 'atlas-win64-local-01',
          appName: 'ATLAS Desktop',
          version: '2.4.0',
          protocolVersion: 'cob/1.0',
          loopbackEndpoint: 'http://127.0.0.1:7420/cob',
          atlasOptInConfirmed: true,
        }),
      });
      const data = await res.json();
      if (data.state) {
        setConnectorState(data.state);
      }
      setStatusMessage(
        data.accepted
          ? `Connected to ${data.state?.atlasIdentity?.appName || 'ATLAS Desktop'} (${data.state?.atlasIdentity?.instanceId}) via ${data.protocolVersion}`
          : data.reason || 'Handshake rejected'
      );
    } catch {
      setStatusMessage('Failed to reach local Chain of Balance endpoint.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleDispatchAssignment = async (overridePayload?: {
    objective?: string;
    targetFiles?: string[];
    proposedCommands?: string[];
    reuseIdempotencyKey?: boolean;
  }) => {
    setIsLoading(true);
    setStatusMessage(null);

    const idemKey = overridePayload?.reuseIdempotencyKey
      ? testIdempotencyKey
      : `idem-cob-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;

    if (!overridePayload?.reuseIdempotencyKey) {
      setTestIdempotencyKey(idemKey);
    }

    const objective = overridePayload?.objective ?? testObjective;
    const targetFiles =
      overridePayload?.targetFiles ??
      testTargetFiles
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

    try {
      const res = await fetch(
        resolveApiUrl('/api/atlas-connector/assignments'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            assignmentId: `assign-${Date.now().toString(36)}`,
            correlationId: `corr-${Date.now().toString(36)}`,
            idempotencyKey: idemKey,
            protocolVersion: 'cob/1.0',
            atlasInstanceId:
              connectorState.atlasIdentity?.instanceId || 'atlas-win64-local-01',
            workspaceRoot: '.',
            objective,
            targetFiles,
            proposedCommands: overridePayload?.proposedCommands || [],
            timestamp: new Date().toISOString(),
          }),
        }
      );

      const data = await res.json();
      if (data.connectorState) {
        setConnectorState(data.connectorState);
      }

      if (data.deduplicated) {
        setStatusMessage(
          `Idempotency Guard: Reused cached result for key "${idemKey}" without duplicate execution.`
        );
      } else if (data.record?.result) {
        setStatusMessage(data.record.result.summary);
        if (
          dispatchToArenaOnRun &&
          onZeusArenaDispatch &&
          (data.record.state === 'COMPLETED' ||
            data.record.state === 'REVIEW_REQUIRED')
        ) {
          onZeusArenaDispatch(
            objective,
            data.record.assignedAgents || ['athena'],
            data.record.result.zeusAnalysisOutput
          );
        }
      } else if (data.errorReason) {
        setStatusMessage(`Rejected: ${data.errorReason}`);
      }
    } catch {
      setStatusMessage('Error communicating with Chain of Balance adapter.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleCancelAssignment = async (assignmentId: string) => {
    setIsLoading(true);
    try {
      const res = await fetch(
        resolveApiUrl(
          `/api/atlas-connector/assignments/${encodeURIComponent(assignmentId)}/cancel`
        ),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reason: 'Cancelled by operator from ATLAS Connector card',
          }),
        }
      );
      const data = await res.json();
      if (data.connectorState) {
        setConnectorState(data.connectorState);
      }
      setStatusMessage(`Cancelled assignment ${assignmentId}`);
    } finally {
      setIsLoading(false);
    }
  };

  const allAssignments: TrackedAssignmentRecord[] =
    connectorState.assignments || [];

  return (
    <div
      data-testid="atlas-connector-panel"
      className="space-y-6 text-slate-100"
    >
      {/* Primary ATLAS CONNECTOR Card */}
      <div className="bg-[#111827] border border-[#1E293B] rounded-xl p-6 shadow-xl space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#1E293B] pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <Shield className="w-5 h-5 text-amber-400 shrink-0" />
              <h3 className="text-base font-bold tracking-wide text-slate-100 font-display uppercase">
                ATLAS CONNECTOR · Chain of Balance Bridge
              </h3>
              <span
                data-testid="atlas-connector-status-badge"
                className={`px-2.5 py-0.5 text-xs font-mono font-semibold rounded-md border ${getStatusBadgeClasses(
                  connectorState.status
                )}`}
              >
                {connectorState.status}
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Built-in local desktop bridge between{' '}
              <strong className="text-slate-200">ATLAS Desktop</strong> and{' '}
              <strong className="text-amber-300">
                Project Tartarus (Zeus &amp; Pantheon)
              </strong>
              . Disabled by default; requires two-sided opt-in on both apps.
            </p>
          </div>

          {/* Enable / Disable Toggle Switch */}
          <div className="flex items-center gap-3 bg-[#0B0F17] border border-[#1E293B] px-3.5 py-2 rounded-lg">
            <span className="text-xs font-mono text-slate-300">
              {connectorState.enabled
                ? 'Connector Enabled'
                : 'Connector Disabled'}
            </span>
            <button
              type="button"
              role="switch"
              data-testid="atlas-connector-toggle"
              aria-checked={connectorState.enabled}
              aria-label="Enable or Disable ATLAS Connector"
              disabled={isLoading}
              onClick={() => handleToggleConnector(!connectorState.enabled)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none disabled:opacity-50 ${
                connectorState.enabled ? 'bg-amber-500' : 'bg-slate-700'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-slate-950 shadow ring-0 transition duration-200 ease-in-out ${
                  connectorState.enabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
        </div>

        {/* Status Notification Banner */}
        {statusMessage && (
          <div
            data-testid="atlas-connector-status-message"
            className="flex items-start gap-2.5 bg-[#0B0F17] border border-amber-500/40 rounded-lg px-3.5 py-2.5 text-xs text-slate-200"
          >
            <Terminal className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span className="font-mono leading-relaxed">{statusMessage}</span>
          </div>
        )}

        {/* Telemetry & Identity Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Column 1: Protocol & Version Metadata */}
          <div className="bg-[#0B0F17] border border-[#1E293B] rounded-lg p-4 space-y-2">
            <div className="text-[11px] font-mono uppercase tracking-wider text-amber-400 font-semibold">
              Bridge Telemetry
            </div>
            <div className="space-y-1.5 text-xs font-mono">
              <div className="flex justify-between">
                <span className="text-slate-400">Integration Version:</span>
                <span
                  data-testid="atlas-integration-version"
                  className="text-slate-200"
                >
                  v{connectorState.integrationVersion}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Protocol Version:</span>
                <span
                  data-testid="atlas-protocol-version"
                  className="text-cyan-300"
                >
                  {connectorState.protocolVersion}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Transport:</span>
                <span className="text-emerald-300">
                  127.0.0.1 Loopback Only
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Arena WS Isolated:</span>
                <span className="text-slate-200">
                  Yes (port 8000 untouched)
                </span>
              </div>
            </div>
          </div>

          {/* Column 2: Connected ATLAS Identity */}
          <div className="bg-[#0B0F17] border border-[#1E293B] rounded-lg p-4 space-y-2">
            <div className="text-[11px] font-mono uppercase tracking-wider text-cyan-400 font-semibold">
              Connected ATLAS Instance
            </div>
            {connectorState.atlasIdentity ? (
              <div
                data-testid="atlas-connected-identity"
                className="space-y-1.5 text-xs font-mono"
              >
                <div className="flex justify-between">
                  <span className="text-slate-400">Instance ID:</span>
                  <span className="text-emerald-300 font-semibold">
                    {connectorState.atlasIdentity.instanceId}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Application:</span>
                  <span className="text-slate-200">
                    {connectorState.atlasIdentity.appName} v
                    {connectorState.atlasIdentity.version}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Endpoint:</span>
                  <span className="text-slate-300 truncate max-w-[11rem]">
                    {connectorState.atlasIdentity.loopbackEndpoint}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Authenticated:</span>
                  <span className="text-slate-300">
                    {new Date(
                      connectorState.atlasIdentity.authenticatedAt
                    ).toLocaleTimeString()}
                  </span>
                </div>
              </div>
            ) : (
              <div
                data-testid="atlas-no-identity"
                className="text-xs text-slate-400 font-mono py-2 leading-relaxed"
              >
                {connectorState.enabled
                  ? 'No active ATLAS Desktop session. Awaiting opt-in handshake from local ATLAS instance.'
                  : 'Connector is disabled. Tartarus is running in 100% standalone mode.'}
              </div>
            )}
          </div>

          {/* Column 3: Connection Timestamps & Actions */}
          <div className="bg-[#0B0F17] border border-[#1E293B] rounded-lg p-4 flex flex-col justify-between space-y-3">
            <div className="space-y-1.5 text-xs font-mono">
              <div className="text-[11px] font-mono uppercase tracking-wider text-emerald-400 font-semibold mb-2">
                Exchange Timestamps
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Last Connected:</span>
                <span
                  data-testid="atlas-last-connection-time"
                  className="text-slate-200 text-right"
                >
                  {connectorState.lastConnectionTime
                    ? new Date(
                        connectorState.lastConnectionTime
                      ).toLocaleTimeString()
                    : 'Never'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Last Task Exchange:</span>
                <span
                  data-testid="atlas-last-task-exchange"
                  className="text-slate-200 text-right"
                >
                  {connectorState.lastTaskExchangeTime
                    ? new Date(
                        connectorState.lastTaskExchangeTime
                      ).toLocaleTimeString()
                    : 'None'}
                </span>
              </div>
            </div>

            {/* Reconnect / Disconnect Controls */}
            <div className="flex items-center gap-2 pt-2 border-t border-[#1E293B]">
              <button
                type="button"
                data-testid="atlas-reconnect-btn"
                disabled={!connectorState.enabled || isLoading}
                onClick={handleReconnect}
                className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 border border-slate-700 rounded-md text-xs font-medium transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5 text-cyan-400" />
                <span>Reconnect</span>
              </button>
              <button
                type="button"
                data-testid="atlas-disconnect-btn"
                disabled={!connectorState.enabled || isLoading}
                onClick={handleDisconnect}
                className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-rose-950/60 disabled:opacity-40 text-slate-200 hover:text-rose-200 border border-slate-700 hover:border-rose-500/40 rounded-md text-xs font-medium transition-colors cursor-pointer"
              >
                <Unlink className="w-3.5 h-3.5 text-rose-400" />
                <span>Disconnect</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Windows Installation Discovery & Honest Capability Audit Card */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="bg-[#111827] border border-[#1E293B] rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FileCheck2 className="w-4 h-4 text-amber-400" />
              <h4 className="text-sm font-semibold text-slate-100 font-display">
                Non-Scanning Windows Discovery Manifest
              </h4>
            </div>
            <span className="text-[11px] font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded">
              Zero Secrets
            </span>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Compatible with Tauri v2 installer metadata (
            <code className="text-amber-300">com.tartarus.workspace</code>).
            ATLAS Desktop reads this deterministic AppData manifest directly
            without full-disk scanning:
          </p>
          <div className="bg-[#0B0F17] border border-[#1E293B] rounded-lg p-3 font-mono text-[11px] space-y-1.5 text-slate-300">
            <div>
              <span className="text-slate-500">Manifest Path: </span>
              <span className="text-amber-300 break-all">
                {connectorState.discoveryManifestPath}
              </span>
            </div>
            <div>
              <span className="text-slate-500">Product ID: </span>
              <span className="text-cyan-300">
                {connectorState.discoveryManifest?.productId}
              </span>
            </div>
            <div>
              <span className="text-slate-500">App Name / Version: </span>
              <span>
                {connectorState.discoveryManifest?.appName} v
                {connectorState.discoveryManifest?.appVersion}
              </span>
            </div>
            <div>
              <span className="text-slate-500">Launch Executable: </span>
              <span className="text-emerald-300">
                {connectorState.discoveryManifest?.launchInfo?.executable}
              </span>
            </div>
          </div>
        </div>

        <div className="bg-[#111827] border border-[#1E293B] rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-cyan-400" />
              <h4 className="text-sm font-semibold text-slate-100 font-display">
                Security Boundaries &amp; Truthful Capability Audit
              </h4>
            </div>
            <span className="text-[11px] font-mono text-cyan-300 bg-cyan-500/10 border border-cyan-500/30 px-2 py-0.5 rounded">
              Truthful Execution
            </span>
          </div>
          <ul className="text-xs text-slate-300 space-y-2 leading-relaxed">
            <li className="flex items-start gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
              <span>
                <strong>Zeus Minimum-Agent Routing:</strong> All Chain of
                Balance tasks enter through{' '}
                <strong className="text-amber-300">Zeus</strong> and route only
                to the minimum necessary Pantheon specialists.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
              <span>
                <strong>Canonical Workspace Confinement:</strong> Blocks{' '}
                <code className="text-rose-300">../</code> traversal, symlink
                escapes, <code className="text-rose-300">.env</code>/
                <code className="text-rose-300">.git/hooks</code>, and
                autonomous{' '}
                <code className="text-rose-300">git commit / push / branch</code>.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
              <span>
                <strong>Sandboxed File Read &amp; Write:</strong> Tartarus
                supports real bounded file reading, creation, editing, and
                saving inside the selected Project Folder (
                <code className="text-emerald-300">
                  realFileMutationAvailable: true
                </code>
                ).
              </span>
            </li>
          </ul>
        </div>
      </div>

      {/* Loopback Handshake & Assignment Lifecycle Verification Console */}
      <div className="bg-[#111827] border border-[#1E293B] rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E293B] pb-3">
          <div>
            <h4 className="text-sm font-semibold text-slate-100 font-display flex items-center gap-2">
              <Cpu className="w-4 h-4 text-amber-400" />
              <span>
                Chain of Balance Loopback Handshake &amp; Assignment Lifecycle
                Verifier
              </span>
            </h4>
            <p className="text-xs text-slate-400 mt-0.5">
              Verify two-sided opt-in, Zeus routing, idempotency deduplication,
              and path-boundary enforcement on loopback.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="atlas-simulate-handshake-btn"
              disabled={!connectorState.enabled || isLoading}
              onClick={handleSimulateAtlasHandshake}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500/20 hover:bg-emerald-500/30 disabled:opacity-40 text-emerald-200 border border-emerald-500/40 rounded-lg text-xs font-medium transition-colors cursor-pointer"
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>1. Complete Loopback Handshake</span>
            </button>

            <button
              type="button"
              data-testid="atlas-test-security-block-btn"
              disabled={!connectorState.enabled || isLoading}
              onClick={() =>
                handleDispatchAssignment({
                  objective:
                    'Attempt forbidden out-of-workspace traversal and git push',
                  targetFiles: ['../../etc/passwd', '.env'],
                  proposedCommands: ['git push origin main'],
                })
              }
              className="flex items-center gap-1.5 px-3 py-1.5 bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-40 text-rose-200 border border-rose-500/40 rounded-lg text-xs font-medium transition-colors cursor-pointer"
            >
              <Ban className="w-3.5 h-3.5" />
              <span>Test Boundary &amp; Git Guard</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="md:col-span-2 space-y-1.5">
            <label className="block text-[11px] font-mono text-slate-400">
              Assignment Objective (Routed through Zeus)
            </label>
            <input
              type="text"
              data-testid="atlas-assignment-objective-input"
              value={testObjective}
              onChange={(e) => setTestObjective(e.target.value)}
              className="w-full bg-[#0B0F17] border border-[#1E293B] focus:border-amber-400/60 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-[11px] font-mono text-slate-400">
              Workspace-Relative Target Files
            </label>
            <input
              type="text"
              data-testid="atlas-assignment-files-input"
              value={testTargetFiles}
              onChange={(e) => setTestTargetFiles(e.target.value)}
              className="w-full bg-[#0B0F17] border border-[#1E293B] focus:border-amber-400/60 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={dispatchToArenaOnRun}
              onChange={(e) => setDispatchToArenaOnRun(e.target.checked)}
              className="rounded border-slate-700 bg-slate-900 text-amber-500"
            />
            <span>
              Also visualize Zeus &amp; Pantheon specialist dispatch on the 2.5D
              Arena
            </span>
          </label>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="atlas-test-idempotency-btn"
              disabled={!connectorState.enabled || isLoading}
              onClick={() =>
                handleDispatchAssignment({ reuseIdempotencyKey: true })
              }
              className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 border border-slate-700 rounded-lg text-xs font-mono transition-colors cursor-pointer"
            >
              <Clock className="w-3.5 h-3.5 text-amber-400" />
              <span>Retry Same Idempotency Key</span>
            </button>

            <button
              type="button"
              data-testid="atlas-dispatch-assignment-btn"
              disabled={!connectorState.enabled || isLoading}
              onClick={() => handleDispatchAssignment()}
              className="flex items-center gap-1.5 px-4 py-1.5 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-semibold rounded-lg text-xs transition-colors cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>2. Dispatch Assignment to Zeus</span>
            </button>
          </div>
        </div>

        {/* Assignment Lifecycle History Table */}
        {allAssignments.length > 0 && (
          <div className="pt-3 border-t border-[#1E293B] space-y-2">
            <div className="text-xs font-mono font-semibold text-slate-300">
              Assignment Lifecycle Ledger ({allAssignments.length})
            </div>
            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {allAssignments.map((rec) => (
                <div
                  key={`${rec.assignmentId}-${rec.idempotencyKey}`}
                  data-testid="atlas-assignment-record"
                  className="bg-[#0B0F17] border border-[#1E293B] rounded-lg p-3 text-xs font-mono space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${getLifecycleBadgeClasses(
                          rec.state
                        )}`}
                      >
                        {rec.state}
                      </span>
                      <span className="text-amber-300 font-semibold">
                        {rec.assignmentId}
                      </span>
                      <span className="text-slate-500">
                        (idem: {rec.idempotencyKey})
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-cyan-300">
                        Agents: zeus, {rec.assignedAgents.join(', ')}
                      </span>
                      {!['COMPLETED', 'FAILED', 'CANCELLED'].includes(
                        rec.state
                      ) && (
                        <button
                          type="button"
                          onClick={() =>
                            handleCancelAssignment(rec.assignmentId)
                          }
                          className="px-2 py-0.5 bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-500/40 rounded text-[10px] cursor-pointer"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="text-slate-300">{rec.objective}</div>
                  <div className="text-[10px] text-slate-400">
                    Transition chain:{' '}
                    {rec.stateHistory.map((h) => h.state).join(' → ')}
                  </div>
                  {rec.result && (
                    <div className="text-[11px] text-emerald-300/90 pt-1 border-t border-slate-800/80">
                      {rec.result.summary}
                      {rec.result.changedFiles.length > 0 && (
                        <span className="text-slate-400 ml-2">
                          [Files:{' '}
                          {rec.result.changedFiles
                            .map((f) => `${f.relativePath} (${f.status})`)
                            .join(', ')}
                          ]
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
