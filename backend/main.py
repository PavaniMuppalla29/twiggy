from pathlib import Path
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent.parent / ".env", override=False)
import asyncio
import uuid
from contextlib import asynccontextmanager
from typing import List, Optional

import jwt
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from backend.guardrails import CITY_CENTERS
from backend.mcp_server import current_user_id, db, mcp
from backend.routes.auth import router as auth_router
from backend.routes.commerce import router as commerce_router
from backend.agent import router as agent_router

JWT_SECRET = "twiggy-super-secret-key-change-in-prod"
JWT_ALG = "HS256"
import traceback
from fastapi import Request
from fastapi.responses import JSONResponse


# Mount FastMCP at /mcp using Streamable HTTP
mcp_app = mcp.streamable_http_app()

async def order_simulator_loop():
    transitions = {
        "PLACED": "ACCEPTED",
        "ACCEPTED": "PREPARING",
        "PREPARING": "OUT_FOR_DELIVERY",
        "OUT_FOR_DELIVERY": "DELIVERED",
    }
    while True:
        await asyncio.sleep(15)
        for cur_status, next_status in transitions.items():
            await db.orders.update_many({"status": cur_status}, {"$set": {"status": next_status}})

@asynccontextmanager
async def lifespan(app: FastAPI):
    sim_task = asyncio.create_task(order_simulator_loop())
    async with mcp.session_manager.run():
        yield
    sim_task.cancel()

app = FastAPI(title="Twiggy Commerce & MCP Server", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)
@app.exception_handler(Exception)
async def debug_exception_handler(request: Request, exc: Exception):
    traceback.print_exc()
    return JSONResponse(status_code=500, content={"detail": str(exc)})


@app.middleware("http")
async def bearer_auth_middleware(request: Request, call_next):
    auth = request.headers.get("Authorization", "")
    token_ctx = None
    if auth.startswith("Bearer "):
        token = auth.split(" ", 1)[1].strip()
        try:
            payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALG])
            token_ctx = current_user_id.set(payload.get("user_id"))
        except Exception:
            pass
    try:
        return await call_next(request)
    finally:
        if token_ctx is not None:
            current_user_id.reset(token_ctx)

class EvalTokenRequest(BaseModel):
    diet: str = "nonveg"
    allergens: List[str] = []
    city: str = "Bengaluru"
    budget: int = 500
    address: Optional[str] = "Central District"

@app.post("/api/eval/token")
async def create_eval_token(body: EvalTokenRequest):
    """Required automated test contract: creates a fresh user with the given profile and returns a Bearer token."""
    user_id = f"USR_{uuid.uuid4().hex[:10]}"
    lat, lng = CITY_CENTERS.get(body.city, (12.9716, 77.5946))
    user_doc = {
        "user_id": user_id,
        "diet": body.diet.lower(),
        "allergens": body.allergens,
        "city": body.city,
        "address": body.address or f"{body.city} Center",
        "lat": lat,
        "lng": lng,
        "budget": body.budget,
    }
    await db.users.insert_one(user_doc)
    token = jwt.encode({"user_id": user_id}, JWT_SECRET, algorithm=JWT_ALG)
    return {"token": token, "user_id": user_id}

@app.get("/api/health")
async def health():
    return {"status": "ok"}

app.include_router(auth_router)
app.include_router(commerce_router)
app.include_router(agent_router)

# FastMCP's streamable_http_app exposes /mcp internally, so mounting at "/" serves http://localhost:8000/mcp
app.mount("/", mcp_app)