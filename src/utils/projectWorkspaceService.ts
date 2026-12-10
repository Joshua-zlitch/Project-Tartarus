import fs from 'fs';
import path from 'path';
import { validateWorkspaceBoundaries } from './atlasWorkspaceSecurity';
import { StructuredChangedFileReport } from '../types/atlasConnector';

export interface ProjectWorkspaceFileEntry {
  relativePath: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface ProjectWorkspaceStatus {
  ok: boolean;
  workspaceRoot: string;
  canonicalWorkspaceRoot: string | null;
  existsOnDisk: boolean;
  files: ProjectWorkspaceFileEntry[];
  errorReason?: string;
}

export interface SandboxedFileReadResult {
  ok: boolean;
  workspaceRoot: string;
  relativePath: string;
  content?: string;
  sizeBytes?: number;
  errorReason?: string;
}

export interface SandboxedFileWriteResult {
  ok: boolean;
  workspaceRoot: string;
  relativePath: string;
  status: 'created' | 'modified' | 'unchanged' | 'blocked';
  sizeBytes?: number;
  diff?: string;
  report: StructuredChangedFileReport;
  errorReason?: string;
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'target',
  '__pycache__',
  '.venv',
  'venv',
]);

/**
 * Generates a concise unified-style diff summary between previous and updated file contents.
 */
export function buildUnifiedDiffPreview(
  relativePath: string,
  previousContent: string | null,
  nextContent: string
): string {
  const prevLines = previousContent !== null ? previousContent.split('\n') : [];
  const nextLines = nextContent.split('\n');
  const header =
    previousContent === null
      ? `--- /dev/null\n+++ b/${relativePath} (new file, ${nextLines.length} lines)`
      : `--- a/${relativePath} (${prevLines.length} lines)\n+++ b/${relativePath} (${nextLines.length} lines)`;

  const previewLines: string[] = [header];
  const maxPreview = 18;
  for (let i = 0; i < Math.min(nextLines.length, maxPreview); i++) {
    const oldLine = prevLines[i];
    const newLine = nextLines[i];
    if (oldLine === undefined) {
      previewLines.push(`+ ${newLine}`);
    } else if (oldLine !== newLine) {
      previewLines.push(`- ${oldLine}`);
      previewLines.push(`+ ${newLine}`);
    }
  }
  if (nextLines.length > maxPreview) {
    previewLines.push(`... (${nextLines.length - maxPreview} more lines)`);
  }
  return previewLines.join('\n');
}

/**
 * Lists top-level and immediate subdirectory files inside a validated project folder.
 */
export function listSandboxedWorkspaceFiles(
  canonicalRoot: string,
  maxFiles = 60
): ProjectWorkspaceFileEntry[] {
  const entries: ProjectWorkspaceFileEntry[] = [];

  const walk = (currentDir: string, depth: number) => {
    if (depth > 3 || entries.length >= maxFiles) return;
    let dirItems: fs.Dirent[] = [];
    try {
      dirItems = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const item of dirItems) {
      if (entries.length >= maxFiles) break;
      if (item.name.startsWith('.env') || IGNORED_DIRS.has(item.name)) {
        continue;
      }
      const fullPath = path.join(currentDir, item.name);
      const relPath = path
        .relative(canonicalRoot, fullPath)
        .replace(/\\/g, '/');

      if (item.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (item.isFile()) {
        try {
          const stat = fs.statSync(fullPath);
          entries.push({
            relativePath: relPath,
            sizeBytes: stat.size,
            updatedAt: stat.mtime.toISOString(),
          });
        } catch {
          // Skip unreadable files
        }
      }
    }
  };

  walk(canonicalRoot, 0);
  return entries;
}

/**
 * Validates and inspects a selected Project Folder on disk.
 */
export function getProjectWorkspaceStatus(
  workspaceRootInput?: string
): ProjectWorkspaceStatus {
  const rawRoot = (workspaceRootInput || process.cwd()).trim();
  const check = validateWorkspaceBoundaries({
    workspaceRoot: rawRoot,
    requireExistingWorkspaceOnDisk: true,
  });

  if (!check.valid || !check.canonicalWorkspaceRoot) {
    return {
      ok: false,
      workspaceRoot: rawRoot,
      canonicalWorkspaceRoot: null,
      existsOnDisk: false,
      files: [],
      errorReason: check.errorReason || 'Invalid project folder path.',
    };
  }

  let isDir = false;
  try {
    isDir = fs.statSync(check.canonicalWorkspaceRoot).isDirectory();
  } catch {
    isDir = false;
  }

  if (!isDir) {
    return {
      ok: false,
      workspaceRoot: rawRoot,
      canonicalWorkspaceRoot: check.canonicalWorkspaceRoot,
      existsOnDisk: false,
      files: [],
      errorReason: 'Selected project folder path is not a directory.',
    };
  }

  const files = listSandboxedWorkspaceFiles(check.canonicalWorkspaceRoot);
  return {
    ok: true,
    workspaceRoot: rawRoot,
    canonicalWorkspaceRoot: check.canonicalWorkspaceRoot,
    existsOnDisk: true,
    files,
  };
}

/**
 * Reads a file strictly inside the selected Project Folder after boundary & symlink verification.
 */
export function readSandboxedWorkspaceFile(
  workspaceRoot: string,
  relativePath: string
): SandboxedFileReadResult {
  const check = validateWorkspaceBoundaries({
    workspaceRoot,
    targetFiles: [relativePath],
    requireExistingWorkspaceOnDisk: true,
  });

  if (!check.valid || !check.canonicalWorkspaceRoot) {
    return {
      ok: false,
      workspaceRoot,
      relativePath,
      errorReason:
        check.errorReason || 'Target file failed workspace boundary check.',
    };
  }

  const validatedRel = check.validatedTargetPaths[0];
  if (!validatedRel) {
    return {
      ok: false,
      workspaceRoot,
      relativePath,
      errorReason: 'Relative file path is required.',
    };
  }

  const fullPath = path.resolve(check.canonicalWorkspaceRoot, validatedRel);
  if (!fs.existsSync(fullPath)) {
    return {
      ok: false,
      workspaceRoot: check.canonicalWorkspaceRoot,
      relativePath: validatedRel,
      errorReason: `File "${validatedRel}" does not exist in project folder.`,
    };
  }

  try {
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) {
      return {
        ok: false,
        workspaceRoot: check.canonicalWorkspaceRoot,
        relativePath: validatedRel,
        errorReason: `"${validatedRel}" is not a regular file.`,
      };
    }
    const content = fs.readFileSync(fullPath, 'utf-8');
    return {
      ok: true,
      workspaceRoot: check.canonicalWorkspaceRoot,
      relativePath: validatedRel.replace(/\\/g, '/'),
      content,
      sizeBytes: stat.size,
    };
  } catch (err) {
    return {
      ok: false,
      workspaceRoot: check.canonicalWorkspaceRoot,
      relativePath: validatedRel,
      errorReason:
        err instanceof Error ? err.message : 'Unable to read target file.',
    };
  }
}

/**
 * Creates or updates a file strictly inside the selected Project Folder after verifying:
 * - Path stays inside canonicalWorkspaceRoot (no `../` traversal)
 * - Neither target nor any existing parent directory is a symlink escaping the workspace
 * - Not a protected secret/hook path (`.env`, `.git/hooks`, `.git/config`, `.ssh`)
 */
export function writeSandboxedWorkspaceFile(
  workspaceRoot: string,
  relativePath: string,
  content: string
): SandboxedFileWriteResult {
  const check = validateWorkspaceBoundaries({
    workspaceRoot,
    targetFiles: [relativePath],
    requireExistingWorkspaceOnDisk: true,
  });

  if (!check.valid || !check.canonicalWorkspaceRoot) {
    const reason =
      check.errorReason || 'Blocked by workspace boundary security guard.';
    return {
      ok: false,
      workspaceRoot,
      relativePath,
      status: 'blocked',
      report: {
        relativePath,
        status: 'blocked',
        existsOnDisk: false,
        note: reason,
      },
      errorReason: reason,
    };
  }

  const validatedRel = check.validatedTargetPaths[0];
  if (!validatedRel) {
    return {
      ok: false,
      workspaceRoot: check.canonicalWorkspaceRoot,
      relativePath,
      status: 'blocked',
      report: {
        relativePath,
        status: 'blocked',
        existsOnDisk: false,
        note: 'Target file path is empty.',
      },
      errorReason: 'Target file path is empty.',
    };
  }

  const canonicalRoot = check.canonicalWorkspaceRoot;
  const fullPath = path.resolve(canonicalRoot, validatedRel);
  const parentDir = path.dirname(fullPath);

  try {
    fs.mkdirSync(parentDir, { recursive: true });

    // Re-verify parent directory realpath after mkdirSync to prevent race/symlink escapes
    const realParent = fs.realpathSync(parentDir);
    const rootWithSep = canonicalRoot.endsWith(path.sep)
      ? canonicalRoot
      : canonicalRoot + path.sep;
    if (realParent !== canonicalRoot && !realParent.startsWith(rootWithSep)) {
      const escapeMsg =
        'Parent directory symlink resolves outside the selected project folder.';
      return {
        ok: false,
        workspaceRoot: canonicalRoot,
        relativePath: validatedRel,
        status: 'blocked',
        report: {
          relativePath: validatedRel,
          status: 'blocked',
          existsOnDisk: false,
          note: escapeMsg,
        },
        errorReason: escapeMsg,
      };
    }

    const existedBefore =
      fs.existsSync(fullPath) && fs.statSync(fullPath).isFile();
    const previousContent = existedBefore
      ? fs.readFileSync(fullPath, 'utf-8')
      : null;

    if (existedBefore && previousContent === content) {
      const sizeBytes = Buffer.byteLength(content, 'utf-8');
      return {
        ok: true,
        workspaceRoot: canonicalRoot,
        relativePath: validatedRel.replace(/\\/g, '/'),
        status: 'unchanged',
        sizeBytes,
        diff: '',
        report: {
          relativePath: validatedRel.replace(/\\/g, '/'),
          status: 'unchanged',
          existsOnDisk: true,
          sizeBytes,
          note: `File unchanged (${sizeBytes} bytes).`,
        },
      };
    }

    fs.writeFileSync(fullPath, content, 'utf-8');
    const stat = fs.statSync(fullPath);
    const normRel = validatedRel.replace(/\\/g, '/');
    const writeStatus: 'created' | 'modified' = existedBefore
      ? 'modified'
      : 'created';
    const diff = buildUnifiedDiffPreview(normRel, previousContent, content);

    return {
      ok: true,
      workspaceRoot: canonicalRoot,
      relativePath: normRel,
      status: writeStatus,
      sizeBytes: stat.size,
      diff,
      report: {
        relativePath: normRel,
        status: writeStatus,
        existsOnDisk: true,
        sizeBytes: stat.size,
        note: `${
          writeStatus === 'created' ? 'Created' : 'Saved'
        } inside sandboxed project folder (${stat.size} bytes).`,
      },
    };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : 'Failed to write sandboxed file.';
    return {
      ok: false,
      workspaceRoot: canonicalRoot,
      relativePath: validatedRel,
      status: 'blocked',
      report: {
        relativePath: validatedRel,
        status: 'blocked',
        existsOnDisk: false,
        note: msg,
      },
      errorReason: msg,
    };
  }
}
