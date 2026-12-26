from typing import Optional

from fastapi import APIRouter, Header, HTTPException, Query

import jwt
from backend.guardrails import calculate_eta_minutes
from backend.mcp_server import db, get_menu as mcp_get_menu, add_to_cart as mcp_add_to_cart, cancel_order as mcp_cancel_order
from backend.routes.auth import JWT_ALG, JWT_SECRET

router = APIRouter(tags=["commerce"])


async def _uid(authorization: Optional[str] = Header(default=None)) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing bearer token")
    try:
        payload = jwt.decode(authorization.split(" ", 1)[1].strip(), JWT_SECRET, algorithms=[JWT_ALG])
        uid = payload.get("user_id")
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid bearer token")
    if not uid:
        raise HTTPException(status_code=401, detail="Invalid bearer token")
    return uid


@router.get("/api/restaurants")
async def restaurants(
    cuisine: Optional[str] = None,
    max_price_band: Optional[int] = Query(default=None, ge=1, le=4),
    min_rating: Optional[float] = None,
    max_eta_minutes: Optional[int] = None,
    only_open: Optional[bool] = None,
    uid: str = Header(default=None, alias="Authorization"),
):
    uid = await _uid(uid)
    user = await db.users.find_one({"user_id": uid}, {"_id": 0})
    if not user:
        raise HTTPException(status_code=401, detail="User not found")
    query = {"city": {"$regex": f"^{user['city']}$", "$options": "i"}}
    if cuisine:
        query["cuisine"] = {"$regex": cuisine, "$options": "i"}
    if max_price_band is not None:
        query["price_band"] = {"$lte": max_price_band}
    if min_rating is not None:
        query["rating"] = {"$gte": min_rating}
    if only_open:
        query["is_open"] = True
    docs = await db.restaurants.find(query, {"_id": 0}).to_list(length=50)
    results = []
    for r in docs:
        eta = calculate_eta_minutes(user, r)
        if max_eta_minutes is not None and eta > max_eta_minutes:
            continue
        results.append({**r, "estimated_delivery_minutes": eta})
    results.sort(key=lambda x: (-float(x.get("rating", 0)), x["estimated_delivery_minutes"]))
    return results


@router.get("/api/restaurants/{restaurant_id}/menu")
async def menu(restaurant_id: str, uid: str = Header(default=None, alias="Authorization")):
    uid = await _uid(uid)
    return await mcp_get_menu(restaurant_id)


@router.get("/api/cart")
async def get_cart(uid: str = Header(default=None, alias="Authorization")):
    uid = await _uid(uid)
    cart = await db.carts.find_one({"user_id": uid}, {"_id": 0})
    return cart or {"user_id": uid, "items": [], "total": 0}


@router.post("/api/cart/items")
async def add_cart_item(body: dict, uid: str = Header(default=None, alias="Authorization")):
    uid = await _uid(uid)
    dish_id = body.get("dish_id")
    quantity = int(body.get("quantity", 1))
    if not dish_id:
        raise HTTPException(status_code=422, detail="dish_id is required")
    return await mcp_add_to_cart(dish_id, quantity)


@router.delete("/api/cart/items/{dish_id}")
async def delete_cart_item(dish_id: str, uid: str = Header(default=None, alias="Authorization")):
    await _uid(uid)
    return await mcp_add_to_cart(dish_id, 0)


@router.get("/api/orders")
async def orders(uid: str = Header(default=None, alias="Authorization")):
    uid = await _uid(uid)
    docs = await db.orders.find({"user_id": uid}, {"_id": 0}).sort("created_at", -1).to_list(length=100)
    return docs


@router.get("/api/orders/{order_id}")
async def order(order_id: str, uid: str = Header(default=None, alias="Authorization")):
    uid = await _uid(uid)
    doc = await db.orders.find_one({"order_id": order_id, "user_id": uid}, {"_id": 0})
    if not doc:
        raise HTTPException(status_code=404, detail="Order not found")
    return doc


@router.post("/api/orders/{order_id}/cancel")
async def cancel(order_id: str, uid: str = Header(default=None, alias="Authorization")):
    await _uid(uid)
    return await mcp_cancel_order(order_id)
