import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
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
import {
  getProjectWorkspaceStatus,
  readSandboxedWorkspaceFile,
  writeSandboxedWorkspaceFile,
} from '../utils/projectWorkspaceService';
import {
  fetchSeenEmailsViaImap,
  decodeMimeHeader,
} from '../utils/imapReadMailClient';
import { inferImapServerFromEmail } from '../utils/hermesMailService';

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
  assert.equal(initialState.capabilityAudit.realFileMutationAvailable, true);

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

// ---------------------------------------------------------------------------
// 6. Project Folder Selection & Real Sandboxed File Read / Write / Save
// ---------------------------------------------------------------------------
test('7. Project Folder service performs real sandboxed file creation, editing, reading, and diffing while blocking traversal, symlink parent escapes, and sensitive files', async () => {
  const tempProjectRoot = createTempDir('tartarus-sandbox-proj-');
  const tempOutsideRoot = createTempDir('tartarus-outside-proj-');
  const tempManifestDir = createTempDir('tartarus-manifest-proj-');

  // 1. Validate project workspace status
  const status = getProjectWorkspaceStatus(tempProjectRoot);
  assert.equal(status.ok, true);
  assert.equal(status.canonicalWorkspaceRoot, fs.realpathSync(tempProjectRoot));

  // 2. Create a new file inside a nested subdirectory in the selected project folder
  const createRes = writeSandboxedWorkspaceFile(
    tempProjectRoot,
    'src/feature/olympusNote.ts',
    'export const OLYMPUS_STATUS = "ACTIVE";\n'
  );
  assert.equal(createRes.ok, true);
  assert.equal(createRes.status, 'created');
  assert.ok(createRes.diff?.includes('export const OLYMPUS_STATUS = "ACTIVE";'));

  // 3. Read back the newly created file from disk
  const readRes1 = readSandboxedWorkspaceFile(
    tempProjectRoot,
    'src/feature/olympusNote.ts'
  );
  assert.equal(readRes1.ok, true);
  assert.equal(readRes1.content, 'export const OLYMPUS_STATUS = "ACTIVE";\n');

  // 4. Modify the existing file and verify unified diff preview
  const modifyRes = writeSandboxedWorkspaceFile(
    tempProjectRoot,
    'src/feature/olympusNote.ts',
    'export const OLYMPUS_STATUS = "UPGRADED";\nexport const PANTHEON_COUNT = 7;\n'
  );
  assert.equal(modifyRes.ok, true);
  assert.equal(modifyRes.status, 'modified');
  assert.ok(modifyRes.diff?.includes('- export const OLYMPUS_STATUS = "ACTIVE";'));
  assert.ok(modifyRes.diff?.includes('+ export const OLYMPUS_STATUS = "UPGRADED";'));

  // 5. Block relative path traversal (`../`) on write
  const traversalWrite = writeSandboxedWorkspaceFile(
    tempProjectRoot,
    '../escaped-file.txt',
    'should not write'
  );
  assert.equal(traversalWrite.ok, false);
  assert.equal(
    fs.existsSync(path.join(tempProjectRoot, '..', 'escaped-file.txt')),
    false
  );

  // 6. Block writing to a new file inside a symlinked parent directory that points outside the project root
  const symlinkedSubdir = path.join(tempProjectRoot, 'linked-outside-dir');
  fs.symlinkSync(tempOutsideRoot, symlinkedSubdir);

  const symlinkParentWrite = writeSandboxedWorkspaceFile(
    tempProjectRoot,
    'linked-outside-dir/sneaky.txt',
    'blocked symlink escape'
  );
  assert.equal(
    symlinkParentWrite.ok,
    false,
    'Must block creating a new file inside a symlinked parent directory pointing outside the workspace'
  );
  assert.equal(
    fs.existsSync(path.join(tempOutsideRoot, 'sneaky.txt')),
    false
  );

  // 7. Block writing to sensitive files (.env, .git/hooks/pre-commit, .git/config)
  for (const sensitiveRel of ['.env', '.git/hooks/pre-commit', '.git/config']) {
    const blockedSensitive = writeSandboxedWorkspaceFile(
      tempProjectRoot,
      sensitiveRel,
      'SECRET=123'
    );
    assert.equal(
      blockedSensitive.ok,
      false,
      `Must block writing to sensitive path ${sensitiveRel}`
    );
  }

  // 8. Verify AtlasConnectorEngine.submitAssignment executes sandboxed fileEdits and records realFileMutationPerformed: true
  const engine = new AtlasConnectorEngine({
    installDirectory: process.cwd(),
    customManifestDir: tempManifestDir,
  });
  engine.enableConnector();
  engine.handleAtlasHandshake({
    instanceId: 'atlas-sandbox-writer',
    appName: 'ATLAS Desktop',
    version: '2.4.0',
    protocolVersion: 'cob/1.0',
    loopbackEndpoint: 'http://127.0.0.1:7420/cob',
    remoteAddress: '127.0.0.1',
    atlasOptInConfirmed: true,
  });

  const writeAssignment = await engine.submitAssignment(
    {
      assignmentId: 'assign-write-01',
      correlationId: 'corr-write-01',
      idempotencyKey: 'idem-write-01',
      protocolVersion: 'cob/1.0',
      atlasInstanceId: 'atlas-sandbox-writer',
      workspaceRoot: tempProjectRoot,
      objective: 'Create Hephaestus module inside sandboxed project folder',
      targetFiles: ['src/feature/olympusNote.ts'],
      fileEdits: [
        {
          relativePath: 'src/feature/hephaestusForge.ts',
          content: 'export const FORGE_READY = true;\n',
        },
      ],
      timestamp: new Date().toISOString(),
    },
    '127.0.0.1'
  );

  assert.equal(writeAssignment.accepted, true);
  assert.equal(writeAssignment.record?.state, 'COMPLETED');
  assert.equal(
    writeAssignment.record?.result?.executionMode,
    'sandboxed_workspace_write'
  );
  assert.equal(
    writeAssignment.record?.result?.realFileMutationPerformed,
    true
  );
  assert.equal(
    fs.readFileSync(
      path.join(tempProjectRoot, 'src/feature/hephaestusForge.ts'),
      'utf-8'
    ),
    'export const FORGE_READY = true;\n'
  );

  fs.rmSync(tempProjectRoot, { recursive: true, force: true });
  fs.rmSync(tempOutsideRoot, { recursive: true, force: true });
  fs.rmSync(tempManifestDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 7. Hermes Live IMAP Read-Mail (`SEEN`) Sync & Auth Failure Diagnostics
// ---------------------------------------------------------------------------
test('8. Hermes IMAP client auto-detects IMAP host, fetches real SEEN messages from an IMAP server, and surfaces explicit auth failure diagnostics without fake demo data', async () => {
  // 1. Auto-detect IMAP host silently from email domain
  assert.equal(inferImapServerFromEmail('user@gmail.com'), 'imap.gmail.com');
  assert.equal(
    inferImapServerFromEmail('architect@outlook.com'),
    'outlook.office365.com'
  );
  assert.equal(
    inferImapServerFromEmail('founder@yahoo.com'),
    'imap.mail.yahoo.com'
  );
  assert.equal(
    inferImapServerFromEmail('hermes@olympus.org'),
    'imap.olympus.org'
  );

  // 2. Decode RFC 2047 MIME words in subject lines
  assert.equal(
    decodeMimeHeader('=?UTF-8?B?SGVybWVzIENhZHVjZXVzIFN5bmM=?='),
    'Hermes Caduceus Sync'
  );

  // 3. Spin up a local loopback mock IMAP4rev1 server to verify real protocol LOGIN, EXAMINE INBOX, SEARCH SEEN, and FETCH
  const mockImapServer = net.createServer((socket) => {
    socket.on('error', () => {
      // Ignore client disconnect on LOGOUT
    });
    const safeWrite = (payload: string) => {
      if (!socket.destroyed && socket.writable) {
        socket.write(payload);
      }
    };
    safeWrite('* OK [CAPABILITY IMAP4rev1] Mock Olympus IMAP Server Ready\r\n');
    let buffer = '';

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
      let lineEnd = buffer.indexOf('\r\n');
      while (lineEnd !== -1) {
        const line = buffer.slice(0, lineEnd).trim();
        buffer = buffer.slice(lineEnd + 2);

        const firstSpace = line.indexOf(' ');
        const tag = firstSpace !== -1 ? line.slice(0, firstSpace) : 'A000';
        const rest = firstSpace !== -1 ? line.slice(firstSpace + 1) : '';

        if (rest.startsWith('LOGIN ')) {
          if (rest.includes('"valid@olympus.dev"') && rest.includes('"correct-app-pass"')) {
            safeWrite(`${tag} OK LOGIN completed\r\n`);
          } else {
            safeWrite(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
          }
        } else if (rest.startsWith('EXAMINE ')) {
          safeWrite('* 2 EXISTS\r\n');
          safeWrite(`${tag} OK [READ-ONLY] EXAMINE completed\r\n`);
        } else if (rest.startsWith('SEARCH SEEN')) {
          safeWrite('* SEARCH 1 2\r\n');
          safeWrite(`${tag} OK SEARCH completed\r\n`);
        } else if (rest.startsWith('FETCH 2 ')) {
          const msg2 =
            'From: Athena Strategy <athena@olympus.dev>\r\n' +
            'Subject: [Council] Mount Olympus Fullscreen & Sandbox Active\r\n' +
            'Date: Mon, 09 Dec 2026 10:15:00 +0000\r\n' +
            '\r\n' +
            'Confirmed that sandboxed file read/write and true fullscreen resize are verified.\r\n';
          safeWrite(
            `* 2 FETCH (FLAGS (\\Seen) BODY[HEADER.FIELDS (SUBJECT FROM DATE)] {${Buffer.byteLength(msg2)}}\r\n${msg2})\r\n`
          );
          safeWrite(`${tag} OK FETCH completed\r\n`);
        } else if (rest.startsWith('FETCH 1 ')) {
          const msg1 =
            'From: Hephaestus Forge <hephaestus@olympus.dev>\r\n' +
            'Subject: [Sidecar] Tauri v2 PyInstaller Target Triple Ready\r\n' +
            'Date: Mon, 09 Dec 2026 09:00:00 +0000\r\n' +
            '\r\n' +
            'PyInstaller sidecar binary and Cargo.toml configuration are ready for Windows packaging.\r\n';
          safeWrite(
            `* 1 FETCH (FLAGS (\\Seen) BODY[HEADER.FIELDS (SUBJECT FROM DATE)] {${Buffer.byteLength(msg1)}}\r\n${msg1})\r\n`
          );
          safeWrite(`${tag} OK FETCH completed\r\n`);
        } else if (rest.startsWith('LOGOUT')) {
          safeWrite('* BYE IMAP4rev1 Server logging out\r\n');
          safeWrite(`${tag} OK LOGOUT completed\r\n`);
        }

        lineEnd = buffer.indexOf('\r\n');
      }
    });
  });

  await new Promise<void>((resolve) =>
    mockImapServer.listen(0, '127.0.0.1', () => resolve())
  );
  const address = mockImapServer.address() as net.AddressInfo;

  try {
    // 4. Valid credentials must authenticate and return parsed SEEN messages
    const validResult = await fetchSeenEmailsViaImap({
      email: 'valid@olympus.dev',
      appPassword: 'correct-app-pass',
      imapServer: '127.0.0.1',
      port: address.port,
      useTls: false,
      maxMessages: 5,
    });

    assert.equal(validResult.ok, true, 'Valid IMAP credentials must succeed');
    assert.equal(validResult.readCount, 2);
    assert.equal(validResult.items.length, 2);
    assert.equal(
      validResult.items[0].subject,
      '[SEEN] [Council] Mount Olympus Fullscreen & Sandbox Active'
    );
    assert.ok(
      validResult.items[0].keyTakeaway.includes('sandboxed file read/write')
    );

    // 5. Invalid credentials must return ok: false with IMAP_AUTH_FAILED and zero fake demo messages
    const invalidResult = await fetchSeenEmailsViaImap({
      email: 'valid@olympus.dev',
      appPassword: 'wrong-password',
      imapServer: '127.0.0.1',
      port: address.port,
      useTls: false,
      maxMessages: 5,
    });

    assert.equal(
      invalidResult.ok,
      false,
      'Invalid IMAP credentials must fail instead of returning fake demo emails'
    );
    assert.equal(invalidResult.errorCode, 'IMAP_AUTH_FAILED');
    assert.equal(invalidResult.items.length, 0);
    assert.ok(
      invalidResult.errorMessage?.includes('IMAP authentication failed')
    );
  } finally {
    await new Promise<void>((resolve) => mockImapServer.close(() => resolve()));
  }
});

async function runAllTests() {
  console.log(
    `\n=== Project Tartarus · ATLAS CONNECTOR & Workspace Automated Test Suite ===\n`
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
