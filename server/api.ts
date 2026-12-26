/** Pure Node.js HTTP handler for Quizbeam's Primus zkTLS API. Mounted on `/api`.
 *
 * Endpoints:
 *   GET /api/primus/status                    -> attestor mode & configuration
 *   GET /api/primus/question?topic=<slug>&fresh=1 -> attested Wikipedia trivia question
 */
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  AttestorError,
  createPrimusServiceFromEnv,
  PrimusService,
  type AttestOutcome,
} from "./primus";

export interface Topic {
  slug: string;
  title: string;
}

function toSlug(title: string): string {
  return title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const TOPIC_TITLES = [
  "Octopus",
  "Honey bee",
  "Great Barrier Reef",
  "Mona Lisa",
  "Jupiter",
  "Coffee",
  "Lightning",
  "Machu Picchu",
  "Sahara",
  "Sushi",
  "Colosseum",
  "Moon",
  "Ada Lovelace",
  "Galápagos Islands",
  "Tsunami",
  "Piano",
  "Eiffel Tower",
  "Bicycle",
  "Volcano",
  "Penguin",
  "Chocolate",
  "Mount Everest",
  "Vincent van Gogh",
  "Amazon rainforest",
];

export const TOPICS: Topic[] = TOPIC_TITLES.map((title) => ({ slug: toSlug(title), title }));

export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const DAY_MS = 86_400_000;

export function findTopic(slug: string): Topic | undefined {
  const normalized = slug.trim().toLowerCase();
  return TOPICS.find((topic) => topic.slug === normalized);
}

/** The daily topic rotates through the curated set by UTC day. */
export function topicForDay(nowMs: number): { index: number; topic: Topic } {
  const day = Math.floor(nowMs / DAY_MS);
  const index = ((day % TOPICS.length) + TOPICS.length) % TOPICS.length;
  return { index, topic: TOPICS[index] };
}

export function wikiSummaryUrl(title: string): string {
  const path = encodeURIComponent(title).replace(/%20/g, "_");
  return `https://en.wikipedia.org/api/rest_v1/page/summary/${path}`;
}

export function wikiPageUrl(title: string): string {
  return `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;
}

/** Replace every whole-word mention of the answer inside the extract. */
export function maskTitle(extract: string, title: string): string {
  const escaped = title
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "\\s+");
  if (!escaped) return extract;
  const blank = "█".repeat(Math.min(12, Math.max(4, title.replace(/\s/g, "").length)));
  const prefix = /^[A-Za-z0-9]/.test(title) ? "\\b" : "";
  const suffix = /[A-Za-z0-9]$/.test(title) ? "\\b" : "";
  const pattern = new RegExp(`${prefix}${escaped}${suffix}`, "gi");
  return extract.replace(pattern, blank);
}

export function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic four-option multiple choice (answer + three decoys). */
export function buildOptions(answer: string, seedText: string): string[] {
  const random = mulberry32(hashString(seedText));
  const decoys = TOPICS.filter((topic) => topic.title !== answer).map((topic) => topic.title);
  for (let i = decoys.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [decoys[i], decoys[j]] = [decoys[j], decoys[i]];
  }
  const options = [answer, ...decoys.slice(0, 3)];
  for (let i = options.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [options[i], options[j]] = [options[j], options[i]];
  }
  return options;
}

export interface QuestionPayload {
  ok: true;
  date: string;
  topic: string;
  topicIndex: number;
  topicCount: number;
  isDaily: boolean;
  answer: string;
  maskedExtract: string;
  extractLength: number;
  options: string[];
  sourceUrl: string;
  attestation: unknown;
  verification: unknown;
  mode: "primus-network" | "local";
  modeLabel: string;
  attestorAddress: string;
  fallbackReason: string | null;
  cachedAt: string;
}

export interface PrimusApiHandlerOptions {
  primus?: PrimusService;
  /** Override the per-title upstream URL (tests point this at a loopback fixture). */
  summaryUrl?: (title: string) => string;
  now?: () => number;
  ttlMs?: number;
}

export interface PrimusApiHandler {
  (req: IncomingMessage, res: ServerResponse): Promise<void>;
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(payload, "utf8")),
    "cache-control": "no-store",
  });
  res.end(payload);
}

export function createPrimusApiHandler(options: PrimusApiHandlerOptions = {}): PrimusApiHandler {
  const primus = options.primus ?? createPrimusServiceFromEnv("quizbeam");
  const summaryUrl = options.summaryUrl ?? wikiSummaryUrl;
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? CACHE_TTL_MS;
  const cache = new Map<string, { expiresAt: number; payload: QuestionPayload }>();

  async function buildQuestion(topic: Topic, dayMs: number, fresh: boolean): Promise<QuestionPayload> {
    const date = new Date(dayMs).toISOString().slice(0, 10);
    const cached = cache.get(topic.slug);
    if (!fresh && cached && cached.expiresAt > now() && cached.payload.date === date) {
      return cached.payload;
    }

    const outcome: AttestOutcome = await primus.attest({
      request: {
        url: summaryUrl(topic.title),
        method: "GET",
        headers: {
          accept: "application/json",
          "user-agent": "Quizbeam/1.0 (Primus zkTLS demo; https://primuslabs.xyz)",
        },
      },
      resolves: [
        { keyName: "title", parseType: "json", parsePath: "$.title" },
        { keyName: "extract", parseType: "json", parsePath: "$.extract" },
        { keyName: "pageType", parseType: "json", parsePath: "$.type" },
      ],
      conditions: [[{ field: "extract", op: "!=", value: "" }]],
      recipient: "0x00000000000000000000000000000000000000aa",
      additionParams: { app: "quizbeam", purpose: "wiki-trivia", date },
    });

    const parsed = (() => {
      try {
        return JSON.parse(String(outcome.attestation.data ?? "{}")) as Record<string, unknown>;
      } catch {
        return {} as Record<string, unknown>;
      }
    })();

    const answer = String(parsed.title ?? topic.title);
    const extract = String(parsed.extract ?? "");
    const topicIndex = TOPICS.findIndex((item) => item.slug === topic.slug);
    const daily = topicForDay(dayMs);

    const payload: QuestionPayload = {
      ok: true,
      date,
      topic: topic.slug,
      topicIndex: topicIndex < 0 ? 0 : topicIndex,
      topicCount: TOPICS.length,
      isDaily: daily.topic.slug === topic.slug,
      answer,
      maskedExtract: maskTitle(extract, answer),
      extractLength: extract.length,
      options: buildOptions(answer, `${date}|${answer}`),
      sourceUrl: wikiPageUrl(answer),
      attestation: outcome.attestation,
      verification: outcome.verification,
      mode: outcome.mode,
      modeLabel: outcome.modeLabel,
      attestorAddress: outcome.attestorAddress,
      fallbackReason: outcome.fallbackReason,
      cachedAt: new Date(now()).toISOString(),
    };
    cache.set(topic.slug, { expiresAt: now() + ttlMs, payload });
    return payload;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname;

    if (pathname === "/api/primus/status") {
      if (req.method !== "GET") {
        sendJson(res, 405, { error: { code: "method_not_allowed", message: "Use GET." } });
        return;
      }
      sendJson(res, 200, primus.status());
      return;
    }

    if (pathname === "/api/primus/question") {
      if (req.method !== "GET") {
        sendJson(res, 405, { error: { code: "method_not_allowed", message: "Use GET." } });
        return;
      }
      const dayMs = now();
      const requested = url.searchParams.get("topic");
      let topic: Topic | undefined;
      if (!requested || requested === "daily") {
        topic = topicForDay(dayMs).topic;
      } else {
        topic = findTopic(requested);
      }
      if (!topic) {
        sendJson(res, 404, {
          error: { code: "unknown_topic", message: "Quizbeam does not have that topic on its list." },
        });
        return;
      }
      try {
        const fresh = url.searchParams.get("fresh") === "1";
        sendJson(res, 200, await buildQuestion(topic, dayMs, fresh));
      } catch (error) {
        if (error instanceof AttestorError && error.code === "upstream_not_found") {
          sendJson(res, 404, {
            error: { code: "topic_not_found", message: "Wikipedia has no summary for that topic." },
          });
          return;
        }
        sendJson(res, 502, {
          error: {
            code: error instanceof AttestorError ? error.code : "attestation_failed",
            message:
              error instanceof Error ? error.message : "The question could not be attested.",
          },
        });
      }
      return;
    }

    if (pathname === "/api/primus/agent-factcheck") {
      if (req.method !== "GET") {
        sendJson(res, 405, { error: { code: "method_not_allowed", message: "Use GET." } });
        return;
      }
      const dayMs = now();
      const requested = url.searchParams.get("topic");
      const topic = !requested || requested === "daily" ? topicForDay(dayMs).topic : findTopic(requested);
      if (!topic) {
        sendJson(res, 404, {
          error: { code: "unknown_topic", message: "Quizbeam does not have that topic on its list." },
        });
        return;
      }
      try {
        const fresh = url.searchParams.get("fresh") === "1";
        const q = await buildQuestion(topic, dayMs, fresh);
        const factClaim = {
          topic: q.topic,
          answer: q.answer,
          maskedExtract: q.maskedExtract,
          options: q.options,
        };
        const contentHash = createHash("sha256")
          .update(JSON.stringify(factClaim))
          .digest("hex");
        sendJson(res, 200, {
          ok: true,
          agentProtocol: "primus-zktls-agent-v1",
          attMode: primus.attMode,
          sourceUrl: q.sourceUrl,
          contentHash: `0x${contentHash}`,
          claim: factClaim,
          attestation: q.attestation,
          verification: q.verification,
        });
      } catch (error) {
        sendJson(res, 502, {
          error: {
            code: error instanceof AttestorError ? error.code : "attestation_failed",
            message: error instanceof Error ? error.message : "Could not build fact-check proof.",
          },
        });
      }
      return;
    }

    sendJson(res, 404, { error: { code: "not_found", message: "Unknown Primus API endpoint." } });
  }

  return Object.assign(handle, {
    close: async () => {
      await primus.close();
    },
  });
}

export function createPrimusServer(options: PrimusApiHandlerOptions = {}): ReturnType<typeof createServer> {
  const handle = createPrimusApiHandler(options);
  return createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.writableEnded) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "internal_error", message: "Internal server error." } }));
      }
    });
  });
}
