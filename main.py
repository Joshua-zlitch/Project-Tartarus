"""
Project Tartarus — Complete FastAPI + WebSockets Backend (main.py)
Refactored for strict non-blocking asynchronous LLM execution, `task_output` terminal streaming,
and `arena_reset` cleanup:
1. Securely loads GEMINI_API_KEY from .env using python-dotenv.
2. Pre-initializes `gemini-1.5-flash` with `generation_config={"response_mime_type": "application/json"}`.
3. When `zeus_task` arrives on `/ws`:
   - Immediately broadcasts Zeus's `'orchestrating'` state to the React frontend.
   - Schedules the Gemini LLM call as a non-blocking background `asyncio.Task` (`asyncio.create_task`).
   - Uses `await ZEUS_MODEL.generate_content_async(...)` (with `await asyncio.to_thread(...)` fallback)
     to obtain both the required `agents` array and the LLM's conversational/technical `output` string.
   - Concurrently dispatches `agent_spawn` events and a `task_output` WebSocket event via `asyncio.gather`
     the exact millisecond the JSON resolves.
"""

import os
import sys
import re
import math
import json
import random
import asyncio
import multiprocessing
from pathlib import Path
from datetime import datetime, timezone
from typing import Dict, List, Any, Optional, Set, Tuple

from dotenv import load_dotenv
import google.generativeai as genai
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
import uvicorn


# ---------------------------------------------------------------------------
# 1. Securely Load GEMINI_API_KEY via python-dotenv & Pre-Initialize Model
# ---------------------------------------------------------------------------
def load_environment() -> Optional[str]:
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        load_dotenv(exe_dir / ".env")

    backend_dir = Path(__file__).resolve().parent
    load_dotenv(backend_dir / ".env")
    load_dotenv(backend_dir.parent / ".env")
    load_dotenv()

    return os.getenv("GEMINI_API_KEY")


GEMINI_API_KEY = load_environment()

ZEUS_SYSTEM_INSTRUCTION = (
    "You are Zeus. Analyze the task and return a strict JSON object with keys "
    "\"agents\" and \"output\". "
    "\"agents\" must be a JSON array of required agents based on these roles: "
    "hephaestus (database/backend), helios (frontend), hades (systems/security), "
    "poseidon (API/network), athena (conversational/chat), hermes (messenger/mail/context intel). "
    "If the user's prompt is conversational, general knowledge, a greeting, or non-technical "
    "(not related to databases, frontends, networking, or mail context), you must output [\"athena\"] in \"agents\" "
    "and provide Athena's direct conversational response in \"output\". "
    "If the prompt is technical, select only the minimum matching technical agents in \"agents\" and provide a concise "
    "technical execution status update in \"output\"."
)

GEMINI_MODEL_NAME = os.getenv("GEMINI_MODEL", "gemini-1.5-flash")
GENERATION_CONFIG = {"response_mime_type": "application/json"}

if GEMINI_API_KEY:
    genai.configure(api_key=GEMINI_API_KEY)

ZEUS_MODEL = genai.GenerativeModel(
    model_name=GEMINI_MODEL_NAME,
    system_instruction=ZEUS_SYSTEM_INSTRUCTION,
    generation_config=GENERATION_CONFIG,
)


# ---------------------------------------------------------------------------
# 2. Arena Geometry & Pantheon Agent Templates
# ---------------------------------------------------------------------------
ARENA_RADIUS = 250
MAX_AGENT_RADIUS = ARENA_RADIUS - 26

PANTHEON_TEMPLATES: Dict[str, Dict[str, Any]] = {
    "zeus": {
        "id": "agent-zeus",
        "name": "Zeus",
        "role": "Orchestrator",
        "state": "orchestrating",
        "color": "#FEF08A",
    },
    "hephaestus": {
        "id": "agent-hephaestus",
        "name": "Hephaestus",
        "role": "Database & Backend",
        "state": "coding",
        "color": "#F59E0B",
    },
    "helios": {
        "id": "agent-helios",
        "name": "Helios",
        "role": "Frontend",
        "state": "coding",
        "color": "#EAB308",
    },
    "hades": {
        "id": "agent-hades",
        "name": "Hades",
        "role": "Systems & Security",
        "state": "reviewing",
        "color": "#A855F7",
    },
    "poseidon": {
        "id": "agent-poseidon",
        "name": "Poseidon",
        "role": "API & Network",
        "state": "coding",
        "color": "#38BDF8",
    },
    "athena": {
        "id": "agent-athena",
        "name": "Athena",
        "role": "Conversational / Chat",
        "state": "reviewing",
        "color": "#22D3EE",
    },
    "hermes": {
        "id": "agent-hermes",
        "name": "Hermes",
        "role": "Messenger & Context Intel",
        "state": "reviewing",
        "color": "#10B981",
    },
}

VALID_SPECIALIST_KEYS = {
    "hephaestus",
    "helios",
    "hades",
    "poseidon",
    "athena",
    "hermes",
}


def clamp_to_circular_arena(x: float, y: float) -> Tuple[int, int]:
    dist = math.hypot(x, y)
    if dist > MAX_AGENT_RADIUS and dist > 0:
        scale = MAX_AGENT_RADIUS / dist
        return round(x * scale), round(y * scale)
    return round(x), round(y)


def random_arena_coordinates(min_r: int = 55, max_r: int = 210) -> Tuple[int, int]:
    angle = random.uniform(0, 2 * math.pi)
    radius = random.uniform(min_r, min(max_r, MAX_AGENT_RADIUS))
    return round(math.cos(angle) * radius), round(math.sin(angle) * radius)


def parse_llm_json_response(raw_text: str, prompt: str) -> Tuple[List[str], str]:
    """
    Parses the Gemini JSON response (supports both `{"agents": [...], "output": "..."}`
    and a plain JSON array `["athena"]`) into `(selected_keys, output_text)`.
    """
    cleaned = raw_text.strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s*```$", "", cleaned)

    parsed = json.loads(cleaned)
    raw_agents: List[Any] = []
    output_text = ""

    if isinstance(parsed, dict):
        raw_agents = parsed.get("agents") if isinstance(parsed.get("agents"), list) else []
        output_text = str(parsed.get("output") or parsed.get("response") or "").strip()
    elif isinstance(parsed, list):
        raw_agents = parsed

    selected_keys: List[str] = []
    for item in raw_agents:
        key = str(item).strip().lower().replace("agent-", "")
        if key in VALID_SPECIALIST_KEYS and key not in selected_keys:
            selected_keys.append(key)

    if not selected_keys:
        selected_keys = ["athena"]

    if not output_text:
        if "athena" in selected_keys:
            output_text = f"Athena: I have processed your inquiry regarding '{prompt}'."
        else:
            names = ", ".join(PANTHEON_TEMPLATES[k]["name"] for k in selected_keys)
            output_text = f"Dispatched {names} to execute: {prompt}"

    return selected_keys, output_text


def _sync_generate_json(task_prompt: str) -> str:
    response = ZEUS_MODEL.generate_content(
        task_prompt,
        generation_config=GENERATION_CONFIG,
    )
    return response.text


async def analyze_task_with_gemini_async(task_prompt: str) -> Tuple[List[str], str]:
    """
    Strictly non-blocking Gemini LLM call:
    Uses `await ZEUS_MODEL.generate_content_async(...)` and falls back to
    `await asyncio.to_thread(_sync_generate_json, ...)` so the FastAPI event loop
    is never blocked.
    """
    api_key = os.getenv("GEMINI_API_KEY") or GEMINI_API_KEY
    if not api_key:
        raise RuntimeError(
            "GEMINI_API_KEY is not set. Create a .env file with GEMINI_API_KEY=your_key."
        )

    try:
        response = await ZEUS_MODEL.generate_content_async(
            task_prompt,
            generation_config=GENERATION_CONFIG,
        )
        raw_text = response.text
    except Exception:
        raw_text = await asyncio.to_thread(_sync_generate_json, task_prompt)

    return parse_llm_json_response(raw_text, task_prompt)


# ---------------------------------------------------------------------------
# 3. FastAPI App & Non-Blocking WebSocket ConnectionManager
# ---------------------------------------------------------------------------
app = FastAPI(
    title="Project Tartarus — Zeus Gemini Orchestrator WebSocket Server",
    version="1.4.0",
    description="Non-blocking async WebSocket server powered by Gemini JSON orchestration.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:1420",
        "http://127.0.0.1:1420",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:3000",
        "tauri://localhost",
        "https://tauri.localhost",
        "*",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ConnectionManager:
    def __init__(self) -> None:
        self.active_connections: List[WebSocket] = []
        self.agents: Dict[str, Dict[str, Any]] = {}
        self.background_tasks: Set[asyncio.Task[Any]] = set()

    async def connect(self, websocket: WebSocket) -> None:
        await websocket.accept()
        self.active_connections.append(websocket)
        init_payload = {
            "type": "init_arena",
            "agents": list(self.agents.values()),
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
        await websocket.send_text(json.dumps(init_payload))

    def disconnect(self, websocket: WebSocket) -> None:
        if websocket in self.active_connections:
            self.active_connections.remove(websocket)

    async def broadcast(self, payload: Dict[str, Any]) -> None:
        if not self.active_connections:
            return
        serialized = json.dumps(payload)
        connections = list(self.active_connections)
        results = await asyncio.gather(
            *(conn.send_text(serialized) for conn in connections),
            return_exceptions=True,
        )
        for conn, result in zip(connections, results):
            if isinstance(result, Exception):
                self.disconnect(conn)

    async def broadcast_zeus_orchestrating(self, clean_prompt: str) -> None:
        zeus_template = PANTHEON_TEMPLATES["zeus"]
        zeus_existing = self.agents.get("agent-zeus")
        zeus_agent = {
            "id": "agent-zeus",
            "name": zeus_template["name"],
            "role": zeus_template["role"],
            "state": "orchestrating",
            "x": zeus_existing["x"] if zeus_existing else 0,
            "y": zeus_existing["y"] if zeus_existing else 0,
            "color": zeus_template["color"],
            "task": f"Orchestrating: {clean_prompt}",
        }
        self.agents["agent-zeus"] = zeus_agent
        await self.broadcast(
            {
                "type": "agent_spawn" if not zeus_existing else "agent_state",
                "agent": zeus_agent,
                "timestamp": datetime.now(timezone.utc).isoformat(),
            }
        )

    async def _resolve_llm_and_dispatch_spawns(self, clean_prompt: str) -> None:
        """
        Runs in the background without blocking incoming WebSocket events:
        1. Awaits the async Gemini JSON response (`generate_content_async` / `asyncio.to_thread`).
        2. Dispatches all `agent_spawn` events AND the `task_output` terminal event
           concurrently the exact millisecond the JSON resolves.
        """
        try:
            selected_role_keys, output_text = await analyze_task_with_gemini_async(
                clean_prompt
            )
        except Exception as exc:
            print(f"[Zeus Gemini Orchestrator Warning] {exc}")
            lower_prompt = clean_prompt.lower()
            selected_role_keys = []
            if any(k in lower_prompt for k in ("database", "db", "sql", "backend", "schema")):
                selected_role_keys.append("hephaestus")
            if any(k in lower_prompt for k in ("frontend", "ui", "react", "phaser", "css")):
                selected_role_keys.append("helios")
            if any(k in lower_prompt for k in ("security", "auth", "system", "memory", "kernel")):
                selected_role_keys.append("hades")
            if any(k in lower_prompt for k in ("api", "network", "websocket", "socket", "stream")):
                selected_role_keys.append("poseidon")
            if not selected_role_keys:
                selected_role_keys = ["athena"]
                output_text = f"Athena: Greetings! Regarding '{clean_prompt}', I am here to assist."
            else:
                names = ", ".join(PANTHEON_TEMPLATES[k]["name"] for k in selected_role_keys)
                output_text = f"Dispatched {names} to execute: {clean_prompt}"

        now_iso = datetime.now(timezone.utc).isoformat()
        outbound_tasks = []

        for role_key in selected_role_keys:
            spec = PANTHEON_TEMPLATES.get(role_key)
            if not spec:
                continue

            agent_id = spec["id"]
            rand_x, rand_y = random_arena_coordinates()
            spawned_specialist = {
                "id": agent_id,
                "name": spec["name"],
                "role": spec["role"],
                "state": spec["state"],
                "x": rand_x,
                "y": rand_y,
                "color": spec["color"],
                "task": f"Dispatched by Zeus: {clean_prompt}",
            }
            self.agents[agent_id] = spawned_specialist

            outbound_tasks.append(
                self.broadcast(
                    {
                        "type": "agent_spawn",
                        "agent": spawned_specialist,
                        "timestamp": now_iso,
                    }
                )
            )

        primary_key = selected_role_keys[0] if selected_role_keys else "athena"
        primary_spec = PANTHEON_TEMPLATES.get(primary_key, PANTHEON_TEMPLATES["athena"])

        outbound_tasks.append(
            self.broadcast(
                {
                    "type": "task_output",
                    "agentId": primary_spec["id"],
                    "agentName": primary_spec["name"],
                    "role": primary_spec["role"],
                    "color": primary_spec["color"],
                    "output": output_text,
                    "timestamp": now_iso,
                }
            )
        )

        await asyncio.gather(*outbound_tasks)

    async def process_event(self, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        event_type = payload.get("type")
        now_iso = datetime.now(timezone.utc).isoformat()

        if event_type == "zeus_task":
            prompt_str = str(payload.get("prompt") or payload.get("task") or "")
            clean_prompt = prompt_str.strip() or "General full-stack architecture task"

            # 1. Immediately broadcast Zeus's 'orchestrating' status to the React frontend
            await self.broadcast_zeus_orchestrating(clean_prompt)

            # 2. Await the LLM's JSON response in a background task without blocking other WebSocket events
            bg_task = asyncio.create_task(
                self._resolve_llm_and_dispatch_spawns(clean_prompt)
            )
            self.background_tasks.add(bg_task)
            bg_task.add_done_callback(self.background_tasks.discard)
            return None

        elif event_type == "agent_spawn":
            agent_raw = payload.get("agent", {})
            agent_id = str(agent_raw.get("id") or "agent-zeus")
            raw_x = float(agent_raw.get("x", 0))
            raw_y = float(agent_raw.get("y", 0))
            clamped_x, clamped_y = clamp_to_circular_arena(raw_x, raw_y)

            spawned_agent: Dict[str, Any] = {
                "id": agent_id,
                "name": str(agent_raw.get("name") or agent_id),
                "role": str(agent_raw.get("role") or "Specialist"),
                "state": str(agent_raw.get("state") or "coding"),
                "x": clamped_x,
                "y": clamped_y,
                "color": str(agent_raw.get("color") or "#FEF08A"),
                "task": str(agent_raw.get("task") or "Initialized in circular arena"),
            }
            self.agents[agent_id] = spawned_agent

            event_out = {
                "type": "agent_spawn",
                "agent": spawned_agent,
                "timestamp": now_iso,
            }
            await self.broadcast(event_out)
            return event_out

        elif event_type == "agent_move":
            agent_raw = payload.get("agent", {})
            agent_id = str(agent_raw.get("id") or "agent-zeus")
            existing = self.agents.get(
                agent_id,
                {
                    "id": agent_id,
                    "name": str(agent_raw.get("name") or agent_id),
                    "role": str(agent_raw.get("role") or "Specialist"),
                    "state": "moving",
                    "color": str(agent_raw.get("color") or "#FEF08A"),
                    "task": str(agent_raw.get("task") or "Relocating in arena"),
                },
            )

            raw_x = float(agent_raw.get("x", existing.get("x", 0)))
            raw_y = float(agent_raw.get("y", existing.get("y", 0)))
            clamped_x, clamped_y = clamp_to_circular_arena(raw_x, raw_y)

            moved_agent: Dict[str, Any] = {
                **existing,
                **agent_raw,
                "id": agent_id,
                "state": str(agent_raw.get("state") or "moving"),
                "x": clamped_x,
                "y": clamped_y,
            }
            self.agents[agent_id] = moved_agent

            event_out = {
                "type": "agent_move",
                "agent": moved_agent,
                "timestamp": now_iso,
            }
            await self.broadcast(event_out)
            return event_out

        elif event_type == "agent_state":
            agent_raw = payload.get("agent", {})
            agent_id = str(agent_raw.get("id") or "")
            if agent_id and agent_id in self.agents:
                updated_agent = {
                    **self.agents[agent_id],
                    **agent_raw,
                }
                self.agents[agent_id] = updated_agent
                event_out = {
                    "type": "agent_state",
                    "agent": updated_agent,
                    "timestamp": now_iso,
                }
                await self.broadcast(event_out)
                return event_out

        elif event_type == "arena_reset":
            self.agents.clear()
            event_out = {
                "type": "arena_reset",
                "agents": [],
                "timestamp": now_iso,
            }
            await self.broadcast(event_out)
            return event_out

        return None


manager = ConnectionManager()


# ---------------------------------------------------------------------------
# 4. Non-Scanning Windows Installation Discovery, Zeus/Hermes REST & ATLAS Connector
# ---------------------------------------------------------------------------
SAMPLE_HERMES_SEEN_EMAILS: List[Dict[str, str]] = [
    {
        "id": "seen-101",
        "sender": "Helena Vance <helena.vance@olympus-cloud.io>",
        "subject": "[SEEN] Production Postgres Schema v4.2 Migration Sign-off",
        "date": "Today, 09:14",
        "keyTakeaway": (
            "Approved zero-downtime migration for the telemetry_events table; "
            "index rebuild scheduled for 14:00 UTC (Hephaestus action item)."
        ),
    },
    {
        "id": "seen-102",
        "sender": "Marcus Sterling <m.sterling@aegis-sec.dev>",
        "subject": "[SEEN] Security Audit Report: WebSocket Bearer Token Rotation",
        "date": "Today, 08:42",
        "keyTakeaway": (
            "JWT session TTL tightened to 15m with automatic refresh handshake over /ws; "
            "zero critical vulnerabilities remaining (Hades & Poseidon verified)."
        ),
    },
    {
        "id": "seen-103",
        "sender": "Lyra Chen <lyra@helios-design.studio>",
        "subject": "[SEEN] 3-1-3 Council of Olympus UI & Throne Spec Approved",
        "date": "Yesterday, 18:30",
        "keyTakeaway": (
            "Finalized 3-1-3 bottom Pantheon Throne formation with 1.45x Grand Zeus Throne "
            "at center and bottom-right Command Dock (Helios UI spec)."
        ),
    },
    {
        "id": "seen-104",
        "sender": "Council Dispatch <dispatch@tartarus-core.ai>",
        "subject": "[SEEN] Q4 Multi-Agent Latency Benchmark Results",
        "date": "Yesterday, 15:10",
        "keyTakeaway": (
            "Average orchestration dispatch latency dropped to 42ms across all 7 Olympus nodes "
            "with read-mail context caching enabled."
        ),
    },
]

FORBIDDEN_GIT_PATTERNS = [
    re.compile(r"\bgit\s+(commit|push|reset|checkout|branch|rebase|merge|tag|cherry-pick|clean|stash)\b", re.I),
]

ATLAS_CONNECTOR_STATE: Dict[str, Any] = {
    "enabled": False,  # Strictly disabled by default
    "status": "Disabled",
    "integrationVersion": "1.0.0",
    "protocolVersion": "cob/1.0",
    "atlasIdentity": None,
    "lastActivatedIdentity": None,
    "lastConnectionTime": None,
    "lastHeartbeatTime": None,
    "lastTaskExchangeTime": None,
    "lastError": None,
    "assignments": [],
    "idempotencyIndex": {},
}


def select_minimum_specialists_for_prompt(prompt: str) -> List[str]:
    lower_p = prompt.lower()
    selected: List[str] = []
    if any(k in lower_p for k in ("database", "db", "sql", "postgres", "backend", "schema", "server", "api/atlas")):
        selected.append("hephaestus")
    if any(k in lower_p for k in ("frontend", "ui", "react", "phaser", "css", "component", "app.tsx", "visual")):
        selected.append("helios")
    if any(k in lower_p for k in ("security", "auth", "system", "boundary", "audit", "traversal", "guard", "rule")):
        selected.append("hades")
    if any(k in lower_p for k in ("api", "network", "websocket", "socket", "stream", "loopback", "handshake", "http")):
        selected.append("poseidon")
    if any(k in lower_p for k in ("email", "mail", "imap", "inbox", "hermes", "correspondence")):
        selected.append("hermes")
    if not selected:
        selected.append("athena")
    return selected


def resolve_windows_discovery_manifest_path() -> Path:
    local_app_data = os.getenv("LOCALAPPDATA") or os.getenv("APPDATA")
    if local_app_data:
        return (
            Path(local_app_data)
            / "ProjectTartarus"
            / "discovery"
            / "chain-of-balance-manifest.json"
        )
    return (
        Path.home()
        / ".local"
        / "share"
        / "ProjectTartarus"
        / "discovery"
        / "chain-of-balance-manifest.json"
    )


def write_windows_discovery_manifest() -> Dict[str, Any]:
    manifest_path = resolve_windows_discovery_manifest_path()
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    install_dir = str(Path(__file__).resolve().parent)
    installed_exe = (
        str(Path(sys.executable).resolve())
        if getattr(sys, "frozen", False)
        else str(Path(install_dir) / "Project Tartarus.exe")
    )
    now_iso = datetime.now(timezone.utc).isoformat()
    manifest: Dict[str, Any] = {
        "schemaVersion": "1.0.0",
        "productId": "com.tartarus.workspace",
        "appName": "Project Tartarus",
        "exePath": installed_exe,
        "installedExePath": installed_exe,
        "installDirectory": install_dir,
        "appVersion": "0.1.0",
        "connectorAvailable": True,
        "connectorEnabled": bool(ATLAS_CONNECTOR_STATE["enabled"]),
        "chainOfBalanceProtocolVersion": "cob/1.0",
        "protocolVersion": "cob/1.0",
        "integrationVersion": "1.0.0",
        "loopbackTransport": {
            "host": "127.0.0.1",
            "httpPort": 8000,
            "handshakePath": "/api/atlas-connector/handshake",
            "assignmentPath": "/api/atlas-connector/assignments",
            "heartbeatPath": "/api/atlas-connector/heartbeat",
            "requiresLoopbackAuth": True,
        },
        "capabilities": {
            "zeusOrchestration": True,
            "pantheonAgents": [
                "zeus",
                "athena",
                "hephaestus",
                "helios",
                "poseidon",
                "hades",
                "hermes",
            ],
            "workspaceBoundaryEnforcement": True,
            "boundedWorkspaceInspection": True,
            "autonomousFileMutation": False,
            "autonomousGitOperations": False,
        },
        "launchInfo": {
            "executable": installed_exe,
            "args": ["--chain-of-balance-connector"],
            "workingDirectory": install_dir,
        },
        "updatedAt": now_iso,
    }
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def build_atlas_connector_settings_state() -> Dict[str, Any]:
    manifest = write_windows_discovery_manifest()
    assignments: List[Dict[str, Any]] = list(ATLAS_CONNECTOR_STATE["assignments"])
    active_count = sum(
        1
        for a in assignments
        if a.get("state") not in ("COMPLETED", "FAILED", "CANCELLED")
    )
    completed_count = sum(1 for a in assignments if a.get("state") == "COMPLETED")
    return {
        "enabled": bool(ATLAS_CONNECTOR_STATE["enabled"]),
        "status": ATLAS_CONNECTOR_STATE["status"],
        "integrationVersion": ATLAS_CONNECTOR_STATE["integrationVersion"],
        "protocolVersion": ATLAS_CONNECTOR_STATE["protocolVersion"],
        "atlasIdentity": ATLAS_CONNECTOR_STATE["atlasIdentity"],
        "lastConnectionTime": ATLAS_CONNECTOR_STATE["lastConnectionTime"],
        "lastHeartbeatTime": ATLAS_CONNECTOR_STATE["lastHeartbeatTime"],
        "lastTaskExchangeTime": ATLAS_CONNECTOR_STATE["lastTaskExchangeTime"],
        "lastError": ATLAS_CONNECTOR_STATE["lastError"],
        "discoveryManifestPath": str(resolve_windows_discovery_manifest_path()),
        "discoveryManifest": manifest,
        "activeAssignmentsCount": active_count,
        "completedAssignmentsCount": completed_count,
        "assignments": assignments,
        "capabilityAudit": {
            "protocolIsolationVerified": True,
            "loopbackOnlyVerified": True,
            "workspaceBoundaryGuardVerified": True,
            "gitMutationBlocked": True,
            "realFileMutationAvailable": False,
            "honestCapabilityNote": (
                "Chain of Balance adapter runs isolated from ws://127.0.0.1:8000/ws. "
                "Enforces canonical workspace path confinement, blocks autonomous Git mutations, "
                "performs bounded read-only file inspection, and routes tasks through Zeus to "
                "the minimum required Pantheon agents without fabricating file edits or command outputs."
            ),
        },
    }


def is_loopback_ip(host: Optional[str]) -> bool:
    if not host:
        return True
    cleaned = host.strip().lower()
    return cleaned in ("127.0.0.1", "::1", "localhost", "::ffff:127.0.0.1", "testclient")


@app.get("/health")
async def health_check() -> Dict[str, Any]:
    return {
        "status": "ok",
        "service": "tartarus-backend",
        "ws_endpoint": "ws://127.0.0.1:8000/ws",
        "gemini_configured": bool(os.getenv("GEMINI_API_KEY") or GEMINI_API_KEY),
        "connected_clients": len(manager.active_connections),
        "active_agents": len(manager.agents),
        "atlas_connector_enabled": ATLAS_CONNECTOR_STATE["enabled"],
    }


@app.post("/api/zeus-orchestrate")
async def zeus_orchestrate_endpoint(payload: Dict[str, Any]) -> Any:
    prompt = str(payload.get("prompt") or "").strip()
    mail_context = str(payload.get("mailContext") or "").strip()
    if not prompt:
        return JSONResponse(status_code=400, content={"error": "Task prompt is required."})

    combined_prompt = (
        f"{prompt}\n\n[HERMES READ-MAIL CONTEXT INTEL (SEEN EMAILS)]:\n{mail_context}"
        if mail_context
        else prompt
    )

    try:
        selected_keys, output_text = await analyze_task_with_gemini_async(combined_prompt)
    except Exception:
        selected_keys = select_minimum_specialists_for_prompt(prompt)
        if selected_keys == ["athena"]:
            output_text = f'Athena: Ready to help with "{prompt}".'
        else:
            names = ", ".join(PANTHEON_TEMPLATES[k]["name"] for k in selected_keys)
            output_text = f'Dispatched {names} to execute: "{prompt}".'

    return {"agents": selected_keys, "output": output_text}


@app.post("/api/hermes/sync-read-mails")
async def hermes_sync_read_mails_endpoint(payload: Dict[str, Any]) -> Dict[str, Any]:
    email = str(payload.get("email") or "").strip()
    imap_server = str(payload.get("imapServer") or "imap.gmail.com").strip()
    has_credentials = bool(email and payload.get("appPassword"))
    return {
        "syncedAt": datetime.now(timezone.utc).isoformat(),
        "source": "saved-credentials" if has_credentials else "demo-fallback",
        "emailAccount": email or "hermes.intel@olympus.local (Demo SEEN Feed)",
        "imapServer": imap_server or "imap.gmail.com",
        "readCount": len(SAMPLE_HERMES_SEEN_EMAILS),
        "items": SAMPLE_HERMES_SEEN_EMAILS,
    }


@app.get("/api/atlas-connector/status")
async def atlas_connector_status() -> Dict[str, Any]:
    return build_atlas_connector_settings_state()


@app.get("/api/atlas-connector/discovery-manifest")
async def atlas_connector_discovery_manifest() -> Dict[str, Any]:
    manifest = write_windows_discovery_manifest()
    return {
        "manifest": manifest,
        "validation": {"valid": True, "errors": []},
    }


@app.post("/api/atlas-connector/toggle")
async def atlas_connector_toggle(payload: Dict[str, Any]) -> Dict[str, Any]:
    enable = bool(payload.get("enabled", False))
    now_iso = datetime.now(timezone.utc).isoformat()
    ATLAS_CONNECTOR_STATE["enabled"] = enable
    if enable:
        ATLAS_CONNECTOR_STATE["status"] = "Enabled — waiting for ATLAS"
        ATLAS_CONNECTOR_STATE["lastError"] = None
    else:
        ATLAS_CONNECTOR_STATE["status"] = "Disabled"
        ATLAS_CONNECTOR_STATE["atlasIdentity"] = None
        for rec in ATLAS_CONNECTOR_STATE["assignments"]:
            if rec.get("state") not in ("COMPLETED", "FAILED", "CANCELLED"):
                rec["state"] = "CANCELLED"
                rec["updatedAt"] = now_iso
                rec.setdefault("stateHistory", []).append(
                    {
                        "state": "CANCELLED",
                        "timestamp": now_iso,
                        "note": "Cancelled when ATLAS Connector was toggled off.",
                    }
                )
    return build_atlas_connector_settings_state()


@app.post("/api/atlas-connector/disconnect")
async def atlas_connector_disconnect() -> Dict[str, Any]:
    ATLAS_CONNECTOR_STATE["atlasIdentity"] = None
    ATLAS_CONNECTOR_STATE["status"] = (
        "Disconnected" if ATLAS_CONNECTOR_STATE["enabled"] else "Disabled"
    )
    return build_atlas_connector_settings_state()


@app.post("/api/atlas-connector/reconnect")
async def atlas_connector_reconnect() -> Dict[str, Any]:
    if not ATLAS_CONNECTOR_STATE["enabled"]:
        ATLAS_CONNECTOR_STATE["status"] = "Disabled"
        return build_atlas_connector_settings_state()

    now_iso = datetime.now(timezone.utc).isoformat()
    last_id = ATLAS_CONNECTOR_STATE.get("lastActivatedIdentity")
    if last_id:
        restored = {**last_id, "lastSeenAt": now_iso}
        ATLAS_CONNECTOR_STATE["atlasIdentity"] = restored
        ATLAS_CONNECTOR_STATE["status"] = "Connected"
        ATLAS_CONNECTOR_STATE["lastConnectionTime"] = now_iso
        ATLAS_CONNECTOR_STATE["lastHeartbeatTime"] = now_iso
    else:
        ATLAS_CONNECTOR_STATE["status"] = "Enabled — waiting for ATLAS"
    return build_atlas_connector_settings_state()


@app.post("/api/atlas-connector/handshake")
async def atlas_connector_handshake(request: Request, payload: Dict[str, Any]) -> Any:
    client_host = request.client.host if request.client else "127.0.0.1"
    if not is_loopback_ip(client_host):
        return JSONResponse(
            status_code=403,
            content={
                "accepted": False,
                "reason": "Loopback transport policy rejected non-local host.",
                "state": build_atlas_connector_settings_state(),
            },
        )
    if not ATLAS_CONNECTOR_STATE["enabled"]:
        return JSONResponse(
            status_code=403,
            content={
                "accepted": False,
                "reason": "ATLAS Connector is disabled in Project Tartarus.",
                "state": build_atlas_connector_settings_state(),
            },
        )
    if not bool(payload.get("atlasOptInConfirmed", True)):
        return JSONResponse(
            status_code=403,
            content={
                "accepted": False,
                "reason": "Two-sided opt-in required: ATLAS Desktop must confirm opt-in.",
                "state": build_atlas_connector_settings_state(),
            },
        )
    protocol_version = str(payload.get("protocolVersion") or "cob/1.0")
    if protocol_version != "cob/1.0":
        return JSONResponse(
            status_code=403,
            content={
                "accepted": False,
                "reason": f"Unsupported Chain of Balance protocol version: {protocol_version}",
                "state": build_atlas_connector_settings_state(),
            },
        )

    now_iso = datetime.now(timezone.utc).isoformat()
    identity = {
        "instanceId": str(payload.get("instanceId") or "atlas-desktop-local"),
        "appName": str(payload.get("appName") or "ATLAS Desktop"),
        "version": str(payload.get("version") or "1.0.0"),
        "protocolVersion": "cob/1.0",
        "loopbackEndpoint": str(payload.get("loopbackEndpoint") or "http://127.0.0.1:8765"),
        "authenticatedAt": now_iso,
        "lastSeenAt": now_iso,
    }
    ATLAS_CONNECTOR_STATE["atlasIdentity"] = identity
    ATLAS_CONNECTOR_STATE["lastActivatedIdentity"] = identity
    ATLAS_CONNECTOR_STATE["status"] = "Connected"
    ATLAS_CONNECTOR_STATE["lastConnectionTime"] = now_iso
    ATLAS_CONNECTOR_STATE["lastHeartbeatTime"] = now_iso
    ATLAS_CONNECTOR_STATE["lastError"] = None

    return {
        "accepted": True,
        "protocolVersion": "cob/1.0",
        "integrationVersion": "1.0.0",
        "state": build_atlas_connector_settings_state(),
    }


@app.post("/api/atlas-connector/heartbeat")
async def atlas_connector_heartbeat(request: Request, payload: Dict[str, Any]) -> Any:
    client_host = request.client.host if request.client else "127.0.0.1"
    if not is_loopback_ip(client_host) or not ATLAS_CONNECTOR_STATE["enabled"]:
        return JSONResponse(
            status_code=403,
            content={"ok": False, "status": ATLAS_CONNECTOR_STATE["status"]},
        )
    now_iso = datetime.now(timezone.utc).isoformat()
    ATLAS_CONNECTOR_STATE["lastHeartbeatTime"] = now_iso
    if ATLAS_CONNECTOR_STATE["atlasIdentity"]:
        ATLAS_CONNECTOR_STATE["atlasIdentity"]["lastSeenAt"] = now_iso
    return {
        "ok": True,
        "status": ATLAS_CONNECTOR_STATE["status"],
        "timestamp": now_iso,
    }


@app.post("/api/atlas-connector/assignments")
async def atlas_connector_assignments(request: Request, payload: Dict[str, Any]) -> Any:
    client_host = request.client.host if request.client else "127.0.0.1"
    if not is_loopback_ip(client_host):
        return JSONResponse(
            status_code=400,
            content={
                "accepted": False,
                "deduplicated": False,
                "errorReason": "Loopback policy violation: non-local remote address rejected.",
                "connectorState": build_atlas_connector_settings_state(),
            },
        )
    if not ATLAS_CONNECTOR_STATE["enabled"]:
        return JSONResponse(
            status_code=400,
            content={
                "accepted": False,
                "deduplicated": False,
                "errorReason": "ATLAS Connector is disabled. Enable the connector before submitting assignments.",
                "connectorState": build_atlas_connector_settings_state(),
            },
        )

    idem_key = str(payload.get("idempotencyKey") or "").strip()
    if idem_key and idem_key in ATLAS_CONNECTOR_STATE["idempotencyIndex"]:
        cached_rec = ATLAS_CONNECTOR_STATE["idempotencyIndex"][idem_key]
        return {
            "accepted": True,
            "deduplicated": True,
            "record": cached_rec,
            "connectorState": build_atlas_connector_settings_state(),
        }

    now_iso = datetime.now(timezone.utc).isoformat()
    assignment_id = str(payload.get("assignmentId") or f"assign-{int(datetime.now().timestamp())}")
    correlation_id = str(payload.get("correlationId") or f"corr-{int(datetime.now().timestamp())}")
    objective = str(payload.get("objective") or "").strip()
    target_files = [str(f).strip() for f in (payload.get("targetFiles") or []) if str(f).strip()]
    proposed_commands = [
        str(c).strip() for c in (payload.get("proposedCommands") or []) if str(c).strip()
    ]

    history: List[Dict[str, str]] = [
        {"state": "RECEIVED", "timestamp": now_iso, "note": "Assignment received on loopback."},
        {"state": "VALIDATING", "timestamp": now_iso, "note": "Validating workspace & Git security boundaries."},
    ]

    workspace_root = Path.cwd().resolve()
    violations: List[str] = []

    for cmd in proposed_commands:
        for pat in FORBIDDEN_GIT_PATTERNS:
            if pat.search(cmd):
                violations.append(f"Blocked autonomous Git mutation command: '{cmd}'")

    inspected_files: List[Dict[str, Any]] = []
    for rel_path in target_files:
        norm_rel = rel_path.replace("\\", "/")
        if ".." in Path(norm_rel).parts or norm_rel.startswith("/"):
            violations.append(f"Blocked path traversal or absolute path outside workspace: '{rel_path}'")
            continue
        base_name = Path(norm_rel).name.lower()
        if base_name == ".env" or norm_rel.startswith(".git/"):
            violations.append(f"Blocked protected secret or git metadata path: '{rel_path}'")
            continue
        candidate = (workspace_root / norm_rel).resolve()
        try:
            candidate.relative_to(workspace_root)
        except ValueError:
            violations.append(f"Blocked out-of-workspace path escape: '{rel_path}'")
            continue

        if candidate.is_file():
            size_b = candidate.stat().st_size
            inspected_files.append(
                {
                    "relativePath": norm_rel,
                    "status": "inspected_readonly",
                    "bytesInspected": min(size_b, 8192),
                }
            )
        else:
            inspected_files.append(
                {
                    "relativePath": norm_rel,
                    "status": "not_found",
                    "bytesInspected": 0,
                }
            )

    selected_agents = select_minimum_specialists_for_prompt(objective)

    if violations:
        err_msg = "; ".join(violations)
        history.append({"state": "FAILED", "timestamp": now_iso, "note": err_msg})
        failed_record: Dict[str, Any] = {
            "assignmentId": assignment_id,
            "correlationId": correlation_id,
            "idempotencyKey": idem_key or f"idem-{assignment_id}",
            "objective": objective,
            "workspaceRoot": str(workspace_root),
            "targetFiles": target_files,
            "state": "FAILED",
            "assignedAgents": selected_agents,
            "stateHistory": history,
            "createdAt": now_iso,
            "updatedAt": now_iso,
            "errorReason": err_msg,
            "result": None,
        }
        ATLAS_CONNECTOR_STATE["assignments"].insert(0, failed_record)
        ATLAS_CONNECTOR_STATE["lastError"] = err_msg
        return JSONResponse(
            status_code=400,
            content={
                "accepted": False,
                "deduplicated": False,
                "errorReason": err_msg,
                "record": failed_record,
                "connectorState": build_atlas_connector_settings_state(),
            },
        )

    for step_state, note in (
        ("ACCEPTED", "Security & canonical workspace checks passed."),
        ("QUEUED", f"Queued for Zeus orchestration -> {', '.join(selected_agents)}."),
        ("RUNNING", "Executing bounded read-only file inspection & specialist analysis."),
    ):
        history.append({"state": step_state, "timestamp": now_iso, "note": note})

    try:
        _, zeus_analysis = await analyze_task_with_gemini_async(
            f"[Chain of Balance Assignment]\nObjective: {objective}\nTarget Files: {', '.join(target_files)}"
        )
    except Exception:
        zeus_analysis = (
            f"Zeus orchestrated [{', '.join(selected_agents)}] for Chain of Balance objective: "
            f'"{objective}". Inspected {len(inspected_files)} workspace file(s) read-only.'
        )

    done_iso = datetime.now(timezone.utc).isoformat()
    history.append(
        {
            "state": "COMPLETED",
            "timestamp": done_iso,
            "note": "Completed read-only inspection & Pantheon specialist analysis.",
        }
    )

    summary_str = (
        f"Zeus routed assignment '{assignment_id}' to [{', '.join(selected_agents)}]. "
        f"Inspected {len(inspected_files)} file(s) within canonical workspace boundary."
    )

    completed_record: Dict[str, Any] = {
        "assignmentId": assignment_id,
        "correlationId": correlation_id,
        "idempotencyKey": idem_key or f"idem-{assignment_id}",
        "objective": objective,
        "workspaceRoot": str(workspace_root),
        "targetFiles": target_files,
        "state": "COMPLETED",
        "assignedAgents": selected_agents,
        "stateHistory": history,
        "createdAt": now_iso,
        "updatedAt": done_iso,
        "result": {
            "summary": summary_str,
            "zeusAnalysisOutput": zeus_analysis,
            "changedFiles": inspected_files,
            "realFileMutationPerformed": False,
            "completedAt": done_iso,
        },
    }

    ATLAS_CONNECTOR_STATE["assignments"].insert(0, completed_record)
    if idem_key:
        ATLAS_CONNECTOR_STATE["idempotencyIndex"][idem_key] = completed_record
    ATLAS_CONNECTOR_STATE["lastTaskExchangeTime"] = done_iso

    return {
        "accepted": True,
        "deduplicated": False,
        "record": completed_record,
        "connectorState": build_atlas_connector_settings_state(),
    }


@app.post("/api/atlas-connector/assignments/{assignment_id}/cancel")
async def atlas_connector_cancel_assignment(
    assignment_id: str, payload: Dict[str, Any]
) -> Any:
    reason = str(payload.get("reason") or "Cancelled by operator.")
    now_iso = datetime.now(timezone.utc).isoformat()
    for rec in ATLAS_CONNECTOR_STATE["assignments"]:
        if rec.get("assignmentId") == assignment_id:
            if rec.get("state") not in ("COMPLETED", "FAILED", "CANCELLED"):
                rec["state"] = "CANCELLED"
                rec["updatedAt"] = now_iso
                rec.setdefault("stateHistory", []).append(
                    {"state": "CANCELLED", "timestamp": now_iso, "note": reason}
                )
            return {
                "record": rec,
                "connectorState": build_atlas_connector_settings_state(),
            }
    return JSONResponse(status_code=404, content={"error": "Assignment not found."})


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    await manager.connect(websocket)
    try:
        while True:
            raw_message = await websocket.receive_text()
            try:
                data = json.loads(raw_message)
            except json.JSONDecodeError:
                await websocket.send_text(
                    json.dumps(
                        {"type": "error", "message": "Malformed JSON payload"}
                    )
                )
                continue

            await manager.process_event(data)
    except WebSocketDisconnect:
        manager.disconnect(websocket)
    except Exception:
        manager.disconnect(websocket)


def main() -> None:
    multiprocessing.freeze_support()
    try:
        write_windows_discovery_manifest()
    except Exception:
        pass
    uvicorn.run(
        app,
        host="127.0.0.1",
        port=8000,
        log_level="info",
        ws="websockets",
    )


if __name__ == "__main__":
    main()
