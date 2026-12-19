-- Run once against an empty, dedicated PostgreSQL 17 pilot database.
-- All rkv_* roles below are groups. Administrators provision login identities.
BEGIN;
CREATE ROLE rkv_ingest NOLOGIN;
CREATE ROLE rkv_plan NOLOGIN;
CREATE ROLE rkv_review NOLOGIN;
CREATE ROLE rkv_dispatch NOLOGIN;
CREATE ROLE rkv_verify NOLOGIN;
CREATE ROLE rkv_outcome NOLOGIN;
CREATE SCHEMA rkv;
REVOKE ALL ON SCHEMA rkv FROM PUBLIC;
SET LOCAL search_path = rkv, pg_catalog;
GRANT USAGE ON SCHEMA rkv TO rkv_ingest, rkv_plan, rkv_review, rkv_dispatch, rkv_verify, rkv_outcome;

-- Administrators alone may read or change this binding. Session identity stays
-- fixed across SET ROLE. No tenant selector supplied by an agent is trusted.
CREATE TABLE principal (
  login name PRIMARY KEY,
  tenant text NOT NULL CHECK (tenant <> ''),
  sponsor text NOT NULL CHECK (sponsor <> ''),
  enabled boolean NOT NULL DEFAULT true,
  UNIQUE (tenant, login)
);
CREATE FUNCTION my_tenant() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT tenant FROM rkv.principal WHERE login = session_user AND enabled $$;
REVOKE ALL ON FUNCTION my_tenant() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION my_tenant() TO rkv_ingest, rkv_plan, rkv_review, rkv_dispatch, rkv_verify, rkv_outcome;

CREATE TABLE snapshot (
  tenant text NOT NULL,
  version text NOT NULL,
  captured_at timestamptz NOT NULL,
  valid_until timestamptz NOT NULL CHECK (valid_until > captured_at),
  source_pin jsonb NOT NULL CHECK (jsonb_typeof(source_pin) = 'object'
                                    AND source_pin ?& ARRAY['orders','support']),
  n_customers integer NOT NULL CHECK (n_customers >= 0),
  n_resources integer NOT NULL CHECK (n_resources >= 0),
  n_orders integer NOT NULL CHECK (n_orders >= 0),
  n_tickets integer NOT NULL CHECK (n_tickets >= 0),
  published_at timestamptz,
  PRIMARY KEY (tenant, version),
  orders_at timestamptz NOT NULL,
  support_at timestamptz NOT NULL,
  CHECK (greatest(orders_at,support_at)=captured_at),
  UNIQUE (tenant, orders_at, support_at)
);
CREATE FUNCTION capture_pair() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.source_pin #> '{orders,captured_at}' IS NULL AND
     NEW.source_pin #> '{support,captured_at}' IS NULL THEN
    NEW.orders_at := NEW.captured_at;
    NEW.support_at := NEW.captured_at;
  ELSE
    NEW.orders_at := (NEW.source_pin #>> '{orders,captured_at}')::timestamptz;
    NEW.support_at := (NEW.source_pin #>> '{support,captured_at}')::timestamptz;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER capture_pair BEFORE INSERT ON snapshot FOR EACH ROW EXECUTE FUNCTION capture_pair();
CREATE TABLE customer (
  tenant text NOT NULL, version text NOT NULL, customer_id text NOT NULL,
  has_open_ticket boolean, -- Account flag only. This does not identify a ticket.
  PRIMARY KEY (tenant, version, customer_id),
  FOREIGN KEY (tenant, version) REFERENCES snapshot
);
CREATE TABLE resource (
  tenant text NOT NULL, version text NOT NULL, resource_id text NOT NULL,
  PRIMARY KEY (tenant, version, resource_id),
  FOREIGN KEY (tenant, version) REFERENCES snapshot
);
CREATE TABLE commitment (
  tenant text NOT NULL, version text NOT NULL, order_id text NOT NULL,
  customer_id text NOT NULL, resource_id text NOT NULL,
  amount_usd_cents bigint NOT NULL CHECK (amount_usd_cents BETWEEN 0 AND 10000000000),
  planned_at timestamptz NOT NULL, due_at timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('open','cancelled','completed')),
  PRIMARY KEY (tenant, version, order_id),
  UNIQUE (tenant, version, customer_id, order_id),
  FOREIGN KEY (tenant, version, customer_id) REFERENCES customer,
  FOREIGN KEY (tenant, version, resource_id) REFERENCES resource
);
CREATE INDEX open_resource_work ON commitment(tenant,version,resource_id,due_at) WHERE state='open';
CREATE TABLE ticket (
  tenant text NOT NULL, version text NOT NULL, ticket_id text NOT NULL,
  customer_id text NOT NULL, order_id text, incident text,
  state text NOT NULL CHECK (state IN ('open','closed')),
  PRIMARY KEY (tenant, version, ticket_id),
  FOREIGN KEY (tenant, version, customer_id) REFERENCES customer,
  FOREIGN KEY (tenant, version, customer_id, order_id)
    REFERENCES commitment(tenant, version, customer_id, order_id)
);
CREATE INDEX ticket_coverage ON ticket(tenant,version,customer_id,incident,order_id);

-- Readers select one published version and hold it for the whole decision.
-- Row locks serialize publication against late inserts. Only ingestion can
-- update published_at. No application role can update a source object.
CREATE FUNCTION require_staging() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, rkv, pg_temp AS $$
BEGIN
  PERFORM 1 FROM snapshot WHERE tenant=NEW.tenant AND version=NEW.version
    AND published_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'snapshot unavailable or sealed' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION seal() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, rkv, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('rkv-publish:' || NEW.tenant,0));
  IF EXISTS (SELECT FROM snapshot WHERE tenant=NEW.tenant AND published_at IS NOT NULL
             AND (orders_at>NEW.orders_at OR support_at>NEW.support_at)) THEN
    RAISE EXCEPTION 'stale or conflicting capture';
  END IF;
  -- Capture columns already normalize legacy shared timestamps.
  IF EXISTS (SELECT FROM snapshot s WHERE s.tenant=NEW.tenant AND s.published_at IS NOT NULL
    AND ((s.orders_at=NEW.orders_at AND
          (s.source_pin #- '{orders,captured_at}' -> 'orders') IS DISTINCT FROM
          (NEW.source_pin #- '{orders,captured_at}' -> 'orders'))
      OR (s.support_at=NEW.support_at AND
          (s.source_pin #- '{support,captured_at}' -> 'support') IS DISTINCT FROM
          (NEW.source_pin #- '{support,captured_at}' -> 'support')))) THEN
    RAISE EXCEPTION 'Conflicting manifest for unchanged feed';
  END IF;
  -- Compare normalized facts as well as manifests. The latest matching
  -- orders projection is complete. Support flags can be a partial join.
  IF EXISTS (
    WITH prior AS (
      SELECT version,n_orders,source_pin FROM snapshot
      WHERE tenant=NEW.tenant AND orders_at=NEW.orders_at AND published_at IS NOT NULL
      ORDER BY support_at DESC LIMIT 1
    )
    SELECT FROM prior p WHERE p.n_orders<>NEW.n_orders
      OR p.source_pin->'time_origin' IS DISTINCT FROM NEW.source_pin->'time_origin'
      OR EXISTS (
        SELECT FROM commitment a LEFT JOIN commitment b
          ON b.tenant=a.tenant AND b.version=NEW.version AND b.order_id=a.order_id
        WHERE a.tenant=NEW.tenant AND a.version=p.version AND
          (a.customer_id,a.resource_id,a.amount_usd_cents,a.planned_at,a.due_at,a.state)
          IS DISTINCT FROM
          (b.customer_id,b.resource_id,b.amount_usd_cents,b.planned_at,b.due_at,b.state)
      )
  ) THEN RAISE EXCEPTION 'Changed commitment under unchanged orders'; END IF;
  IF EXISTS (
    SELECT FROM snapshot s JOIN customer a USING(tenant,version)
      JOIN customer b ON b.tenant=a.tenant AND b.customer_id=a.customer_id AND b.version=NEW.version
    WHERE s.tenant=NEW.tenant AND s.support_at=NEW.support_at AND s.published_at IS NOT NULL
      AND a.has_open_ticket IS DISTINCT FROM b.has_open_ticket
  ) THEN RAISE EXCEPTION 'Changed ticket under unchanged support'; END IF;
  IF OLD.published_at IS NOT NULL OR NEW.published_at IS NULL
    OR NEW.captured_at > clock_timestamp()
    OR NEW.n_customers <> (SELECT count(*) FROM customer WHERE tenant=NEW.tenant AND version=NEW.version)
    OR NEW.n_resources <> (SELECT count(*) FROM resource WHERE tenant=NEW.tenant AND version=NEW.version)
    OR NEW.n_orders <> (SELECT count(*) FROM commitment WHERE tenant=NEW.tenant AND version=NEW.version)
    OR NEW.n_tickets <> (SELECT count(*) FROM ticket WHERE tenant=NEW.tenant AND version=NEW.version)
    THEN RAISE EXCEPTION 'invalid or incomplete publication' USING ERRCODE='23514'; END IF;
  NEW.published_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER publish BEFORE UPDATE ON snapshot FOR EACH ROW EXECUTE FUNCTION seal();
CREATE VIEW active_snapshot WITH (security_invoker=true) AS
  SELECT DISTINCT ON (tenant) * FROM snapshot WHERE published_at IS NOT NULL
  ORDER BY tenant,orders_at DESC,support_at DESC;

-- Each immutable intent is a single internal review. A separate approver signs
-- off on the exact digest and original actor. Only approved work is routable.
CREATE TABLE intent (
  tenant text NOT NULL, action_id text NOT NULL, version text NOT NULL,
  customer_id text NOT NULL, incident text NOT NULL, destination text NOT NULL,
  kind text NOT NULL CHECK (kind='internal_review'),
  proposer name NOT NULL DEFAULT session_user,
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence)='object' AND evidence <> '{}'::jsonb),
  cutoff timestamptz NOT NULL,
  PRIMARY KEY (tenant,action_id),
  UNIQUE (tenant,incident,customer_id,destination,kind,version),
  UNIQUE (tenant,incident,customer_id,destination,kind,digest),
  UNIQUE (tenant,action_id,incident,customer_id,destination,kind),
  UNIQUE (tenant,action_id,digest,proposer),
  FOREIGN KEY (tenant,version,customer_id) REFERENCES customer,
  FOREIGN KEY (tenant,proposer) REFERENCES principal(tenant,login)
);
CREATE TABLE approval (
  tenant text NOT NULL, action_id text NOT NULL, digest text NOT NULL, proposer name NOT NULL,
  reviewer name NOT NULL DEFAULT session_user CHECK (reviewer<>proposer),
  approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant,action_id),
  FOREIGN KEY (tenant,action_id,digest,proposer) REFERENCES intent(tenant,action_id,digest,proposer),
  FOREIGN KEY (tenant,reviewer) REFERENCES principal(tenant,login)
);
-- Identity is stamped on insert. Do not compare historical identities to
-- the restore operator in CHECK constraints. Application roles cannot set them.
CREATE TABLE dispatch_claim (
  tenant text NOT NULL, action_id text NOT NULL,
  incident text NOT NULL, customer_id text NOT NULL, destination text NOT NULL, kind text NOT NULL,
  claimed_by name NOT NULL DEFAULT session_user,
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant,action_id),
  UNIQUE (tenant,incident,customer_id,destination,kind),
  FOREIGN KEY (tenant,action_id,incident,customer_id,destination,kind)
    REFERENCES intent(tenant,action_id,incident,customer_id,destination,kind),
  FOREIGN KEY (tenant,action_id) REFERENCES approval,
  FOREIGN KEY (tenant,claimed_by) REFERENCES principal(tenant,login)
);
CREATE TABLE receipt (
  tenant text NOT NULL, action_id text NOT NULL, external_id text NOT NULL,
  verifier name NOT NULL DEFAULT session_user,
  readback jsonb NOT NULL CHECK (jsonb_typeof(readback)='object' AND readback<>'{}'::jsonb),
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant,action_id), UNIQUE (tenant,external_id),
  FOREIGN KEY (tenant,action_id) REFERENCES dispatch_claim,
  FOREIGN KEY (tenant,verifier) REFERENCES principal(tenant,login)
);
CREATE TABLE outcome (
  tenant text NOT NULL, action_id text NOT NULL, source_ref text NOT NULL,
  observed_by name NOT NULL DEFAULT session_user,
  result text NOT NULL CHECK (result IN ('completed','cancelled')),
  observed_at timestamptz NOT NULL,
  PRIMARY KEY (tenant,action_id), UNIQUE (tenant,source_ref),
  FOREIGN KEY (tenant,action_id) REFERENCES receipt,
  FOREIGN KEY (tenant,observed_by) REFERENCES principal(tenant,login)
);

-- Keep both claims visible even when a receiver reuses a receipt.
CREATE TABLE dispute (
 tenant text NOT NULL, action_id text NOT NULL, external_id text NOT NULL,
 PRIMARY KEY(tenant,action_id,external_id),
 FOREIGN KEY(tenant,action_id) REFERENCES dispatch_claim
);
CREATE FUNCTION check_receipt() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,rkv,pg_temp AS $$
DECLARE prior receipt%ROWTYPE;
BEGIN
  IF NEW.tenant IS DISTINCT FROM my_tenant() OR current_setting('transaction_isolation') <> 'read committed'
    THEN RAISE EXCEPTION 'invalid scope or isolation' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('receipt:'||NEW.tenant,0));
  FOR prior IN SELECT * FROM receipt WHERE tenant=NEW.tenant AND
    (external_id=NEW.external_id OR action_id=NEW.action_id) LOOP
    IF (prior.action_id,prior.external_id,prior.readback) IS DISTINCT FROM
       (NEW.action_id,NEW.external_id,NEW.readback) THEN
      INSERT INTO dispute VALUES (NEW.tenant,prior.action_id,prior.external_id),
        (NEW.tenant,NEW.action_id,NEW.external_id) ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;
  IF FOUND THEN RETURN NULL; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER verify_receipt BEFORE INSERT ON receipt FOR EACH ROW EXECUTE FUNCTION check_receipt();
-- Preserve observations made before a dispute, but do not admit new ones
-- while it is unresolved. Serialize against receipt checks for this tenant.
CREATE FUNCTION check_outcome_dispute() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,rkv,pg_temp AS $$
BEGIN
  IF NEW.tenant IS DISTINCT FROM my_tenant() OR current_setting('transaction_isolation') <> 'read committed'
    THEN RAISE EXCEPTION 'invalid scope or isolation' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('receipt:'||NEW.tenant,0));
  IF EXISTS (SELECT FROM dispute WHERE tenant=NEW.tenant AND action_id=NEW.action_id) THEN
    RAISE EXCEPTION 'Disputed receipt requires manual review' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_outcome BEFORE INSERT ON outcome
  FOR EACH ROW EXECUTE FUNCTION check_outcome_dispute();

CREATE VIEW trusted_outcome WITH (security_invoker=true) AS
 SELECT o.* FROM outcome o WHERE NOT EXISTS
 (SELECT FROM dispute d WHERE d.tenant=o.tenant AND d.action_id=o.action_id);

-- A new approval belongs to exactly one revision. Never overwrite history.
-- A replacement must use the latest published source and a fresh digest.
-- Shared transaction locks allow concurrent reviewers but exclude publication.
CREATE FUNCTION require_current_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  revision rkv.intent%ROWTYPE;
BEGIN
  IF NEW.tenant IS DISTINCT FROM rkv.my_tenant() OR current_setting('transaction_isolation') <> 'read committed'
    THEN RAISE EXCEPTION 'invalid scope or isolation' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('rkv-publish:' || NEW.tenant,0));
  IF TG_TABLE_NAME = 'intent' THEN
    revision := NEW;
  ELSE
    SELECT * INTO revision FROM rkv.intent i WHERE i.tenant=NEW.tenant AND i.action_id=NEW.action_id;
  END IF;
  IF NOT EXISTS (SELECT FROM rkv.active_snapshot s WHERE s.tenant=revision.tenant
      AND s.version=revision.version AND s.valid_until>clock_timestamp())
    OR EXISTS (SELECT FROM rkv.dispatch_claim c WHERE c.tenant=revision.tenant
      AND c.incident=revision.incident AND c.customer_id=revision.customer_id
      AND c.destination=revision.destination AND c.kind=revision.kind)
    THEN RAISE EXCEPTION 'inactive revision or operation already claimed' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION require_current_revision() FROM PUBLIC;
CREATE TRIGGER current_revision BEFORE INSERT ON intent FOR EACH ROW EXECUTE FUNCTION require_current_revision();
CREATE TRIGGER current_revision BEFORE INSERT ON approval FOR EACH ROW EXECUTE FUNCTION require_current_revision();

-- Check active membership without exposing the principal directory.
CREATE FUNCTION active_grant(p_tenant text, actor name, group_name name)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM rkv.principal p JOIN pg_roles r ON r.rolname=p.login
    WHERE p.tenant=rkv.my_tenant() AND p.tenant=p_tenant AND p.login=actor
      AND p.enabled AND r.rolcanlogin AND pg_has_role(r.oid,group_name,'USAGE'))
$$;
REVOKE ALL ON FUNCTION active_grant(text,name,name) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION active_grant(text,name,name) TO rkv_dispatch;

-- An approval row doubles as a durable outbox entry. This view is a read-only
-- eligibility projection. It does not claim work or make retries safe.
CREATE VIEW pending_review WITH (security_invoker=true) AS
  SELECT i.*, a.reviewer, a.approved_at
  FROM intent i JOIN approval a USING(tenant,action_id)
  JOIN active_snapshot s USING(tenant,version)
  LEFT JOIN receipt r USING(tenant,action_id)
  WHERE r.action_id IS NULL AND NOT EXISTS (SELECT FROM dispute d WHERE d.tenant=i.tenant AND d.action_id=i.action_id) AND least(i.cutoff,s.valid_until)>clock_timestamp()
    AND rkv.active_grant(i.tenant,i.proposer,'rkv_plan')
    AND rkv.active_grant(i.tenant,a.reviewer,'rkv_review');

-- One admission per business operation across revisions and workers. The caller must
-- commit before any sandbox effect. Unknown outcomes require read-back.
CREATE FUNCTION claim_review(p_action_id text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE scope text := rkv.my_tenant();
BEGIN
  IF scope IS NULL OR current_setting('transaction_isolation') <> 'read committed' THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('rkv-publish:' || scope,0));
  IF NOT rkv.active_grant(scope,session_user,'rkv_dispatch') THEN RETURN false; END IF;
  INSERT INTO rkv.dispatch_claim(tenant,action_id,incident,customer_id,destination,kind)
    SELECT i.tenant,i.action_id,i.incident,i.customer_id,i.destination,i.kind FROM rkv.pending_review i
    WHERE i.tenant=scope AND i.action_id=p_action_id
    ON CONFLICT DO NOTHING;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION claim_review(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_review(text) TO rkv_dispatch;


DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['snapshot','customer','resource','commitment','ticket',
                            'intent','approval','dispatch_claim','receipt','outcome','dispute'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY scoped ON %I USING (tenant = (SELECT rkv.my_tenant()))
                    WITH CHECK (tenant = (SELECT rkv.my_tenant()))',t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['customer','resource','commitment','ticket'] LOOP
    EXECUTE format('CREATE TRIGGER guard BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION require_staging()',t);
  END LOOP;
END $$;

GRANT SELECT ON snapshot,customer,resource,commitment,ticket TO rkv_ingest,rkv_plan;
GRANT INSERT (tenant,version,captured_at,valid_until,source_pin,n_customers,n_resources,n_orders,n_tickets),
      UPDATE (published_at) ON snapshot TO rkv_ingest;
GRANT INSERT ON customer,resource,commitment,ticket TO rkv_ingest;
GRANT SELECT ON active_snapshot TO rkv_ingest,rkv_plan,rkv_dispatch;
GRANT INSERT (tenant,action_id,version,customer_id,incident,destination,kind,digest,evidence,cutoff) ON intent TO rkv_plan;
GRANT SELECT ON intent TO rkv_plan,rkv_review,rkv_dispatch,rkv_verify;
GRANT INSERT (tenant,action_id,digest,proposer) ON approval TO rkv_review;
GRANT SELECT ON approval TO rkv_review,rkv_dispatch,rkv_verify;
GRANT SELECT ON snapshot,pending_review,dispatch_claim TO rkv_dispatch;
GRANT INSERT (tenant,action_id,external_id,readback) ON receipt TO rkv_verify;
GRANT SELECT ON receipt TO rkv_verify,rkv_dispatch,rkv_outcome;
GRANT SELECT ON outcome TO rkv_outcome;
GRANT INSERT (tenant,action_id,source_ref,result,observed_at) ON outcome TO rkv_outcome;
GRANT SELECT ON dispute TO rkv_verify,rkv_dispatch,rkv_outcome;
GRANT INSERT ON dispute TO rkv_verify;
GRANT SELECT ON trusted_outcome TO rkv_outcome;
COMMIT;
