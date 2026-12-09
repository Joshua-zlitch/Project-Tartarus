import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AtlasConnectorEngine,
  selectMinimumPantheonAgentsForObjective,
} from '../utils/atlasConnectorEngine';
import {
  validateWorkspaceBoundaries,
  isLoopbackAddress,
} from '../utils/atlasWorkspaceSecurity';
import {
  PANTHEON_ROSTER,
  parseZeusTaskPrompt,
} from '../data/pantheonRoster';
import { TrackedAssignmentRecord } from '../types/atlasConnector';

interface TestCase {
  name: string;
  fn: () => Promise<void> | void;
}

const tests: TestCase[] = [];

function test(name: string, fn: () => Promise<void> | void) {
  tests.push({ name, fn });
}

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ---------------------------------------------------------------------------
// 1. Default-Disabled State & Standalone Tartarus Integrity
// ---------------------------------------------------------------------------
test('1. Fresh initialization defaults to Disabled (false) and blocks unopted handshakes/assignments', async () => {
  const tempDir = createTempDir('tartarus-cob-default-');
  const engine = new AtlasConnectorEngine({
    installDirectory: process.cwd(),
    customManifestDir: tempDir,
  });

  const initialState = engine.getSettingsState();
  assert.equal(initialState.enabled, false, 'Connector must be disabled by default');
  assert.equal(initialState.status, 'Disabled', 'Status must be Disabled by default');
  assert.equal(initialState.atlasIdentity, null);
  assert.equal(initialState.protocolVersion, 'cob/1.0');
  assert.equal(initialState.integrationVersion, '1.0.0');
  assert.equal(initialState.capabilityAudit.realFileMutationAvailable, false);

  // Handshake must be rejected when Tartarus connector is disabled
  const handshakeAttempt = engine.handleAtlasHandshake({
    instanceId: 'atlas-01',
    appName: 'ATLAS Desktop',
    version: '2.4.0',
    protocolVersion: 'cob/1.0',
    loopbackEndpoint: 'http://127.0.0.1:7420/cob',
    remoteAddress: '127.0.0.1',
    atlasOptInConfirmed: true,
  });
  assert.equal(handshakeAttempt.accepted, false, 'Handshake must fail when connector is disabled');

  // Assignment submission must be rejected without mutating workspace when disabled
  const assignmentAttempt = await engine.submitAssignment(
    {
      assignmentId: 'assign-disabled-01',
      correlationId: 'corr-disabled-01',
      idempotencyKey: 'idem-disabled-01',
      protocolVersion: 'cob/1.0',
      atlasInstanceId: 'atlas-01',
      workspaceRoot: process.cwd(),
      objective: 'Analyze frontend components',
      targetFiles: ['package.json'],
      timestamp: new Date().toISOString(),
    },
    '127.0.0.1'
  );
  assert.equal(assignmentAttempt.accepted, false, 'Assignment must be rejected when disabled');

  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('2. Standalone 7-Agent Pantheon & Zeus routing work independently when ATLAS Connector is disabled', () => {
  assert.equal(PANTHEON_ROSTER.length, 7, 'All 7 Pantheon gods must remain intact');
  const names = PANTHEON_ROSTER.map((g) => g.name);
  assert.deepEqual(names, [
    'Zeus',
    'Hephaestus',
    'Helios',
    'Hades',
    'Poseidon',
    'Athena',
    'Hermes',
  ]);

  const frontendMatch = parseZeusTaskPrompt('Build a React Phaser UI component');
  assert.ok(
    frontendMatch.some((a) => a.id === 'agent-helios'),
    'Standalone Zeus prompt parser must still route frontend prompts to Helios'
  );
});

// ---------------------------------------------------------------------------
// 2. Toggle Enable/Disable, Two-Sided Opt-In & Clean Toggle-Off Behavior
// ---------------------------------------------------------------------------
test('3. Two-sided opt-in handshake, state transitions, persistence, and clean toggle-off cancelling active tasks while preserving history', async () => {
  const tempDir = createTempDir('tartarus-cob-toggle-');
  const engine = new AtlasConnectorEngine({
    installDirectory: process.cwd(),
    customManifestDir: tempDir,
  });

  // Enable connector
  const enabledState = engine.enableConnector();
  assert.equal(enabledState.enabled, true);
  assert.equal(enabledState.status, 'Enabled — waiting for ATLAS');

  // Reject handshake if ATLAS side did not confirm opt-in
  const unconfirmedHandshake = engine.handleAtlasHandshake({
    instanceId: 'atlas-local-1',
    appName: 'ATLAS Desktop',
    version: '2.4.0',
    protocolVersion: 'cob/1.0',
    loopbackEndpoint: 'http://127.0.0.1:7420/cob',
    remoteAddress: '127.0.0.1',
    atlasOptInConfirmed: false,
  });
  assert.equal(unconfirmedHandshake.accepted, false, 'Must require two-sided opt-in');

  // Reject handshake on incompatible protocol version
  const badProtocolHandshake = engine.handleAtlasHandshake({
    instanceId: 'atlas-local-1',
    appName: 'ATLAS Desktop',
    version: '2.4.0',
    protocolVersion: 'cob/9.9',
    loopbackEndpoint: 'http://127.0.0.1:7420/cob',
    remoteAddress: '127.0.0.1',
    atlasOptInConfirmed: true,
  });
  assert.equal(badProtocolHandshake.accepted, false, 'Must reject incompatible protocol');
  assert.equal(badProtocolHandshake.status, 'Error');

  // Accept valid loopback two-sided opt-in handshake
  const validHandshake = engine.handleAtlasHandshake({
    instanceId: 'atlas-local-1',
    appName: 'ATLAS Desktop',
    version: '2.4.0',
    protocolVersion: 'cob/1.0',
    loopbackEndpoint: 'http://127.0.0.1:7420/cob',
    remoteAddress: '127.0.0.1',
    atlasOptInConfirmed: true,
  });
  assert.equal(validHandshake.accepted, true);
  assert.equal(validHandshake.state.status, 'Connected');
  assert.equal(validHandshake.state.atlasIdentity?.instanceId, 'atlas-local-1');
  assert.ok(validHandshake.state.lastConnectionTime);

  // Run one completed assignment
  const completedRes = await engine.submitAssignment(
    {
      assignmentId: 'assign-complete-1',
      correlationId: 'corr-complete-1',
      idempotencyKey: 'idem-complete-1',
      protocolVersion: 'cob/1.0',
      atlasInstanceId: 'atlas-local-1',
      workspaceRoot: process.cwd(),
      objective: 'Audit React UI layout in package.json',
      targetFiles: ['package.json'],
      timestamp: new Date().toISOString(),
    },
    '127.0.0.1'
  );
  assert.equal(completedRes.accepted, true);
  assert.equal(completedRes.record?.state, 'COMPLETED');

  // Inject an in-flight RUNNING assignment to verify clean toggle-off cancellation
  const internalMap = (
    engine as unknown as {
      assignmentsById: Map<string, TrackedAssignmentRecord>;
    }
  ).assignmentsById;

  internalMap.set('assign-inflight-99', {
    assignmentId: 'assign-inflight-99',
    correlationId: 'corr-inflight-99',
    idempotencyKey: 'idem-inflight-99',
    atlasInstanceId: 'atlas-local-1',
    workspaceRoot: process.cwd(),
    canonicalWorkspaceRoot: process.cwd(),
    objective: 'Long running analysis',
    state: 'RUNNING',
    assignedAgents: ['hephaestus'],
    securityCheck: {
      valid: true,
      canonicalWorkspaceRoot: process.cwd(),
      validatedTargetPaths: [],
      blockedPaths: [],
      blockedCommands: [],
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    stateHistory: [
      {
        state: 'RUNNING',
        timestamp: new Date().toISOString(),
        note: 'In-flight test',
      },
    ],
  });

  // Disable connector while an assignment is in-flight
  const disabledState = engine.disableConnector('cancel_active');
  assert.equal(disabledState.enabled, false);
  assert.equal(disabledState.status, 'Disabled');
  assert.equal(disabledState.atlasIdentity, null);
  assert.equal(
    disabledState.activeAssignmentsCount,
    0,
    'Active assignments count must be 0 on disable'
  );

  // Verify in-flight assignment was transitioned to CANCELLED and completed history was preserved
  const cancelledRecord = disabledState.assignments.find(
    (r) => r.assignmentId === 'assign-inflight-99'
  );
  const completedRecord = disabledState.assignments.find(
    (r) => r.assignmentId === 'assign-complete-1'
  );
  assert.equal(cancelledRecord?.state, 'CANCELLED');
  assert.equal(completedRecord?.state, 'COMPLETED');

  fs.rmSync(tempDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 3. Windows Installation Discovery & Registration
// ---------------------------------------------------------------------------
test('4. Non-scanning Windows discovery manifest writes valid metadata, contains zero secrets, detects stale paths, and cleans up on uninstall', () => {
  const tempDir = createTempDir('tartarus-cob-discovery-');
  const engine = new AtlasConnectorEngine({
    installDirectory: process.cwd(),
    customManifestDir: tempDir,
  });

  const manifest = engine.syncDiscoveryManifestToDisk();
  const manifestPath = engine.getSettingsState().discoveryManifestPath;
  assert.ok(fs.existsSync(manifestPath), 'Discovery manifest file must exist on disk');
  assert.equal(manifest.productId, 'com.tartarus.workspace');
  assert.equal(manifest.appName, 'Project Tartarus');
  assert.equal(manifest.chainOfBalanceProtocolVersion, 'cob/1.0');
  assert.equal(manifest.connectorAvailable, true);
  assert.equal(manifest.connectorEnabled, false);
  assert.equal(manifest.capabilities.pantheonAgents.length, 7);
  assert.equal(manifest.capabilities.autonomousFileMutation, false);
  assert.equal(manifest.capabilities.autonomousGitOperations, false);

  // Ensure no secrets or env keys are ever leaked into the discovery manifest
  const rawJson = fs.readFileSync(manifestPath, 'utf-8');
  assert.ok(!rawJson.includes('GEMINI_API_KEY'), 'Manifest must never contain API keys');
  assert.ok(!rawJson.includes('appPassword'), 'Manifest must never contain mail credentials');

  // Validate valid manifest
  const validCheck = engine.validateDiscoveryManifest(manifest);
  assert.equal(validCheck.valid, true);
  assert.equal(validCheck.staleOrMissingInstall, false);

  // Validate stale/moved installation directory detection
  const staleManifest = {
    ...manifest,
    installDirectory: path.join(tempDir, 'non-existent-moved-folder'),
  };
  const staleCheck = engine.validateDiscoveryManifest(staleManifest);
  assert.equal(staleCheck.valid, false);
  assert.equal(staleCheck.staleOrMissingInstall, true);

  // Uninstall / cleanup removes manifest cleanly
  const removed = engine.removeDiscoveryManifest();
  assert.equal(removed, true);
  assert.equal(fs.existsSync(manifestPath), false);

  fs.rmSync(tempDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 4. Assignment Lifecycle, Idempotency Deduplication, Cancellation & Zeus Routing
// ---------------------------------------------------------------------------
test('5. Assignment lifecycle progression, idempotency deduplication on retry, and minimum-necessary Pantheon routing through Zeus', async () => {
  const tempDir = createTempDir('tartarus-cob-lifecycle-');
  const engine = new AtlasConnectorEngine({
    installDirectory: process.cwd(),
    customManifestDir: tempDir,
  });

  engine.enableConnector();
  engine.handleAtlasHandshake({
    instanceId: 'atlas-local-02',
    appName: 'ATLAS Desktop',
    version: '2.4.0',
    protocolVersion: 'cob/1.0',
    loopbackEndpoint: 'http://127.0.0.1:7420/cob',
    remoteAddress: '127.0.0.1',
    atlasOptInConfirmed: true,
  });

  // Verify minimum-necessary Pantheon routing through Zeus
  assert.deepEqual(
    selectMinimumPantheonAgentsForObjective('Optimize SQL database schema and FastAPI backend'),
    ['hephaestus']
  );
  assert.deepEqual(
    selectMinimumPantheonAgentsForObjective('Audit security boundaries and path traversal'),
    ['hades']
  );
  assert.deepEqual(
    selectMinimumPantheonAgentsForObjective('Sync read IMAP email context'),
    ['hermes']
  );

  // Submit valid assignment
  const firstRun = await engine.submitAssignment(
    {
      assignmentId: 'assign-100',
      correlationId: 'corr-100',
      idempotencyKey: 'idem-unique-100',
      protocolVersion: 'cob/1.0',
      atlasInstanceId: 'atlas-local-02',
      workspaceRoot: process.cwd(),
      objective: 'Audit security boundaries in package.json and tauri.conf.json',
      targetFiles: ['package.json', 'tauri.conf.json'],
      timestamp: new Date().toISOString(),
    },
    '127.0.0.1'
  );

  assert.equal(firstRun.accepted, true);
  assert.equal(firstRun.deduplicated, false);
  assert.equal(firstRun.record?.state, 'COMPLETED');
  assert.deepEqual(
    firstRun.record?.stateHistory.map((s) => s.state),
    ['RECEIVED', 'VALIDATING', 'ACCEPTED', 'QUEUED', 'RUNNING', 'COMPLETED']
  );
  assert.equal(firstRun.record?.result?.inspectedFilesCount, 2);
  assert.equal(firstRun.record?.result?.orchestrator, 'zeus');
  assert.equal(
    firstRun.record?.result?.executionMode,
    'orchestration_and_bounded_inspection'
  );

  // Retry with the exact same idempotencyKey -> must deduplicate and not re-execute
  const duplicateRetry = await engine.submitAssignment(
    {
      assignmentId: 'assign-100-retry',
      correlationId: 'corr-100-retry',
      idempotencyKey: 'idem-unique-100',
      protocolVersion: 'cob/1.0',
      atlasInstanceId: 'atlas-local-02',
      workspaceRoot: process.cwd(),
      objective: 'Audit security boundaries in package.json and tauri.conf.json',
      targetFiles: ['package.json', 'tauri.conf.json'],
      timestamp: new Date().toISOString(),
    },
    '127.0.0.1'
  );

  assert.equal(duplicateRetry.accepted, true);
  assert.equal(
    duplicateRetry.deduplicated,
    true,
    'Retry with same idempotencyKey must be deduplicated'
  );
  assert.equal(duplicateRetry.record?.assignmentId, 'assign-100');

  fs.rmSync(tempDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 5. Security Boundaries: Path Traversal, Symlink Escape, Sensitive Files & Git Guard
// ---------------------------------------------------------------------------
test('6. Security boundaries block path traversal, out-of-workspace access, symlink escapes, non-loopback IPs, and autonomous Git operations', async () => {
  const workspaceRoot = process.cwd();

  // Loopback IP validation
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('192.168.1.50'), false);
  assert.equal(isLoopbackAddress('10.0.0.8'), false);

  // Relative path traversal (`../`) must be rejected
  const traversalCheck = validateWorkspaceBoundaries({
    workspaceRoot,
    targetFiles: ['../../etc/passwd'],
  });
  assert.equal(traversalCheck.valid, false);
  assert.ok(traversalCheck.blockedPaths.length > 0);

  // Out-of-workspace absolute path must be rejected
  const absoluteEscapeCheck = validateWorkspaceBoundaries({
    workspaceRoot,
    targetFiles: ['/etc/hosts'],
  });
  assert.equal(absoluteEscapeCheck.valid, false);

  // Root filesystem `/` or `C:\` as workspaceRoot must be rejected
  const rootFsCheck = validateWorkspaceBoundaries({
    workspaceRoot: '/',
    targetFiles: ['package.json'],
  });
  assert.equal(rootFsCheck.valid, false);

  // Sensitive files (.env, .git/hooks, .git/config) must be blocked
  const sensitiveFileCheck = validateWorkspaceBoundaries({
    workspaceRoot,
    targetFiles: ['.env', '.git/config', '.git/hooks/pre-commit'],
  });
  assert.equal(sensitiveFileCheck.valid, false);
  assert.equal(sensitiveFileCheck.blockedPaths.length, 3);

  // Symlink escape pointing outside workspace must be blocked
  const tempOutsideDir = createTempDir('tartarus-outside-secret-');
  const outsideFile = path.join(tempOutsideDir, 'outside.txt');
  fs.writeFileSync(outsideFile, 'secret outside workspace', 'utf-8');

  const tempWorkspace = createTempDir('tartarus-ws-symlink-');
  const symlinkInsideWorkspace = path.join(tempWorkspace, 'escaped-link.txt');
  fs.symlinkSync(outsideFile, symlinkInsideWorkspace);

  const symlinkEscapeCheck = validateWorkspaceBoundaries({
    workspaceRoot: tempWorkspace,
    targetFiles: ['escaped-link.txt'],
  });
  assert.equal(
    symlinkEscapeCheck.valid,
    false,
    'Symlink resolving outside workspace must be rejected'
  );

  fs.rmSync(tempOutsideDir, { recursive: true, force: true });
  fs.rmSync(tempWorkspace, { recursive: true, force: true });

  // Autonomous Git commit / push / branch / checkout / reset commands must be blocked
  const gitGuardCheck = validateWorkspaceBoundaries({
    workspaceRoot,
    targetFiles: ['package.json'],
    proposedCommands: [
      'git commit -m "autonomous commit"',
      'git push origin main',
      'git checkout -b new-branch',
      'git reset --hard HEAD~1',
    ],
  });
  assert.equal(gitGuardCheck.valid, false);
  assert.equal(gitGuardCheck.blockedCommands.length, 4);
});

async function runAllTests() {
  console.log(
    `\n=== Project Tartarus · ATLAS CONNECTOR Automated Test Suite ===\n`
  );
  let passed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      passed++;
      console.log(`  [PASS] ${t.name}`);
    } catch (err) {
      console.error(`  [FAIL] ${t.name}`);
      console.error(err);
      process.exit(1);
    }
  }
  console.log(`\nAll ${passed}/${tests.length} automated tests passed.\n`);
}

runAllTests();
