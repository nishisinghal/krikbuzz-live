import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
export function openDb(path){
 if(path!==':memory:')mkdirSync(dirname(path),{recursive:true});
 const db=new DatabaseSync(path);
 db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,name TEXT NOT NULL,password TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('fan','admin')));
 CREATE TABLE IF NOT EXISTS state(id TEXT PRIMARY KEY,data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS balls(seq INTEGER PRIMARY KEY AUTOINCREMENT,match_id TEXT NOT NULL,data TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS balls_match_seq ON balls(match_id,seq);
 CREATE TABLE IF NOT EXISTS predictions(id INTEGER PRIMARY KEY AUTOINCREMENT,match_id TEXT NOT NULL,round INTEGER NOT NULL,innings INTEGER NOT NULL,over INTEGER NOT NULL,user_id TEXT NOT NULL REFERENCES users(id),bucket TEXT NOT NULL,points INTEGER,actual_runs INTEGER,created_at INTEGER NOT NULL,UNIQUE(match_id,round,innings,over,user_id));
 CREATE INDEX IF NOT EXISTS pred_match_round ON predictions(match_id,round,innings,over);
 CREATE TABLE IF NOT EXISTS chat(id INTEGER PRIMARY KEY AUTOINCREMENT,match_id TEXT NOT NULL,user_id TEXT NOT NULL REFERENCES users(id),text TEXT NOT NULL,created_at INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS chat_match_id ON chat(match_id,id);
 CREATE TABLE IF NOT EXISTS subscriptions(endpoint TEXT PRIMARY KEY,data TEXT NOT NULL,created_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS rate_hits(key TEXT NOT NULL,created_at INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS rate_hits_key ON rate_hits(key,created_at);
 CREATE TABLE IF NOT EXISTS summaries(match_id TEXT NOT NULL,round INTEGER NOT NULL,innings INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(match_id,round,innings));`);
 return db;
}
export const tx=(db,fn)=>{db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}};

export const readTx=(db,fn)=>{db.exec("BEGIN");try{const result=fn();db.exec("COMMIT");return result}catch(e){db.exec("ROLLBACK");throw e}};
