import asyncio
import json
import os
from pathlib import Path
import certifi
from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient
load_dotenv()

MONGO_URI = os.getenv("MONGO_URI", "mongodb://localhost:27017")
DB_NAME = "twiggy"

async def seed():
    client_kwargs = {"tlsCAFile": certifi.where()} if MONGO_URI.startswith("mongodb+srv://") else {}
    client = AsyncIOMotorClient(MONGO_URI, **client_kwargs)
    db = client[DB_NAME]

    data_dir = Path("data")
    restaurants = json.loads((data_dir / "restaurants.json").read_text(encoding="utf-8"))
    dishes = json.loads((data_dir / "dishes.json").read_text(encoding="utf-8"))

    await db.restaurants.delete_many({})
    await db.dishes.delete_many({})

    # Preserve exact dataset IDs (R001..R120, D0001..D3000)
    await db.restaurants.insert_many(restaurants)
    await db.dishes.insert_many(dishes)

    await db.restaurants.create_index("id", unique=True)
    await db.restaurants.create_index([("city", 1), ("cuisine", 1)])
    await db.dishes.create_index("id", unique=True)
    await db.dishes.create_index("restaurant_id")

    print(f"Seeded {len(restaurants)} restaurants and {len(dishes)} dishes.")

if __name__ == "__main__":
    asyncio.run(seed())