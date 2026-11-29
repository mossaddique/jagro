/**
 * Shared shapes for the pipeline. The checklist types follow Reonic's checklist format;
 * the rest are Jagro's own stage outputs. Types only: this file has no runtime code.
 */

export type ConditionalAction = {
  action: "show" | "hide";
  condition: { type: "partFilled"; filled: boolean; itemId: string; partId: string };
};

export type Part = { id: string; text?: string; title?: string; maxAttachments?: number };

export type Item = {
  id: string;
  type: string;
  title?: string;
  description?: string;
  parts?: Part[];
  conditionalAction?: ConditionalAction;
};

export type Segment = { name: string; conditionalAction?: ConditionalAction; items: Item[] };
export type Block = { name: string; conditionalAction?: ConditionalAction; segments: Segment[] };
export type Checklist = { name?: string; type?: string; blocks: Block[] };

export type TranscriptSegment = { timeSeconds: number; speaker: string; text: string };
export type Transcript = { meetingName?: string; segments: TranscriptSegment[] };

/** Stage 1 output, one per photo. */
export type Observations = {
  category: string;
  observations: { fact: string; value: unknown; confidence: number }[];
  quality: { blur: boolean; usable: boolean };
};

/** Stage 2 output. */
export type TranscriptFacts = {
  facts: { key: string; value: unknown; segment: number; quote: string; confidence: number; hedged?: boolean }[];
};

export type Evidence =
  | { type: "photo"; ref: string }
  | { type: "transcript"; segment: number; timeSeconds: number; quote: string }
  | { type: "human"; ref: string }
  | { type: "checklist"; ref: string };

/** One fact from either source, in a common form. */
export type Fact = {
  key: string;
  value: unknown;
  confidence: number;
  hedged: boolean;
  source: "photo" | "transcript";
  evidence: Evidence;
};

export type Status = "filled" | "missing" | "conflict" | "needs human";

export type FilledItem = {
  title: string;
  type: string;
  value: string | string[] | null;
  partIds?: string[];
  slots?: Record<string, string[]>;
  status: Status;
  evidence: Evidence[];
  confidence?: number;
  reason?: string;
  mapping?: string;
  block?: string;
  segment?: string;
};

export type Flag = { level: "high" | "medium" | "low"; topic: string; text: string; evidence: Evidence[]; rule: string; source?: string };

export type Usage = { model_calls: number; search_calls: number; cache_hits: number };

export type Filled = {
  visit: string;
  checklist: string;
  items: Record<string, FilledItem>;
  order: string[];
  flags: Flag[];
  overrides: Record<string, unknown>;
  slotOverrides?: Record<string, string>;
  seenFlags?: (number | string)[];
  date?: string;
  address?: string;
  location?: { address: string; lat?: number; lng?: number };
  stages: Record<string, string>;
  usage: Usage;
};

export type Photo = { file: string; obs: Observations };

export type Visit = { dir: string; checklist: Checklist; transcript: Transcript | null; photos: Photo[]; facts: Fact[]; unperceived?: string[] };
