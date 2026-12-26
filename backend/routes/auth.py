import uuid
from typing import List, Optional

import bcrypt
import jwt
from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field

from backend.guardrails import CITY_CENTERS
from backend.mcp_server import db

JWT_SECRET = "twiggy-super-secret-key-change-in-prod"
JWT_ALG = "HS256"
DIETS = {"veg", "jain", "eggetarian", "nonveg"}

router = APIRouter(prefix="/api/auth", tags=["auth"])


class SignupRequest(BaseModel):
    email: str
    password: str
    name: str
    city: str = "Bengaluru"
    address: Optional[str] = None
    diet: str = "nonveg"
    allergens: List[str] = Field(default_factory=list)
    budget: int


class LoginRequest(BaseModel):
    email: str
    password: str


class ProfileUpdate(BaseModel):
    diet: Optional[str] = None
    allergens: Optional[List[str]] = None
    city: Optional[str] = None
    address: Optional[str] = None
    budget: Optional[int] = None


def _public_profile(user: dict) -> dict:
    return {
        "user_id": user["user_id"],
        "email": user["email"],
        "name": user["name"],
        "city": user["city"],
        "address": user.get("address"),
        "diet": user["diet"],
        "allergens": user.get("allergens", []),
        "budget": user["budget"],
        "lat": user["lat"],
        "lng": user["lng"],
    }


def _token(user_id: str) -> str:
    return jwt.encode({"user_id": user_id}, JWT_SECRET, algorithm=JWT_ALG)


async def authenticated_user(authorization: Optional[str] = Header(default=None)):
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing bearer token")
    try:
        payload = jwt.decode(authorization.split(" ", 1)[1].strip(), JWT_SECRET, algorithms=[JWT_ALG])
        user = await db.users.find_one({"user_id": payload.get("user_id")}, {"_id": 0, "password_hash": 0})
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid bearer token")
    if not user:
        raise HTTPException(status_code=401, detail="User not found")
    return user


def _validate_diet(diet: str):
    diet = diet.lower()
    if diet not in DIETS:
        raise HTTPException(status_code=422, detail=f"diet must be one of: {', '.join(sorted(DIETS))}")
    return diet


@router.post("/signup")
async def signup(body: SignupRequest):
    diet = _validate_diet(body.diet)
    email = str(body.email).lower()
    if await db.users.find_one({"email": email}):
        raise HTTPException(status_code=409, detail="Email already registered")
    lat, lng = CITY_CENTERS.get(body.city, (12.9716, 77.5946))
    user_id = f"USR_{uuid.uuid4().hex[:10]}"
    user = {
        "user_id": user_id,
        "email": email,
        "password_hash": bcrypt.hashpw(body.password.encode(), bcrypt.gensalt()).decode(),
        "name": body.name,
        "city": body.city,
        "address": body.address or f"{body.city} Center",
        "diet": diet,
        "allergens": body.allergens,
        "budget": body.budget,
        "lat": lat,
        "lng": lng,
    }
    await db.users.insert_one(user)
    return {"token": _token(user_id), "user": _public_profile(user)}


@router.post("/login")
async def login(body: LoginRequest):
    email = str(body.email).lower()
    user = await db.users.find_one({"email": email})
    if not user or not bcrypt.checkpw(body.password.encode(), str(user.get("password_hash", "")).encode()):
        raise HTTPException(status_code=401, detail="Invalid email or password")
    return {"token": _token(user["user_id"]), "user": _public_profile(user)}


@router.get("/me")
async def me(user: dict = Depends(authenticated_user)):
    return {"user": user}


@router.patch("/me")
async def update_me(body: ProfileUpdate, user: dict = Depends(authenticated_user)):
    updates = {k: v for k, v in body.model_dump(exclude_unset=True).items() if v is not None}
    if "diet" in updates:
        updates["diet"] = _validate_diet(updates["diet"])
    if "city" in updates:
        lat, lng = CITY_CENTERS.get(updates["city"], (12.9716, 77.5946))
        updates["lat"] = lat
        updates["lng"] = lng
    if updates:
        await db.users.update_one({"user_id": user["user_id"]}, {"$set": updates})
    updated = await db.users.find_one({"user_id": user["user_id"]}, {"_id": 0, "password_hash": 0})
    return {"user": updated}
