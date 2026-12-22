// Docker runs this: did the indexer write its heartbeat in the last two minutes?
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { max: 1, connect_timeout: 5 });
const [beat] = await sql`
  SELECT 1 FROM system_status
  WHERE key = 'indexer_heartbeat' AND updated_at > now() - interval '2 minutes'`;
process.exit(beat ? 0 : 1);
