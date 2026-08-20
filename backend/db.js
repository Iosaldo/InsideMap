const postgres = require("postgres");

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is required to create the database connection.");
}

const sql = postgres(connectionString);

module.exports = sql;
module.exports.default = sql;