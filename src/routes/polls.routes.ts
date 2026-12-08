import { Router, type Request } from "express";
import { badRequest, unauthorized } from "../lib/errors";
import { castVoteSchema, changeVoteSchema, createPollSchema } from "../schemas/poll.schemas";
import * as polls from "../services/poll.service";

const router = Router();


function getUserId(req: Request): string | undefined {
  const raw = req.headers["user_id"] ?? req.headers["user-id"] ?? req.headers["x-user-id"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value?.trim() || undefined;
}

// POST /polls — create a poll
router.post("/", async (req, res) => {
  const input = createPollSchema.parse(req.body);
  const createdBy = getUserId(req) ?? input.created_by;
  if (!createdBy) {
    throw badRequest("Creator is required: send the user_id header (or created_by in the body)");
  }
  const poll = await polls.createPoll(input, createdBy);
  res.status(201).location(`/polls/${poll.id}`).json(poll);
});

// GET /polls/:id — poll details, without results
router.get("/:id", async (req, res) => {
  res.json(await polls.getPoll(req.params.id));
});

// POST /polls/:id/votes — cast a vote
router.post("/:id/votes", async (req, res) => {
  const { voter_id, option_ids } = castVoteSchema.parse(req.body);
  const vote = await polls.castVote(req.params.id, voter_id, option_ids);
  res.status(201).json(vote);
});

// PUT /polls/:id/votes/:voterId — change an existing vote
router.put("/:id/votes/:voterId", async (req, res) => {
  const { option_ids } = changeVoteSchema.parse(req.body);
  const vote = await polls.changeVote(req.params.id, req.params.voterId, option_ids);
  res.json(vote);
});

// GET /polls/:id/results — counts and percentages per option
router.get("/:id/results", async (req, res) => {
  res.json(await polls.getResults(req.params.id));
});

// POST /polls/:id/close — close early (creator only)
router.post("/:id/close", async (req, res) => {
  const userId = getUserId(req);
  if (!userId) throw unauthorized("user_id header is required");
  res.json(await polls.closePoll(req.params.id, userId));
});

export default router;
