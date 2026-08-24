require("dotenv").config();
const postgres = require("postgres");
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
const sql = postgres(connectionString);
async function run() {
  try {
    const tables = await sql`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public' 
      AND table_type = 'BASE TABLE'
    `;
    for (const row of tables) {
      const tableName = row.table_name;
      const [countResult] = await sql`SELECT count(*)::int as count FROM ${sql(tableName)}`;
      console.log(`${tableName}: ${countResult.count}`);
    }
  } catch (err) {
    let errMsg = err.message || String(err);
    errMsg = errMsg.replace(/postgres:\/\/.*@/g, "postgres://[REDACTED]@");
    console.error("PostgreSQL Error:", errMsg);
  } finally {
    await sql.end();
  }
}
run();
