import asyncio
import json
import os
from typing import Optional
from dotenv import load_dotenv
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from google.genai import types
from pydantic import BaseModel
from agent import APP_NAME, runner, session_service
from tools import get_db

load_dotenv()

app = FastAPI(title="ShiftSync Voice Backend", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class TurnRequest(BaseModel):
    shift_id: str = "shift-evening-01"
    user_id: str = "supervisor-1"
    message: str


async def _ensure_session(user_id: str, session_id: str) -> None:
    existing = await session_service.get_session(
        app_name=APP_NAME, user_id=user_id, session_id=session_id
    )
    if existing is None:
        await session_service.create_session(
            app_name=APP_NAME,
            user_id=user_id,
            session_id=session_id,
            state={"shift_id": session_id},
        )


async def run_agent_turn(user_id: str, session_id: str, prompt_text: str) -> str:
    await _ensure_session(user_id, session_id)
    content = types.Content(
        role="user",
        parts=[types.Part.from_text(text=f"[Active shift_id: {session_id}] {prompt_text}")],
    )

    reply_chunks: list[str] = []
    async for event in runner.run_async(
        user_id=user_id, session_id=session_id, new_message=content
    ):
        if event.content and event.content.parts:
            for part in event.content.parts:
                if part.text:
                    reply_chunks.append(part.text)

    return "".join(reply_chunks).strip() or "Logged your shift update."


@app.get("/health")
def health_check():
    return {
        "status": "ok",
        "service": "shiftsync-voice-backend",
        "model": os.getenv("GEMINI_MODEL", "gemini-2.5-flash"),
    }


@app.post("/api/handoff/turn")
async def handoff_turn(req: TurnRequest):
    response_text = await run_agent_turn(
        user_id=req.user_id,
        session_id=req.shift_id,
        prompt_text=req.message,
    )
    return {"shift_id": req.shift_id, "reply": response_text}


@app.get("/api/handoffs/{shift_id}/items")
def list_shift_items(shift_id: str, status: Optional[str] = None):
    db = get_db()
    query = db.collection("shift_items").where("shift_id", "==", shift_id)
    if status:
        query = query.where("status", "==", status)

    items = []
    for doc in query.stream():
        data = doc.to_dict() or {}
        data["id"] = doc.id
        items.append(data)

    items.sort(key=lambda x: x.get("created_at", ""), reverse=True)
    return {"shift_id": shift_id, "count": len(items), "items": items}


@app.websocket("/ws/handoff/{shift_id}")
async def websocket_handoff(websocket: WebSocket, shift_id: str):
    await websocket.accept()
    user_id = websocket.query_params.get("user_id", "floor-lead")
    try:
        while True:
            raw = await websocket.receive_text()
            payload = json.loads(raw)
            msg_type = payload.get("type", "transcript")
            text = (payload.get("text") or "").strip()

            if not text:
                continue

            await websocket.send_json({"type": "status", "status": "processing"})
            reply = await run_agent_turn(
                user_id=user_id,
                session_id=shift_id,
                prompt_text=f"({msg_type}) {text}",
            )
            await websocket.send_json(
                {
                    "type": "agent_reply",
                    "shift_id": shift_id,
                    "text": reply,
                }
            )
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        try:
            await websocket.send_json({"type": "error", "message": str(exc)})
        except Exception:
            pass