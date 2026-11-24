import type { Connection } from '@ladybugdb/core';

export const schemaVersion = 1;

async function queryRows(connection: Connection, query: string) {
  const result = await connection.query(query);
  if (Array.isArray(result)) {
    for (const rowset of result) rowset.close();
    throw new Error('Expected a single query result.');
  }
  try {
    return await result.getAll();
  } finally {
    result.close();
  }
}

export async function ensureSchema(connection: Connection): Promise<void> {
  const tables = await queryRows(connection, 'CALL show_tables() RETURN name');
  if (tables.length === 0) {
    // Commit the schema and its version together, or leave neither behind.
    await queryRows(connection, 'BEGIN TRANSACTION');
    try {
      await queryRows(connection, `
        CREATE NODE TABLE Message (
          id STRING, sessionId STRING, entryId STRING, project STRING,
          role STRING, timestamp STRING, text STRING, PRIMARY KEY (id)
        )
      `);
      await queryRows(connection, 'CREATE NODE TABLE WeftSchema (id STRING, version INT64, PRIMARY KEY (id))');
      await queryRows(connection, `CREATE (:WeftSchema {id: 'weft', version: ${schemaVersion}})`);
      await queryRows(connection, 'COMMIT');
    } catch (error) {
      // LadybugDB may already have rolled back a failed query.
      await queryRows(connection, 'ROLLBACK').catch(() => {});
      throw error;
    }
    return;
  }

  if (!tables.some(table => table.name === 'WeftSchema')) {
    throw new Error(`Unversioned database; expected Weft schema v${schemaVersion}. Use a new database file or keep this one for manual inspection.`);
  }

  const versions = await queryRows(connection, 'MATCH (s:WeftSchema) RETURN s.id AS id, s.version AS version LIMIT 2');
  const metadata = versions[0];
  if (versions.length !== 1 || metadata?.id !== 'weft' || typeof metadata.version !== 'number') {
    throw new Error('Invalid Weft schema metadata.');
  }
  if (metadata.version !== schemaVersion) {
    throw new Error(`Expected Weft schema v${schemaVersion}, found v${metadata.version}. No migration was run.`);
  }
}
