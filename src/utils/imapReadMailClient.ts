import net from 'net';
import tls from 'tls';
import { ReadMailItem } from '../types/arena';

export interface ImapSyncReadMailsOptions {
  email: string;
  appPassword: string;
  imapServer: string;
  port?: number;
  useTls?: boolean;
  maxMessages?: number;
  timeoutMs?: number;
}

export interface ImapSyncReadMailsResult {
  ok: boolean;
  emailAccount: string;
  imapServer: string;
  readCount: number;
  items: ReadMailItem[];
  errorCode?:
    | 'INVALID_CREDENTIALS'
    | 'IMAP_AUTH_FAILED'
    | 'IMAP_CONNECTION_FAILED'
    | 'IMAP_TIMEOUT'
    | 'IMAP_PROTOCOL_ERROR';
  errorMessage?: string;
}

/**
 * Decodes RFC 2047 MIME encoded header tokens (`=?charset?B?...?=` or `=?charset?Q?...?=`).
 */
export function decodeMimeHeader(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(
      /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g,
      (_match, _charset, encoding, encodedText) => {
        const enc = String(encoding).toUpperCase();
        try {
          if (enc === 'B') {
            return Buffer.from(encodedText, 'base64').toString('utf-8');
          }
          if (enc === 'Q') {
            const qNormalized = String(encodedText).replace(/_/g, ' ');
            const bytes: number[] = [];
            for (let i = 0; i < qNormalized.length; i++) {
              if (
                qNormalized[i] === '=' &&
                i + 2 < qNormalized.length &&
                /^[0-9A-Fa-f]{2}$/.test(qNormalized.slice(i + 1, i + 3))
              ) {
                bytes.push(parseInt(qNormalized.slice(i + 1, i + 3), 16));
                i += 2;
              } else {
                bytes.push(qNormalized.charCodeAt(i));
              }
            }
            return Buffer.from(bytes).toString('utf-8');
          }
        } catch {
          return encodedText;
        }
        return encodedText;
      }
    )
    .replace(/\r?\n[ \t]+/g, ' ')
    .trim();
}

/**
 * Quotes an IMAP string argument safely (escaping backslashes and double quotes).
 */
function quoteImapString(val: string): string {
  const escaped = val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
}

/**
 * Extracts a clean plain-text takeaway from a raw email body snippet or subject line.
 */
export function extractPlainTextTakeaway(
  rawBody: string,
  fallbackSubject: string
): string {
  if (!rawBody || !rawBody.trim()) {
    return `Read message regarding "${fallbackSubject}".`;
  }

  let cleaned = rawBody
    // Remove MIME boundary headers if multipart snippet
    .replace(/^--[^\r\n]+[\r\n]+/gm, '')
    .replace(/^Content-[^\r\n]+[\r\n]+/gim, '')
    // Decode simple quoted-printable soft line breaks
    .replace(/=\r?\n/g, '')
    // Strip HTML tags
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || cleaned.length < 4) {
    return `Read message regarding "${fallbackSubject}".`;
  }

  if (cleaned.length > 220) {
    cleaned = cleaned.slice(0, 217).trim() + '...';
  }
  return cleaned;
}

/**
 * Parses an IMAP FETCH response block for header fields (From, Subject, Date) and body text preview.
 */
export function parseImapFetchedMessage(
  seqId: string,
  rawFetchBlock: string
): ReadMailItem {
  const fromMatch = rawFetchBlock.match(/^From:\s*(.+?)(?:\r?\n(?![ \t])|$)/im);
  const subjectMatch = rawFetchBlock.match(
    /^Subject:\s*(.+?)(?:\r?\n(?![ \t])|$)/im
  );
  const dateMatch = rawFetchBlock.match(/^Date:\s*(.+?)(?:\r?\n(?![ \t])|$)/im);

  const sender = decodeMimeHeader(fromMatch ? fromMatch[1] : 'Unknown Sender');
  const rawSubject = decodeMimeHeader(
    subjectMatch ? subjectMatch[1] : '(No Subject)'
  );
  const subject = rawSubject.startsWith('[SEEN]')
    ? rawSubject
    : `[SEEN] ${rawSubject}`;
  const rawDate = decodeMimeHeader(dateMatch ? dateMatch[1] : 'Recent');
  const date = rawDate.length > 28 ? rawDate.slice(0, 28).trim() : rawDate;

  // Extract body preview after double CRLF if present
  let bodyPreview = '';
  const bodyMarkerIdx = rawFetchBlock.search(/BODY\[TEXT\]/i);
  if (bodyMarkerIdx !== -1) {
    const afterMarker = rawFetchBlock.slice(bodyMarkerIdx);
    const firstNewline = afterMarker.indexOf('\n');
    if (firstNewline !== -1) {
      bodyPreview = afterMarker
        .slice(firstNewline + 1)
        .replace(/\)\s*[\r\n]*A\d+\s+OK[\s\S]*$/i, '')
        .trim();
    }
  } else {
    const parts = rawFetchBlock.split(/\r?\n\r?\n/);
    if (parts.length >= 2) {
      bodyPreview = parts
        .slice(1)
        .join(' ')
        .replace(/\)\s*[\r\n]*A\d+\s+OK[\s\S]*$/i, '')
        .replace(/\)\s*$/g, '')
        .trim();
    }
  }

  const keyTakeaway = extractPlainTextTakeaway(bodyPreview, rawSubject);

  return {
    id: `imap-seen-${seqId}`,
    sender,
    subject,
    date,
    keyTakeaway,
  };
}

/**
 * Connects to an IMAP server (TLS port 993 by default, or plain TCP for local loopback test servers),
 * logs in with Email + App Password, selects INBOX, searches for `SEEN` messages, and fetches the
 * most recent read messages.
 */
export async function fetchSeenEmailsViaImap(
  options: ImapSyncReadMailsOptions
): Promise<ImapSyncReadMailsResult> {
  const email = (options.email || '').trim();
  const appPassword = (options.appPassword || '').replace(/\s+/g, '');
  const rawAppPassword = (options.appPassword || '').trim();
  const imapServer = (options.imapServer || '').trim();
  const port = options.port || 993;
  const useTls = options.useTls ?? port === 993;
  const maxMessages = options.maxMessages || 6;
  const timeoutMs = options.timeoutMs || 10000;

  if (!email || !rawAppPassword) {
    return {
      ok: false,
      emailAccount: email,
      imapServer,
      readCount: 0,
      items: [],
      errorCode: 'INVALID_CREDENTIALS',
      errorMessage:
        'Both Email and App Password are required to authenticate with the IMAP server.',
    };
  }

  // Try connecting and running the IMAP command sequence
  const attemptImapLoginAndFetch = (
    passwordCandidate: string
  ): Promise<ImapSyncReadMailsResult> => {
    return new Promise((resolve) => {
      let settled = false;
      let socket: net.Socket | tls.TLSSocket | null = null;

      const finish = (result: ImapSyncReadMailsResult) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (socket && !socket.destroyed) {
          try {
            socket.write('A99 LOGOUT\r\n');
            socket.destroy();
          } catch {
            // Ignore cleanup errors
          }
        }
        resolve(result);
      };

      const timer = setTimeout(() => {
        finish({
          ok: false,
          emailAccount: email,
          imapServer,
          readCount: 0,
          items: [],
          errorCode: 'IMAP_TIMEOUT',
          errorMessage: `Timed out connecting to IMAP server ${imapServer}:${port} after ${timeoutMs}ms.`,
        });
      }, timeoutMs);

      let buffer = '';
      let waitingTag: string | null = 'GREETING';
      let commandCounter = 1;
      let pendingCallback:
        | ((ok: boolean, responseText: string, statusLine: string) => void)
        | null = null;

      const sendCommand = (
        cmd: string,
        cb: (ok: boolean, responseText: string, statusLine: string) => void
      ) => {
        const tag = `A0${commandCounter++}`;
        waitingTag = tag;
        pendingCallback = cb;
        buffer = '';
        socket?.write(`${tag} ${cmd}\r\n`);
      };

      const processBuffer = () => {
        if (!waitingTag) return;
        if (waitingTag === 'GREETING') {
          const lineEnd = buffer.indexOf('\n');
          if (lineEnd !== -1) {
            const greetingLine = buffer.slice(0, lineEnd).trim();
            buffer = '';
            waitingTag = null;
            if (!/^\*\s+(OK|PREAUTH)/i.test(greetingLine)) {
              finish({
                ok: false,
                emailAccount: email,
                imapServer,
                readCount: 0,
                items: [],
                errorCode: 'IMAP_PROTOCOL_ERROR',
                errorMessage: `Unexpected IMAP greeting from ${imapServer}: ${greetingLine}`,
              });
              return;
            }
            startLoginStep();
          }
          return;
        }

        // Check if buffer contains a line starting with waitingTag + ' '
        const tagRegex = new RegExp(
          `^${waitingTag}\\s+(OK|NO|BAD)\\b(.*)$`,
          'im'
        );
        const match = buffer.match(tagRegex);
        if (match && pendingCallback) {
          const status = match[1].toUpperCase();
          const statusLine = `${waitingTag} ${status}${match[2] || ''}`.trim();
          const fullResponse = buffer;
          const cb = pendingCallback;
          waitingTag = null;
          pendingCallback = null;
          buffer = '';
          cb(status === 'OK', fullResponse, statusLine);
        }
      };

      const startLoginStep = () => {
        sendCommand(
          `LOGIN ${quoteImapString(email)} ${quoteImapString(passwordCandidate)}`,
          (ok, _resp, statusLine) => {
            if (!ok) {
              finish({
                ok: false,
                emailAccount: email,
                imapServer,
                readCount: 0,
                items: [],
                errorCode: 'IMAP_AUTH_FAILED',
                errorMessage: `IMAP authentication failed for ${email} on ${imapServer} (${statusLine}). Verify your Email and 16-character App Password and ensure IMAP access is enabled.`,
              });
              return;
            }

            // Select INBOX in read-only EXAMINE or SELECT mode so we never alter message flags
            sendCommand('EXAMINE INBOX', (selectOk, _selResp, selStatus) => {
              if (!selectOk) {
                finish({
                  ok: false,
                  emailAccount: email,
                  imapServer,
                  readCount: 0,
                  items: [],
                  errorCode: 'IMAP_PROTOCOL_ERROR',
                  errorMessage: `Unable to open INBOX on ${imapServer}: ${selStatus}`,
                });
                return;
              }

              // Search for SEEN (already read) messages
              sendCommand('SEARCH SEEN', (searchOk, searchResp) => {
                if (!searchOk) {
                  finish({
                    ok: false,
                    emailAccount: email,
                    imapServer,
                    readCount: 0,
                    items: [],
                    errorCode: 'IMAP_PROTOCOL_ERROR',
                    errorMessage: `IMAP SEARCH SEEN failed on ${imapServer}.`,
                  });
                  return;
                }

                const searchLineMatch = searchResp.match(
                  /^\*\s+SEARCH(?:\s+([0-9\s]+))?\r?$/im
                );
                const rawIds =
                  searchLineMatch && searchLineMatch[1]
                    ? searchLineMatch[1]
                        .trim()
                        .split(/\s+/)
                        .filter((tok) => /^\d+$/.test(tok))
                    : [];

                if (rawIds.length === 0) {
                  finish({
                    ok: true,
                    emailAccount: email,
                    imapServer,
                    readCount: 0,
                    items: [],
                  });
                  return;
                }

                // Take the most recent N SEEN message sequence IDs (highest IDs first)
                const recentIds = rawIds.slice(-maxMessages).reverse();
                const items: ReadMailItem[] = [];

                const fetchNext = (idx: number) => {
                  if (idx >= recentIds.length) {
                    finish({
                      ok: true,
                      emailAccount: email,
                      imapServer,
                      readCount: rawIds.length,
                      items,
                    });
                    return;
                  }

                  const seqId = recentIds[idx];
                  sendCommand(
                    `FETCH ${seqId} (BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)] BODY.PEEK[TEXT]<0.500>)`,
                    (fetchOk, fetchResp) => {
                      if (fetchOk) {
                        items.push(parseImapFetchedMessage(seqId, fetchResp));
                      }
                      fetchNext(idx + 1);
                    }
                  );
                };

                fetchNext(0);
              });
            });
          }
        );
      };

      const onData = (chunk: Buffer | string) => {
        buffer += chunk.toString('utf-8');
        processBuffer();
      };

      const onError = (err: Error) => {
        finish({
          ok: false,
          emailAccount: email,
          imapServer,
          readCount: 0,
          items: [],
          errorCode: 'IMAP_CONNECTION_FAILED',
          errorMessage: `Failed to connect to IMAP server ${imapServer}:${port} (${err.message}).`,
        });
      };

      try {
        if (useTls) {
          socket = tls.connect({
            host: imapServer,
            port,
            servername: imapServer,
            rejectUnauthorized:
              imapServer !== '127.0.0.1' && imapServer !== 'localhost',
          });
        } else {
          socket = net.createConnection({
            host: imapServer,
            port,
          });
        }

        socket.on('data', onData);
        socket.on('error', onError);
        socket.on('close', () => {
          if (!settled) {
            finish({
              ok: false,
              emailAccount: email,
              imapServer,
              readCount: 0,
              items: [],
              errorCode: 'IMAP_CONNECTION_FAILED',
              errorMessage: `Connection closed unexpectedly by IMAP server ${imapServer}:${port}.`,
            });
          }
        });
      } catch (err) {
        finish({
          ok: false,
          emailAccount: email,
          imapServer,
          readCount: 0,
          items: [],
          errorCode: 'IMAP_CONNECTION_FAILED',
          errorMessage:
            err instanceof Error
              ? err.message
              : `Unable to connect to ${imapServer}:${port}.`,
        });
      }
    });
  };

  // Google/Yahoo 16-char app passwords are often pasted with spaces ("xxxx xxxx xxxx xxxx");
  // try stripped first, and if raw had spaces and failed auth, retry raw once.
  const firstResult = await attemptImapLoginAndFetch(
    appPassword || rawAppPassword
  );
  if (
    !firstResult.ok &&
    firstResult.errorCode === 'IMAP_AUTH_FAILED' &&
    rawAppPassword !== appPassword
  ) {
    return attemptImapLoginAndFetch(rawAppPassword);
  }
  return firstResult;
}
