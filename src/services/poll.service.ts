import { Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/prisma";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors";
import type { CreatePollInput } from "../schemas/poll.schemas";

type PollWithOptions = Prisma.PollGetPayload<{ include: { options: true } }>;

const OPTION_ORDER = { orderBy: { position: "asc" } } as const;

// ---------- helpers ----------

export function isPollOpen(poll: { closedAt: Date | null; closesAt: Date | null }, now = new Date()) {
  if (poll.closedAt) return false;
  if (poll.closesAt && poll.closesAt.getTime() <= now.getTime()) return false;
  return true;
}

function toPollDto(poll: PollWithOptions) {
  return {
    id: poll.id,
    question: poll.question,
    options: poll.options.map((o) => ({ id: o.id, text: o.text })),
    allow_multiple: poll.allowMultiple,
    hide_results_until_closed: poll.hideResultsUntilClosed,
    closes_at: poll.closesAt,
    closed_at: poll.closedAt,
    created_by: poll.createdBy,
    created_at: poll.createdAt,
    is_open: isPollOpen(poll),
  };
}

function toVoteDto(vote: {
  pollId: string;
  voterId: string;
  votedAt: Date;
  updatedAt: Date;
  options: { optionId: string }[];
}) {
  return {
    poll_id: vote.pollId,
    voter_id: vote.voterId,
    option_ids: vote.options.map((o) => o.optionId),
    voted_at: vote.votedAt,
    updated_at: vote.updatedAt,
  };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

async function getPollOrThrow(pollId: string): Promise<PollWithOptions> {
  const poll = await prisma.poll.findUnique({
    where: { id: pollId },
    include: { options: OPTION_ORDER },
  });
  if (!poll) throw notFound("Poll not found");
  return poll;
}

function assertOpen(poll: PollWithOptions) {
  if (!isPollOpen(poll)) throw conflict("Poll is closed");
}

function validateSelection(poll: PollWithOptions, optionIds: string[]): string[] {
  const unique = [...new Set(optionIds)];
  if (unique.length !== optionIds.length) {
    throw badRequest("option_ids contains duplicates");
  }

  const validIds = new Set(poll.options.map((o) => o.id));
  const unknown = unique.filter((id) => !validIds.has(id));
  if (unknown.length > 0) {
    throw badRequest("Some option_ids do not belong to this poll", { unknown_option_ids: unknown });
  }

  if (!poll.allowMultiple && unique.length !== 1) {
    throw badRequest("This poll allows exactly one option per vote");
  }
  return unique;
}

function isUniqueViolation(err: unknown) {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

// ---------- use cases ----------

export async function createPoll(input: CreatePollInput, createdBy: string) {
  const poll = await prisma.poll.create({
    data: {
      question: input.question,
      allowMultiple: input.allow_multiple,
      hideResultsUntilClosed: input.hide_results_until_closed,
      closesAt: input.closes_at ? new Date(input.closes_at) : null,
      createdBy,
      options: {
        create: input.options.map((text, position) => ({ text, position })),
      },
    },
    include: { options: OPTION_ORDER },
  });
  return toPollDto(poll);
}

export async function getPoll(pollId: string) {
  return toPollDto(await getPollOrThrow(pollId));
}

export async function castVote(pollId: string, voterId: string, optionIds: string[]) {
  const poll = await getPollOrThrow(pollId);
  assertOpen(poll);
  const ids = validateSelection(poll, optionIds);

  const existing = await prisma.vote.findUnique({
    where: { pollId_voterId: { pollId, voterId } },
    select: { id: true },
  });
  if (existing) {
    throw conflict("Voter has already voted in this poll; use PUT to change the vote");
  }

  try {
    const vote = await prisma.vote.create({
      data: {
        pollId,
        voterId,
        options: { create: ids.map((optionId) => ({ optionId })) },
      },
      include: { options: true },
    });
    return toVoteDto(vote);
  } catch (err) {
    // Two concurrent first votes from the same voter: the DB unique index decides.
    if (isUniqueViolation(err)) {
      throw conflict("Voter has already voted in this poll; use PUT to change the vote");
    }
    throw err;
  }
}

export async function changeVote(pollId: string, voterId: string, optionIds: string[]) {
  const poll = await getPollOrThrow(pollId);
  assertOpen(poll);
  const ids = validateSelection(poll, optionIds);

  const vote = await prisma.$transaction(async (tx) => {
    const existing = await tx.vote.findUnique({
      where: { pollId_voterId: { pollId, voterId } },
      select: { id: true },
    });
    if (!existing) throw notFound("Vote not found for this voter; use POST to vote");

    await tx.voteOption.deleteMany({ where: { voteId: existing.id } });
    return tx.vote.update({
      where: { id: existing.id },
      data: {
        updatedAt: new Date(),
        options: { create: ids.map((optionId) => ({ optionId })) },
      },
      include: { options: true },
    });
  });

  return toVoteDto(vote);
}

export async function getResults(pollId: string) {
  const poll = await getPollOrThrow(pollId);
  const open = isPollOpen(poll);

  if (poll.hideResultsUntilClosed && open) {
    throw forbidden("Results are hidden until the poll closes");
  }

  const [totalVoters, grouped] = await Promise.all([
    prisma.vote.count({ where: { pollId } }),
    prisma.voteOption.groupBy({
      by: ["optionId"],
      where: { option: { pollId } },
      _count: { _all: true },
    }),
  ]);

  const counts = new Map(grouped.map((g) => [g.optionId, g._count._all]));

  return {
    poll_id: poll.id,
    question: poll.question,
    is_open: open,
    total_voters: totalVoters,
    results: poll.options.map((o) => {
      const count = counts.get(o.id) ?? 0;
      return {
        option_id: o.id,
        text: o.text,
        count,
        // Based on number of voters, so with allow_multiple the sum can exceed 100%.
        percentage: totalVoters === 0 ? 0 : round1((count / totalVoters) * 100),
      };
    }),
  };
}

export async function closePoll(pollId: string, userId: string) {
  const poll = await getPollOrThrow(pollId);

  if (poll.createdBy !== userId) {
    throw forbidden("Only the poll creator can close this poll");
  }
  assertOpen(poll);

  // Conditional update guards against two concurrent close requests.
  const { count } = await prisma.poll.updateMany({
    where: { id: pollId, closedAt: null },
    data: { closedAt: new Date() },
  });
  if (count === 0) throw conflict("Poll is closed");

  return getPoll(pollId);
}
