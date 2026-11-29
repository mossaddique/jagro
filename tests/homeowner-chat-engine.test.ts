import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before, describe } from "node:test";

import {
  clearMockOutbox,
  homeownerMessagingStatus,
  mockOutbox,
  sendHomeownerMessage,
} from "../packages/providers/src/messaging.ts";
import {
  checkMagicBytes,
  collectHomeownerQuestions,
  handleHomeownerPhotoReply,
  handleHomeownerTextReply,
  loadHomeownerChat,
  saveHomeownerChat,
  startHomeownerChat,
  type FilledChecklist,
  type HomeownerChatSession,
} from "../packages/pipeline/src/homeowner-chat.ts";

describe("Homeowner Messaging Adapter", () => {
  let mockServer: Server;
  let mockServerUrl = "";
  let shouldReturnError = false;
  let errorCode = 500;
  const receivedRequests: Array<{ method: string; url: string; headers: Record<string, string | string[] | undefined>; body: any }> = [];

  before(async () => {
    mockServer = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let body: any = {};
      try {
        body = JSON.parse(rawBody);
      } catch {}

      receivedRequests.push({
        method: req.method || "",
        url: req.url || "",
        headers: req.headers,
        body,
      });

      if (shouldReturnError) {
        res.writeHead(errorCode, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Simulated upstream failure" }));
        return;
      }

      if (req.url === "/v1/messages") {
        res.writeHead(202, { "content-type": "application/json" });
        res.end(JSON.stringify({ message_uuid: `msg-${Date.now()}` }));
      } else {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
      }
    });

    await new Promise<void>((resolve) => {
      mockServer.listen(0, "127.0.0.1", () => {
        const address = mockServer.address();
        if (address && typeof address === "object") {
          mockServerUrl = `http://127.0.0.1:${address.port}/v1/messages`;
        }
        resolve();
      });
    });
  });

  after(() => {
    mockServer?.close();
  });

  test("deterministic mock mode when keys are missing or offline", async () => {
    const origKey = process.env.VONAGE_API_KEY;
    const origSecret = process.env.VONAGE_API_SECRET;
    const origEnable = process.env.JAGRO_ENABLE_HOMEOWNER_MESSAGING;
    try {
      delete process.env.VONAGE_API_KEY;
      delete process.env.VONAGE_API_SECRET;
      delete process.env.JAGRO_ENABLE_HOMEOWNER_MESSAGING;

      clearMockOutbox();
      const status = homeownerMessagingStatus();
      assert.equal(status.provider, "mock");
      assert.equal(status.enabled, false);

      const smsRes = await sendHomeownerMessage({
        channel: "sms",
        to: "+491701111111",
        text: "Question 1 of 3: Are you the homeowner?",
      });

      assert.equal(smsRes.ok, true);
      assert.equal(smsRes.provider, "mock");
      assert.ok(smsRes.messageUuid?.startsWith("mock-"));
      assert.equal(mockOutbox.length, 1);
      assert.equal(mockOutbox[0].channel, "sms");
      assert.equal(mockOutbox[0].to, "+491701111111");

      const waRes = await sendHomeownerMessage({
        channel: "whatsapp",
        to: "+491702222222",
        text: "Photo 2 of 3: Please send meter photo",
      });

      assert.equal(waRes.ok, true);
      assert.equal(waRes.provider, "mock");
      assert.equal(mockOutbox.length, 2);
      assert.equal(mockOutbox[1].channel, "whatsapp");
    } finally {
      if (origKey) process.env.VONAGE_API_KEY = origKey;
      if (origSecret) process.env.VONAGE_API_SECRET = origSecret;
      if (origEnable) process.env.JAGRO_ENABLE_HOMEOWNER_MESSAGING = origEnable;
    }
  });

  test("sends SMS payload through Vonage Messages API when configured", async () => {
    const origKey = process.env.VONAGE_API_KEY;
    const origSecret = process.env.VONAGE_API_SECRET;
    const origEnable = process.env.JAGRO_ENABLE_HOMEOWNER_MESSAGING;
    const origFrom = process.env.VONAGE_SMS_FROM;
    try {
      process.env.VONAGE_API_KEY = "test_key";
      process.env.VONAGE_API_SECRET = "test_secret";
      process.env.JAGRO_ENABLE_HOMEOWNER_MESSAGING = "1";
      process.env.VONAGE_SMS_FROM = "JagroTest";
      shouldReturnError = false;

      receivedRequests.length = 0;
      const res = await sendHomeownerMessage({
        channel: "sms",
        to: "+491701234567",
        text: "Question 1 of 4: Ownership",
        baseUrl: mockServerUrl,
      });

      assert.equal(res.ok, true);
      assert.equal(res.provider, "vonage");
      assert.ok(res.messageUuid?.startsWith("msg-"));

      assert.equal(receivedRequests.length, 1);
      const req = receivedRequests[0];
      assert.equal(req.method, "POST");
      assert.ok(req.headers.authorization?.startsWith("Basic "));
      assert.equal(req.body.channel, "sms");
      assert.equal(req.body.message_type, "text");
      assert.equal(req.body.to, "+491701234567");
      assert.equal(req.body.from, "JagroTest");
      assert.equal(req.body.text, "Question 1 of 4: Ownership");
    } finally {
      if (origKey) process.env.VONAGE_API_KEY = origKey; else delete process.env.VONAGE_API_KEY;
      if (origSecret) process.env.VONAGE_API_SECRET = origSecret; else delete process.env.VONAGE_API_SECRET;
      if (origEnable) process.env.JAGRO_ENABLE_HOMEOWNER_MESSAGING = origEnable; else delete process.env.JAGRO_ENABLE_HOMEOWNER_MESSAGING;
      if (origFrom) process.env.VONAGE_SMS_FROM = origFrom; else delete process.env.VONAGE_SMS_FROM;
    }
  });

  test("sends WhatsApp payload through Vonage Messages API when configured", async () => {
    const origKey = process.env.VONAGE_API_KEY;
    const origSecret = process.env.VONAGE_API_SECRET;
    const origEnable = process.env.JAGRO_ENABLE_HOMEOWNER_MESSAGING;
    const origWaFrom = process.env.VONAGE_WHATSAPP_FROM;
    try {
      process.env.VONAGE_API_KEY = "test_key";
      process.env.VONAGE_API_SECRET = "test_secret";
      process.env.JAGRO_ENABLE_HOMEOWNER_MESSAGING = "1";
      process.env.VONAGE_WHATSAPP_FROM = "+491510000000";
      shouldReturnError = false;

      receivedRequests.length = 0;
      const res = await sendHomeownerMessage({
        channel: "whatsapp",
        to: "+491709876543",
        text: "Photo 2 of 4: Please take a photo of the boiler",
        baseUrl: mockServerUrl,
      });

      assert.equal(res.ok, true);
      assert.equal(res.provider, "vonage");
      assert.ok(res.messageUuid?.startsWith("msg-"));

      assert.equal(receivedRequests.length, 1);
      const req = receivedRequests[0];
      assert.equal(req.method, "POST");
      assert.equal(req.body.channel, "whatsapp");
      assert.equal(req.body.message_type, "text");
      assert.equal(req.body.to, "+491709876543");
      assert.equal(req.body.from, "+491510000000");
      assert.equal(req.body.text, "Photo 2 of 4: Please take a photo of the boiler");
    } finally {
      if (origKey) process.env.VONAGE_API_KEY = origKey; else delete process.env.VONAGE_API_KEY;
      if (origSecret) process.env.VONAGE_API_SECRET = origSecret; else delete process.env.VONAGE_API_SECRET;
      if (origEnable) process.env.JAGRO_ENABLE_HOMEOWNER_MESSAGING = origEnable; else delete process.env.JAGRO_ENABLE_HOMEOWNER_MESSAGING;
      if (origWaFrom) process.env.VONAGE_WHATSAPP_FROM = origWaFrom; else delete process.env.VONAGE_WHATSAPP_FROM;
    }
  });

  test("handles upstream Vonage failure gracefully", async () => {
    const origKey = process.env.VONAGE_API_KEY;
    const origSecret = process.env.VONAGE_API_SECRET;
    const origEnable = process.env.JAGRO_ENABLE_HOMEOWNER_MESSAGING;
    try {
      process.env.VONAGE_API_KEY = "test_key";
      process.env.VONAGE_API_SECRET = "test_secret";
      process.env.JAGRO_ENABLE_HOMEOWNER_MESSAGING = "1";
      shouldReturnError = true;
      errorCode = 401;

      const res = await sendHomeownerMessage({
        channel: "sms",
        to: "+491701234567",
        text: "Testing failure",
        baseUrl: mockServerUrl,
      });

      assert.equal(res.ok, false);
      assert.equal(res.provider, "vonage");
      assert.ok(res.error?.includes("401"));
    } finally {
      shouldReturnError = false;
      if (origKey) process.env.VONAGE_API_KEY = origKey; else delete process.env.VONAGE_API_KEY;
      if (origSecret) process.env.VONAGE_API_SECRET = origSecret; else delete process.env.VONAGE_API_SECRET;
      if (origEnable) process.env.JAGRO_ENABLE_HOMEOWNER_MESSAGING = origEnable; else delete process.env.JAGRO_ENABLE_HOMEOWNER_MESSAGING;
    }
  });
});

describe("Magic Bytes Validation", () => {
  test("accepts valid JPEG, PNG, WebP, and HEIC signatures", () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const webp = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
    const heic = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);

    assert.equal(checkMagicBytes(jpeg, "photo.jpg"), true);
    assert.equal(checkMagicBytes(jpeg, "photo.JPEG"), true);
    assert.equal(checkMagicBytes(png, "meter.png"), true);
    assert.equal(checkMagicBytes(webp, "attic.webp"), true);
    assert.equal(checkMagicBytes(heic, "boiler.heic"), true);
  });

  test("rejects corrupt or tampered files", () => {
    const textFake = Buffer.from("this is a text file claiming to be a jpeg image");
    const empty = Buffer.alloc(5);

    assert.equal(checkMagicBytes(textFake, "fake.jpg"), false);
    assert.equal(checkMagicBytes(empty, "empty.png"), false);
    assert.equal(checkMagicBytes(Buffer.from([0xff, 0xd8, 0xff]), "short.jpg"), false);
  });
});

describe("Homeowner Question Collector", () => {
  test("identifies missing homeowner items, prioritizes questions, and caps at max 8 items", () => {
    const filled: FilledChecklist = {
      visit: "visits/test-visit",
      checklist: "test-checklist",
      items: {
        power_of_attorney: {
          title: "Power of attorney",
          type: "Radio",
          value: null,
          status: "missing",
          evidence: [],
        },
        financing: {
          title: "Financing tariff",
          type: "Radio",
          value: null,
          status: "missing",
          evidence: [],
        },
        ownership: {
          title: "Ownership",
          type: "Radio",
          value: null,
          status: "missing",
          evidence: [],
        },
        listed_building: {
          title: "Is the building listed (heritage protection)?",
          type: "Radio",
          value: null,
          status: "missing",
          evidence: [],
        },
        timing: {
          title: "When should the project be carried out?",
          type: "Radio",
          value: null,
          status: "missing",
          evidence: [],
        },
        hot_water: {
          title: "Hot water supply",
          type: "Radio",
          value: null,
          status: "missing",
          evidence: [],
        },
        interests: {
          title: "Customer wishes and interests",
          type: "Checkbox",
          value: null,
          status: "missing",
          evidence: [],
        },
        meter_cabinet_photos: {
          title: "Photos of the meter cabinet",
          type: "Image",
          value: null,
          partIds: ["p1"],
          slots: { p1: [] },
          status: "missing",
          evidence: [],
        },
        boiler_photos: {
          title: "Photos of the heating system boiler",
          type: "Image",
          value: null,
          partIds: ["p1"],
          slots: { p1: [] },
          status: "missing",
          evidence: [],
        },
        attic_photos: {
          title: "Attic and roof space photos",
          type: "Image",
          value: null,
          partIds: ["p1"],
          slots: { p1: [] },
          status: "missing",
          evidence: [],
        },
        utility_bill: {
          title: "Electricity utility bill",
          type: "Image",
          value: null,
          partIds: ["p1"],
          slots: { p1: [] },
          status: "missing",
          evidence: [],
        },
        already_filled: {
          title: "Roof pitch",
          type: "Radio",
          value: "35 degrees",
          status: "filled",
          evidence: [],
        },
      },
      order: [
        "power_of_attorney",
        "financing",
        "ownership",
        "listed_building",
        "timing",
        "hot_water",
        "interests",
        "meter_cabinet_photos",
        "boiler_photos",
        "attic_photos",
        "utility_bill",
        "already_filled",
      ],
      flags: [],
      overrides: {},
      stages: {},
      usage: { model_calls: 0, search_calls: 0, cache_hits: 0 },
    };

    const questions = collectHomeownerQuestions(filled);
    assert.ok(questions.length <= 8, `Expected max 8 questions, got ${questions.length}`);

    // Excluded paperwork should never appear
    const titles = questions.map((q) => q.title.toLowerCase());
    assert.ok(!titles.some((t) => t.includes("power of attorney")));
    assert.ok(!titles.some((t) => t.includes("financing")));
    assert.ok(!titles.some((t) => t.includes("roof pitch"))); // already filled

    // First question should be ownership or listed building
    assert.equal(questions[0].itemId, "ownership");
    assert.equal(questions[1].itemId, "listed_building");

    // Both radio and image photo items should be included
    const kinds = new Set(questions.map((q) => q.kind));
    assert.ok(kinds.has("radio"));
    assert.ok(kinds.has("photo"));
  });

  test("returns empty question list when all items are filled", () => {
    const filled: FilledChecklist = {
      visit: "visits/all-done",
      checklist: "test",
      items: {
        ownership: {
          title: "Ownership",
          type: "Radio",
          value: "Owner",
          status: "filled",
          evidence: [],
        },
      },
      order: ["ownership"],
      flags: [],
      overrides: {},
      stages: {},
      usage: { model_calls: 0, search_calls: 0, cache_hits: 0 },
    };
    const questions = collectHomeownerQuestions(filled);
    assert.equal(questions.length, 0);
  });
});

describe("Stateful Multi-Turn Guided Chat Flow", () => {
  let tmpDir = "";

  before(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "jagro-chat-test-"));
  });

  after(() => {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test("handles empty questions gracefully with immediate completion", async () => {
    const visitDir = join(tmpDir, "visit-empty");
    const filled: FilledChecklist = {
      visit: visitDir,
      checklist: "test",
      items: {
        ownership: {
          title: "Ownership",
          type: "Radio",
          value: "Owner",
          status: "filled",
          evidence: [],
        },
      },
      order: ["ownership"],
      flags: [],
      overrides: {},
      stages: {},
      usage: { model_calls: 0, search_calls: 0, cache_hits: 0 },
    };

    const res = await startHomeownerChat({
      visitDir,
      filled,
      channel: "web",
    });

    assert.equal(res.session.status, "done");
    assert.equal(res.session.steps.length, 0);
    assert.ok(res.outboundMessage.includes("already been answered"));
  });

  test("runs complete multi-turn flow: Radio -> Checkbox -> Freetext -> Photo with retake -> Completion", async () => {
    const visitDir = join(tmpDir, "visit-01");
    const filled: FilledChecklist = {
      visit: visitDir,
      checklist: "test-checklist",
      items: {
        ownership: {
          title: "Ownership",
          type: "Radio",
          value: null,
          status: "missing",
          evidence: [],
        },
        interests: {
          title: "Customer interests",
          type: "Checkbox",
          value: null,
          status: "missing",
          evidence: [],
        },
        special_wishes: {
          title: "Special requirements or timing notes",
          type: "Freetext",
          value: null,
          status: "missing",
          evidence: [],
        },
        meter_cabinet_photos: {
          title: "Photos of the meter cabinet",
          type: "Image",
          value: null,
          partIds: ["p1"],
          slots: { p1: [] },
          status: "missing",
          evidence: [],
        },
      },
      order: ["ownership", "interests", "special_wishes", "meter_cabinet_photos"],
      flags: [],
      overrides: {},
      stages: {},
      usage: { model_calls: 0, search_calls: 0, cache_hits: 0 },
    };

    // 1. Initialize chat session
    const startRes = await startHomeownerChat({
      visitDir,
      visitId: "visit-01",
      filled,
      channel: "sms",
      phone: "+491705555555",
    });

    assert.equal(startRes.session.status, "active");
    assert.equal(startRes.session.currentIndex, 0);
    assert.equal(startRes.session.steps.length, 4);
    assert.ok(startRes.outboundMessage.includes("Question 1 of 4"));
    assert.ok(startRes.outboundMessage.includes("Ownership"));

    // Verify session persisted to homeowner-chat.json
    const persisted = loadHomeownerChat(visitDir);
    assert.ok(persisted !== null);
    assert.equal(persisted?.status, "active");
    assert.equal(persisted?.steps.length, 4);

    // 2. Invalid text reply on Radio step triggers retry prompt and does NOT advance
    const invalidReply = await handleHomeownerTextReply({
      visitDir,
      filled,
      text: "banana",
    });

    assert.equal(invalidReply.accepted, false);
    assert.equal(invalidReply.session.currentIndex, 0);
    assert.equal(invalidReply.session.steps[0].attempts, 1);
    assert.ok(invalidReply.outboundMessage.includes("Please choose one of the available options"));

    // 3. Valid choice "1" advances to step 2 (Checkbox)
    const validRadioReply = await handleHomeownerTextReply({
      visitDir,
      filled,
      text: "1",
    });

    assert.equal(validRadioReply.accepted, true);
    assert.equal(validRadioReply.session.currentIndex, 1);
    assert.equal(validRadioReply.session.steps[0].status, "answered");
    assert.equal(validRadioReply.session.steps[0].answer, "Owner and primary residence");
    assert.equal(filled.overrides["ownership"], "Owner and primary residence");
    assert.equal(filled.items["ownership"].status, "filled");
    assert.ok(
      filled.items["ownership"].evidence.some(
        (e) => e.type === "human" && e.ref === "homeowner-chat",
      ),
    );
    assert.ok(validRadioReply.outboundMessage.includes("Question 2 of 4"));
    assert.ok(validRadioReply.outboundMessage.includes("Customer interests"));

    // 4. Checkbox answer advances to step 3 (Freetext)
    const validCheckboxReply = await handleHomeownerTextReply({
      visitDir,
      filled,
      text: "1, 2",
    });

    assert.equal(validCheckboxReply.accepted, true);
    assert.equal(validCheckboxReply.session.currentIndex, 2);
    assert.equal(validCheckboxReply.session.steps[1].status, "answered");
    assert.ok(validCheckboxReply.outboundMessage.includes("Question 3 of 4"));
    assert.ok(validCheckboxReply.outboundMessage.includes("Special requirements"));

    // 5. Freetext answer advances to step 4 (Photo)
    const validFreetextReply = await handleHomeownerTextReply({
      visitDir,
      filled,
      text: "Please avoid drilling near the front entrance.",
    });

    assert.equal(validFreetextReply.accepted, true);
    assert.equal(validFreetextReply.session.currentIndex, 3);
    assert.equal(validFreetextReply.session.steps[2].status, "answered");
    assert.equal(
      filled.overrides["special_wishes"],
      "Please avoid drilling near the front entrance.",
    );
    assert.equal(filled.items["special_wishes"].status, "filled");
    assert.ok(validFreetextReply.outboundMessage.includes("Photo 4 of 4"));
    assert.ok(validFreetextReply.outboundMessage.includes("meter cabinet"));

    // 6. Sending text when photo is required returns photo prompt
    const textOnPhotoStep = await handleHomeownerTextReply({
      visitDir,
      filled,
      text: "I do not have a photo",
    });
    assert.equal(textOnPhotoStep.accepted, false);
    assert.equal(textOnPhotoStep.session.currentIndex, 3);

    // 7. Photo with bad magic bytes is rejected
    const corruptBytes = Buffer.from("plain text not a photo");
    const badMagicReply = await handleHomeownerPhotoReply({
      visitDir,
      filled,
      filename: "cabinet.jpg",
      bytes: corruptBytes,
    });
    assert.equal(badMagicReply.accepted, false);
    assert.ok(badMagicReply.error?.includes("magic bytes"));
    assert.equal(badMagicReply.session.currentIndex, 3);

    // 8. Photo > 10 MB is rejected
    const oversizedBytes = Buffer.alloc(11 * 1024 * 1024);
    const oversizedReply = await handleHomeownerPhotoReply({
      visitDir,
      filled,
      filename: "huge.jpg",
      bytes: oversizedBytes,
    });
    assert.equal(oversizedReply.accepted, false);
    assert.ok(oversizedReply.error?.includes("10 MB"));
    assert.equal(oversizedReply.session.currentIndex, 3);

    // 9. Photo with blurred qualityIssue returns retake prompt (attempt 1)
    const validJpegBytes = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
    ]);

    const blurredReply = await handleHomeownerPhotoReply({
      visitDir,
      filled,
      filename: "cabinet.jpg",
      bytes: validJpegBytes,
      qualityIssue: "blurred",
    });
    assert.equal(blurredReply.accepted, false);
    assert.equal(blurredReply.error, "blurred");
    assert.ok(blurredReply.outboundMessage.includes("blurred. Please retake"));
    assert.equal(blurredReply.session.currentIndex, 3);

    // 10. Photo with dark qualityIssue returns retake prompt (attempt 2)
    const darkReply = await handleHomeownerPhotoReply({
      visitDir,
      filled,
      filename: "cabinet.jpg",
      bytes: validJpegBytes,
      qualityIssue: "dark",
    });
    assert.equal(darkReply.accepted, false);
    assert.equal(darkReply.error, "dark");
    assert.ok(darkReply.outboundMessage.includes("too dark. Please retake"));
    assert.equal(darkReply.session.currentIndex, 3);

    // 11. Attempt 3 accepts photo even if blurred, writes photo to disk, and completes chat!
    const thirdAttemptReply = await handleHomeownerPhotoReply({
      visitDir,
      filled,
      filename: "cabinet.jpg",
      bytes: validJpegBytes,
      qualityIssue: "blurred",
    });
    assert.equal(thirdAttemptReply.accepted, true);
    assert.equal(thirdAttemptReply.session.currentIndex, 4);
    assert.equal(thirdAttemptReply.session.status, "done");
    assert.ok(thirdAttemptReply.outboundMessage.includes("Thank you! All questions"));

    // Check disk photo and slotOverrides
    const photoOnDisk = readFileSync(join(visitDir, "photos", "cabinet.jpg"));
    assert.equal(photoOnDisk.length, validJpegBytes.length);
    assert.equal(filled.slotOverrides?.["cabinet.jpg"], "meter_cabinet_photos:p1");
    assert.equal(filled.items["meter_cabinet_photos"].status, "filled");
    assert.ok(
      filled.items["meter_cabinet_photos"].evidence.some(
        (e) => e.type === "photo" && e.ref === "cabinet.jpg",
      ),
    );
    assert.ok(
      filled.items["meter_cabinet_photos"].evidence.some(
        (e) => e.type === "human" && e.ref === "homeowner-chat",
      ),
    );

    // 12. Subsequent reply after chat is complete returns completion notice
    const afterDone = await handleHomeownerTextReply({
      visitDir,
      filled,
      text: "Hello again",
    });
    assert.equal(afterDone.accepted, true);
    assert.ok(afterDone.outboundMessage.includes("already complete"));
  });
});
