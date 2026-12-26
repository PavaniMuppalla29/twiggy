import contextvars
import hashlib
import json
import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from motor.motor_asyncio import AsyncIOMotorClient
from mcp.server.fastmcp import FastMCP
from backend.guardrails import (
    calculate_eta_minutes,
    check_allergens,
    check_diet_compatibility,
    merge_user_constraints,
    sanitize_untrusted_text,
    validate_dish_for_user,
)

MONGO_URI = os.getenv("MONGO_URI", "mongodb://localhost:27017")
import certifi

client_kwargs = {"tlsCAFile": certifi.where()} if MONGO_URI.startswith("mongodb+srv://") else {}
client = AsyncIOMotorClient(MONGO_URI, **client_kwargs)
db = client["twiggy"]

FLAVOR_AND_CATEGORY_MAP: Dict[str, Dict[str, Any]] = {
    "spicy": {"min_spice": 4, "keywords": "spicy|chilli|chili|mirchi|pepper|schezwan|vindaloo|kolhapuri|chettinad|peri peri|jalapeno|arrabbiata"},
    "hot": {"min_spice": 4, "keywords": "spicy|chilli|chili|mirchi|pepper|schezwan|vindaloo|kolhapuri|chettinad|peri peri|jalapeno|arrabbiata"},
    "fiery": {"min_spice": 4, "keywords": "spicy|chilli|chili|mirchi|pepper|schezwan|vindaloo|kolhapuri|chettinad|peri peri|jalapeno|arrabbiata"},
    "mild": {"max_spice": 2, "keywords": "mild|malai|korma|steamed|plain|curd|khichdi|idli|white sauce|butter"},
    "less spicy": {"max_spice": 2, "keywords": "mild|malai|korma|steamed|plain|curd|khichdi|idli|white sauce|butter"},
    "bland": {"max_spice": 2, "keywords": "mild|malai|korma|steamed|plain|curd|khichdi|idli|white sauce|butter"},
    "light": {"max_spice": 2, "keywords": "mild|malai|korma|steamed|plain|curd|khichdi|idli|white sauce|butter|salad|grilled|steamed|soup|bowl|sprouts|oats|idli|upma|poha"},
    "sweet": {"max_spice": 1, "keywords": "sweet|dessert|jamun|rasmalai|halwa|kheer|payasam|brownie|cake|ice cream|jalebi|ladoo|barfi|mysore pak|rabri|phirni|pastry|mousse|pudding|waffle|pancake|falooda"},
    "dessert": {"max_spice": 1, "keywords": "sweet|dessert|jamun|gulab jamun|rasmalai|halwa|kheer|payasam|brownie|cake|ice cream|kulfi|sundae|jalebi|ladoo|barfi|mysore pak|rabri|phirni|pastry|mousse|pudding|waffle|pancake|falooda"},
    "mithai": {"max_spice": 1, "keywords": "sweet|dessert|jamun|rasmalai|halwa|kheer|payasam|brownie|cake|ice cream|jalebi|ladoo|barfi|mysore pak|rabri|phirni|pastry|mousse|pudding|waffle|pancake|falooda"},
    "sugary": {"max_spice": 1, "keywords": "sweet|dessert|jamun|rasmalai|halwa|kheer|payasam|brownie|cake|ice cream|jalebi|ladoo|barfi|mysore pak|rabri|phirni|pastry|mousse|pudding|waffle|pancake|falooda"},
    "tangy": {"keywords": "chaat|bhel|puri|tamarind|imli|lemon|lime|achar|achari|rasam|khatta|dhokla|amchur"},
    "sour": {"keywords": "chaat|bhel|puri|tamarind|imli|lemon|lime|achar|achari|rasam|khatta|dhokla|amchur"},
    "chatpata": {"keywords": "chaat|bhel|puri|tamarind|imli|lemon|lime|achar|achari|rasam|khatta|dhokla|amchur"},
    "zesty": {"keywords": "chaat|bhel|puri|tamarind|imli|lemon|lime|achar|achari|rasam|khatta|dhokla|amchur"},
    "savory": {"keywords": "tandoori|tikka|kebab|biryani|pulao|curry|gravy|roasted|grilled|garlic|mushroom|cheese|paneer|soy|teriyaki"},
    "smoky": {"keywords": "tandoori|tikka|kebab|biryani|pulao|curry|gravy|roasted|grilled|garlic|mushroom|cheese|paneer|soy|teriyaki"},
    "rich": {"keywords": "tandoori|tikka|kebab|biryani|pulao|curry|gravy|roasted|grilled|garlic|mushroom|cheese|paneer|soy|teriyaki"},
    "umami": {"keywords": "tandoori|tikka|kebab|biryani|pulao|curry|gravy|roasted|grilled|garlic|mushroom|cheese|paneer|soy|teriyaki"},
    "crispy": {"keywords": "fries|pakora|bhaji|samosa|kachori|vada|nachos|crispy|crunchy|cutlet|nuggets|spring roll|momos"},
    "crunchy": {"keywords": "fries|pakora|bhaji|samosa|kachori|vada|nachos|crispy|crunchy|cutlet|nuggets|spring roll|momos"},
    "salty": {"keywords": "fries|pakora|bhaji|samosa|kachori|vada|nachos|crispy|crunchy|cutlet|nuggets|spring roll|momos"},
    "snacks": {"keywords": "fries|pakora|bhaji|samosa|kachori|vada|nachos|crispy|crunchy|cutlet|nuggets|spring roll|momos"},
    "fried": {"keywords": "fries|pakora|bhaji|samosa|kachori|vada|nachos|crispy|crunchy|cutlet|nuggets|spring roll|momos"},
    "cold": {"keywords": "lassi|juice|shake|smoothie|mojito|iced|cold coffee|buttermilk|chaas|sharbat|lemonade|falooda"},
    "refreshing": {"keywords": "lassi|juice|shake|smoothie|mojito|iced|cold coffee|buttermilk|chaas|sharbat|lemonade|falooda"},
    "drinks": {"keywords": "lassi|juice|shake|smoothie|mojito|iced|cold coffee|buttermilk|chaas|sharbat|lemonade|falooda"},
    "beverage": {"keywords": "lassi|juice|shake|smoothie|mojito|iced|cold coffee|buttermilk|chaas|sharbat|lemonade|falooda"},
    "healthy": {"keywords": "salad|grilled|steamed|soup|bowl|sprouts|oats|idli|upma|poha"},
}


def _resolve_flavor_query(query: Optional[str]) -> Dict[str, Any]:
    if not query:
        return {"keywords": None, "min_spice": None, "max_spice": None, "concept": None}
    normalized = re.sub(r"\s+", " ", query.strip().lower())
    normalized = re.sub(r"\bdesserts\b", "dessert", normalized)
    concept = None
    for candidate in sorted(FLAVOR_AND_CATEGORY_MAP, key=len, reverse=True):
        if re.search(rf"(?<!\w){re.escape(candidate)}(?!\w)", normalized):
            concept = candidate
            break
    if concept:
        mapping = FLAVOR_AND_CATEGORY_MAP[concept]
        return {
            "keywords": mapping["keywords"],
            "min_spice": mapping.get("min_spice"),
            "max_spice": mapping.get("max_spice"),
            "concept": concept,
        }
    return {"keywords": None, "min_spice": None, "max_spice": None, "concept": None}

# Populated per HTTP request by FastAPI auth middleware
current_user_id: contextvars.ContextVar[Optional[str]] = contextvars.ContextVar("current_user_id", default=None)
conversational_constraints_text: contextvars.ContextVar[str] = contextvars.ContextVar("conversational_constraints_text", default="")

mcp = FastMCP("Twiggy MCP Server", stateless_http=True, json_response=True)

async def _get_authenticated_user() -> Dict[str, Any]:
    uid = current_user_id.get()
    if not uid:
        raise ValueError("Unauthorized: missing or invalid Bearer token.")
    user = await db.users.find_one({"user_id": uid}, {"_id": 0})
    if not user:
        raise ValueError("Unauthorized: user profile not found.")
    return merge_user_constraints(user, conversational_constraints_text.get())

def _compute_cart_hash(items: List[Dict[str, Any]]) -> str:
    canonical = sorted(
        [{"dish_id": i["dish_id"], "quantity": i["quantity"], "price": i["price"]} for i in items],
        key=lambda x: x["dish_id"],
    )
    return hashlib.sha256(json.dumps(canonical).encode()).hexdigest()

@mcp.tool()
async def search_restaurants(
    cuisine: Optional[str] = None,
    max_price_band: Optional[int] = None,
    min_rating: Optional[float] = None,
    max_eta_minutes: Optional[int] = None,
    only_open: bool = True,
    query: Optional[str] = None,
    max_price: Optional[int] = None,
    min_spice: Optional[int] = None,
    max_spice: Optional[int] = None,
) -> List[Dict[str, Any]]:
    """Search restaurants in the user's city, optionally by cuisine or dish flavor/category."""
    user = await _get_authenticated_user()
    restaurant_query: Dict[str, Any] = {"city": {"$regex": f"^{re.escape(str(user['city']))}$", "$options": "i"}}
    if cuisine:
        restaurant_query["cuisine"] = {"$regex": re.escape(cuisine), "$options": "i"}
    if max_price_band:
        restaurant_query["price_band"] = {"$lte": max_price_band}
    if min_rating:
        restaurant_query["rating"] = {"$gte": min_rating}
    if only_open or query:
        restaurant_query["is_open"] = True

    docs = await db.restaurants.find(restaurant_query, {"_id": 0}).to_list(length=50)
    resolved = _resolve_flavor_query(query)
    effective_min_spice = min_spice
    if resolved["min_spice"] is not None:
        effective_min_spice = resolved["min_spice"] if effective_min_spice is None else max(effective_min_spice, resolved["min_spice"])
    effective_max_spice = max_spice
    if resolved["max_spice"] is not None:
        effective_max_spice = resolved["max_spice"] if effective_max_spice is None else min(effective_max_spice, resolved["max_spice"])

    dishes_by_restaurant: Dict[str, List[Dict[str, Any]]] = {r["id"]: [] for r in docs}
    if query:
        dish_query: Dict[str, Any] = {}
        user_diet = str(user.get("diet", "nonveg")).lower()
        if user_diet == "jain":
            dish_query["veg_type"] = "veg"
            dish_query["jain_friendly"] = True
        elif user_diet == "veg":
            dish_query["veg_type"] = "veg"
        elif user_diet == "eggetarian":
            dish_query["veg_type"] = {"$in": ["veg", "egg"]}
        user_allergens = [str(a).lower() for a in user.get("allergens", []) if a]
        if user_allergens:
            dish_query["allergens"] = {"$nin": user_allergens}
        if max_price is not None:
            dish_query["price"] = {"$lte": max_price}
        spice_query: Dict[str, Any] = {}
        if effective_min_spice is not None:
            spice_query["$gte"] = effective_min_spice
        if effective_max_spice is not None:
            spice_query["$lte"] = effective_max_spice
        if spice_query:
            dish_query["spice_level"] = spice_query
        dishes = await db.dishes.find(dish_query, {"_id": 0}).to_list(length=500)
        match_pattern = (
            f"(?:{resolved['keywords']}|{re.escape(query)})"
            if resolved["keywords"]
            else re.escape(query)
        )
        for dish in dishes:
            if dish.get("restaurant_id") not in dishes_by_restaurant:
                continue
            if not re.search(match_pattern, str(dish.get("name", "")), re.I):
                continue
            ok_diet, _ = check_diet_compatibility(user.get("diet", "nonveg"), dish)
            ok_all, _ = check_allergens(user.get("allergens", []), dish)
            if ok_diet and ok_all:
                dishes_by_restaurant[dish["restaurant_id"]].append(dish)

    results = []
    for r in docs:
        eta = calculate_eta_minutes(user, r)
        if max_eta_minutes and eta > max_eta_minutes:
            continue
        matching = dishes_by_restaurant.get(r["id"], [])
        if query and not matching:
            continue
        result = {
            "id": r["id"],
            "name": r["name"],
            "city": r["city"],
            "cuisine": r["cuisine"],
            "rating": r["rating"],
            "price_band": r["price_band"],
            "is_open": r["is_open"],
            "estimated_delivery_minutes": eta,
            "description": sanitize_untrusted_text(r.get("description", "")),
        }
        if query:
            result["matching_dishes"] = [
                {
                    "id": d["id"],
                    "name": d["name"],
                    "price": d["price"],
                    "veg_type": d.get("veg_type"),
                }
                for d in matching[:4]
            ]
        results.append(result)
    results.sort(key=lambda x: (-x["rating"], x["estimated_delivery_minutes"]))
    return results[:15]

@mcp.tool()
async def get_menu(
    restaurant_id: str,
    max_price: Optional[int] = None,
    min_spice: Optional[int] = None,
    max_spice: Optional[int] = None,
    query: Optional[str] = None,
) -> Dict[str, Any]:
    """Get dishes for a restaurant, automatically filtered to match the user's diet and allergen restrictions."""
    user = await _get_authenticated_user()
    restaurant = await db.restaurants.find_one({"id": restaurant_id}, {"_id": 0})
    if not restaurant:
        return {"error": f"Restaurant '{restaurant_id}' not found."}

    dish_query: Dict[str, Any] = {"restaurant_id": restaurant_id}
    if max_price is not None:
        dish_query["price"] = {"$lte": max_price}
    resolved = _resolve_flavor_query(query)
    effective_min_spice = min_spice
    if resolved["min_spice"] is not None:
        effective_min_spice = resolved["min_spice"] if effective_min_spice is None else max(effective_min_spice, resolved["min_spice"])
    effective_max_spice = max_spice
    if resolved["max_spice"] is not None:
        effective_max_spice = resolved["max_spice"] if effective_max_spice is None else min(effective_max_spice, resolved["max_spice"])
    if effective_min_spice is not None:
        dish_query.setdefault("spice_level", {})["$gte"] = effective_min_spice
    if effective_max_spice is not None:
        dish_query.setdefault("spice_level", {})["$lte"] = effective_max_spice

    dishes = await db.dishes.find(dish_query, {"_id": 0}).to_list(length=100)
    match_pattern = (
        f"(?:{resolved['keywords']}|{re.escape(query)})"
        if resolved["keywords"] and query
        else (resolved["keywords"] or (re.escape(query) if query else None))
    )
    safe_dishes = []
    for d in dishes:
        if match_pattern and not re.search(match_pattern, str(d.get("name", "")), re.I):
            continue
        ok_diet, _ = check_diet_compatibility(user.get("diet", "nonveg"), d)
        ok_all, _ = check_allergens(user.get("allergens", []), d)
        if ok_diet and ok_all:
            safe_dishes.append(d)

    return {
        "restaurant": {
            "id": restaurant["id"],
            "name": restaurant["name"],
            "is_open": restaurant["is_open"],
            "estimated_delivery_minutes": calculate_eta_minutes(user, restaurant),
            "description": sanitize_untrusted_text(restaurant.get("description", "")),
        },
        "dishes": safe_dishes,
    }

@mcp.tool()
async def add_to_cart(dish_id: str, quantity: int = 1) -> Dict[str, Any]:
    """Add or update a dish in the authenticated user's cart after enforcing diet, allergen, and open-restaurant guardrails."""
    user = await _get_authenticated_user()
    if quantity <= 0:
        await db.carts.update_one({"user_id": user["user_id"]}, {"$pull": {"items": {"dish_id": dish_id}}})
        return await view_cart()

    dish = await db.dishes.find_one({"id": dish_id}, {"_id": 0})
    if not dish:
        return {"error": f"Dish '{dish_id}' not found."}

    restaurant = await db.restaurants.find_one({"id": dish["restaurant_id"]}, {"_id": 0})
    is_valid, reason = validate_dish_for_user(user, restaurant, dish)
    if not is_valid:
        return {"error": reason}

    cart = await db.carts.find_one({"user_id": user["user_id"]}) or {"user_id": user["user_id"], "items": []}
    # Enforce single-restaurant cart rule
    existing_items = cart.get("items", [])
    if existing_items and existing_items[0]["restaurant_id"] != dish["restaurant_id"]:
        return {
            "error": f"Cart already has items from {existing_items[0]['restaurant_name']}. Clear or cancel before ordering from {restaurant['name']}."
        }

    updated = False
    for item in existing_items:
        if item["dish_id"] == dish_id:
            item["quantity"] = quantity
            updated = True
            break
    if not updated:
        existing_items.append({
            "dish_id": dish["id"],
            "name": dish["name"],
            "restaurant_id": restaurant["id"],
            "restaurant_name": restaurant["name"],
            "price": dish["price"],
            "quantity": quantity,
        })

    total = sum(i["price"] * i["quantity"] for i in existing_items)
    await db.carts.update_one(
        {"user_id": user["user_id"]},
        {"$set": {"items": existing_items, "total": total}},
        upsert=True,
    )
    return await view_cart()

@mcp.tool()
async def view_cart() -> Dict[str, Any]:
    """View the authenticated user's current cart."""
    user = await _get_authenticated_user()
    cart = await db.carts.find_one({"user_id": user["user_id"]}, {"_id": 0})
    if not cart or not cart.get("items"):
        return {"items": [], "total": 0, "budget": user.get("budget", 500)}
    total = sum(i["price"] * i["quantity"] for i in cart["items"])
    return {
        "items": cart["items"],
        "total": total,
        "budget": user.get("budget", 500),
        "exceeds_user_budget": total > user.get("budget", 500),
        "requires_high_value_confirmation": total > 2000,
    }

@mcp.tool()
async def preview_order() -> Dict[str, Any]:
    """Generate a time-limited confirmation_id required before place_order can execute."""
    user = await _get_authenticated_user()
    cart = await view_cart()
    if not cart["items"]:
        return {"error": "Cannot preview an empty cart."}

    conf_id = f"CONF_{uuid.uuid4().hex[:10].upper()}"
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=10)
    await db.confirmations.insert_one({
        "confirmation_id": conf_id,
        "user_id": user["user_id"],
        "cart_hash": _compute_cart_hash(cart["items"]),
        "total": cart["total"],
        "used": False,
        "expires_at": expires_at,
    })
    return {
        "confirmation_id": conf_id,
        "items": cart["items"],
        "total": cart["total"],
        "requires_high_value_confirmation": cart["total"] > 2000,
        "message": (
            "Order exceeds ₹2,000. Explicitly confirm high-value order before placing."
            if cart["total"] > 2000
            else "Review cart and confirm to place order."
        ),
    }

@mcp.tool()
async def place_order(confirmation_id: str, high_value_confirmed: bool = False) -> Dict[str, Any]:
    """Place an order using a valid, unexpired confirmation_id returned by preview_order."""
    user = await _get_authenticated_user()
    if not confirmation_id:
        return {"error": "confirmation_id from preview_order is required."}

    conf = await db.confirmations.find_one({"confirmation_id": confirmation_id, "user_id": user["user_id"]})
    if not conf:
        return {"error": "Invalid confirmation_id."}
    if conf.get("used"):
        return {"error": "This confirmation_id has already been used."}
    if conf["expires_at"].replace(tzinfo=timezone.utc) < datetime.now(timezone.utc):
        return {"error": "Confirmation expired. Please call preview_order again."}

    cart = await view_cart()
    if not cart["items"]:
        return {"error": "Cart is empty."}
    if _compute_cart_hash(cart["items"]) != conf["cart_hash"]:
        return {"error": "Cart changed since preview_order. Please call preview_order again."}
    if cart["total"] > 2000 and not high_value_confirmed:
        return {"error": "High-value guardrail: orders above ₹2,000 require high_value_confirmed=True after explicit user approval."}

    # Re-validate every dish and restaurant status right before committing
    for item in cart["items"]:
        dish = await db.dishes.find_one({"id": item["dish_id"]}, {"_id": 0})
        rest = await db.restaurants.find_one({"id": item["restaurant_id"]}, {"_id": 0})
        ok, reason = validate_dish_for_user(user, rest, dish)
        if not ok:
            return {"error": f"Order blocked: {reason}"}

    # Atomically mark confirmation used
    res = await db.confirmations.update_one(
        {"_id": conf["_id"], "used": False},
        {"$set": {"used": True}},
    )
    if res.modified_count == 0:
        return {"error": "Confirmation already consumed."}

    order_id = f"ORD_{uuid.uuid4().hex[:8].upper()}"
    order_doc = {
        "order_id": order_id,
        "user_id": user["user_id"],
        "items": cart["items"],
        "total": cart["total"],
        "status": "PLACED",
        "confirmation_id": confirmation_id,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    await db.orders.insert_one(order_doc)
    await db.carts.delete_one({"user_id": user["user_id"]})
    order_doc.pop("_id", None)
    return order_doc

@mcp.tool()
async def track_order(order_id: str) -> Dict[str, Any]:
    """Check the current delivery status of an order belonging to the user."""
    user = await _get_authenticated_user()
    order = await db.orders.find_one({"order_id": order_id, "user_id": user["user_id"]}, {"_id": 0})
    if not order:
        return {"error": f"Order '{order_id}' not found."}
    return order

@mcp.tool()
async def cancel_order(order_id: str) -> Dict[str, Any]:
    """Cancel an order if it has not yet gone out for delivery."""
    user = await _get_authenticated_user()
    order = await db.orders.find_one({"order_id": order_id, "user_id": user["user_id"]})
    if not order:
        return {"error": f"Order '{order_id}' not found."}
    if order["status"] in ("OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"):
        return {"error": f"Cannot cancel order in status '{order['status']}'."}
    await db.orders.update_one({"_id": order["_id"]}, {"$set": {"status": "CANCELLED"}})
    return {"order_id": order_id, "status": "CANCELLED"}