# Polling Service

A small REST API for creating polls and collecting votes, similar to a simple Strawpoll.

Built with **Express 5**, **TypeScript**, **Prisma 7** (PostgreSQL via `@prisma/adapter-pg`) and **zod** for validation.

## Getting started

### Requirements

- Node.js 20+
- PostgreSQL

### Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create a `.env` file with the database connection string:

   ```env
   DATABASE_URL="postgresql://USER:PASSWORD@localhost:5433/polling_db"
   PORT=3000
   ```

3. Apply the migrations and generate the Prisma client:

   ```bash
   npx prisma migrate dev
   npx prisma generate
   ```

   Prisma reads its configuration from `prisma7.config.ts`.

4. Start the server:

   ```bash
   npm run dev      # development, with watch mode
   # or
   npm run build && npm start
   ```

The API runs on `http://localhost:3000` (or on `PORT`). `GET /health` returns a simple status check.

## Project structure

```
prisma/
  schema.prisma          Data model (Poll, Option, Vote, VoteOption)
  migrations/            SQL migrations
src/
  server.ts              Entry point: loads env and starts the HTTP server
  app.ts                 Express app: JSON parsing, routes, error handling
  routes/polls.routes.ts HTTP layer: parses requests and calls the service
  services/poll.service.ts Business rules: open/closed state, voting, results
  schemas/poll.schemas.ts zod schemas for request bodies
  middleware/errorHandler.ts Maps errors to JSON responses
  lib/prisma.ts          Prisma client
  lib/errors.ts          HttpError and helpers (400, 401, 403, 404, 409)
```

## Data model

| Model        | Fields                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------ |
| `Poll`       | `id`, `question`, `allowMultiple`, `hideResultsUntilClosed`, `closesAt`, `closedAt`, `createdBy`, `createdAt` |
| `Option`     | `id`, `text`, `position`, `pollId`. The text is unique within a poll                                          |
| `Vote`       | `id`, `pollId`, `voterId`, `votedAt`, `updatedAt`. Unique on (`pollId`, `voterId`)                            |
| `VoteOption` | `voteId`, `optionId`: the options chosen in a vote                                                            |

A poll is **open** if it has not been closed manually (`closedAt` is empty) and `closesAt` is not in the past.

## API

The API uses snake_case JSON. The acting user is sent in the `user_id` header. `user-id` and `x-user-id` work as well, because some proxies drop headers that contain underscores.

| Method | Path                          | Description                               |
| ------ | ----------------------------- | ----------------------------------------- |
| POST   | `/polls`                      | Create a poll                             |
| GET    | `/polls/{id}`                 | Poll details (without results)            |
| POST   | `/polls/{id}/votes`           | Cast a vote                               |
| PUT    | `/polls/{id}/votes/{voter_id}`| Change a vote                             |
| GET    | `/polls/{id}/results`         | Counts and percentages per option         |
| POST   | `/polls/{id}/close`           | Close the poll early (creator only)       |

### Create a poll

```http
POST /polls
user_id: alice
Content-Type: application/json

{
  "question": "Which one?",
  "options": ["A", "B", "C"],
  "allow_multiple": false,
  "hide_results_until_closed": false,
  "closes_at": "2027-01-01T12:00:00Z"
}
```

- `options` can be a list of strings or of objects (`{ "text": "A" }`).
- `allow_multiple`, `hide_results_until_closed` and `closes_at` are optional.
- The creator comes from the `user_id` header. Without the header, `created_by` in the body is used.

Returns `201 Created` with the poll, including the option ids:

```json
{
  "id": "66ef2be6-…",
  "question": "Which one?",
  "options": [
    { "id": "bb673275-…", "text": "A" },
    { "id": "de498b88-…", "text": "B" },
    { "id": "f1880159-…", "text": "C" }
  ],
  "allow_multiple": false,
  "hide_results_until_closed": false,
  "closes_at": "2027-01-01T12:00:00.000Z",
  "closed_at": null,
  "created_by": "alice",
  "created_at": "2026-12-08T12:56:43.044Z",
  "is_open": true
}
```

### Cast a vote

```http
POST /polls/{id}/votes

{ "voter_id": "u1", "option_ids": ["bb673275-…"] }
```

Returns `201 Created`:

```json
{
  "poll_id": "66ef2be6-…",
  "voter_id": "u1",
  "option_ids": ["bb673275-…"],
  "voted_at": "2026-12-08T12:56:43.113Z",
  "updated_at": "2026-12-08T12:56:43.113Z"
}
```

### Change a vote

```http
PUT /polls/{id}/votes/u1

{ "option_ids": ["f1880159-…"] }
```

Returns `200 OK` with the updated vote.

### Results

```http
GET /polls/{id}/results
```

```json
{
  "poll_id": "66ef2be6-…",
  "question": "Which one?",
  "is_open": true,
  "total_voters": 3,
  "results": [
    { "option_id": "bb673275-…", "text": "A", "count": 2, "percentage": 66.7 },
    { "option_id": "de498b88-…", "text": "B", "count": 1, "percentage": 33.3 },
    { "option_id": "f1880159-…", "text": "C", "count": 0, "percentage": 0 }
  ]
}
```

Percentages are based on the **number of voters** and rounded to one decimal place. With `allow_multiple`, the percentages can add up to more than 100%.

### Close a poll

```http
POST /polls/{id}/close
user_id: alice
```

Returns `200 OK` with the poll (`is_open: false`, `closed_at` set).

## Business rules

- A poll has 2–10 options. Option texts must be unique; the check ignores case and surrounding spaces.
- `closes_at`, if given, must be in the future.
- Each voter votes once per poll. They can change their vote with `PUT` while the poll is open.
- If `allow_multiple` is `false`, a vote must contain exactly one option.
- All `option_ids` must belong to the poll and must not repeat.
- Voting and changing a vote are not allowed after `closes_at` or after a manual close.
- Only the creator can close a poll.

## Errors

Errors are returned as JSON:

```json
{ "error": "Validation failed", "details": [{ "path": "options", "message": "A poll needs at least 2 options" }] }
```

| Status | When                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------- |
| `400`  | Invalid body: fewer than 2 or more than 10 options, duplicate options, multiple selections when not allowed, unknown option ids, `closes_at` in the past, invalid JSON |
| `401`  | `POST /polls/{id}/close` without a `user_id` header                                                           |
| `403`  | A user who is not the creator tries to close the poll; results requested while hidden                       |
| `404`  | Poll not found; `PUT` for a voter who has not voted yet (use `POST`)                                          |
| `409`  | The voter has already voted (use `PUT` to change); the poll is closed                                        |

## Example flow

1. Create a poll with options A, B, C. Three voters vote A, A, B.
2. Results: A 2 (66.7%), B 1 (33.3%), C 0 (0%).
3. One voter changes A → C. Results: A 1, B 1, C 1 (33.3% each).
4. Close the poll. Further votes return `409`.

## Stretch goals

- [x] Hide results until the poll closes (`hide_results_until_closed: true`). While the poll is open, `GET /results` returns `403`.
- [ ] Ranked-choice voting with an instant-runoff winner
- [ ] Live results through Server-Sent Events
