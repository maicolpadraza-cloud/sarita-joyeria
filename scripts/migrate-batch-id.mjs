import { createConnection } from "mysql2/promise";

const requiredVariables = [
  "DB_HOST",
  "DB_PORT",
  "DB_USER",
  "DB_PASSWORD",
  "DB_NAME",
  "DB_SSL",
];
const missingVariables = requiredVariables.filter(
  (name) => !process.env[name]?.trim(),
);

if (missingVariables.length > 0) {
  throw new Error(
    `Missing database configuration: ${missingVariables.join(", ")}`,
  );
}

if (process.env.DB_SSL.trim().toLowerCase() !== "true") {
  throw new Error("DB_SSL=true is required to migrate the TiDB Cloud database.");
}

const host = process.env.DB_HOST.trim();
if (["localhost", "127.0.0.1", "::1"].includes(host.toLowerCase())) {
  throw new Error("Local database hosts are disabled for this migration.");
}

const port = Number(process.env.DB_PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("DB_PORT must be an integer between 1 and 65535.");
}

let connection;

function getSafeErrorCode(error) {
  return error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : error instanceof Error
      ? error.name
      : "unknown error";
}

try {
  connection = await createConnection({
    host,
    port,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    charset: "utf8mb4",
    ssl: { minVersion: "TLSv1.2", rejectUnauthorized: true },
    connectTimeout: 15_000,
  });

  const [columns] = await connection.execute(
    `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'products'
       AND COLUMN_NAME = 'batch_id'
     LIMIT 1`,
  );

  if (columns.length === 0) {
    await connection.query(
      "ALTER TABLE products ADD COLUMN batch_id VARCHAR(36) NULL",
    );
    console.log("Added products.batch_id.");
  } else if (
    String(columns[0].COLUMN_TYPE).toLowerCase() !== "varchar(36)" ||
    columns[0].IS_NULLABLE !== "YES"
  ) {
    throw new Error("Existing products.batch_id has an incompatible definition.");
  } else {
    console.log("products.batch_id already exists.");
  }

  const [indexes] = await connection.execute(
    `SELECT INDEX_NAME, SEQ_IN_INDEX, COLUMN_NAME, NON_UNIQUE
     FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'products'
       AND INDEX_NAME = 'idx_products_batch_id'
     ORDER BY SEQ_IN_INDEX`,
  );

  if (indexes.length === 0) {
    await connection.query(
      "ALTER TABLE products ADD INDEX idx_products_batch_id (batch_id)",
    );
    console.log("Added idx_products_batch_id.");
  } else if (
    indexes.length !== 1 ||
    Number(indexes[0].SEQ_IN_INDEX) !== 1 ||
    indexes[0].COLUMN_NAME !== "batch_id" ||
    Number(indexes[0].NON_UNIQUE) !== 1
  ) {
    throw new Error("Existing idx_products_batch_id has an incompatible definition.");
  } else {
    console.log("idx_products_batch_id already exists.");
  }
} catch (error) {
  console.error("Batch ID database migration failed:", getSafeErrorCode(error));
  process.exitCode = 1;
} finally {
  if (connection) {
    await connection.end().catch(() => {});
  }
}
