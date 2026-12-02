'use strict';

const { z } = require('zod');

const cents = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const shortText = z.string().trim().min(1).max(200);
// Blank text is allowed on event creation; the route substitutes its defaults.
const optionalText = z.string().trim().max(200);
const idText = z.string().trim().min(1).max(128);

const seatSchema = z
  .object({
    id: idText,
    label: shortText,
    priceCents: cents,
    status: z.enum(['available', 'sold', 'held']),
  })
  .strict();

const sectionSchema = z
  .object({
    code: idText,
    name: shortText,
    tierType: z.enum(['reserved_seated', 'general_admission', 'table_seating']),
    faceValueCents: cents,
    capacity: z.number().int().nonnegative(),
    soldCount: z.number().int().nonnegative().optional(),
    color: z.string().max(32).optional(),
    seats: z.array(seatSchema).max(5000).optional(),
  })
  .strict();

const createEventSchema = z
  .object({
    title: optionalText.optional(),
    venueName: optionalText.optional(),
    cityState: optionalText.optional(),
    category: optionalText.optional(),
    verticalIntegration: optionalText.optional(),
    eventDateIso: z.string().max(64).optional(),
    eventDateLabel: z.string().max(128).optional(),
    faceValueCents: cents.optional(),
    capacity: z.number().int().nonnegative().optional(),
    venueAbsorbsAch: z.boolean().optional(),
    sections: z.array(sectionSchema).max(100).optional(),
  })
  .strict();

const mintTicketsSchema = z
  .object({
    eventId: idText,
    quantity: z.number().int().min(1).max(8).optional(),
    faceValueCents: cents.optional(),
    holderName: shortText.optional(),
    seatLabels: z.array(shortText).max(8).optional(),
    sectionCode: idText.optional(),
    commonsTipCents: cents.optional(),
  })
  .strict();

const totpSchema = z
  .object({
    ticketId: idText,
    timestampMs: z.number().int().nonnegative().optional(),
  })
  .strict();

const verifyScanSchema = z
  .object({
    ticketId: idText,
    simulateStaleScreenshot: z.boolean().optional(),
  })
  .strict();

const transferSchema = z
  .object({
    ticketId: idText,
    proposedTransferPriceCents: cents.optional(),
    recipientName: shortText.optional(),
  })
  .strict();

const mcpCallSchema = z
  .object({
    tool: z.string().regex(/^[a-z][a-z0-9_]{0,127}$/).optional(),
  })
  .strict();

module.exports = {
  createEventSchema,
  mcpCallSchema,
  mintTicketsSchema,
  totpSchema,
  verifyScanSchema,
  transferSchema,
};
