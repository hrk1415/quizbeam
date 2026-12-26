/** Client-side access to Quizbeam's Primus zkTLS API. */

export interface Topic {
  slug: string;
  title: string;
}

export const TOPICS: Topic[] = [
  { slug: "octopus", title: "Octopus" },
  { slug: "honey-bee", title: "Honey bee" },
  { slug: "great-barrier-reef", title: "Great Barrier Reef" },
  { slug: "mona-lisa", title: "Mona Lisa" },
  { slug: "jupiter", title: "Jupiter" },
  { slug: "coffee", title: "Coffee" },
  { slug: "lightning", title: "Lightning" },
  { slug: "machu-picchu", title: "Machu Picchu" },
  { slug: "sahara", title: "Sahara" },
  { slug: "sushi", title: "Sushi" },
  { slug: "colosseum", title: "Colosseum" },
  { slug: "moon", title: "Moon" },
  { slug: "ada-lovelace", title: "Ada Lovelace" },
  { slug: "galapagos-islands", title: "Galápagos Islands" },
  { slug: "tsunami", title: "Tsunami" },
  { slug: "piano", title: "Piano" },
  { slug: "eiffel-tower", title: "Eiffel Tower" },
  { slug: "bicycle", title: "Bicycle" },
  { slug: "volcano", title: "Volcano" },
  { slug: "penguin", title: "Penguin" },
  { slug: "chocolate", title: "Chocolate" },
  { slug: "mount-everest", title: "Mount Everest" },
  { slug: "vincent-van-gogh", title: "Vincent van Gogh" },
  { slug: "amazon-rainforest", title: "Amazon rainforest" },
];

export interface PrimusStatus {
  scope: string;
  networkConfigured: boolean;
  strict: boolean;
  algoMode: "auto" | "native" | "wasm";
  localAttestorAddress: string;
  padoAddress: string;
  padoTestAddress: string;
  fallbackReason: string | null;
}

export interface QuizQuestion {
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
  attestation: {
    data: string;
    timestamp: number;
    signatures: string[];
    request: { url: string; method: string };
    additionParams: string;
  };
  verification: { valid: boolean; signer?: string | null };
  mode: "primus-network" | "local";
  modeLabel: string;
  attestorAddress: string;
  fallbackReason: string | null;
  cachedAt: string;
}

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(pathname: string): Promise<T> {
  const response = await fetch(pathname, { headers: { Accept: "application/json" } });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // handled below
  }
  if (!response.ok) {
    const record = (body && typeof body === "object" ? body : {}) as {
      error?: { code?: string; message?: string };
    };
    throw new ApiError(
      response.status,
      record.error?.code ?? "request_failed",
      record.error?.message ?? `Request failed with HTTP ${response.status}`,
    );
  }
  return body as T;
}

export function fetchPrimusStatus(): Promise<PrimusStatus> {
  return requestJson<PrimusStatus>("/api/primus/status");
}

export function fetchQuestion(topic?: string, fresh = false): Promise<QuizQuestion> {
  const query = new URLSearchParams();
  if (topic) query.set("topic", topic);
  if (fresh) query.set("fresh", "1");
  const suffix = query.toString();
  return requestJson<QuizQuestion>(`/api/primus/question${suffix ? `?${suffix}` : ""}`);
}
