import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { sendHomeownerMessage } from "../../providers/src/messaging.ts";
import type { Checklist, Filled, FilledItem, Item, Part } from "./types.ts";

export type FilledChecklist = Filled;

export type QuestionKind = "photo" | "radio" | "checkbox" | "freetext";

export type HomeownerOption = {
  id: string;
  text: string;
};

export type HomeownerQuestion = {
  itemId: string;
  partId?: string;
  slotId?: string;
  title: string;
  kind: QuestionKind;
  prompt: string;
  options?: HomeownerOption[];
  category: "property" | "system" | "planning" | "photo";
  priority: number;
};

export type ChatStepStatus = "pending" | "answered" | "skipped";

export type ChatStep = {
  id: string;
  itemId: string;
  partId?: string;
  slotId?: string;
  title: string;
  kind: QuestionKind;
  prompt: string;
  options?: HomeownerOption[];
  status: ChatStepStatus;
  answer?: unknown;
  photoFilename?: string;
  attempts?: number;
};

export type ChatMessage = {
  id: string;
  sender: "jagro" | "homeowner";
  channel: "sms" | "whatsapp" | "web";
  text: string;
  timestamp: string;
  stepIndex?: number;
  photoUrl?: string;
  providerResult?: unknown;
};

export type HomeownerChatSession = {
  visitId: string;
  channel: "sms" | "whatsapp" | "web";
  phone?: string;
  token?: string;
  createdAt: string;
  updatedAt: string;
  status: "active" | "done";
  currentIndex: number;
  steps: ChatStep[];
  messages: ChatMessage[];
};

export function checkMagicBytes(buffer: Buffer, filename: string): boolean {
  if (!buffer || buffer.length < 12) return false;
  const ext = extname(filename).toLowerCase();

  const isJpeg = ext === ".jpg" || ext === ".jpeg";
  if (isJpeg && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;

  const isPng = ext === ".png";
  if (
    isPng &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return true;
  }

  const isWebp = ext === ".webp";
  if (
    isWebp &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return true;
  }

  const isHeic = ext === ".heic";
  if (isHeic) {
    const ftyp = buffer.toString("ascii", 4, 8);
    const brand = buffer.toString("ascii", 8, 12);
    if (ftyp === "ftyp" && ["heic", "heix", "mif1", "msf1"].includes(brand)) return true;
  }

  return false;
}

function normalize(s: string): string {
  return s.toLowerCase().trim();
}

function findChecklist(checklistSource?: Checklist | string): Checklist | null {
  if (!checklistSource) return null;
  if (typeof checklistSource === "object" && "blocks" in checklistSource) {
    return checklistSource;
  }
  if (typeof checklistSource === "string") {
    const candidatePath = checklistSource.endsWith(".json")
      ? checklistSource
      : join(checklistSource, "checklist.json");
    if (existsSync(candidatePath)) {
      try {
        return JSON.parse(readFileSync(candidatePath, "utf8")) as Checklist;
      } catch {
        return null;
      }
    }
  }
  return null;
}

function findItemInChecklist(checklist: Checklist | null, itemId: string): Item | null {
  if (!checklist?.blocks) return null;
  for (const block of checklist.blocks) {
    for (const segment of block.segments ?? []) {
      for (const item of segment.items ?? []) {
        if (item.id === itemId) return item;
      }
    }
  }
  return null;
}

function extractOptions(itemDef: Item | null, item: FilledItem): HomeownerOption[] | undefined {
  if (itemDef?.parts && itemDef.parts.length > 0) {
    return itemDef.parts.map((p) => ({
      id: p.id,
      text: p.text || p.title || p.id,
    }));
  }

  const titleLower = normalize(item.title);
  if (
    titleLower.includes("is the building listed") ||
    titleLower.includes("listed building") ||
    titleLower.includes("denkmalschutz") ||
    titleLower.includes("scaffolding") ||
    titleLower.includes("power of attorney")
  ) {
    return [
      { id: "p1", text: "Yes" },
      { id: "p2", text: "No" },
    ];
  }

  if (titleLower.includes("ownership") || titleLower.includes("eigentum")) {
    return [
      { id: "p1", text: "Owner and primary residence" },
      { id: "p2", text: "Owner only" },
      { id: "p3", text: "Not the owner" },
    ];
  }

  if (titleLower.includes("timing") || titleLower.includes("carried out") || titleLower.includes("when")) {
    return [
      { id: "p1", text: "As soon as possible" },
      { id: "p2", text: "In 2-3 months" },
      { id: "p3", text: "Later" },
    ];
  }

  if (titleLower.includes("hot water") || titleLower.includes("warmwasser")) {
    return [
      { id: "p1", text: "Central with heating system" },
      { id: "p2", text: "Separate electric boiler" },
      { id: "p3", text: "Solar thermal" },
      { id: "p4", text: "Other" },
    ];
  }

  if (item.type === "Radio" || item.type === "Checkbox") {
    return [
      { id: "p1", text: "Yes" },
      { id: "p2", text: "No" },
    ];
  }

  return undefined;
}

function isExcludedPaperwork(title: string): boolean {
  const t = normalize(title);
  return (
    t.includes("power of attorney") ||
    t.includes("vollmacht") ||
    t.includes("mandate") ||
    t.includes("photo quality check") ||
    t.includes("competing offer") ||
    t.includes("date of birth") ||
    t.includes("financing") ||
    t.includes("tariff") ||
    t.includes("reduced grid fees") ||
    t.includes("14a enwg") ||
    t.includes("apply for a meter")
  );
}

export function collectHomeownerQuestions(
  filled: FilledChecklist,
  checklistSource?: Checklist | string,
): HomeownerQuestion[] {
  const checklist =
    findChecklist(checklistSource) ||
    (filled.visit ? findChecklist(filled.visit) : null);

  const questions: HomeownerQuestion[] = [];
  const itemKeys = filled.order && filled.order.length > 0 ? filled.order : Object.keys(filled.items);

  for (const itemId of itemKeys) {
    const item = filled.items[itemId];
    if (!item) continue;
    if (item.status === "filled") continue;
    if (item.type === "Signature") continue;
    if (isExcludedPaperwork(item.title)) continue;

    const itemDef = findItemInChecklist(checklist, itemId);
    const titleLower = normalize(item.title);

    if (item.type === "Image") {
      const isHomeownerPhoto =
        titleLower.includes("meter") ||
        titleLower.includes("zaehler") ||
        titleLower.includes("zähler") ||
        titleLower.includes("cabinet") ||
        titleLower.includes("boiler") ||
        titleLower.includes("heating") ||
        titleLower.includes("heizung") ||
        titleLower.includes("nameplate") ||
        titleLower.includes("typenschild") ||
        titleLower.includes("attic") ||
        titleLower.includes("loft") ||
        titleLower.includes("dachboden") ||
        titleLower.includes("bill") ||
        titleLower.includes("rechnung") ||
        titleLower.includes("electricity") ||
        titleLower.includes("utility") ||
        titleLower.includes("hot water") ||
        titleLower.includes("warmwasser") ||
        titleLower.includes("heat pump") ||
        titleLower.includes("house connection");

      if (!isHomeownerPhoto) continue;

      const partIds: string[] =
        item.partIds && item.partIds.length > 0
          ? item.partIds
          : itemDef?.parts && itemDef.parts.length > 0
            ? itemDef.parts.map((p) => p.id)
            : ["p1"];

      for (const partId of partIds) {
        const attachedPhotos = item.slots?.[partId] ?? [];
        if (attachedPhotos.length === 0) {
          const partDef = itemDef?.parts?.find((p) => p.id === partId);
          const partLabel = partDef?.text || partDef?.title || partId;
          const slotTitle =
            partIds.length > 1 ? `${item.title} (${partLabel})` : item.title;

          let priority = 100;
          if (titleLower.includes("meter") || titleLower.includes("cabinet")) priority = 80;
          else if (titleLower.includes("boiler") || titleLower.includes("nameplate")) priority = 85;
          else if (titleLower.includes("attic") || titleLower.includes("loft")) priority = 90;
          else if (titleLower.includes("bill") || titleLower.includes("rechnung")) priority = 95;

          questions.push({
            itemId,
            partId,
            slotId: `${itemId}:${partId}`,
            title: slotTitle,
            kind: "photo",
            prompt: `Please take and upload a clear photo of: ${slotTitle}.`,
            category: "photo",
            priority,
          });
        }
      }
      continue;
    }

    if (item.type === "Radio" || item.type === "Checkbox" || item.type === "Freetext") {
      let priority = 70;
      let category: "property" | "system" | "planning" = "property";

      if (titleLower.includes("ownership") || titleLower.includes("eigentum")) {
        priority = 10;
        category = "property";
      } else if (
        titleLower.includes("listed building") ||
        titleLower.includes("is the building listed") ||
        titleLower.includes("denkmalschutz") ||
        titleLower.includes("heritage")
      ) {
        priority = 20;
        category = "property";
      } else if (titleLower.includes("interest") || titleLower.includes("wishes")) {
        priority = 30;
        category = "planning";
      } else if (titleLower.includes("timing") || titleLower.includes("when") || titleLower.includes("schedule")) {
        priority = 40;
        category = "planning";
      } else if (titleLower.includes("hot water") || titleLower.includes("warmwasser")) {
        priority = 50;
        category = "system";
      } else if (
        titleLower.includes("existing system") ||
        titleLower.includes("existing heating") ||
        titleLower.includes("boiler") ||
        titleLower.includes("solar thermal") ||
        titleLower.includes("altanlage")
      ) {
        priority = 60;
        category = "system";
      }

      const options = extractOptions(itemDef, item);
      const kind: QuestionKind =
        item.type === "Radio" ? "radio" : item.type === "Checkbox" ? "checkbox" : "freetext";

      questions.push({
        itemId,
        title: item.title,
        kind,
        prompt: item.title,
        options,
        category,
        priority,
      });
    }
  }

  questions.sort((a, b) => a.priority - b.priority);
  return questions.slice(0, 8);
}

function sessionPath(visitDir: string): string {
  return join(visitDir, "homeowner-chat.json");
}

export function loadHomeownerChat(visitDir: string): HomeownerChatSession | null {
  const p = sessionPath(visitDir);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8")) as HomeownerChatSession;
  } catch {
    return null;
  }
}

export function saveHomeownerChat(visitDir: string, session: HomeownerChatSession): void {
  mkdirSync(visitDir, { recursive: true });
  session.updatedAt = new Date().toISOString();
  writeFileSync(sessionPath(visitDir), JSON.stringify(session, null, 2));
}

function formatOutboundPrompt(step: ChatStep, index: number, total: number): string {
  const num = index + 1;
  if (step.kind === "photo") {
    return `Photo ${num} of ${total}: ${step.title}.\nPlease take and reply with a clear photo.`;
  }
  if (step.kind === "radio") {
    const opts = (step.options ?? [])
      .map((o, idx) => `${idx + 1}) ${o.text}`)
      .join("\n");
    return `Question ${num} of ${total}: ${step.title}\n${opts}\nReply with the number or option text.`;
  }
  if (step.kind === "checkbox") {
    const opts = (step.options ?? [])
      .map((o, idx) => `${idx + 1}) ${o.text}`)
      .join("\n");
    return `Question ${num} of ${total}: ${step.title}\n${opts}\nReply with one or more numbers (for example: 1, 2).`;
  }
  return `Question ${num} of ${total}: ${step.title}\nPlease reply with your answer.`;
}

export async function startHomeownerChat(opts: {
  visitDir: string;
  visitId?: string;
  filled: FilledChecklist;
  channel: "sms" | "whatsapp" | "web";
  phone?: string;
  token?: string;
}): Promise<{ session: HomeownerChatSession; outboundMessage: string }> {
  mkdirSync(opts.visitDir, { recursive: true });
  const questions = collectHomeownerQuestions(opts.filled, opts.visitDir);

  const visitId = opts.visitId || basename(opts.visitDir);
  const now = new Date().toISOString();

  if (questions.length === 0) {
    const session: HomeownerChatSession = {
      visitId,
      channel: opts.channel,
      phone: opts.phone,
      token: opts.token,
      createdAt: now,
      updatedAt: now,
      status: "done",
      currentIndex: 0,
      steps: [],
      messages: [],
    };
    const completionMsg =
      "Thank you! All questions for your site visit have already been answered.";
    session.messages.push({
      id: `msg-${Date.now()}-done`,
      sender: "jagro",
      channel: opts.channel,
      text: completionMsg,
      timestamp: now,
      stepIndex: 0,
    });
    saveHomeownerChat(opts.visitDir, session);
    return { session, outboundMessage: completionMsg };
  }

  const steps: ChatStep[] = questions.map((q, idx) => ({
    id: `step-${idx + 1}-${q.itemId}`,
    itemId: q.itemId,
    partId: q.partId,
    slotId: q.slotId,
    title: q.title,
    kind: q.kind,
    prompt: q.prompt,
    options: q.options,
    status: "pending",
    attempts: 0,
  }));

  const firstPrompt = formatOutboundPrompt(steps[0], 0, steps.length);

  let providerResult: unknown;
  if (opts.phone && (opts.channel === "sms" || opts.channel === "whatsapp")) {
    providerResult = await sendHomeownerMessage({
      channel: opts.channel,
      to: opts.phone,
      text: firstPrompt,
    });
  }

  const session: HomeownerChatSession = {
    visitId,
    channel: opts.channel,
    phone: opts.phone,
    token: opts.token,
    createdAt: now,
    updatedAt: now,
    status: "active",
    currentIndex: 0,
    steps,
    messages: [
      {
        id: `msg-${Date.now()}-out-0`,
        sender: "jagro",
        channel: opts.channel,
        text: firstPrompt,
        timestamp: now,
        stepIndex: 0,
        providerResult,
      },
    ],
  };

  saveHomeownerChat(opts.visitDir, session);
  return { session, outboundMessage: firstPrompt };
}

function matchRadioOption(text: string, options: HomeownerOption[]): HomeownerOption | null {
  const trimmed = text.trim();
  const numMatch = trimmed.match(/^#?\(?(\d+)\)?\.?$/);
  if (numMatch) {
    const idx = parseInt(numMatch[1], 10) - 1;
    if (idx >= 0 && idx < options.length) {
      return options[idx];
    }
  }

  const normalizedInput = normalize(trimmed);

  for (const opt of options) {
    if (normalize(opt.text) === normalizedInput || normalize(opt.id) === normalizedInput) {
      return opt;
    }
  }

  const yesNoMap: Record<string, string> = {
    y: "yes",
    ja: "yes",
    yeah: "yes",
    yep: "yes",
    true: "yes",
    n: "no",
    nein: "no",
    nope: "no",
    false: "no",
  };
  const mapped = yesNoMap[normalizedInput];
  if (mapped) {
    const found = options.find((o) => normalize(o.text) === mapped);
    if (found) return found;
  }

  for (const opt of options) {
    const optTextNorm = normalize(opt.text);
    if (optTextNorm.includes(normalizedInput) || normalizedInput.includes(optTextNorm)) {
      return opt;
    }
  }

  return null;
}

function matchCheckboxOptions(text: string, options: HomeownerOption[]): HomeownerOption[] | null {
  const trimmed = text.trim();
  const normalizedInput = normalize(trimmed);

  if (normalizedInput === "all" || normalizedInput === "alle") {
    return [...options];
  }

  const parts = trimmed.split(/[,;\s+and&]+/).map((s) => s.trim()).filter(Boolean);
  const matched: HomeownerOption[] = [];

  for (const part of parts) {
    const opt = matchRadioOption(part, options);
    if (opt && !matched.some((m) => m.id === opt.id)) {
      matched.push(opt);
    }
  }

  return matched.length > 0 ? matched : null;
}

function syncFilledJson(visitDir: string, filled: FilledChecklist): void {
  const p = join(visitDir, "filled.json");
  if (existsSync(p)) {
    try {
      writeFileSync(p, JSON.stringify(filled, null, 2));
    } catch {}
  }
}

export async function handleHomeownerTextReply(opts: {
  visitDir: string;
  filled: FilledChecklist;
  text: string;
}): Promise<{
  session: HomeownerChatSession;
  accepted: boolean;
  outboundMessage: string;
  error?: string;
}> {
  const session = loadHomeownerChat(opts.visitDir);
  if (!session) {
    throw new Error(`No homeowner chat session found in ${opts.visitDir}`);
  }

  const now = new Date().toISOString();
  if (session.status === "done" || session.currentIndex >= session.steps.length) {
    const doneMsg = "The chat is already complete. Thank you!";
    return { session, accepted: true, outboundMessage: doneMsg };
  }

  const step = session.steps[session.currentIndex];

  session.messages.push({
    id: `msg-${Date.now()}-in`,
    sender: "homeowner",
    channel: session.channel,
    text: opts.text,
    timestamp: now,
    stepIndex: session.currentIndex,
  });

  if (step.kind === "photo") {
    const photoPrompt = `This step requires a photo of: ${step.title}. Please take and reply with a photo.`;
    session.messages.push({
      id: `msg-${Date.now()}-out-retry`,
      sender: "jagro",
      channel: session.channel,
      text: photoPrompt,
      timestamp: now,
      stepIndex: session.currentIndex,
    });
    saveHomeownerChat(opts.visitDir, session);
    return { session, accepted: false, outboundMessage: photoPrompt, error: "Photo required" };
  }

  if (step.kind === "radio") {
    const options = step.options ?? [];
    const matched = matchRadioOption(opts.text, options);
    if (!matched) {
      step.attempts = (step.attempts || 0) + 1;
      const optsList = options.map((o, idx) => `${idx + 1}) ${o.text}`).join("\n");
      const retryMsg = `Please choose one of the available options:\n${optsList}\nReply with the number or option text.`;
      session.messages.push({
        id: `msg-${Date.now()}-out-retry`,
        sender: "jagro",
        channel: session.channel,
        text: retryMsg,
        timestamp: now,
        stepIndex: session.currentIndex,
      });
      saveHomeownerChat(opts.visitDir, session);
      return {
        session,
        accepted: false,
        outboundMessage: retryMsg,
        error: "Invalid option choice",
      };
    }

    step.status = "answered";
    step.answer = matched.text;

    opts.filled.overrides[step.itemId] = matched.text;
    if (opts.filled.items[step.itemId]) {
      const it = opts.filled.items[step.itemId];
      it.value = matched.text;
      it.partIds = [matched.id];
      it.status = "filled";
      it.evidence = [
        ...(it.evidence || []).filter((e) => !(e.type === "human" && e.ref === "homeowner-chat")),
        { type: "human", ref: "homeowner-chat" },
      ];
    }
  } else if (step.kind === "checkbox") {
    const options = step.options ?? [];
    const matched = matchCheckboxOptions(opts.text, options);
    if (!matched || matched.length === 0) {
      step.attempts = (step.attempts || 0) + 1;
      const optsList = options.map((o, idx) => `${idx + 1}) ${o.text}`).join("\n");
      const retryMsg = `Please choose one or more of the options:\n${optsList}\nReply with one or more numbers (for example: 1, 2).`;
      session.messages.push({
        id: `msg-${Date.now()}-out-retry`,
        sender: "jagro",
        channel: session.channel,
        text: retryMsg,
        timestamp: now,
        stepIndex: session.currentIndex,
      });
      saveHomeownerChat(opts.visitDir, session);
      return {
        session,
        accepted: false,
        outboundMessage: retryMsg,
        error: "Invalid option choice",
      };
    }

    const values = matched.map((m) => m.text);
    step.status = "answered";
    step.answer = values;

    opts.filled.overrides[step.itemId] = values;
    if (opts.filled.items[step.itemId]) {
      const it = opts.filled.items[step.itemId];
      it.value = values;
      it.partIds = matched.map((m) => m.id);
      it.status = "filled";
      it.evidence = [
        ...(it.evidence || []).filter((e) => !(e.type === "human" && e.ref === "homeowner-chat")),
        { type: "human", ref: "homeowner-chat" },
      ];
    }
  } else if (step.kind === "freetext") {
    const trimmed = opts.text.trim();
    if (!trimmed) {
      step.attempts = (step.attempts || 0) + 1;
      const retryMsg = `Please reply with your answer for: ${step.title}.`;
      session.messages.push({
        id: `msg-${Date.now()}-out-retry`,
        sender: "jagro",
        channel: session.channel,
        text: retryMsg,
        timestamp: now,
        stepIndex: session.currentIndex,
      });
      saveHomeownerChat(opts.visitDir, session);
      return {
        session,
        accepted: false,
        outboundMessage: retryMsg,
        error: "Empty reply",
      };
    }

    step.status = "answered";
    step.answer = trimmed;

    opts.filled.overrides[step.itemId] = trimmed;
    if (opts.filled.items[step.itemId]) {
      const it = opts.filled.items[step.itemId];
      it.value = trimmed;
      it.status = "filled";
      it.evidence = [
        ...(it.evidence || []).filter((e) => !(e.type === "human" && e.ref === "homeowner-chat")),
        { type: "human", ref: "homeowner-chat" },
      ];
    }
  }

  syncFilledJson(opts.visitDir, opts.filled);

  session.currentIndex += 1;
  let nextMessage = "";

  if (session.currentIndex >= session.steps.length) {
    session.status = "done";
    nextMessage = "Thank you! All questions have been answered. Your site visit details are now updated.";
  } else {
    nextMessage = formatOutboundPrompt(
      session.steps[session.currentIndex],
      session.currentIndex,
      session.steps.length,
    );
  }

  let providerResult: unknown;
  if (session.phone && (session.channel === "sms" || session.channel === "whatsapp")) {
    providerResult = await sendHomeownerMessage({
      channel: session.channel,
      to: session.phone,
      text: nextMessage,
    });
  }

  session.messages.push({
    id: `msg-${Date.now()}-out-${session.currentIndex}`,
    sender: "jagro",
    channel: session.channel,
    text: nextMessage,
    timestamp: new Date().toISOString(),
    stepIndex: session.currentIndex,
    providerResult,
  });

  saveHomeownerChat(opts.visitDir, session);
  return { session, accepted: true, outboundMessage: nextMessage };
}

export async function handleHomeownerPhotoReply(opts: {
  visitDir: string;
  filled: FilledChecklist;
  filename: string;
  bytes: Buffer;
  qualityIssue?: "blurred" | "dark" | null;
}): Promise<{
  session: HomeownerChatSession;
  accepted: boolean;
  outboundMessage: string;
  error?: string;
}> {
  const session = loadHomeownerChat(opts.visitDir);
  if (!session) {
    throw new Error(`No homeowner chat session found in ${opts.visitDir}`);
  }

  const now = new Date().toISOString();
  if (session.status === "done" || session.currentIndex >= session.steps.length) {
    const doneMsg = "The chat is already complete. Thank you!";
    return { session, accepted: true, outboundMessage: doneMsg };
  }

  const step = session.steps[session.currentIndex];

  if (opts.bytes.length > 10 * 1024 * 1024) {
    const errText = "The photo is larger than 10 MB. Please send a smaller photo.";
    session.messages.push({
      id: `msg-${Date.now()}-out-err`,
      sender: "jagro",
      channel: session.channel,
      text: errText,
      timestamp: now,
      stepIndex: session.currentIndex,
    });
    saveHomeownerChat(opts.visitDir, session);
    return { session, accepted: false, outboundMessage: errText, error: "File exceeds 10 MB limit." };
  }

  if (!checkMagicBytes(opts.bytes, opts.filename)) {
    const errText = "Invalid image file format. Supported formats are JPEG, PNG, WebP, and HEIC.";
    session.messages.push({
      id: `msg-${Date.now()}-out-err`,
      sender: "jagro",
      channel: session.channel,
      text: errText,
      timestamp: now,
      stepIndex: session.currentIndex,
    });
    saveHomeownerChat(opts.visitDir, session);
    return { session, accepted: false, outboundMessage: errText, error: "Invalid image magic bytes." };
  }

  step.attempts = (step.attempts || 0) + 1;

  if (opts.qualityIssue === "blurred" || opts.qualityIssue === "dark") {
    if (step.attempts < 3) {
      const reason =
        opts.qualityIssue === "blurred"
          ? `The photo is blurred. Please retake the photo of ${step.title} with the camera held steady.`
          : `The photo is too dark. Please retake the photo of ${step.title} with more light or flash turned on.`;

      session.messages.push({
        id: `msg-${Date.now()}-out-retake`,
        sender: "jagro",
        channel: session.channel,
        text: reason,
        timestamp: now,
        stepIndex: session.currentIndex,
      });

      if (session.phone && (session.channel === "sms" || session.channel === "whatsapp")) {
        await sendHomeownerMessage({
          channel: session.channel,
          to: session.phone,
          text: reason,
        });
      }

      saveHomeownerChat(opts.visitDir, session);
      return { session, accepted: false, outboundMessage: reason, error: opts.qualityIssue };
    }
  }

  const photosDir = join(opts.visitDir, "photos");
  mkdirSync(photosDir, { recursive: true });

  const safeName = basename(opts.filename).replace(/[^A-Za-z0-9._-]/g, "_");
  writeFileSync(join(photosDir, safeName), opts.bytes);

  const slotId = step.slotId || (step.partId ? `${step.itemId}:${step.partId}` : `${step.itemId}:p1`);
  opts.filled.slotOverrides = {
    ...(opts.filled.slotOverrides || {}),
    [safeName]: slotId,
  };

  const partKey = step.partId || "p1";
  if (opts.filled.items[step.itemId]) {
    const it = opts.filled.items[step.itemId];
    it.slots = {
      ...(it.slots || {}),
      [partKey]: [...(it.slots?.[partKey] || []).filter((f) => f !== safeName), safeName],
    };
    it.status = "filled";
    it.evidence = [
      ...(it.evidence || []).filter((e) => !(e.type === "photo" && e.ref === safeName)),
      { type: "photo", ref: safeName },
      { type: "human", ref: "homeowner-chat" },
    ];
  }

  syncFilledJson(opts.visitDir, opts.filled);

  step.status = "answered";
  step.photoFilename = safeName;
  step.answer = safeName;

  session.messages.push({
    id: `msg-${Date.now()}-photo-in`,
    sender: "homeowner",
    channel: session.channel,
    text: `[Photo uploaded: ${safeName}]`,
    timestamp: now,
    stepIndex: session.currentIndex,
    photoUrl: `/photos/${safeName}`,
  });

  session.currentIndex += 1;
  let nextMessage = "";

  if (session.currentIndex >= session.steps.length) {
    session.status = "done";
    nextMessage =
      "Thank you! All questions and photo requests have been completed. Your site visit details are now updated.";
  } else {
    nextMessage = formatOutboundPrompt(
      session.steps[session.currentIndex],
      session.currentIndex,
      session.steps.length,
    );
  }

  let providerResult: unknown;
  if (session.phone && (session.channel === "sms" || session.channel === "whatsapp")) {
    providerResult = await sendHomeownerMessage({
      channel: session.channel,
      to: session.phone,
      text: nextMessage,
    });
  }

  session.messages.push({
    id: `msg-${Date.now()}-out-${session.currentIndex}`,
    sender: "jagro",
    channel: session.channel,
    text: nextMessage,
    timestamp: new Date().toISOString(),
    stepIndex: session.currentIndex,
    providerResult,
  });

  saveHomeownerChat(opts.visitDir, session);
  return { session, accepted: true, outboundMessage: nextMessage };
}
