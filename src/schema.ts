import type { Connection } from "@ladybugdb/core";

export const schemaVersion = 9;

const embeddingProperties = [
  "embedding FLOAT[1536]",
  "embeddingModel STRING",
  "embeddingTextHash STRING",
];

const decisionRelations = ["SUPERSEDES", "CONFLICTS_WITH"];
const existingTakeawayRelations = [
  "ANSWERS",
  "CORRECTS",
  "ADDS_DETAIL",
  ...decisionRelations,
];
const probabilitiesProperty = "probabilities STRING";

async function createTakeawayRelation(connection: Connection, name: string) {
  await queryRows(
    connection,
    `CREATE REL TABLE ${name} (FROM Takeaway TO Takeaway, ${probabilitiesProperty})`,
  );
}

const previousTable = "PREVIOUS (FROM Entry TO Entry)";

async function queryRows(connection: Connection, query: string) {
  const result = await connection.query(query);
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

// Called inside the same transaction that writes the schema version.
async function createFindingTables(connection: Connection) {
  await queryRows(
    connection,
    `CREATE NODE TABLE Finding (
      id STRING PRIMARY KEY, project STRING, sessionId STRING, version STRING,
      kind STRING, judgment STRING, status STRING, snapshot STRING, draft STRING
    )`,
  );
  await queryRows(
    connection,
    "CREATE REL TABLE FINDING_EVIDENCE (FROM Finding TO Entry)",
  );
  await queryRows(
    connection,
    `CREATE REL TABLE RELATED_TO (
      FROM Entry TO Entry, findingId STRING, version STRING, relation STRING, judgment STRING
    )`,
  );
}

export async function ensureSchema(
  connection: Connection,
  {
    upgradeV4 = false,
    upgradeV5 = false,
    upgradeV6 = false,
    upgradeV7 = false,
    upgradeV8 = false,
  } = {},
): Promise<void> {
  const tables = await queryRows(connection, "CALL show_tables() RETURN name");
  if (tables.length === 0) {
    // Commit the schema and its version together, or leave neither behind.
    await queryRows(connection, "BEGIN TRANSACTION");
    try {
      await queryRows(
        connection,
        `
        CREATE NODE TABLE Entry (
          id STRING, sessionId STRING, entryId STRING, project STRING,
          role STRING, timestamp STRING, text STRING, blocks STRING, PRIMARY KEY (id)
        )
      `,
      );
      await queryRows(
        connection,
        "CREATE NODE TABLE Session (id STRING PRIMARY KEY, project STRING, cwd STRING, leafId STRING, startedAt STRING, endedAt STRING, passage STRING, fingerprint STRING)",
      );
      await queryRows(
        connection,
        `CREATE NODE TABLE Takeaway (
          id STRING PRIMARY KEY, text STRING, scope STRING, entities STRING[], openQuestions STRING[],
          eventScore DOUBLE, factScore DOUBLE, howToScore DOUBLE, preferenceScore DOUBLE,
          ${embeddingProperties.join(", ")}
        )`,
      );
      for (const definition of [
        "HAS_ENTRY (FROM Session TO Entry)",
        previousTable,
        "HAS_TAKEAWAY (FROM Session TO Takeaway)",
        "CITES (FROM Takeaway TO Entry)",
      ]) {
        await queryRows(connection, `CREATE REL TABLE ${definition}`);
      }
      for (const name of [...existingTakeawayRelations, "REPEATS"])
        await createTakeawayRelation(connection, name);
      await createFindingTables(connection);
      await queryRows(
        connection,
        "CREATE NODE TABLE WeftSchema (id STRING, version INT64, PRIMARY KEY (id))",
      );
      await queryRows(
        connection,
        `CREATE (:WeftSchema {id: 'weft', version: ${schemaVersion}})`,
      );
      await queryRows(connection, "COMMIT");
    } catch (error) {
      // LadybugDB may already have rolled back a failed query.
      await queryRows(connection, "ROLLBACK").catch(() => {});
      throw error;
    }
    return;
  }

  if (!tables.some((table) => table.name === "WeftSchema")) {
    throw new Error(
      `Unversioned database; expected Weft schema v${schemaVersion}. Use a new database file or keep this one for manual inspection.`,
    );
  }

  const versions = await queryRows(
    connection,
    "MATCH (s:WeftSchema) RETURN s.id AS id, s.version AS version LIMIT 2",
  );
  const metadata = versions[0];
  if (
    versions.length !== 1 ||
    metadata?.id !== "weft" ||
    typeof metadata.version !== "number"
  ) {
    throw new Error("Invalid Weft schema metadata.");
  }
  if (
    (metadata.version === 4 && upgradeV4) ||
    (metadata.version === 5 && upgradeV5) ||
    (metadata.version === 6 && upgradeV6) ||
    (metadata.version === 7 && upgradeV7) ||
    (metadata.version === 8 && upgradeV8)
  ) {
    await queryRows(connection, "BEGIN TRANSACTION");
    try {
      if (metadata.version === 4)
        await queryRows(connection, `CREATE REL TABLE ${previousTable}`);
      if (metadata.version < 7) {
        for (const definition of embeddingProperties)
          await queryRows(connection, `ALTER TABLE Takeaway ADD ${definition}`);
      }
      if (metadata.version < 8) await createFindingTables(connection);
      for (const name of existingTakeawayRelations) {
        if (metadata.version < 6 && decisionRelations.includes(name))
          await createTakeawayRelation(connection, name);
        else
          await queryRows(
            connection,
            `ALTER TABLE ${name} ADD ${probabilitiesProperty}`,
          );
      }
      await createTakeawayRelation(connection, "REPEATS");
      await queryRows(
        connection,
        `MATCH (s:WeftSchema {id: 'weft'}) SET s.version = ${schemaVersion}`,
      );
      await queryRows(connection, "COMMIT");
    } catch (error) {
      await queryRows(connection, "ROLLBACK").catch(() => {});
      throw error;
    }
    return;
  }

  if (metadata.version !== schemaVersion) {
    throw new Error(
      `Expected Weft schema v${schemaVersion}, found v${metadata.version}. No migration was run.`,
    );
  }
}
