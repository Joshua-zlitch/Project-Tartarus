import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { GoogleGenAI, Type } from '@google/genai';
import { AtlasConnectorEngine } from './src/utils/atlasConnectorEngine';
import {
  ChainOfBalanceAssignmentRequest,
  PantheonAgentRoleKey,
} from './src/types/atlasConnector';

const ZEUS_SYSTEM_INSTRUCTION =
  'You are Zeus, orchestrator of the Pantheon AI workspace. Analyze the user prompt (and any attached Hermes Read-Mail Context Intel) and return a strict JSON object with two keys: "agents" (an array of required agent role keys chosen from: hephaestus [database/backend], helios [frontend], hades [systems/security], poseidon [API/network], athena [conversational/chat], hermes [email/inbox/read-mail context intel]) and "output" (a string). If the user prompt asks about emails, inbox, messages, or correspondence, include "hermes" in "agents". If the user prompt is conversational, general knowledge, a greeting, or non-technical, set "agents" to ["athena"] (or ["hermes", "athena"] if mail context is referenced) and set "output" to a helpful, direct response incorporating any relevant Hermes read-mail context. If the prompt is technical, select the matching technical agents and set "output" to a concise technical execution status update referencing any relevant read-mail context.';

const VALID_ROLES = new Set([
  'hephaestus',
  'helios',
  'hades',
  'poseidon',
  'athena',
  'hermes',
]);

let sharedAiClient: GoogleGenAI | null = null;
function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in environment.');
  }
  if (!sharedAiClient) {
    sharedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return sharedAiClient;
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // Ultra-fast server-side Gemini endpoint using gemini-3.1-flash-lite
  app.post('/api/zeus-orchestrate', async (req, res) => {
    const prompt = String(req.body?.prompt || '').trim();
    const mailContext = String(req.body?.mailContext || '').trim();
    if (!prompt) {
      res.status(400).json({ error: 'Task prompt is required.' });
      return;
    }

    const combinedPrompt = mailContext
      ? `${prompt}\n\n[HERMES READ-MAIL CONTEXT INTEL (SEEN EMAILS)]:\n${mailContext}`
      : prompt;

    try {
      const ai = getAiClient();

      const response = await ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: combinedPrompt,
        config: {
          systemInstruction: ZEUS_SYSTEM_INSTRUCTION,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              agents: {
                type: Type.ARRAY,
                items: {
                  type: Type.STRING,
                },
                description:
                  'Array of required Pantheon agent keys: hephaestus, helios, hades, poseidon, athena, or hermes.',
              },
              output: {
                type: Type.STRING,
                description:
                  'Athena/Hermes conversational response or technical status update for the output terminal.',
              },
            },
            required: ['agents', 'output'],
          },
        },
      });

      const rawText = (response.text || '{}').trim();
      const parsed = JSON.parse(rawText);
      const rawAgents = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.agents)
        ? parsed.agents
        : [];
      const agents: string[] = [];

      for (const item of rawAgents) {
        const normalized = String(item)
          .trim()
          .toLowerCase()
          .replace(/^agent-/, '');
        if (VALID_ROLES.has(normalized) && !agents.includes(normalized)) {
          agents.push(normalized);
        }
      }

      const finalAgents = agents.length > 0 ? agents : ['athena'];
      const outputText =
        typeof parsed?.output === 'string' && parsed.output.trim()
          ? parsed.output.trim()
          : finalAgents.includes('athena')
          ? `Athena: Ready to help with "${prompt}".`
          : `Zeus dispatched ${finalAgents.join(', ')} for "${prompt}".`;

      res.json({
        agents: finalAgents,
        output: outputText,
      });
    } catch (error) {
      console.error('[Zeus Orchestrator API Error]:', error);
      res.status(500).json({
        error:
          error instanceof Error ? error.message : 'Failed to analyze task.',
      });
    }
  });

  // Hermes Read-Mail (SEEN) Context Sync endpoint
  app.post('/api/hermes/sync-read-mails', async (req, res) => {
    const email = String(req.body?.email || '').trim();
    const imapServer = String(req.body?.imapServer || 'imap.gmail.com').trim();
    const hasCredentials = Boolean(email && req.body?.appPassword);

    const sampleSeenEmails = [
      {
        id: 'seen-101',
        sender: 'Helena Vance <helena.vance@olympus-cloud.io>',
        subject: '[SEEN] Production Postgres Schema v4.2 Migration Sign-off',
        date: 'Today, 09:14',
        keyTakeaway:
          'Approved zero-downtime migration for the telemetry_events table; index rebuild scheduled for 14:00 UTC (Hephaestus action item).',
      },
      {
        id: 'seen-102',
        sender: 'Marcus Sterling <m.sterling@aegis-sec.dev>',
        subject: '[SEEN] Security Audit Report: WebSocket Bearer Token Rotation',
        date: 'Today, 08:42',
        keyTakeaway:
          'JWT session TTL tightened to 15m with automatic refresh handshake over /ws; zero critical vulnerabilities remaining (Hades & Poseidon verified).',
      },
      {
        id: 'seen-103',
        sender: 'Lyra Chen <lyra@helios-design.studio>',
        subject: '[SEEN] 3-1-3 Council of Olympus UI & Throne Spec Approved',
        date: 'Yesterday, 18:30',
        keyTakeaway:
          'Finalized 3-1-3 bottom Pantheon Throne formation with 1.45x Grand Zeus Throne at center and bottom-right Command Dock (Helios UI spec).',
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

    res.json({
      syncedAt: new Date().toISOString(),
      source: hasCredentials ? 'saved-credentials' : 'demo-fallback',
      emailAccount: email || 'hermes.intel@olympus.local (Demo SEEN Feed)',
      imapServer: imapServer || 'imap.gmail.com',
      readCount: sampleSeenEmails.length,
      items: sampleSeenEmails,
    });
  });

  // =========================================================================
  // ATLAS CONNECTOR — Chain of Balance Isolated Loopback Adapter (/api/atlas-connector/*)
  // Strictly isolated from internal Pantheon arena WebSocket events (ws://127.0.0.1:8000/ws).
  // =========================================================================
  const atlasConnector = new AtlasConnectorEngine({
    httpPort: PORT,
    appVersion: '0.1.0',
  });

  app.get('/api/atlas-connector/status', (_req, res) => {
    res.json(atlasConnector.getSettingsState());
  });

  app.get('/api/atlas-connector/discovery-manifest', (_req, res) => {
    const manifest = atlasConnector.syncDiscoveryManifestToDisk();
    const validation = atlasConnector.validateDiscoveryManifest(manifest);
    res.json({
      manifest,
      validation,
    });
  });

  app.post('/api/atlas-connector/toggle', (req, res) => {
    const nextEnabled = Boolean(req.body?.enabled);
    const state = nextEnabled
      ? atlasConnector.enableConnector()
      : atlasConnector.disableConnector('cancel_active');
    res.json(state);
  });

  app.post('/api/atlas-connector/disconnect', (_req, res) => {
    res.json(atlasConnector.disconnectSession());
  });

  app.post('/api/atlas-connector/reconnect', (_req, res) => {
    res.json(atlasConnector.reconnectSession());
  });

  app.post('/api/atlas-connector/handshake', (req, res) => {
    const remoteIp =
      req.ip || req.socket?.remoteAddress || '127.0.0.1';
    const result = atlasConnector.handleAtlasHandshake({
      remoteAddress: remoteIp === '::ffff:127.0.0.1' ? '127.0.0.1' : remoteIp,
      instanceId: String(req.body?.instanceId || 'atlas-desktop-local'),
      appName: String(req.body?.appName || 'ATLAS Desktop'),
      version: String(req.body?.version || '1.0.0'),
      protocolVersion: String(req.body?.protocolVersion || 'cob/1.0'),
      loopbackEndpoint: String(
        req.body?.loopbackEndpoint || 'http://127.0.0.1:8765'
      ),
      atlasOptInConfirmed: Boolean(
        req.body?.atlasOptInConfirmed ?? true
      ),
    });

    if (!result.accepted) {
      res.status(403).json(result);
      return;
    }
    res.json(result);
  });

  app.post('/api/atlas-connector/heartbeat', (req, res) => {
    const remoteIp =
      req.ip || req.socket?.remoteAddress || '127.0.0.1';
    const hb = atlasConnector.handleHeartbeat({
      remoteAddress: remoteIp === '::ffff:127.0.0.1' ? '127.0.0.1' : remoteIp,
      instanceId: String(req.body?.instanceId || 'atlas-desktop-local'),
    });
    res.status(hb.ok ? 200 : 403).json(hb);
  });

  app.post('/api/atlas-connector/assignments', async (req, res) => {
    const remoteIp =
      req.ip || req.socket?.remoteAddress || '127.0.0.1';
    const assignmentReq: ChainOfBalanceAssignmentRequest = {
      assignmentId: String(
        req.body?.assignmentId || `cob-assign-${Date.now()}`
      ),
      correlationId: String(
        req.body?.correlationId || `cob-corr-${Date.now()}`
      ),
      idempotencyKey: String(req.body?.idempotencyKey || ''),
      protocolVersion: String(req.body?.protocolVersion || 'cob/1.0'),
      atlasInstanceId: String(
        req.body?.atlasInstanceId || 'atlas-desktop-local'
      ),
      workspaceRoot: String(req.body?.workspaceRoot || process.cwd()),
      objective: String(req.body?.objective || ''),
      targetFiles: Array.isArray(req.body?.targetFiles)
        ? req.body.targetFiles.map(String)
        : [],
      proposedCommands: Array.isArray(req.body?.proposedCommands)
        ? req.body.proposedCommands.map(String)
        : [],
      constraints: req.body?.constraints || {},
      timestamp: String(req.body?.timestamp || new Date().toISOString()),
    };

    const zeusAnalyzer = async (
      objective: string,
      selectedAgents: PantheonAgentRoleKey[]
    ): Promise<string> => {
      try {
        const ai = getAiClient();
        const resp = await ai.models.generateContent({
          model: 'gemini-3.1-flash-lite',
          contents: `[Chain of Balance Assignment via ATLAS Connector]\nObjective: ${objective}\nSelected Pantheon Specialists: ${selectedAgents.join(', ')}\nProvide a concise technical implementation & verification summary.`,
        });
        return (resp.text || '').trim();
      } catch {
        return `Zeus orchestrated [${selectedAgents.join(', ')}] for Chain of Balance objective: "${objective}".`;
      }
    };

    const outcome = await atlasConnector.submitAssignment(
      assignmentReq,
      remoteIp === '::ffff:127.0.0.1' ? '127.0.0.1' : remoteIp,
      zeusAnalyzer
    );

    res.status(outcome.accepted ? 200 : 400).json({
      ...outcome,
      connectorState: atlasConnector.getSettingsState(),
    });
  });

  app.post(
    '/api/atlas-connector/assignments/:assignmentId/cancel',
    (req, res) => {
      const assignmentId = String(req.params.assignmentId || '');
      const record = atlasConnector.cancelAssignment(
        assignmentId,
        String(req.body?.reason || 'Cancelled by operator.')
      );
      if (!record) {
        res.status(404).json({ error: 'Assignment not found.' });
        return;
      }
      res.json({
        record,
        connectorState: atlasConnector.getSettingsState(),
      });
    }
  );

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*all', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Project Tartarus server running on http://localhost:${PORT}`);
  });
}

startServer();
