import { createHash } from "node:crypto";
import { Connection, Database } from "@ladybugdb/core";

const model = "text-embedding-3-small";
const dimensions = 1536;
type Embed = (texts: string[]) => Promise<number[][]>;
type TakeawayEmbedding = {
  embedding: number[];
  embeddingModel: string;
  embeddingTextHash: string;
};
type Parameters = Record<string, string | string[] | number[]>;

async function withConnection<T>(
  dbPath: string,
  readOnly: boolean,
  run: (connection: Connection) => Promise<T>,
): Promise<T> {
  const db = new Database(dbPath, 0, true, readOnly);
  const connection = new Connection(db);
  try {
    return await run(connection);
  } finally {
    try {
      await connection.close();
    } finally {
      await db.close();
    }
  }
}

async function rows(
  connection: Connection,
  cypher: string,
  params: Parameters,
) {
  const statement = await connection.prepare(cypher);
  const result = await connection.execute(statement, params);
  if (Array.isArray(result)) {
    for (const rowset of result) rowset.close();
    throw new Error("Expected a single query result.");
  }
  try {
    return await result.getAll();
  } finally {
    result.close();
  }
}

function hashText(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

function isVector(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === dimensions &&
    Array.from(value).every(
      (number) => Number.isFinite(number) && Math.fround(number) === number,
    ) &&
    value.some((number) => number !== 0)
  );
}

function isCurrent(row: Record<string, unknown>, hash: string) {
  return row.model === model && row.hash === hash && isVector(row.embedding);
}

export function validateTakeawayEmbedding(
  text: string,
  record: unknown,
): TakeawayEmbedding {
  const candidate = record as Partial<TakeawayEmbedding> | null | undefined;
  if (
    candidate?.embeddingModel !== model ||
    candidate.embeddingTextHash !== hashText(text) ||
    !isVector(candidate.embedding)
  ) {
    throw new Error(
      "Invalid takeaway embedding: expected a matching model, text hash and nonzero float32 vector.",
    );
  }
  return {
    embedding: candidate.embedding,
    embeddingModel: candidate.embeddingModel,
    embeddingTextHash: candidate.embeddingTextHash,
  };
}

async function embedWithOpenAI(input: string[]): Promise<number[][]> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("Set OPENAI_API_KEY to generate embeddings.");
  const response = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      input,
      model,
      dimensions,
      encoding_format: "float",
    }),
  });
  if (!response.ok)
    throw new Error(`OpenAI embeddings failed (HTTP ${response.status}).`);
  const result = await response.json();
  if (result?.model !== model) {
    throw new Error("OpenAI returned an unexpected embedding model.");
  }
  const { data } = result as {
    data: { index: number; embedding: number[] }[];
  };
  if (
    !Array.isArray(data) ||
    data.some((item) => !Number.isInteger(item?.index))
  ) {
    throw new Error("OpenAI returned unexpected embedding indices.");
  }
  const ordered = data.toSorted((a, b) => a.index - b.index);
  if (ordered.some((item, index) => item.index !== index)) {
    throw new Error("OpenAI returned unexpected embedding indices.");
  }
  return ordered.map((item) => item.embedding);
}

async function generate(embed: Embed, texts: string[]) {
  const vectors = (await embed(texts)).map((vector) =>
    Array.isArray(vector)
      ? Array.from(vector, (value) =>
          Number.isFinite(value) ? Math.fround(value) : NaN,
        )
      : undefined,
  );
  if (vectors.length !== texts.length || !vectors.every(isVector)) {
    throw new Error(
      `Expected one nonzero, finite ${dimensions}-component embedding per input.`,
    );
  }
  return vectors as number[][];
}

export async function generateTakeawayEmbeddings(texts: string[]) {
  if (!texts.length) return [];
  const vectors = await generate(embedWithOpenAI, texts);
  return vectors.map((embedding, index) => ({
    embedding,
    embeddingModel: model,
    embeddingTextHash: hashText(texts[index] as string),
  }));
}

export function cosineSimilarity(a: number[], b: number[]) {
  let dot = 0;
  let aSquared = 0;
  let bSquared = 0;
  for (const [index, x] of a.entries()) {
    const y = b[index] as number;
    dot += x * y;
    aSquared += x * x;
    bSquared += y * y;
  }
  return dot / Math.sqrt(aSquared * bSquared);
}

export function createTakeawaySearch(
  dbPath: string,
  embed: Embed = embedWithOpenAI,
) {
  return {
    async indexTakeaways(ids: string[]) {
      const uniqueIds = [...new Set(ids)];
      if (!uniqueIds.length) return { indexed: 0, skipped: 0 };
      const pending = await withConnection(dbPath, true, async (connection) => {
        const takeaways = await rows(
          connection,
          `
          MATCH (t:Takeaway) WHERE t.id IN $ids
          RETURN t.id AS id, t.text AS text, t.embedding AS embedding,
                 t.embeddingModel AS model, t.embeddingTextHash AS hash
        `,
          { ids: uniqueIds },
        );
        return takeaways.flatMap((row) => {
          if (typeof row.id !== "string" || typeof row.text !== "string")
            return [];
          const hash = hashText(row.text);
          return isCurrent(row, hash)
            ? []
            : [{ id: row.id, text: row.text, hash }];
        });
      });
      if (!pending.length) return { indexed: 0, skipped: uniqueIds.length };

      // Release the database before making the network call. Guard each write
      // against the text changing or the takeaway disappearing in that gap.
      const vectors = await generate(
        embed,
        pending.map(({ text }) => text),
      );
      const indexed = await withConnection(
        dbPath,
        false,
        async (connection) => {
          let count = 0;
          for (const [index, takeaway] of pending.entries()) {
            const updated = await rows(
              connection,
              `
            MATCH (t:Takeaway {id: $id}) WHERE t.text = $text
            SET t.embedding = CAST($embedding AS FLOAT[1536]),
                t.embeddingModel = $model, t.embeddingTextHash = $hash
            RETURN t.id AS id
          `,
              { ...takeaway, embedding: vectors[index] as number[], model },
            );
            count += updated.length;
          }
          return count;
        },
      );
      return { indexed, skipped: uniqueIds.length - indexed };
    },

    async searchTakeaways({
      project,
      query,
    }: {
      project: string;
      query: string;
    }) {
      const takeaways = await withConnection(dbPath, true, (connection) =>
        rows(
          connection,
          `
          MATCH (s:Session {project: $project})-[:HAS_TAKEAWAY]->(t:Takeaway)
          RETURN DISTINCT t.id AS takeawayId, s.id AS sessionId, t.text AS text,
                 t.embedding AS embedding, t.embeddingModel AS model, t.embeddingTextHash AS hash
        `,
          { project },
        ),
      );
      const candidates = takeaways.flatMap((row) => {
        const { takeawayId, sessionId, text, embedding } = row;
        if (
          typeof takeawayId !== "string" ||
          typeof sessionId !== "string" ||
          typeof text !== "string" ||
          !isCurrent(row, hashText(text)) ||
          !isVector(embedding)
        ) {
          return [];
        }
        return [{ takeawayId, sessionId, text, embedding }];
      });
      const coverage = { indexed: candidates.length, total: takeaways.length };
      if (!candidates.length) return { hits: [], ...coverage };

      const [queryVector] = await generate(embed, [query]);
      if (!queryVector) throw new Error("Missing query embedding.");
      const hits = candidates
        .map(({ embedding, ...hit }) => ({
          ...hit,
          similarity: cosineSimilarity(queryVector, embedding),
        }))
        .sort(
          (a, b) =>
            b.similarity - a.similarity ||
            (a.takeawayId < b.takeawayId
              ? -1
              : Number(a.takeawayId > b.takeawayId)),
        )
        .slice(0, 5);
      return { hits, ...coverage };
    },
  };
}
