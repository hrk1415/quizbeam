import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  DAY_MS,
  TOPICS,
  buildOptions,
  createPrimusServer,
  findTopic,
  hashString,
  maskTitle,
  topicForDay,
  type QuestionPayload,
  type Topic,
} from "../server/api";
import { PrimusService } from "../server/primus";

const FIXED_NOW = 1_767_268_800_000;
let clock = FIXED_NOW;
const now = () => clock;
const HITS = { count: 0 };

let fixture: Server;
let fixtureUrl: string;
let primus: PrimusService;
let api: Server;
let apiUrl: string;

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function shutdown(server: Server): Promise<void> {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function get(pathname: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${apiUrl}${pathname}`, { headers: { accept: "application/json" } });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

function findTopicByTitle(title: string): Topic | undefined {
  return TOPICS.find((topic) => topic.title.toLowerCase() === title.toLowerCase());
}

beforeAll(async () => {
  fixture = createServer((req, res) => {
    HITS.count += 1;
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const match = url.pathname.match(/^\/summary\/(.+)$/);
    const decoded = match ? decodeURIComponent(match[1]).replace(/_/g, " ") : "";
    const topic = findTopicByTitle(decoded);
    if (!topic) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "https://mediawiki.org/wiki/HyperSwitch/errors/not_found" }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        type: "standard",
        title: topic.title,
        extract: `${topic.title} is the hidden subject of this attested excerpt. Many people study ${topic.title.toLowerCase()} closely.`,
      }),
    );
  });
  fixtureUrl = await listen(fixture);
  primus = new PrimusService({ scope: "quizbeam-test", now });
  api = createPrimusServer({
    primus,
    summaryUrl: (title) => `${fixtureUrl}/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`,
    now,
  });
  apiUrl = await listen(api);
});

afterAll(async () => {
  await shutdown(api);
  await shutdown(fixture);
  await primus.close();
});

describe("quizbeam helpers", () => {
  it("keeps a unique curated topic list", () => {
    expect(TOPICS).toHaveLength(24);
    expect(new Set(TOPICS.map((topic) => topic.slug)).size).toBe(24);
    expect(findTopic("octopus")?.title).toBe("Octopus");
    expect(findTopic("galapagos-islands")?.title).toBe("Galápagos Islands");
    expect(findTopic("vincent-van-gogh")?.title).toBe("Vincent van Gogh");
    expect(findTopic("nope")).toBeUndefined();
  });

  it("rotates the daily topic by UTC day", () => {
    const first = topicForDay(0);
    expect(first.index).toBe(0);
    expect(first.topic.slug).toBe("octopus");
    expect(topicForDay(DAY_MS - 1).index).toBe(0);
    expect(topicForDay(DAY_MS).index).toBe(1);
    expect(topicForDay(DAY_MS).topic.title).toBe("Honey bee");
    expect(topicForDay(-DAY_MS).index).toBe(TOPICS.length - 1);
    expect(topicForDay(FIXED_NOW).topic).toEqual(TOPICS[Math.floor(FIXED_NOW / DAY_MS) % TOPICS.length]);
  });

  it("masks every whole-word mention of the answer", () => {
    const masked = maskTitle("The Octopus lives here. An octopus hides; Octopuses too.", "Octopus");
    expect(masked.toLowerCase()).not.toMatch(/\boctopus\b/);
    expect(masked).toContain("███████ lives here");
    expect(masked).toContain("███████ hides");
    expect(masked).toContain("Octopuses");
    expect(maskTitle("C++ is a language", "C++")).toBe("████ is a language");
    expect(maskTitle("No match here", "Volcano")).toBe("No match here");
  });

  it("builds deterministic, unique four-option sets", () => {
    const a = buildOptions("Octopus", "2026-01-01|Octopus");
    const b = buildOptions("Octopus", "2026-01-01|Octopus");
    expect(a).toEqual(b);
    expect(a).toHaveLength(4);
    expect(new Set(a).size).toBe(4);
    expect(a).toContain("Octopus");
    for (const option of a) {
      expect(TOPICS.some((topic) => topic.title === option)).toBe(true);
    }
    const c = buildOptions("Octopus", "2026-01-02|Octopus");
    expect(c).toHaveLength(4);
    expect(c).toContain("Octopus");
    expect(hashString("abc")).toBe(hashString("abc"));
    expect(hashString("abc")).not.toBe(hashString("abd"));
  });
});

describe("GET /api/primus/question", () => {
  it("serves the daily question with an attested excerpt", async () => {
    HITS.count = 0;
    const daily = topicForDay(FIXED_NOW).topic;
    const res = await get("/api/primus/question");
    expect(res.status).toBe(200);
    const body = res.body as QuestionPayload & {
      attestation: { data: string; signatures: string[]; request: { url: string; method: string } };
      verification: { valid: boolean; signer: string | null; signerKind: string };
    };
    expect(body.ok).toBe(true);
    expect(body.answer).toBe(daily.title);
    expect(body.topic).toBe(daily.slug);
    expect(body.isDaily).toBe(true);
    expect(body.date).toBe(new Date(FIXED_NOW).toISOString().slice(0, 10));
    expect(body.options).toHaveLength(4);
    expect(body.options).toContain(daily.title);
    expect(body.maskedExtract.toLowerCase()).not.toContain(daily.title.toLowerCase());
    expect(body.maskedExtract).toContain("█");
    expect(body.sourceUrl).toContain("en.wikipedia.org/wiki/");
    expect(body.mode).toBe("local");
    expect(body.verification.valid).toBe(true);
    expect(body.verification.signerKind).toBe("local");
    expect(body.verification.signer).toBe(body.attestorAddress);
    expect(body.attestation.request.url).toBe(
      `${fixtureUrl}/summary/${encodeURIComponent(daily.title.replace(/ /g, "_"))}`,
    );
    expect(body.attestation.signatures[0]).toMatch(/^0x[0-9a-f]{130}$/i);
    const signed = JSON.parse(body.attestation.data) as Record<string, unknown>;
    expect(signed.title).toBe(daily.title);
    expect(String(signed.extract)).toContain(daily.title);
    expect(signed.pageType).toBe("standard");
    expect(primus.verify(body.attestation as never).valid).toBe(true);
    expect(HITS.count).toBe(1);
  });

  it("serves curated practice topics and caches repeated requests", async () => {
    HITS.count = 0;
    const first = (await get("/api/primus/question?topic=sushi")).body as QuestionPayload;
    expect(first.answer).toBe("Sushi");
    expect(first.isDaily).toBe(false);
    expect(first.options).toContain("Sushi");
    expect((first.verification as { valid: boolean }).valid).toBe(true);
    expect(first.maskedExtract.toLowerCase()).not.toContain("sushi");

    const second = (await get("/api/primus/question?topic=sushi")).body as QuestionPayload;
    expect(HITS.count).toBe(1);
    expect(JSON.stringify(second.attestation)).toBe(JSON.stringify(first.attestation));

    clock += 1000;
    const fresh = (await get("/api/primus/question?topic=sushi&fresh=1")).body as QuestionPayload;
    expect(HITS.count).toBe(2);
    expect(JSON.stringify(fresh.attestation)).not.toBe(JSON.stringify(first.attestation));
  });

  it("handles non-ASCII titles such as Galápagos Islands", async () => {
    const body = (await get("/api/primus/question?topic=galapagos-islands")).body as QuestionPayload;
    expect(body.answer).toBe("Galápagos Islands");
    expect(body.maskedExtract).not.toContain("Galápagos");
    expect(body.options).toContain("Galápagos Islands");
    expect((body.verification as { valid: boolean }).valid).toBe(true);
  });

  it("rejects unknown topics without calling the upstream", async () => {
    HITS.count = 0;
    const res = await get("/api/primus/question?topic=atlantis");
    expect(res.status).toBe(404);
    expect((res.body as { error: { code: string } }).error.code).toBe("unknown_topic");
    expect(HITS.count).toBe(0);
  });

  it("rejects wrong methods and unknown endpoints", async () => {
    const post = await fetch(`${apiUrl}/api/primus/question`, { method: "POST" });
    expect(post.status).toBe(405);
    const unknown = await get("/api/nope");
    expect(unknown.status).toBe(404);
    expect((unknown.body as { error: { code: string } }).error.code).toBe("not_found");
  });
});
