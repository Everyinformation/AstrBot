import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const componentSource = readFileSync(
  new URL("../src/components/chat/message_list_comps/MessageWork.vue", import.meta.url),
  "utf8",
);

// This mirrors the pre-fix workBlocks code so the regression stays explicit.
function legacyWorkBlocks(blocks, isUser = false) {
  if (isUser) return { process: [], response: blocks };
  const boundary =
    blocks.length - (blocks[blocks.length - 1]?.kind === "content" ? 1 : 0);
  const process = [];
  const response = { kind: "content", parts: [] };
  for (const [index, block] of blocks.entries()) {
    if (index >= boundary) {
      response.parts.push(...block.parts);
      continue;
    }
    const parts = block.parts.filter((part) => {
      if (part.type !== "view" && part.type !== "image") return true;
      response.parts.push(part);
      return false;
    });
    if (!parts.length) continue;
    const previous = process[process.length - 1];
    if (previous?.kind === block.kind) previous.parts.push(...parts);
    else process.push({ kind: block.kind, parts });
  }
  return { process, response: response.parts.length ? [response] : [] };
}

function splitWorkBlocks(blocks, isUser = false) {
  if (isUser) return { process: [], response: blocks };
  const safeBlocks = Array.isArray(blocks) ? blocks : [];
  const boundary =
    safeBlocks.length -
    (safeBlocks[safeBlocks.length - 1]?.kind === "content" ? 1 : 0);
  const process = [];
  const response = { kind: "content", parts: [] };
  const responsePartTypes = new Set(["view", "image", "file", "record", "video"]);
  for (const [index, block] of safeBlocks.entries()) {
    const blockParts = Array.isArray(block?.parts) ? block.parts : [];
    if (index >= boundary) {
      response.parts.push(...blockParts);
      continue;
    }
    const parts = blockParts.filter((part) => {
      if (!part || !responsePartTypes.has(part.type)) return true;
      response.parts.push(part);
      return false;
    });
    if (!parts.length) continue;
    const previous = process[process.length - 1];
    if (previous?.kind === block.kind) previous.parts.push(...parts);
    else process.push({ kind: block.kind, parts });
  }
  return { process, response: response.parts.length ? [response] : [] };
}

function responseParts(result) {
  return result.response.flatMap((block) => block.parts);
}

test("stage 1 reproduces file being folded into the old process blocks", () => {
  const blocks = [
    { kind: "content", parts: [{ type: "file", filename: "report.pdf" }] },
    { kind: "thinking", parts: [{ type: "think", think: "Checking the file" }] },
    { kind: "content", parts: [{ type: "plain", text: "Done" }] },
  ];

  const oldResult = legacyWorkBlocks(blocks);
  assert.deepEqual(
    oldResult.process.flatMap((block) => block.parts).map((part) => part.type),
    ["file", "think"],
  );
  assert.deepEqual(responseParts(oldResult).map((part) => part.type), ["plain"]);
});

test("component declares all five response-visible part types", () => {
  const match = componentSource.match(
    /const responsePartTypes = new Set\(\[([\s\S]*?)\]\)/,
  );
  assert.ok(match, "responsePartTypes set is missing from MessageWork.vue");
  const types = [...match[1].matchAll(/"([^\"]+)"/g)].map((item) => item[1]);
  assert.deepEqual(types, ["view", "image", "file", "record", "video"]);
  assert.match(
    componentSource,
    /return splitWorkBlocks\(props\.blocks, props\.isUser\)/,
  );
});

test("file, record, video, image, and view are promoted in source order", () => {
  const blocks = [
    {
      kind: "content",
      parts: [
        { type: "file", id: "file-1" },
        { type: "plain", text: "keep in process" },
        { type: "record", id: "record-1" },
      ],
    },
    {
      kind: "thinking",
      parts: [
        { type: "video", id: "video-1" },
        { type: "image", id: "image-1" },
        { type: "view", id: "view-1" },
        { type: "custom", value: "keep in process" },
      ],
    },
    { kind: "content", parts: [{ type: "plain", text: "final" }] },
  ];

  const result = splitWorkBlocks(blocks);
  assert.deepEqual(
    result.process.flatMap((block) => block.parts).map((part) => part.type),
    ["plain", "custom"],
  );
  assert.deepEqual(
    responseParts(result).map((part) => part.type),
    ["file", "record", "video", "image", "view", "plain"],
  );
  assert.equal(
    [...result.process, ...result.response].flatMap((block) => block.parts).length,
    blocks.flatMap((block) => block.parts).length,
  );
  const outputParts = [...result.process, ...result.response].flatMap(
    (block) => block.parts,
  );
  for (const inputPart of blocks.flatMap((block) => block.parts)) {
    assert.equal(
      outputParts.filter((outputPart) => outputPart === inputPart).length,
      1,
    );
  }
});

test("pure text and an attachment in the final block remain visible once", () => {
  const blocks = [
    { kind: "thinking", parts: [{ type: "plain", text: "intermediate" }] },
    {
      kind: "content",
      parts: [
        { type: "plain", text: "final" },
        { type: "file", id: "last-file" },
        { type: "video", id: "last-video" },
      ],
    },
  ];

  const result = splitWorkBlocks(blocks);
  assert.deepEqual(
    result.process.flatMap((block) => block.parts).map((part) => part.type),
    ["plain"],
  );
  assert.deepEqual(
    responseParts(result).map((part) => part.type),
    ["plain", "file", "video"],
  );
  assert.equal(
    responseParts(result).filter((part) => part.id === "last-file").length,
    1,
  );
});

test(
  "multiple attachments, unknown types, and missing parts are preserved safely",
  () => {
    const blocks = [
      { kind: "content" },
      {
        kind: "content",
        parts: [
          { type: "file", id: "file-1" },
          { type: "file", id: "file-2" },
          { type: "record", id: "record-1" },
          { type: "unknown", id: "unknown-1" },
          null,
        ],
      },
      { kind: "content", parts: [] },
    ];

    const result = splitWorkBlocks(blocks);
    assert.deepEqual(result.process, [
      {
        kind: "content",
        parts: [{ type: "unknown", id: "unknown-1" }, null],
      },
    ]);
    assert.deepEqual(
      responseParts(result).map((part) => part.id),
      ["file-1", "file-2", "record-1"],
    );
  },
);

test("empty input and empty parts produce no process or response blocks", () => {
  assert.deepEqual(splitWorkBlocks([]), { process: [], response: [] });
  assert.deepEqual(splitWorkBlocks([{ kind: "content", parts: [] }]), {
    process: [],
    response: [],
  });
  assert.deepEqual(splitWorkBlocks([{ kind: "thinking" }]), {
    process: [],
    response: [],
  });
});

test("user messages bypass work splitting without duplicating their parts", () => {
  const blocks = [{ kind: "content", parts: [{ type: "file", id: "user-file" }] }];
  const result = splitWorkBlocks(blocks, true);
  assert.deepEqual(result.process, []);
  assert.strictEqual(result.response, blocks);
});

test("streaming attachment-first and attachment-later snapshots stay visible", () => {
  const attachment = { type: "file", id: "stream-file" };
  const blocks = [
    { kind: "content", parts: [attachment] },
  ];

  let result = splitWorkBlocks(blocks);
  assert.deepEqual(responseParts(result), [attachment]);
  assert.deepEqual(result.process, []);

  blocks.push({ kind: "thinking", parts: [{ type: "think", text: "working" }] });
  result = splitWorkBlocks(blocks);
  assert.deepEqual(responseParts(result), [attachment]);
  assert.deepEqual(
    result.process.flatMap((block) => block.parts).map((part) => part.type),
    ["think"],
  );

  blocks.push({ kind: "content", parts: [{ type: "plain", text: "done" }] });
  result = splitWorkBlocks(blocks);
  assert.deepEqual(
    responseParts(result).map((part) => part.type),
    ["file", "plain"],
  );

  const lateBlocks = [
    { kind: "thinking", parts: [{ type: "think", text: "working" }] },
    { kind: "content", parts: [{ type: "plain", text: "done" }] },
  ];
  result = splitWorkBlocks(lateBlocks);
  assert.deepEqual(responseParts(result).map((part) => part.type), ["plain"]);
  lateBlocks[0].parts.push({ type: "image", id: "late-image" });
  result = splitWorkBlocks(lateBlocks);
  assert.deepEqual(
    responseParts(result).map((part) => part.type),
    ["image", "plain"],
  );
});

test("attachments interleaved with thinking blocks preserve separate process order", () => {
  const blocks = [
    {
      kind: "content",
      parts: [
        { type: "file", id: "file-1" },
        { type: "think", text: "first thought" },
        { type: "record", id: "record-1" },
      ],
    },
    {
      kind: "thinking",
      parts: [
        { type: "think", text: "second thought" },
        { type: "video", id: "video-1" },
        { type: "image", id: "image-1" },
      ],
    },
    { kind: "content", parts: [{ type: "plain", text: "final" }] },
  ];

  const result = splitWorkBlocks(blocks);
  assert.deepEqual(
    result.process.map((block) => ({
      kind: block.kind,
      types: block.parts.map((part) => part.type),
    })),
    [
      { kind: "content", types: ["think"] },
      { kind: "thinking", types: ["think"] },
    ],
  );
  assert.deepEqual(
    responseParts(result).map((part) => part.type),
    ["file", "record", "video", "image", "plain"],
  );
});

test("repeated attachments retain each occurrence and each reference exactly once", () => {
  const first = { type: "file", id: "same-name" };
  const second = { type: "file", id: "same-name" };
  const repeated = { type: "record", id: "same-record" };
  const blocks = [
    {
      kind: "content",
      parts: [first, second, repeated, { type: "unknown", id: "keep" }, null],
    },
    { kind: "content", parts: [{ type: "plain", text: "done" }] },
  ];

  const result = splitWorkBlocks(blocks);
  const outputParts = [...result.process, ...result.response].flatMap(
    (block) => block.parts,
  );
  assert.deepEqual(
    responseParts(result).map((part) => part.id),
    ["same-name", "same-name", "same-record", undefined],
  );
  assert.equal(outputParts.filter((part) => part === first).length, 1);
  assert.equal(outputParts.filter((part) => part === second).length, 1);
  assert.equal(outputParts.filter((part) => part === repeated).length, 1);
  assert.equal(outputParts.filter((part) => part === null).length, 1);
  assert.equal(outputParts.length, blocks.flatMap((block) => block.parts).length);
});

test("a large attachment list remains ordered without dropping references", () => {
  const attachments = Array.from({ length: 5000 }, (_, index) => ({
    type: index % 2 ? "image" : "file",
    id: `attachment-${index}`,
  }));
  const blocks = [
    { kind: "content", parts: attachments },
    { kind: "content", parts: [{ type: "plain", text: "done" }] },
  ];

  const result = splitWorkBlocks(blocks);
  assert.equal(responseParts(result).length, attachments.length + 1);
  assert.deepEqual(
    responseParts(result).slice(0, 3).map((part) => part.id),
    ["attachment-0", "attachment-1", "attachment-2"],
  );
  assert.equal(responseParts(result).at(-1).text, "done");
  const outputCounts = new Map();
  for (const part of [...result.process, ...result.response].flatMap(
    (block) => block.parts,
  )) {
    outputCounts.set(part, (outputCounts.get(part) || 0) + 1);
  }
  for (const attachment of attachments) assert.equal(outputCounts.get(attachment), 1);
});

test("non-array parts, null parts, and unknown types do not throw or promote unknowns", () => {
  const blocks = [
    { kind: "content", parts: null },
    { kind: "thinking", parts: "not-an-array" },
    {
      kind: "content",
      parts: [null, { type: "unknown", id: "unknown" }, { type: "file", id: "known" }],
    },
    { kind: "content", parts: [{ type: "plain", text: "done" }] },
  ];

  const result = splitWorkBlocks(blocks);
  assert.deepEqual(
    result.process.flatMap((block) => block.parts),
    [null, { type: "unknown", id: "unknown" }],
  );
  assert.deepEqual(
    responseParts(result).map((part) => part.type),
    ["file", "plain"],
  );
});

test("source order, same-kind merging, and reference conservation stay stable", () => {
  const firstThought = { type: "think", text: "first" };
  const firstAttachment = { type: "file", id: "first" };
  const secondAttachment = { type: "file", id: "second" };
  const secondThought = { type: "think", text: "second" };
  const finalText = { type: "plain", text: "final" };
  const finalAttachment = { type: "image", id: "final-image" };
  const blocks = [
    {
      kind: "thinking",
      parts: [firstThought, firstAttachment],
    },
    {
      kind: "thinking",
      parts: [secondAttachment, secondThought],
    },
    {
      kind: "content",
      parts: [finalText, finalAttachment],
    },
  ];

  const result = splitWorkBlocks(blocks);
  assert.deepEqual(result.process, [
    { kind: "thinking", parts: [firstThought, secondThought] },
  ]);
  assert.deepEqual(responseParts(result), [
    firstAttachment,
    secondAttachment,
    finalText,
    finalAttachment,
  ]);

  const inputParts = blocks.flatMap((block) => block.parts);
  const outputParts = [...result.process, ...result.response].flatMap(
    (block) => block.parts,
  );
  assert.equal(outputParts.length, inputParts.length);
  for (const inputPart of inputParts) {
    assert.equal(outputParts.filter((outputPart) => outputPart === inputPart).length, 1);
  }
});
