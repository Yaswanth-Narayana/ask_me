# Ask Me — RAG-Based AI Assistant API

A NestJS API that provides a **natural language interface** to project documentation and backend APIs.

**Stack:**

- 🤖 **Anthropic Claude** — AI response generation + streaming
- 🔢 **Voyage AI** — Text embeddings (`voyage-3`, 1024 dims)
- 🍃 **MongoDB Atlas Vector Search** — Semantic similarity search
- 🔑 **API Key Auth** — Mode switching via `x-api-key` header
- 🔴 **Redis** — Persistent conversation sessions (falls back to in-memory)
- 📄 **Swagger UI** — Auto-generated interactive docs at `/docs`
- 🔍 **OpenAPI Discovery** — Auto-ingest endpoints from any Swagger/OpenAPI spec

---

## Quick Start

```bash
pnpm install
cp .env.example .env   # fill in your keys
pnpm start:dev
```

Visit **http://localhost:3000/docs** for the interactive Swagger UI.

---

## Environment Variables

```env
PORT=3000

# MongoDB Atlas
MONGODB_URL=mongodb+srv://<user>:<pass>@<cluster>.mongodb.net/<db>
MONGODB_DB_NAME=ask_me

# Anthropic Claude
ANTHROPIC_API_KEY=sk-ant-...

# Voyage AI  (https://www.voyageai.com — free tier available)
VOYAGE_API_KEY=pa-...

# Comma-separated valid API keys
VALID_API_KEYS=my-secret-key-1,my-secret-key-2

# Backend API base URL
BACKEND_API_BASE_URL=https://your-backend.com

# Redis (optional — falls back to in-memory if unavailable)
REDIS_URL=redis://localhost:6379

# Swagger
SWAGGER_ENABLED=true
SWAGGER_PATH=docs
```

---

## MongoDB Atlas Vector Search Indexes

Create two indexes in Atlas UI → Cluster → **Search** → **Create Search Index** → **JSON Editor**:

**Index 1:** `doc_vector_index` on `document_chunks`

```json
{
  "fields": [
    {
      "type": "vector",
      "path": "embedding",
      "numDimensions": 1024,
      "similarity": "cosine"
    }
  ]
}
```

**Index 2:** `api_vector_index` on `api_endpoints`

```json
{
  "fields": [
    {
      "type": "vector",
      "path": "embedding",
      "numDimensions": 1024,
      "similarity": "cosine"
    }
  ]
}
```

---

## API Reference

### `GET /api/health`

Returns service status including Redis connection state.

---

### `POST /api/ask` — Standard response

| Header         | Description                                        |
| -------------- | -------------------------------------------------- |
| `x-api-key`    | Optional. Switches to API Agent mode when valid.   |
| `x-session-id` | Optional. Resume an existing conversation session. |

```json
{ "question": "Show my projects", "parameters": { "tenantId": "123" } }
```

Response:

```json
{
  "answer": "...",
  "mode": "documentation | api-agent",
  "apiTriggered": true,
  "endpointUsed": "GET /all/projects/:tenantId",
  "rawApiResponse": {}
}
```

---

### `POST /api/ask/stream` — Streaming (SSE)

Same headers/body as `/ask`. Returns a **Server-Sent Events** stream:

```
event: chunk
data: {"text": "Here are "}

event: chunk
data: {"text": "your projects..."}

event: done
data: {"mode": "api-agent", "apiTriggered": true, "endpointUsed": "GET /all/projects/123"}
```

**Client-side example:**

```javascript
const res = await fetch("/api/ask/stream", {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-api-key": "my-key" },
  body: JSON.stringify({ question: "Show my projects" }),
});

const reader = res.body.getReader();
const decoder = new TextDecoder();

while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  const lines = decoder.decode(value).split("\n");
  for (const line of lines) {
    if (line.startsWith("data: ")) {
      const data = JSON.parse(line.slice(6));
      if (data.text) process.stdout.write(data.text);
    }
  }
}
```

---

### `POST /api/ingest/document`

Ingest a text document into the documentation knowledge base.

```json
{ "text": "Full document text...", "source": "manual-v1.pdf" }
```

---

### `POST /api/ingest/endpoints`

Manually ingest API endpoint definitions.

```json
{
  "endpoints": [
    {
      "method": "GET",
      "path": "/all/projects/:tenantId",
      "description": "Retrieve all projects for a tenant",
      "parameters": [
        {
          "name": "tenantId",
          "in": "path",
          "required": true,
          "description": "The tenant's unique ID",
          "type": "string"
        }
      ]
    }
  ]
}
```

---

### `POST /api/ingest/openapi` ✨ New

Auto-discover endpoints from any OpenAPI/Swagger spec:

```json
{ "specUrl": "https://petstore3.swagger.io/api/v3/openapi.json" }
```

Or pass a raw spec object:

```json
{ "spec": { "openapi": "3.0.0", "paths": { ... } } }
```

---

### `DELETE /api/session/:sessionId`

Clear a conversation session from Redis.

---

## Multi-Turn Conversation Flow

```
POST /api/ask  (x-api-key: my-key)
{ "question": "Show my projects" }

← 200 { "answer": "I need your tenantId", "missingParameters": ["tenantId"] }
   Headers: x-session-id: abc-123

POST /api/ask  (x-api-key: my-key, x-session-id: abc-123)
{ "question": "It's 456" }

← 200 { "answer": "Here are your 3 projects: ...", "apiTriggered": true }
```

---

## Project Structure

```
src/
├── main.ts                           # Bootstrap + Swagger setup
├── app.module.ts                     # NestJS module
├── config/env.ts                     # Environment config
├── types/index.ts                    # TypeScript interfaces
├── utils/logger.ts                   # Structured logger
├── guards/api-key.guard.ts           # Auth detection
├── controllers/
│   └── rag.controller.ts             # All HTTP endpoints + Swagger docs
└── services/
    ├── rag.service.ts                # Core AI workflow + streaming
    ├── embedding.service.ts          # Voyage AI embeddings
    ├── mongo.service.ts              # MongoDB Atlas Vector Search
    ├── session.service.ts            # Redis sessions (+ in-memory fallback)
    └── openapi-discovery.service.ts  # OpenAPI spec parser & ingestion
```

---

## License

ISC
