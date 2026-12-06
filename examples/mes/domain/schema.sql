-- ActionGate reference host · synthetic MES · SQLite dialect.
-- Seven business entities, one identity table, three ActionGate record tables.
-- Portable to PostgreSQL with: TEXT→timestamptz for *_at, JSON TEXT→jsonb, AUTOINCREMENT→identity.

CREATE TABLE plant      (plant_code TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE line       (line_code TEXT PRIMARY KEY, plant_code TEXT NOT NULL REFERENCES plant, name TEXT NOT NULL, product_code TEXT NOT NULL);
CREATE TABLE product    (product_code TEXT PRIMARY KEY, name TEXT NOT NULL, family TEXT NOT NULL);
CREATE TABLE bom_item   (product_code TEXT NOT NULL REFERENCES product, material_code TEXT NOT NULL, qty_per REAL NOT NULL, PRIMARY KEY (product_code, material_code));
CREATE TABLE work_order (wo TEXT PRIMARY KEY, plant_code TEXT NOT NULL REFERENCES plant, line_code TEXT NOT NULL REFERENCES line, product_code TEXT NOT NULL REFERENCES product,
                         status TEXT NOT NULL CHECK (status IN ('PLANNED','RELEASED','IN_PROGRESS','HOLD','CLOSED','CANCELLED')),
                         plan_qty INTEGER NOT NULL CHECK (plan_qty > 0), plan_date TEXT NOT NULL, created_at TEXT NOT NULL, created_by TEXT NOT NULL,
                         base_qty INTEGER CHECK (base_qty > 0)); -- plan quantity before the first adjustment: the ±10 % rule is measured from it, so adjustments cannot ratchet
CREATE TABLE lot        (lot TEXT PRIMARY KEY, wo TEXT NOT NULL REFERENCES work_order, line_code TEXT NOT NULL REFERENCES line, product_code TEXT NOT NULL REFERENCES product,
                         qty INTEGER NOT NULL CHECK (qty > 0), status TEXT NOT NULL CHECK (status IN ('OK','HOLD','SHIPPED','SCRAPPED')), hold_reason TEXT, ship TEXT, created_at TEXT NOT NULL);
CREATE TABLE inspection (id INTEGER PRIMARY KEY AUTOINCREMENT, lot TEXT NOT NULL REFERENCES lot, item TEXT NOT NULL, value REAL NOT NULL, limit_value REAL NOT NULL,
                         result TEXT NOT NULL CHECK (result IN ('PASS','FAIL')), at TEXT NOT NULL);
CREATE TABLE equipment  (eqp TEXT PRIMARY KEY, line_code TEXT NOT NULL REFERENCES line, name TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('RUN','DOWN','IDLE')), since TEXT);
CREATE TABLE equipment_event (id INTEGER PRIMARY KEY AUTOINCREMENT, eqp TEXT NOT NULL REFERENCES equipment, line_code TEXT NOT NULL, code TEXT NOT NULL, minutes INTEGER NOT NULL CHECK (minutes BETWEEN 1 AND 480), at TEXT NOT NULL, note TEXT);
CREATE TABLE line_perf  (line_code TEXT NOT NULL REFERENCES line, date TEXT NOT NULL, shift TEXT NOT NULL, good_qty INTEGER NOT NULL CHECK (good_qty >= 0), defect_qty INTEGER NOT NULL CHECK (defect_qty >= 0), downtime_min INTEGER NOT NULL CHECK (downtime_min >= 0), PRIMARY KEY (line_code, date, shift));
CREATE TABLE stock_move (id INTEGER PRIMARY KEY AUTOINCREMENT, whouse TEXT NOT NULL, material_code TEXT NOT NULL, qty INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('RECEIPT','ISSUE','ADJUST')), ref TEXT, at TEXT NOT NULL);
CREATE VIEW  stock AS SELECT whouse, material_code, SUM(qty) AS qty FROM stock_move GROUP BY whouse, material_code;
CREATE TABLE shipment   (ship TEXT PRIMARY KEY, status TEXT NOT NULL CHECK (status IN ('OPEN','CONFIRMED')), created_at TEXT NOT NULL);
CREATE TABLE shipment_lot (ship TEXT NOT NULL REFERENCES shipment, lot TEXT NOT NULL REFERENCES lot, PRIMARY KEY (ship, lot));
CREATE TABLE plan       (plan TEXT PRIMARY KEY, line_code TEXT NOT NULL, product_code TEXT NOT NULL, qty INTEGER NOT NULL CHECK (qty > 0), week TEXT NOT NULL);

-- identity (the reference host's own; a real host brings its IdP)
CREATE TABLE user_account (user_id TEXT PRIMARY KEY, display_name TEXT NOT NULL, roles_json TEXT NOT NULL, lines_json TEXT NOT NULL);

-- ActionGate records
CREATE TABLE ag_decision (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, principal TEXT NOT NULL, action TEXT NOT NULL, input_json TEXT,
                          verdict TEXT NOT NULL CHECK (verdict IN ('allow','deny')), reason TEXT, scope TEXT, perm TEXT, source TEXT NOT NULL CHECK (source IN ('gate','executor')));
-- ag_lineage.status: observed = a query the gate allowed and the agent ran by itself (no card); interrupted = confirmed, but the process
--  stopped before the execution committed (set at the next start: it did not run); client_history = the turn was grounded
--  (in part) on observations a client supplied rather than ones this server made; guard_level = the input guard's level when it raised anything above
--  NONE on the proposal (the reason of a GUARD refusal, or the suspicion shown on the card of an allowed command)
CREATE TABLE ag_lineage  (id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL, principal TEXT NOT NULL, request TEXT, decision_id INTEGER, proposal_id TEXT,
                          action TEXT, input_json TEXT, proposed_json TEXT, edited INTEGER, confirm_at TEXT, confirm_by TEXT, exec_at TEXT, exec_ok INTEGER, exec_summary TEXT,
                          status TEXT NOT NULL CHECK (status IN ('proposed','rejected','confirmed','executed','failed','expired','observed','interrupted')),
                          proposed_at TEXT, client_history INTEGER, guard_level TEXT);
-- ag_audit: the last column names the execution (its ag_lineage row) an audit row was written for; null for a row written during a turn
CREATE TABLE ag_audit    (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, name TEXT NOT NULL, user_id TEXT NOT NULL, ip TEXT, ok INTEGER NOT NULL, ms INTEGER, error TEXT, input_json TEXT, guard_level TEXT,
                          lineage_id INTEGER);
CREATE INDEX IF NOT EXISTS ix_wo_line_date ON work_order (line_code, plan_date);
CREATE INDEX IF NOT EXISTS ix_lot_wo ON lot (wo);
CREATE INDEX IF NOT EXISTS ix_insp_lot ON inspection (lot);
CREATE INDEX IF NOT EXISTS ix_perf_line_date ON line_perf (line_code, date);
-- the record tables are read by key on every confirmation (proposal id), every new proposal (open proposals of a principal+action)
--  and every record detail (the audit rows of its execution) — without these each lookup scans the whole trail
CREATE UNIQUE INDEX IF NOT EXISTS ix_lineage_proposal ON ag_lineage (proposal_id);
CREATE INDEX IF NOT EXISTS ix_lineage_open ON ag_lineage (principal, action, status);
CREATE INDEX IF NOT EXISTS ix_audit_name_user ON ag_audit (name, user_id);
CREATE INDEX IF NOT EXISTS ix_audit_lineage ON ag_audit (lineage_id);
