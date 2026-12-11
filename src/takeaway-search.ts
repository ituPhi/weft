import { createHash } from "node:crypto";
import { Connection, Database } from "@ladybugdb/core";
import { readModelConfig, resolveModelPlan } from "../lib/model-config.mjs";
import { localOllama } from "../lib/ollama-local.mjs";
import { schemaVersion } from "./schema.js";

const model = "text-embedding-3-small";
const dimensions = 1536;
type Embed = (texts: string[]) => Promise<unknown>;
type SearchPlan = ReturnType<typeof resolveModelPlan>;
const localSpace = /^ollama:sha256:[a-f0-9]{64}:([1-9]\d*)$/;
type TakeawayEmbedding = {
  embedding: number[];
  embeddingModel: string;
  embeddingTextHash: string;
  embeddingDimensions?: number;
};
type Parameters = Record<string, string | string[] | number[] | number>;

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

function isVector(value: unknown, size: number): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === size &&
    Array.from(value).every(
      (number) => Number.isFinite(number) && Math.fround(number) === number,
    ) &&
    value.some((number) => number !== 0)
  );
}

function spaceDimensions(id: unknown) {
  if (id === model) return dimensions;
  const size = typeof id === "string" ? Number(localSpace.exec(id)?.[1]) : NaN;
  return Number.isSafeInteger(size) && size > 0 ? size : 0;
}

function matchesDimensions(id: string, value: unknown, size: number) {
  // Legacy hosted records predate the explicit dimension metadata.
  return (
    (id === model && value == null) || value === size || value === BigInt(size)
  );
}

function isCurrent(
  row: Record<string, unknown>,
  hash: string,
  matches: Space["matches"],
  checkDimensionMetadata = true,
): row is Record<string, unknown> & { model: string; embedding: number[] } {
  if (
    typeof row.model !== "string" ||
    !matches(row.model) ||
    row.hash !== hash
  ) {
    return false;
  }
  const size = spaceDimensions(row.model);
  return (
    (!checkDimensionMetadata ||
      matchesDimensions(row.model, row.dimensions, size)) &&
    isVector(row.embedding, size)
  );
}

export function validateTakeawayEmbedding(
  text: string,
  record: unknown,
): TakeawayEmbedding {
  const candidate = record as Partial<TakeawayEmbedding> | null | undefined;
  const size = spaceDimensions(candidate?.embeddingModel);
  if (
    typeof candidate?.embeddingModel !== "string" ||
    candidate.embeddingTextHash !== hashText(text) ||
    ((candidate.embeddingModel !== model ||
      candidate.embeddingDimensions !== undefined) &&
      candidate.embeddingDimensions !== size) ||
    !isVector(candidate.embedding, size)
  ) {
    throw new Error(
      "Invalid takeaway embedding: expected a matching model, text hash and nonzero float32 vector.",
    );
  }
  return {
    embedding: candidate.embedding,
    embeddingModel: candidate.embeddingModel,
    embeddingTextHash: candidate.embeddingTextHash,
    ...(candidate.embeddingDimensions !== undefined && {
      embeddingDimensions: size,
    }),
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

async function generate(embed: Embed, texts: string[], size?: number) {
  const raw = await embed(texts);
  const vectors = Array.isArray(raw)
    ? Array.from(raw, (vector) =>
        Array.isArray(vector)
          ? Array.from(vector, (value) =>
              Number.isFinite(value) ? Math.fround(value) : NaN,
            )
          : undefined,
      )
    : [];
  const width = size ?? vectors[0]?.length ?? 0;
  if (
    !width ||
    vectors.length !== texts.length ||
    !vectors.every((vector) => isVector(vector, width))
  ) {
    throw new Error(
      "Expected one nonzero, finite embedding of the same dimensions per input.",
    );
  }
  return { vectors: vectors as number[][], width };
}

type Space = {
  matches: (id: string) => boolean;
  generate: (texts: string[]) => Promise<{ vectors: number[][]; id: string }>;
};

function hostedSpace(embed: Embed): Space {
  return {
    matches: (id) => id === model,
    async generate(texts) {
      const { vectors } = await generate(embed, texts, dimensions);
      return { vectors, id: model };
    },
  };
}

async function ollamaSpace(endpoint: string, name: string): Promise<Space> {
  const client = localOllama(endpoint, name, "embedding");
  const digest = await client.installedDigest();
  const prefix = `ollama:sha256:${digest}:`;
  return {
    matches: (id) => id.startsWith(prefix),
    async generate(texts) {
      await client.verify(digest);
      const { vectors, width } = await generate(client.embed, texts);
      await client.requireUnchanged(digest);
      return { vectors, id: `${prefix}${width}` };
    },
  };
}

function resolveSpace(plan: SearchPlan) {
  if (plan.provider === "ollama") {
    return ollamaSpace(plan.endpoint, plan.embeddings.model);
  }
  if (plan.provider === "openai" && plan.embeddings.model === model) {
    return hostedSpace(embedWithOpenAI);
  }
  throw new Error("Unsupported embedding model plan.");
}

export async function generateTakeawayEmbeddings(
  texts: string[],
  plan = resolveModelPlan(readModelConfig(), "search"),
): Promise<TakeawayEmbedding[]> {
  if (!texts.length) return [];
  const { vectors, id } = await (await resolveSpace(plan)).generate(texts);
  return vectors.map((embedding, index) => ({
    embedding,
    embeddingModel: id,
    embeddingTextHash: hashText(texts[index] as string),
    ...(id !== model && { embeddingDimensions: embedding.length }),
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

async function requireIndexSchema(connection: Connection) {
  const [table] = await rows(
    connection,
    "CALL show_tables() WHERE name = 'WeftSchema' RETURN name",
    {},
  );
  const [schema] = table
    ? await rows(
        connection,
        "MATCH (s:WeftSchema {id: 'weft'}) RETURN s.version AS version",
        {},
      )
    : [];
  if (schema?.version === schemaVersion) return;
  const upgrade =
    schema?.version === 9
      ? " Run `weft init --upgrade-v9` for this database first."
      : " Upgrade the database before indexing.";
  throw new Error(
    `Indexing requires Weft schema v${schemaVersion}; found ${schema ? `v${schema.version}` : "an unversioned database"}.${upgrade}`,
  );
}

async function requireCompatibleIndexSpace(
  connection: Connection,
  ids: string[],
  matches: (id: string) => boolean,
) {
  const existing = await rows(
    connection,
    `
    MATCH (owner:Session)-[:HAS_TAKEAWAY]->(selected:Takeaway)
    WHERE selected.id IN $ids
    WITH DISTINCT owner.project AS project
    MATCH (peer:Session {project: project})-[:HAS_TAKEAWAY]->(tracked:Takeaway)
    WHERE tracked.embedding IS NOT NULL OR tracked.embeddingModel IS NOT NULL
    RETURN DISTINCT tracked.embeddingModel AS model, size(tracked.embedding) AS width
    UNION
    MATCH (t:Takeaway) WHERE t.id IN $ids
      AND (t.embedding IS NOT NULL OR t.embeddingModel IS NOT NULL)
    RETURN DISTINCT t.embeddingModel AS model, size(t.embedding) AS width
  `,
    { ids },
  );
  const spaces = new Set<string>();
  for (const { model: id, width } of existing) {
    const size = spaceDimensions(id);
    if (
      typeof id !== "string" ||
      !matches(id) ||
      !size ||
      (width != null && width !== size && width !== BigInt(size))
    ) {
      throw new Error(
        "Incompatible embedding space: indexing cannot replace a project's existing embedding space.",
      );
    }
    spaces.add(id);
  }
  if (spaces.size > 1)
    throw new Error(
      "Incompatible embedding space: selected projects have different embedding spaces.",
    );
  return spaces.values().next().value;
}

export function createTakeawaySearch(
  dbPath: string,
  plan?: SearchPlan | Embed,
) {
  const planForOperation = () =>
    plan ?? resolveModelPlan(readModelConfig(), "search");
  const spaceForOperation = (active: SearchPlan | Embed) =>
    typeof active === "function" ? hostedSpace(active) : resolveSpace(active);
  return {
    async indexTakeaways(ids: string[]) {
      const uniqueIds = [...new Set(ids)];
      if (!uniqueIds.length) return { indexed: 0, skipped: 0 };
      await withConnection(dbPath, true, requireIndexSchema);
      const space = await spaceForOperation(planForOperation());
      const { pending, existing } = await withConnection(
        dbPath,
        true,
        async (connection) => {
          const existing = await requireCompatibleIndexSpace(
            connection,
            uniqueIds,
            space.matches,
          );
          const takeaways = await rows(
            connection,
            `
          MATCH (t:Takeaway) WHERE t.id IN $ids
          RETURN t.id AS id, t.text AS text, t.embedding AS embedding,
                 t.embeddingModel AS model, t.embeddingTextHash AS hash,
                 t.embeddingDimensions AS dimensions
        `,
            { ids: uniqueIds },
          );
          const pending = takeaways.flatMap((row) => {
            if (typeof row.id !== "string" || typeof row.text !== "string")
              return [];
            const hash = hashText(row.text);
            return isCurrent(row, hash, space.matches)
              ? []
              : [{ id: row.id, text: row.text, hash }];
          });
          return { pending, existing };
        },
      );
      if (!pending.length) return { indexed: 0, skipped: uniqueIds.length };

      // Release the database before making the network call. Guard each write
      // against the text changing or the takeaway disappearing in that gap.
      const { vectors, id } = await space.generate(
        pending.map(({ text }) => text),
      );
      if (existing && existing !== id) {
        throw new Error(
          "Incompatible embedding space: generated embeddings differ from the project's existing space.",
        );
      }
      const indexed = await withConnection(
        dbPath,
        false,
        async (connection) => {
          await rows(connection, "BEGIN TRANSACTION", {});
          try {
            await requireIndexSchema(connection);
            await requireCompatibleIndexSpace(
              connection,
              uniqueIds,
              (candidate) => candidate === id,
            );
            let count = 0;
            for (const [index, takeaway] of pending.entries()) {
              const updated = await rows(
                connection,
                `
            MATCH (t:Takeaway {id: $id}) WHERE t.text = $text
            SET t.embedding = CAST($embedding AS FLOAT[]),
                t.embeddingModel = $model, t.embeddingTextHash = $hash,
                t.embeddingDimensions = CAST($dimensions AS INT64)
            RETURN t.id AS id
          `,
                {
                  ...takeaway,
                  embedding: vectors[index] as number[],
                  model: id,
                  dimensions: spaceDimensions(id),
                },
              );
              count += updated.length;
            }
            await rows(connection, "COMMIT", {});
            return count;
          } catch (error) {
            await rows(connection, "ROLLBACK", {}).catch(() => {});
            throw error;
          }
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
      const active = planForOperation();
      const local =
        typeof active !== "function" && active.provider === "ollama";
      const possiblyCompatible = local
        ? (id: string) => localSpace.test(id)
        : (id: string) => id === model;
      const candidates = takeaways.flatMap((row) => {
        const { takeawayId, sessionId, text } = row;
        if (
          typeof takeawayId !== "string" ||
          typeof sessionId !== "string" ||
          typeof text !== "string" ||
          !isCurrent(row, hashText(text), possiblyCompatible, false)
        ) {
          return [];
        }
        return [
          {
            takeawayId,
            sessionId,
            text,
            embedding: row.embedding,
            model: row.model,
          },
        ];
      });
      const total = takeaways.length;
      if (!candidates.length) return { hits: [], indexed: 0, total };
      const space = await spaceForOperation(active);
      if (!candidates.some((row) => space.matches(row.model)))
        return { hits: [], indexed: 0, total };

      const {
        vectors: [queryVector],
        id,
      } = await space.generate([query]);
      if (!queryVector) throw new Error("Missing query embedding.");
      const compatible = candidates.filter((row) => row.model === id);
      const hits = compatible
        .map(({ takeawayId, sessionId, text, embedding }) => ({
          takeawayId,
          sessionId,
          text,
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
      return { hits, indexed: compatible.length, total };
    },
  };
}
