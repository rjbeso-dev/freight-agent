/**
 * Persistent state for the agent.
 *
 * This is the part a workflow tool can't express. A claim opened on Tuesday is
 * chased on Thursday and escalated the following week; the agent has to know
 * what it already did, days or weeks ago, in a different process. That memory
 * lives here.
 *
 * Backed by node:sqlite (built in since Node 22 — no dependency).
 */

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Claim, ExceptionOutcome, ExceptionType } from './types.js';

export class Store {
  private db: DatabaseSync;

  constructor(path = '.data/freight.db') {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS claims (
        claim_id TEXT PRIMARY KEY,
        consignment_id TEXT NOT NULL,
        carrier TEXT NOT NULL,
        exception_type TEXT NOT NULL,
        amount_aud REAL NOT NULL,
        opened_at TEXT NOT NULL,
        status TEXT NOT NULL,
        follow_ups_sent INTEGER NOT NULL DEFAULT 0,
        last_contact_at TEXT,
        notes TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS outcomes (
        consignment_id TEXT PRIMARY KEY,
        decided_at TEXT NOT NULL,
        payload TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS actions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        consignment_id TEXT NOT NULL,
        action TEXT NOT NULL,
        detail TEXT NOT NULL,
        at TEXT NOT NULL
      );
    `);
  }

  /**
   * Idempotent by consignment: re-processing the same exception must not open a
   * second claim against the carrier. Carriers reject duplicates and it makes us
   * look like we can't run our own operation.
   */
  findOpenClaimByConsignment(consignmentId: string): Claim | null {
    const row = this.db
      .prepare(
        `SELECT * FROM claims WHERE consignment_id = ? AND status IN ('open','chasing') LIMIT 1`,
      )
      .get(consignmentId);
    return (row as unknown as Claim) ?? null;
  }

  openClaim(input: {
    consignment_id: string;
    carrier: string;
    exception_type: ExceptionType;
    amount_aud: number;
    notes: string;
  }): Claim {
    const existing = this.findOpenClaimByConsignment(input.consignment_id);
    if (existing) return existing;

    const claim: Claim = {
      claim_id: `CLM-${Math.floor(Math.random() * 9000 + 1000)}`,
      consignment_id: input.consignment_id,
      carrier: input.carrier,
      exception_type: input.exception_type,
      amount_aud: input.amount_aud,
      opened_at: new Date().toISOString(),
      status: 'open',
      follow_ups_sent: 0,
      last_contact_at: null,
      notes: input.notes,
    };

    this.db
      .prepare(
        `INSERT INTO claims (claim_id, consignment_id, carrier, exception_type,
           amount_aud, opened_at, status, follow_ups_sent, last_contact_at, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        claim.claim_id,
        claim.consignment_id,
        claim.carrier,
        claim.exception_type,
        claim.amount_aud,
        claim.opened_at,
        claim.status,
        claim.follow_ups_sent,
        claim.last_contact_at,
        claim.notes,
      );

    return claim;
  }

  /** Claims that are open and haven't been touched in `days`. The chase queue. */
  claimsNeedingFollowUp(days: number): Claim[] {
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    return this.db
      .prepare(
        `SELECT * FROM claims
         WHERE status IN ('open','chasing')
           AND COALESCE(last_contact_at, opened_at) < ?
         ORDER BY amount_aud DESC`,
      )
      .all(cutoff) as unknown as Claim[];
  }

  recordFollowUp(claimId: string): void {
    this.db
      .prepare(
        `UPDATE claims
         SET follow_ups_sent = follow_ups_sent + 1,
             last_contact_at = ?,
             status = 'chasing'
         WHERE claim_id = ?`,
      )
      .run(new Date().toISOString(), claimId);
  }

  saveOutcome(outcome: ExceptionOutcome): void {
    this.db
      .prepare(
        `INSERT INTO outcomes (consignment_id, decided_at, payload)
         VALUES (?, ?, ?)
         ON CONFLICT(consignment_id) DO UPDATE SET decided_at = excluded.decided_at,
                                                   payload = excluded.payload`,
      )
      .run(outcome.consignment_id, new Date().toISOString(), JSON.stringify(outcome));
  }

  logAction(consignmentId: string, action: string, detail: string): void {
    this.db
      .prepare(`INSERT INTO actions (consignment_id, action, detail, at) VALUES (?, ?, ?, ?)`)
      .run(consignmentId, action, detail, new Date().toISOString());
  }

  actionsFor(consignmentId: string): { action: string; detail: string; at: string }[] {
    return this.db
      .prepare(`SELECT action, detail, at FROM actions WHERE consignment_id = ? ORDER BY id`)
      .all(consignmentId) as unknown as { action: string; detail: string; at: string }[];
  }

  close(): void {
    this.db.close();
  }
}
