#!/usr/bin/env python3
"""
Zero-dependency Model Context Protocol (MCP) stdio server for OpenCode inside
the Blender VM. Translates standard MCP JSON-RPC 2.0 requests over stdin/stdout
into local TCP calls to blender_mcp_addon.py on 127.0.0.1:9876.
"""

from __future__ import annotations

import json
import os
import sys
from typing import Any, Dict, List

# Allow importing sibling mcp_cli.py regardless of working directory
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from mcp_cli import call_mcp  # noqa: E402

PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {
    "name": "blender-vm-mcp",
    "version": "1.0.0",
}

TOOLS: List[Dict[str, Any]] = [
    {
        "name": "blender_get_scene_info",
        "description": (
            "Inspect the current live Blender scene. Returns all objects with "
            "their world-space bounding boxes (bbox_min, bbox_max, dimensions), "
            "materials, active camera, and combined geometry bounds."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    },
    {
        "name": "blender_get_object_info",
        "description": (
            "Get detailed mesh, modifier, transform, world-space bounding box, "
            "and PBR material info for a specific named Blender object."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {
                    "type": "string",
                    "description": "Exact name of the Blender object to inspect",
                }
            },
            "required": ["name"],
            "additionalProperties": False,
        },
    },
    {
        "name": "blender_execute_code",
        "description": (
            "Execute Python code (bpy, bmesh, mathutils, math pre-imported) "
            "directly on Blender's main UI thread inside the VM. Immediately "
            "updates the live 3D viewport."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "code": {
                    "type": "string",
                    "description": "Valid Blender Python script using bpy / bmesh / mathutils",
                }
            },
            "required": ["code"],
            "additionalProperties": False,
        },
    },
    {
        "name": "blender_export_files",
        "description": (
            "Export the current Blender scene to /tmp/exports/model.glb and "
            "/tmp/exports/model.blend."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "include_lights_cameras": {
                    "type": "boolean",
                    "description": "Whether to include lights and cameras in GLB export",
                    "default": False,
                }
            },
            "additionalProperties": False,
        },
    },
]

TOOL_TO_MCP_COMMAND = {
    "blender_get_scene_info": "get_scene_info",
    "blender_get_object_info": "get_object_info",
    "blender_execute_code": "execute_code",
    "blender_export_files": "export_files",
}


def handle_jsonrpc_message(msg: Dict[str, Any]) -> Dict[str, Any] | None:
    method = msg.get("method")
    msg_id = msg.get("id")
    params = msg.get("params") or {}

    # Notifications (no id) do not receive a JSON-RPC response
    if msg_id is None:
        return None

    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {}},
                "serverInfo": SERVER_INFO,
            },
        }

    if method == "ping":
        return {"jsonrpc": "2.0", "id": msg_id, "result": {}}

    if method == "tools/list":
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {"tools": TOOLS},
        }

    if method == "tools/call":
        tool_name = params.get("name", "")
        arguments = params.get("arguments") or {}
        mcp_cmd = TOOL_TO_MCP_COMMAND.get(tool_name)
        if not mcp_cmd:
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "isError": True,
                    "content": [
                        {"type": "text", "text": f"Unknown tool: {tool_name}"}
                    ],
                },
            }

        host = os.environ.get("BLENDER_MCP_HOST", "127.0.0.1")
        port = int(os.environ.get("BLENDER_MCP_PORT", "9876"))

        try:
            resp = call_mcp(
                {"command": mcp_cmd, "params": arguments},
                host=host,
                port=port,
            )
            if resp.get("status") != "ok":
                return {
                    "jsonrpc": "2.0",
                    "id": msg_id,
                    "result": {
                        "isError": True,
                        "content": [
                            {
                                "type": "text",
                                "text": str(
                                    resp.get("error")
                                    or f"Blender MCP '{mcp_cmd}' failed"
                                ),
                            }
                        ],
                    },
                }
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "isError": False,
                    "content": [
                        {
                            "type": "text",
                            "text": json.dumps(resp.get("result", {})),
                        }
                    ],
                },
            }
        except Exception as exc:
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "isError": True,
                    "content": [
                        {
                            "type": "text",
                            "text": f"Failed calling Blender MCP '{mcp_cmd}': {exc}",
                        }
                    ],
                },
            }

    return {
        "jsonrpc": "2.0",
        "id": msg_id,
        "error": {
            "code": -32601,
            "message": f"Method not found: {method}",
        },
    }


def main() -> int:
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError as exc:
            err = {
                "jsonrpc": "2.0",
                "id": None,
                "error": {"code": -32700, "message": f"Parse error: {exc}"},
            }
            sys.stdout.write(json.dumps(err) + "\n")
            sys.stdout.flush()
            continue

        reply = handle_jsonrpc_message(msg)
        if reply is not None:
            sys.stdout.write(json.dumps(reply) + "\n")
            sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
