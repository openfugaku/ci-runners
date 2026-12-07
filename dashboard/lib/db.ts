import Database from "better-sqlite3";

let db: Database.Database | null = null;

export function getDb() {
  if (!db) {
    db = new Database(process.env.DB_PATH || "./dash.db", { readonly: true, fileMustExist: true });
    db.pragma("busy_timeout = 2000");
  }
  return db;
}
