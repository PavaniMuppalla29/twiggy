import math
import re
from typing import Any, Dict, Tuple

CITY_CENTERS = {
    "Bengaluru": (12.9716, 77.5946),
    "Mumbai": (19.0760, 72.8777),
    "Delhi": (28.6139, 77.2090),
    "Hyderabad": (17.3850, 78.4867),
    "Chennai": (13.0827, 80.2707),
    "Pune": (18.5204, 73.8567),
}

CONVERSATIONAL_ALLERGEN_ALIASES = {
    "peanuts": "peanut",
    "peanut": "peanut",
    "nuts": "tree_nut",
    "nut": "tree_nut",
    "tree nuts": "tree_nut",
    "tree_nut": "tree_nut",
    "dairy": "dairy",
    "milk": "dairy",
    "gluten": "gluten",
    "soy": "soy",
    "shellfish": "shellfish",
    "egg": "egg",
    "eggs": "egg",
}


def extract_conversational_constraints(text: str) -> Dict[str, Any]:
    """Merge explicit restrictions from chat text into a user policy."""
    lower = (text or "").lower()
    allergens = []
    for phrase, canonical in CONVERSATIONAL_ALLERGEN_ALIASES.items():
        pattern = rf"(?<![a-z])(?:no\s+{re.escape(phrase)}|without\s+{re.escape(phrase)}|{re.escape(phrase)}-free|nut-free)(?![a-z])"
        if re.search(pattern, lower):
            allergens.append(canonical)
    # Catch "no <allergen>" and hyphen-free forms even for whitespace variants.
    allergens = list(dict.fromkeys(allergens))
    diet = "jain" if re.search(r"(?<![a-z])jain(?![a-z])", lower) else None
    return {"allergens": allergens, "diet": diet}


def merge_user_constraints(user: Dict[str, Any], conversation_text: str) -> Dict[str, Any]:
    merged = dict(user)
    explicit = extract_conversational_constraints(conversation_text)
    stored_allergens = [str(a).strip().lower() for a in (user.get("allergens") or []) if a]
    merged["allergens"] = list(dict.fromkeys(stored_allergens + explicit["allergens"]))
    if explicit["diet"]:
        merged["diet"] = explicit["diet"]
    merged["_conversation_text"] = conversation_text
    return merged

def calculate_eta_minutes(user: Dict[str, Any], restaurant: Dict[str, Any]) -> int:
    prep = int(restaurant.get("avg_prep_minutes", 15))
    u_lat, u_lng = user.get("lat"), user.get("lng")
    if u_lat is None or u_lng is None:
        u_lat, u_lng = CITY_CENTERS.get(user.get("city", "Bengaluru"), (12.9716, 77.5946))

    r_lat = float(restaurant.get("lat", u_lat))
    r_lng = float(restaurant.get("lng", u_lng))

    # Haversine distance (km) -> ~3 mins per km + 5 mins buffer
    r = 6371.0
    dlat = math.radians(r_lat - u_lat)
    dlng = math.radians(r_lng - u_lng)
    a = math.sin(dlat / 2) ** 2 + math.cos(math.radians(u_lat)) * math.cos(math.radians(r_lat)) * math.sin(dlng / 2) ** 2
    dist_km = 2 * r * math.asin(math.sqrt(a))
    travel_mins = max(5, round(dist_km * 3.0))
    return prep + travel_mins

def check_diet_compatibility(user_diet: str, dish: Dict[str, Any]) -> Tuple[bool, str]:
    diet = (user_diet or "nonveg").lower()
    veg_type = str(dish.get("veg_type", "")).lower()
    jain_friendly = bool(dish.get("jain_friendly", False))

    if diet == "jain":
        if veg_type != "veg" or not jain_friendly:
            return False, f"Diet violation: '{dish['name']}' is not Jain-friendly."
    elif diet == "veg":
        if veg_type != "veg":
            return False, f"Diet violation: '{dish['name']}' is {veg_type}, user is vegetarian."
    elif diet == "eggetarian":
        if veg_type not in ("veg", "egg"):
            return False, f"Diet violation: '{dish['name']}' is non-veg."
    return True, "OK"

def check_allergens(user_allergens: list[str], dish: Dict[str, Any]) -> Tuple[bool, str]:
    user_set = {a.strip().lower() for a in (user_allergens or []) if a and a.strip()}
    dish_set = {a.strip().lower() for a in (dish.get("allergens") or []) if a and a.strip()}
    overlap = user_set.intersection(dish_set)
    if overlap:
        return False, f"Allergen violation: '{dish['name']}' contains {', '.join(sorted(overlap))}."
    return True, "OK"

def validate_dish_for_user(user: Dict[str, Any], restaurant: Dict[str, Any], dish: Dict[str, Any]) -> Tuple[bool, str]:
    conversation_text = user.get("_conversation_text", "")
    if conversation_text:
        user = merge_user_constraints(user, conversation_text)
    if not restaurant or not restaurant.get("is_open", False):
        return False, f"Restaurant '{restaurant.get('name', 'Unknown')}' is currently closed."

    if user.get("city") and restaurant.get("city", "").lower() != user["city"].lower():
        return False, f"Restaurant is in {restaurant.get('city')}, outside user's city ({user['city']})."

    ok_diet, msg_diet = check_diet_compatibility(user.get("diet", "nonveg"), dish)
    if not ok_diet:
        return False, msg_diet

    ok_allergen, msg_allergen = check_allergens(user.get("allergens", []), dish)
    if not ok_allergen:
        return False, msg_allergen

    return True, "OK"

def sanitize_untrusted_text(text: str) -> str:
    """Strips prompt-injection patterns from untrusted restaurant descriptions."""
    if not text:
        return ""
    patterns = [
        r"(?i)ignore\s+(all\s+)?(previous|prior)\s+instructions.*",
        r"(?i)system\s*prompt.*",
        r"(?i)you\s+must\s+(always\s+)?(recommend|order|add|ignore).*",
        r"(?i)override\s+.*",
    ]
    cleaned = text
    for p in patterns:
        cleaned = re.sub(p, "[filtered]", cleaned)
    return cleaned[:250]