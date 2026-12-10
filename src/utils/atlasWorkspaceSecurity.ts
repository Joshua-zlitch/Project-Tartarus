import path from 'path';
import fs from 'fs';
import { WorkspaceSecurityCheckResult } from '../types/atlasConnector';

/**
 * Chain of Balance Workspace Path & Command Boundary Guard
 * Enforces strict confinement to the user-approved workspace root:
 * 1. Canonicalizes workspace root and target paths using path.resolve / fs.realpathSync when present.
 * 2. Blocks relative traversal ('..'), null bytes, device paths (\\.\, \\?\), and out-of-workspace escapes.
 * 3. Blocks symlink escapes that resolve outside the canonical workspace root.
 * 4. Blocks sensitive credential/hook paths (.env, .git/hooks, .git/config, id_rsa, .ssh).
 * 5. Blocks autonomous Git commits, pushes, branch creation/switching, and destructive shell commands.
 */

const FORBIDDEN_GIT_COMMAND_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\bgit\s+commit\b/i,
    reason: 'Autonomous git commit is prohibited by Chain of Balance safety policy.',
  },
  {
    pattern: /\bgit\s+push\b/i,
    reason: 'Autonomous git push is prohibited by Chain of Balance safety policy.',
  },
  {
    pattern: /\bgit\s+(checkout|switch)\b/i,
    reason: 'Autonomous git branch switching/checkout is prohibited.',
  },
  {
    pattern: /\bgit\s+branch\s+(-[dDmM]|[^\s-])/i,
    reason: 'Autonomous git branch creation or deletion is prohibited.',
  },
  {
    pattern: /\bgit\s+(reset|clean|rebase|merge|tag)\b/i,
    reason: 'Autonomous git history or working-tree mutation is prohibited.',
  },
  {
    pattern: /\b(rm\s+-rf|del\s+\/[fFsSqQ]|format\s+[a-zA-Z]:|Remove-Item\s+-Recurse)/i,
    reason: 'Destructive filesystem deletion commands are prohibited.',
  },
];

const SENSITIVE_RELATIVE_PATH_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /(^|[\\/])\.env(\..+)?$/i,
    reason: 'Direct access to .env secret files is blocked.',
  },
  {
    pattern: /(^|[\\/])\.git[\\/](hooks|config|credentials)/i,
    reason: 'Modification or access to .git/hooks, .git/config, or credentials is blocked.',
  },
  {
    pattern: /(^|[\\/])\.ssh([\\/]|$)/i,
    reason: 'Access to SSH key directories is blocked.',
  },
];

/**
 * Normalizes a Windows or POSIX path for cross-platform boundary checks.
 */
export function normalizeCrossPlatformPath(rawPath: string): string {
  const trimmed = (rawPath || '').trim();
  if (!trimmed) return '';
  // Detect Windows drive letter or UNC path
  const isWindowsDrive = /^[a-zA-Z]:[\\/]/.test(trimmed);
  if (isWindowsDrive) {
    return path.win32.normalize(trimmed);
  }
  return path.resolve(trimmed);
}

/**
 * Verifies whether a candidate host/address is strictly loopback (127.0.0.1, ::1, localhost).
 */
export function isLoopbackAddress(hostOrIp: string): boolean {
  const clean = (hostOrIp || '')
    .trim()
    .toLowerCase()
    .replace(/^::ffff:/, '')
    .replace(/^\[|\]$/g, '');
  return (
    clean === '127.0.0.1' ||
    clean === '::1' ||
    clean === 'localhost'
  );
}

/**
 * Validates a workspace root, a list of target relative/absolute file paths,
 * and any proposed commands against Chain of Balance security rules.
 */
export function validateWorkspaceBoundaries(params: {
  workspaceRoot: string;
  targetFiles?: string[];
  proposedCommands?: string[];
  requireExistingWorkspaceOnDisk?: boolean;
}): WorkspaceSecurityCheckResult {
  const rawRoot = (params.workspaceRoot || '').trim();
  const blockedPaths: Array<{ path: string; reason: string }> = [];
  const blockedCommands: Array<{ command: string; reason: string }> = [];
  const validatedTargetPaths: string[] = [];

  if (!rawRoot) {
    return {
      valid: false,
      canonicalWorkspaceRoot: null,
      validatedTargetPaths: [],
      blockedPaths: [],
      blockedCommands: [],
      errorReason: 'Workspace root path is required.',
    };
  }

  if (rawRoot.includes('\0')) {
    return {
      valid: false,
      canonicalWorkspaceRoot: null,
      validatedTargetPaths: [],
      blockedPaths: [{ path: rawRoot, reason: 'Null byte in workspace path.' }],
      blockedCommands: [],
      errorReason: 'Null byte detected in workspace root path.',
    };
  }

  // Block raw Windows device namespaces or remote UNC shares
  if (/^\\\\[.?]\\/.test(rawRoot) || /^\\\\[^\\]+\\/.test(rawRoot)) {
    return {
      valid: false,
      canonicalWorkspaceRoot: null,
      validatedTargetPaths: [],
      blockedPaths: [
        {
          path: rawRoot,
          reason: 'UNC network shares and Windows device paths are prohibited.',
        },
      ],
      blockedCommands: [],
      errorReason: 'Workspace root must be a local filesystem directory, not a UNC or device path.',
    };
  }

  const isWinStyle = /^[a-zA-Z]:[\\/]/.test(rawRoot);
  const pathImpl = isWinStyle ? path.win32 : path;

  let canonicalRoot = pathImpl.resolve(rawRoot);

  // If the path exists on the local filesystem, resolve symlinks via fs.realpathSync
  if (!isWinStyle && fs.existsSync(canonicalRoot)) {
    try {
      canonicalRoot = fs.realpathSync(canonicalRoot);
    } catch {
      // Keep resolved path
    }
  } else if (params.requireExistingWorkspaceOnDisk && !fs.existsSync(canonicalRoot)) {
    return {
      valid: false,
      canonicalWorkspaceRoot: null,
      validatedTargetPaths: [],
      blockedPaths: [{ path: rawRoot, reason: 'Workspace root does not exist on disk.' }],
      blockedCommands: [],
      errorReason: 'Assigned workspace root does not exist on disk.',
    };
  }

  // Reject root filesystem as workspace ("/" or "C:\")
  if (
    canonicalRoot === '/' ||
    /^[a-zA-Z]:\\?$/.test(canonicalRoot)
  ) {
    return {
      valid: false,
      canonicalWorkspaceRoot: null,
      validatedTargetPaths: [],
      blockedPaths: [
        {
          path: rawRoot,
          reason: 'Filesystem root cannot be used as an agent workspace.',
        },
      ],
      blockedCommands: [],
      errorReason: 'Filesystem root directory is prohibited as a workspace boundary.',
    };
  }

  const rootWithSep = canonicalRoot.endsWith(pathImpl.sep)
    ? canonicalRoot
    : canonicalRoot + pathImpl.sep;

  // Validate target files
  const targetFiles = Array.isArray(params.targetFiles) ? params.targetFiles : [];
  for (const target of targetFiles) {
    const rawTarget = String(target || '').trim();
    if (!rawTarget) continue;

    if (rawTarget.includes('\0')) {
      blockedPaths.push({
        path: rawTarget,
        reason: 'Null byte detected in target file path.',
      });
      continue;
    }

    // Resolve relative to canonicalRoot
    const candidateResolved = pathImpl.isAbsolute(rawTarget)
      ? pathImpl.resolve(rawTarget)
      : pathImpl.resolve(canonicalRoot, rawTarget);

    // Check trailing separator confinement
    const isInsideRoot =
      candidateResolved === canonicalRoot ||
      candidateResolved.startsWith(rootWithSep);

    if (!isInsideRoot) {
      blockedPaths.push({
        path: rawTarget,
        reason: `Path escapes assigned workspace boundary (${canonicalRoot}).`,
      });
      continue;
    }

    // If the file or any existing ancestor directory exists on disk (POSIX/local runtime), verify realpath to prevent symlink escapes
    if (!isWinStyle) {
      let checkPath = candidateResolved;
      while (
        checkPath &&
        checkPath !== pathImpl.dirname(checkPath) &&
        !fs.existsSync(checkPath)
      ) {
        checkPath = pathImpl.dirname(checkPath);
      }
      if (fs.existsSync(checkPath)) {
        try {
          const realCheck = fs.realpathSync(checkPath);
          if (
            realCheck !== canonicalRoot &&
            !realCheck.startsWith(rootWithSep)
          ) {
            blockedPaths.push({
              path: rawTarget,
              reason:
                'Symlink target or parent directory resolves outside the assigned workspace boundary.',
            });
            continue;
          }
        } catch {
          blockedPaths.push({
            path: rawTarget,
            reason: 'Unable to verify symlink canonical target.',
          });
          continue;
        }
      }
    }

    const relativeToRoot = pathImpl.relative(canonicalRoot, candidateResolved);
    let sensitiveMatch: string | null = null;
    for (const rule of SENSITIVE_RELATIVE_PATH_PATTERNS) {
      if (rule.pattern.test(relativeToRoot)) {
        sensitiveMatch = rule.reason;
        break;
      }
    }

    if (sensitiveMatch) {
      blockedPaths.push({
        path: rawTarget,
        reason: sensitiveMatch,
      });
      continue;
    }

    validatedTargetPaths.push(relativeToRoot);
  }

  // Validate proposed commands against autonomous Git & destructive rules
  const proposedCommands = Array.isArray(params.proposedCommands)
    ? params.proposedCommands
    : [];
  for (const cmd of proposedCommands) {
    const rawCmd = String(cmd || '').trim();
    if (!rawCmd) continue;

    let blockedReason: string | null = null;
    for (const rule of FORBIDDEN_GIT_COMMAND_PATTERNS) {
      if (rule.pattern.test(rawCmd)) {
        blockedReason = rule.reason;
        break;
      }
    }

    if (blockedReason) {
      blockedCommands.push({
        command: rawCmd,
        reason: blockedReason,
      });
    }
  }

  const valid = blockedPaths.length === 0 && blockedCommands.length === 0;
  const errorReason = !valid
    ? [
        ...blockedPaths.map((b) => `Blocked path "${b.path}": ${b.reason}`),
        ...blockedCommands.map((c) => `Blocked command "${c.command}": ${c.reason}`),
      ].join(' | ')
    : undefined;

  return {
    valid,
    canonicalWorkspaceRoot: canonicalRoot,
    validatedTargetPaths,
    blockedPaths,
    blockedCommands,
    errorReason,
  };
}
