import { z } from "zod";

const optionInput = z
  .union([z.string(), z.object({ text: z.string() })])
  .transform((o) => (typeof o === "string" ? o : o.text).trim())
  .pipe(z.string().min(1, "Option text must not be empty").max(200));

export const createPollSchema = z
  .object({
    question: z.string().trim().min(1, "Question is required").max(500),
    options: z
      .array(optionInput)
      .min(2, "A poll needs at least 2 options")
      .max(10, "A poll can have at most 10 options"),
    allow_multiple: z.boolean().default(false),
    hide_results_until_closed: z.boolean().default(false),
    closes_at: z.iso
      .datetime({ offset: true })
      .optional()
      .nullable()
      .refine((v) => !v || new Date(v).getTime() > Date.now(), {
        message: "closes_at must be in the future",
      }),
    created_by: z.string().trim().min(1).optional(),
  })
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    data.options.forEach((text, i) => {
      const key = text.toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["options", i],
          message: `Duplicate option "${text}"`,
        });
      }
      seen.add(key);
    });
  });

export type CreatePollInput = z.infer<typeof createPollSchema>;

export const castVoteSchema = z.object({
  voter_id: z.string().trim().min(1, "voter_id is required"),
  option_ids: z
    .array(z.string().min(1))
    .min(1, "Select at least one option"),
});

export const changeVoteSchema = z.object({
  option_ids: z
    .array(z.string().min(1))
    .min(1, "Select at least one option"),
});
