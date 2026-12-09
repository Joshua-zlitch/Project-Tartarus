export type AgentState =
  | 'idle'
  | 'working'
  | 'coding'
  | 'reviewing'
  | 'moving'
  | 'orchestrating'
  | 'docks';

export interface ArenaAgent {
  id: string;
  name: string;
  role: string;
  state: AgentState;
  x: number; // Relative to arena center (-224 to +224)
  y: number; // Relative to arena center (-224 to +224)
  color: string;
  task: string;
}

export type ArenaEventType =
  | 'init_arena'
  | 'zeus_task'
  | 'agent_spawn'
  | 'agent_move'
  | 'agent_state'
  | 'task_output'
  | 'arena_reset';

export interface ArenaWebSocketEvent {
  id?: string;
  type: ArenaEventType;
  prompt?: string;
  output?: string;
  agentId?: string;
  agentName?: string;
  role?: string;
  color?: string;
  agent?: ArenaAgent;
  agents?: ArenaAgent[];
  spawnedAgents?: string[];
  timestamp: string;
  source?: 'websocket' | 'injector' | 'arena_click';
}

export interface TerminalLogEntry {
  id: string;
  agentId: string;
  agentName: string;
  role: string;
  color: string;
  text: string;
  timestamp: string;
}

export interface HermesIMAPCredentials {
  email: string;
  appPassword: string;
  imapServer: string;
  configuredAt?: string;
}

export interface ReadMailItem {
  id: string;
  sender: string;
  subject: string;
  date: string;
  keyTakeaway: string;
}

export interface HermesMailContextSummary {
  syncedAt: string;
  source: 'imap-live' | 'saved-credentials' | 'demo-fallback';
  emailAccount: string;
  imapServer: string;
  readCount: number;
  items: ReadMailItem[];
  formattedTerminalReport: string;
  promptContextBlock: string;
}

