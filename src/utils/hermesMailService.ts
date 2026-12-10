import {
  HermesIMAPCredentials,
  HermesMailContextSummary,
  ReadMailItem,
} from '../types/arena';
import { resolveApiUrl } from './apiBaseUrl';

const HERMES_CREDENTIALS_STORAGE_KEY = 'tartarus_hermes_imap_credentials_v1';
const HERMES_CONTEXT_STORAGE_KEY = 'tartarus_hermes_read_mail_context_v1';

const FALLBACK_SEEN_MAILS: ReadMailItem[] = [
  {
    id: 'seen-101',
    sender: 'Helena Vance <helena.vance@olympus-cloud.io>',
    subject: '[SEEN] Production Postgres Schema v4.2 Migration Sign-off',
    date: 'Today, 09:14',
    keyTakeaway:
      'Approved zero-downtime migration for telemetry_events; index rebuild at 14:00 UTC (Hephaestus action item).',
  },
  {
    id: 'seen-102',
    sender: 'Marcus Sterling <m.sterling@aegis-sec.dev>',
    subject: '[SEEN] Security Audit Report: WebSocket Bearer Token Rotation',
    date: 'Today, 08:42',
    keyTakeaway:
      'JWT session TTL tightened to 15m with auto-refresh handshake over /ws; zero critical issues remaining (Hades & Poseidon verified).',
  },
  {
    id: 'seen-103',
    sender: 'Lyra Chen <lyra@helios-design.studio>',
    subject: '[SEEN] 3-1-3 Council of Olympus UI & Throne Spec Approved',
    date: 'Yesterday, 18:30',
    keyTakeaway:
      'Finalized 3-1-3 bottom Pantheon Throne formation with 1.45x Grand Zeus Throne at center and bottom-right Control Dock (Helios UI spec).',
  },
  {
    id: 'seen-104',
    sender: 'Council Dispatch <dispatch@tartarus-core.ai>',
    subject: '[SEEN] Q4 Multi-Agent Latency Benchmark Results',
    date: 'Yesterday, 15:10',
    keyTakeaway:
      'Average orchestration dispatch latency dropped to 42ms across all 7 Olympus nodes with read-mail context caching enabled.',
  },
];

export function inferImapServerFromEmail(email: string): string {
  const trimmed = (email || '').trim().toLowerCase();
  const atIndex = trimmed.lastIndexOf('@');
  if (atIndex === -1 || atIndex === trimmed.length - 1) {
    return 'imap.gmail.com';
  }
  const domain = trimmed.slice(atIndex + 1);
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    return 'imap.gmail.com';
  }
  if (
    domain === 'outlook.com' ||
    domain === 'hotmail.com' ||
    domain === 'live.com' ||
    domain === 'msn.com' ||
    domain === 'office365.com'
  ) {
    return 'outlook.office365.com';
  }
  if (
    domain === 'yahoo.com' ||
    domain === 'ymail.com' ||
    domain === 'rocketmail.com'
  ) {
    return 'imap.mail.yahoo.com';
  }
  if (domain === 'icloud.com' || domain === 'me.com' || domain === 'mac.com') {
    return 'imap.mail.me.com';
  }
  if (domain === 'zoho.com') {
    return 'imap.zoho.com';
  }
  if (domain === 'aol.com') {
    return 'imap.aol.com';
  }
  return `imap.${domain}`;
}

export function loadSavedHermesCredentials(): HermesIMAPCredentials | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(HERMES_CREDENTIALS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.email === 'string' &&
      parsed.email.trim().length > 0 &&
      typeof parsed.appPassword === 'string' &&
      parsed.appPassword.trim().length > 0
    ) {
      const cleanEmail = parsed.email.trim();
      return {
        email: cleanEmail,
        appPassword: parsed.appPassword,
        imapServer:
          typeof parsed.imapServer === 'string' && parsed.imapServer.trim()
            ? parsed.imapServer.trim()
            : inferImapServerFromEmail(cleanEmail),
        configuredAt: parsed.configuredAt || new Date().toISOString(),
      };
    }
  } catch {
    // Ignore storage parse errors
  }
  return null;
}

export function saveHermesCredentials(
  creds: HermesIMAPCredentials
): HermesIMAPCredentials {
  const cleanEmail = creds.email.trim();
  const normalized: HermesIMAPCredentials = {
    email: cleanEmail,
    appPassword: creds.appPassword,
    imapServer: inferImapServerFromEmail(cleanEmail),
    configuredAt: new Date().toISOString(),
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(
        HERMES_CREDENTIALS_STORAGE_KEY,
        JSON.stringify(normalized)
      );
    } catch {
      // Ignore quota errors
    }
  }
  return normalized;
}

export function clearSavedHermesCredentials(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(HERMES_CREDENTIALS_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function loadCachedHermesMailContext(): HermesMailContextSummary | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(HERMES_CONTEXT_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as HermesMailContextSummary;
  } catch {
    return null;
  }
}

export function buildHermesContextSummary(params: {
  items: ReadMailItem[];
  emailAccount: string;
  imapServer: string;
  source: 'imap-live' | 'saved-credentials' | 'demo-fallback';
  readCount?: number;
  syncedAt?: string;
}): HermesMailContextSummary {
  const isLiveImap =
    params.source === 'imap-live' || params.source === 'saved-credentials';
  const items = isLiveImap
    ? params.items
    : params.items.length > 0
      ? params.items
      : FALLBACK_SEEN_MAILS;
  const totalRead =
    typeof params.readCount === 'number' ? params.readCount : items.length;
  const syncedAt = params.syncedAt || new Date().toISOString();
  const modeLabel =
    params.source === 'demo-fallback'
      ? `DEMO FALLBACK (${params.imapServer})`
      : `LIVE IMAP SEEN SYNC (${params.emailAccount} @ ${params.imapServer})`;

  const lines: string[] = [
    `[HERMES CADUCEUS INTEL — READ (SEEN) MAIL CONTEXT SYNC]`,
    `Source: ${modeLabel} · Filter: FLAG=SEEN (${items.length} read threads extracted, ${totalRead} total SEEN)`,
  ];

  if (items.length === 0) {
    lines.push(
      `   ↳ Authenticated with ${params.imapServer} as ${params.emailAccount}: 0 read (SEEN) messages found in INBOX.`
    );
  } else {
    items.forEach((mail, idx) => {
      lines.push(
        `${idx + 1}. From: ${mail.sender} | Subject: "${mail.subject}" (${mail.date})\n   ↳ Key Takeaway: ${mail.keyTakeaway}`
      );
    });
  }

  lines.push(
    `✦ Context Shared: Attached to Council of Olympus memory so Zeus, Athena, Hephaestus, Helios, Poseidon & Hades can reference these takeaways in subsequent prompts.`
  );

  const formattedTerminalReport = lines.join('\n');

  const promptContextBlock =
    items.length > 0
      ? items
          .map(
            (m, i) =>
              `[Read Mail #${i + 1}] From: ${m.sender} | Subject: ${m.subject} | Key Takeaway: ${m.keyTakeaway}`
          )
          .join('\n')
      : `[Authenticated IMAP Inbox (${params.emailAccount} @ ${params.imapServer}): 0 SEEN messages in INBOX]`;

  const summary: HermesMailContextSummary = {
    syncedAt,
    source: params.source,
    emailAccount: params.emailAccount,
    imapServer: params.imapServer,
    readCount: totalRead,
    items,
    formattedTerminalReport,
    promptContextBlock,
  };

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(
        HERMES_CONTEXT_STORAGE_KEY,
        JSON.stringify(summary)
      );
    } catch {
      // Ignore storage errors
    }
  }

  return summary;
}

export async function syncHermesReadMails(
  credentials?: HermesIMAPCredentials | null
): Promise<HermesMailContextSummary> {
  const activeCreds =
    credentials === null ? null : credentials || loadSavedHermesCredentials();
  const hasRealCredentials = Boolean(
    activeCreds &&
      activeCreds.email.trim() &&
      activeCreds.appPassword.trim()
  );

  const emailAccount = hasRealCredentials
    ? activeCreds!.email.trim()
    : 'hermes.intel@olympus.local';
  const imapServer = hasRealCredentials
    ? activeCreds!.imapServer || inferImapServerFromEmail(emailAccount)
    : 'imap.gmail.com';

  const res = await fetch(resolveApiUrl('/api/hermes/sync-read-mails'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: hasRealCredentials ? emailAccount : '',
      appPassword: hasRealCredentials ? activeCreds!.appPassword : '',
      imapServer,
      filter: 'SEEN',
      useDemoFallback: !hasRealCredentials,
    }),
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok || data?.ok === false) {
    if (hasRealCredentials) {
      throw new Error(
        data?.errorMessage ||
          `IMAP authentication or connection failed for ${emailAccount} on ${imapServer} (HTTP ${res.status}).`
      );
    }
  }

  if (res.ok && data) {
    const isLive =
      data.source === 'imap-live' || data.source === 'saved-credentials';
    const items: ReadMailItem[] = Array.isArray(data.items)
      ? data.items
      : isLive
        ? []
        : FALLBACK_SEEN_MAILS;
    return buildHermesContextSummary({
      items,
      emailAccount: data.emailAccount || emailAccount,
      imapServer: data.imapServer || imapServer,
      source: data.source || (hasRealCredentials ? 'imap-live' : 'demo-fallback'),
      readCount: typeof data.readCount === 'number' ? data.readCount : items.length,
      syncedAt: data.syncedAt,
    });
  }

  return buildHermesContextSummary({
    items: FALLBACK_SEEN_MAILS,
    emailAccount,
    imapServer,
    source: 'demo-fallback',
  });
}
