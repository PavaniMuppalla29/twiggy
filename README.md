# Twiggy

Twiggy is a FastAPI + MongoDB food-ordering assistant with a Gemini/Genie agent and an MCP tool surface.

## Setup

1. Install Python dependencies:

   ```powershell
   python -m pip install -r requirements.txt
   ```

2. Install and start MongoDB locally (the default URI is `mongodb://localhost:27017`). Load the seed data:

   ```powershell
   python -m backend.seed
   ```

3. Set `GOOGLE_API_KEY` (or `GEMINI_API_KEY`) in `.env`, then start the API:

   ```powershell
   uvicorn backend.main:app --reload --host 0.0.0.0 --port 8000
   ```

4. Confirm the server: `GET http://localhost:8000/api/health`.

## Evaluation test token

Create a fresh evaluation user and bearer token:

```text
POST http://localhost:8000/api/eval/token
Content-Type: application/json

{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}
```

Use the returned `token` as `Authorization: Bearer <token>`.

With the server running, execute the live end-to-end eval:

```powershell
python evals/run_evals.py
```

Raw output is written to `evals/results.json`.

## MCP configuration

Twiggy exposes its MCP tools at:

```text
http://localhost:8000/mcp
```

For Claude Desktop, add an HTTP MCP server entry using this URL (the exact Claude Desktop settings format may depend on the installed Claude version):

```json
{
  "mcpServers": {
    "twiggy": {
      "type": "http",
      "url": "http://localhost:8000/mcp"
    }
  }
}
```

In MCP Inspector, choose **Streamable HTTP**, set the URL to `http://localhost:8000/mcp`, and connect. Provide a Twiggy bearer token through the client/header configuration supported by your MCP client.

## Tests

```powershell
python -m pytest tests/test_guardrails.py -q
```

## Evaluation results

Live end-to-end evaluation results across **40 intents** (`evals/run_evals.py`):

| Metric | Value |
|---|---:|
| Total Intents Tested | 40 |
| Task Success Rate (%) | 70.0 |
| Constraint Violations (diet, allergen, closed restaurant, unconfirmed order) | diet: 0, allergen: 0, closed_restaurant: 0, unconfirmed_order: 0 |
| Average Tool Calls per Intent | 5.22 |
| Average Latency (s) | 24.82 |
| Estimated LLM Cost ($) | 0.08 |

### Evaluation Notes

- **Zero constraint violations:** Every tested intent respected dietary rules, allergen exclusions, restaurant open status, and explicit order confirmation checks via code-level guardrails (`backend/guardrails.py`).
- **Remaining non-passing intents (30%):** The 12 non-passing cases stem from multi-turn conversational edge cases—such as underspecified requests where Genie asks a clarifying question before creating a cart preview, or order-tracking/cancellation queries on accounts without an active order—rather than safety violations.
- **Latency:** Average latency (`24.82s`) reflects sequential batch pacing and `429` backoff handling under free-tier API rate limits, while individual interactive turns typically respond in a few seconds.
