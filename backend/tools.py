from datetime import datetime, timezone
import os
from typing import Literal, Optional
import httpx
from google.cloud import firestore
from pydantic import BaseModel, Field

PROJECT_ID = os.getenv("GOOGLE_CLOUD_PROJECT")
SHEETS_WEBHOOK_URL = os.getenv("SHEETS_WEBHOOK_URL", "").strip()

_db: Optional[firestore.Client] = None


def get_db() -> firestore.Client:
    global _db
    if _db is None:
        _db = firestore.Client(project=PROJECT_ID) if PROJECT_ID else firestore.Client()
    return _db


class ShiftItemInput(BaseModel):
    title: str = Field(..., description="Concise action item, issue, or stock alert")
    category: Literal["task", "urgent_issue", "stock_alert", "sla_delay"] = Field(
        default="task", description="Type of operational handoff item"
    )
    priority: Literal["high", "medium", "low"] = Field(
        default="medium", description="Urgency level for incoming shift"
    )
    owner: str = Field(
        default="Unassigned Lead", description="Person or role responsible for follow-up"
    )
    location_or_zone: str = Field(
        default="General Floor", description="Bay, aisle, kitchen station, or queue"
    )
    notes: str = Field(default="", description="Extra context from the spoken update")


def _sync_to_tracker(shift_id: str, item_dict: dict) -> str:
    """Optionally appends rows to a connected Google Sheet / WMS webhook."""
    if not SHEETS_WEBHOOK_URL:
        return "firestore_only"
    try:
        with httpx.Client(timeout=5.0) as client:
            resp = client.post(
                SHEETS_WEBHOOK_URL,
                json={"shift_id": shift_id, **item_dict},
            )
            resp.raise_for_status()
        return "synced_to_tracker"
    except Exception as exc:
        return f"tracker_sync_skipped ({exc})"


def create_shift_items(shift_id: str, items: list[ShiftItemInput]) -> dict:
    """Persist structured shift handoff tasks, delays, and stock alerts to Firestore and tracker."""
    db = get_db()
    now = datetime.now(timezone.utc).isoformat()
    created = []

    for raw in items:
        item = raw if isinstance(raw, ShiftItemInput) else ShiftItemInput(**raw)
        doc_data = {
            "shift_id": shift_id,
            "title": item.title,
            "category": item.category,
            "priority": item.priority,
            "owner": item.owner,
            "location_or_zone": item.location_or_zone,
            "notes": item.notes,
            "status": "open",
            "created_at": now,
        }
        doc_ref = db.collection("shift_items").document()
        doc_ref.set(doc_data)
        tracker_status = _sync_to_tracker(shift_id, {"id": doc_ref.id, **doc_data})
        created.append({"id": doc_ref.id, "tracker_status": tracker_status, **doc_data})

    return {
        "shift_id": shift_id,
        "saved_count": len(created),
        "items": created,
    }


def get_urgent_handoff_items(shift_id: str) -> dict:
    """Retrieve high-priority, delayed, or stock-alert items for an incoming shift lead."""
    db = get_db()
    docs = (
        db.collection("shift_items")
        .where("shift_id", "==", shift_id)
        .where("status", "==", "open")
        .stream()
    )

    open_items = []
    for doc in docs:
        data = doc.to_dict() or {}
        data["id"] = doc.id
        open_items.append(data)

    urgent = [
        x
        for x in open_items
        if x.get("priority") == "high"
        or x.get("category") in ("urgent_issue", "stock_alert", "sla_delay")
    ]

    return {
        "shift_id": shift_id,
        "total_open": len(open_items),
        "urgent_count": len(urgent),
        "urgent_items": urgent,
        "all_open_items": open_items,
    }


def acknowledge_handoff(shift_id: str, confirmed_by: str = "Outgoing Shift Lead") -> dict:
    """Record that the shift handoff checklist was reviewed and confirmed."""
    db = get_db()
    now = datetime.now(timezone.utc).isoformat()
    handoff_ref = db.collection("shift_handoffs").document(shift_id)
    handoff_ref.set(
        {
            "shift_id": shift_id,
            "status": "confirmed",
            "confirmed_by": confirmed_by,
            "confirmed_at": now,
        },
        merge=True,
    )
    return {
        "shift_id": shift_id,
        "status": "confirmed",
        "confirmed_by": confirmed_by,
        "confirmed_at": now,
    }