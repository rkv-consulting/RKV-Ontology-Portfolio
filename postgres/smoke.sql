-- Run only on a disposable database as a test administrator.
BEGIN;
SET LOCAL search_path = rkv, pg_catalog;
CREATE ROLE pilot_writer LOGIN IN ROLE rkv_ingest;
CREATE ROLE pilot_other LOGIN IN ROLE rkv_ingest;
CREATE ROLE pilot_planner LOGIN IN ROLE rkv_plan;
CREATE ROLE pilot_reviewer LOGIN IN ROLE rkv_review;
CREATE ROLE pilot_sender LOGIN IN ROLE rkv_dispatch;
CREATE ROLE pilot_checker LOGIN IN ROLE rkv_verify;
CREATE ROLE pilot_observer LOGIN IN ROLE rkv_outcome;
INSERT INTO principal(login,tenant,sponsor) VALUES
 ('pilot_writer','A','operations'),('pilot_other','B','operations'),
 ('pilot_planner','A','operations'),('pilot_reviewer','A','operations'),
 ('pilot_sender','A','operations'),('pilot_checker','A','operations'),
 ('pilot_observer','A','operations');

SET SESSION AUTHORIZATION pilot_writer;
INSERT INTO snapshot(tenant,version,captured_at,valid_until,source_pin,n_customers,n_resources,n_orders,n_tickets)
 VALUES ('A','v1',now(),now()+interval '1 hour','{"orders":"o","support":"s"}',1,1,1,1);
INSERT INTO customer VALUES ('A','v1','C7');
INSERT INTO resource VALUES ('A','v1','R1');
INSERT INTO commitment VALUES ('A','v1','K1','C7','R1',12011,now(),now()+interval '1 hour','open');
DO $$
BEGIN
  BEGIN
    UPDATE snapshot SET published_at=now();
    RAISE EXCEPTION 'incomplete publication accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
INSERT INTO ticket VALUES ('A','v1','T1','C7','K1','old','closed');
UPDATE snapshot SET published_at=now();
DO $$
BEGIN
  BEGIN
    INSERT INTO customer VALUES ('A','v1','C9');
    RAISE EXCEPTION 'sealed data accepted an insert';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE commitment SET amount_usd_cents=0;
    RAISE EXCEPTION 'source records were mutable';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION pilot_other;
DO $$
BEGIN
  IF EXISTS(SELECT FROM snapshot) OR EXISTS(SELECT FROM customer) THEN
    RAISE EXCEPTION 'cross-tenant read'; END IF;
  BEGIN
    INSERT INTO snapshot(tenant,version,captured_at,valid_until,source_pin,n_customers,n_resources,n_orders,n_tickets)
      VALUES ('A','v2',clock_timestamp(),now()+interval '1 hour','{"orders":"o","support":"s"}',0,0,0,0);
    RAISE EXCEPTION 'cross-tenant write';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
INSERT INTO snapshot(tenant,version,captured_at,valid_until,source_pin,n_customers,n_resources,n_orders,n_tickets)
 VALUES ('B','v1',now(),now()+interval '1 hour','{"orders":"o","support":"s"}',0,1,0,0);
INSERT INTO resource VALUES ('B','v1','R1');
DO $$
BEGIN
  BEGIN
    INSERT INTO commitment VALUES ('B','v1','K1','C7','R1',1,now(),now(),'open');
    RAISE EXCEPTION 'cross-tenant customer link';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
END $$;
RESET SESSION AUTHORIZATION;

DO $$
BEGIN
  IF has_column_privilege('pilot_planner','rkv.intent','proposer','INSERT')
    OR has_column_privilege('pilot_reviewer','rkv.approval','reviewer','INSERT')
    OR has_column_privilege('pilot_checker','rkv.receipt','verifier','INSERT')
    OR has_column_privilege('pilot_observer','rkv.outcome','observed_by','INSERT')
    OR has_table_privilege('pilot_sender','rkv.dispatch_claim','INSERT')
    OR has_function_privilege('pilot_planner','rkv.claim_review(text)','EXECUTE') THEN
    RAISE EXCEPTION 'identity override or unauthorized claim possible';
  END IF;
END $$;
SET SESSION AUTHORIZATION pilot_planner;
INSERT INTO intent(tenant,action_id,version,customer_id,incident,destination,kind,digest,evidence,cutoff)
 VALUES ('A','a1','v1','C7','hub','desk','internal_review',repeat('a',64),'{"orders":["K1"]}',now()+interval '30 minutes');
DO $$
BEGIN
  BEGIN
    INSERT INTO approval(tenant,action_id,digest,proposer) VALUES ('A','a1',repeat('a',64),'pilot_planner');
    RAISE EXCEPTION 'planner could approve';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION pilot_reviewer;
DO $$
BEGIN
  BEGIN
    INSERT INTO approval(tenant,action_id,digest,proposer) VALUES ('A','a1',repeat('b',64),'pilot_planner');
    RAISE EXCEPTION 'changed evidence accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
END $$;
INSERT INTO approval(tenant,action_id,digest,proposer) VALUES ('A','a1',repeat('a',64),'pilot_planner');
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION pilot_sender;
DO $$
BEGIN
  IF NOT rkv.claim_review('a1') OR rkv.claim_review('a1') THEN RAISE EXCEPTION 'claim not unique'; END IF;
  IF (SELECT count(*) FROM pending_review)<>1 THEN RAISE EXCEPTION 'approval missing'; END IF;
END $$;
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION pilot_checker;
INSERT INTO receipt(tenant,action_id,external_id,readback) VALUES ('A','a1','SD-1','{"orders":["K1"]}');
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION pilot_sender;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pending_review) THEN RAISE EXCEPTION 'verified ticket still queued'; END IF;
END $$;
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION pilot_observer;
DO $$
BEGIN
  IF EXISTS (SELECT FROM outcome) THEN RAISE EXCEPTION 'ticket implied completion'; END IF;
END $$;
INSERT INTO outcome(tenant,action_id,source_ref,result,observed_at) VALUES ('A','a1','delivery-1','completed',now());
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION pilot_planner;
INSERT INTO intent(tenant,action_id,version,customer_id,incident,destination,kind,digest,evidence,cutoff)
 VALUES ('A','a3','v1','C7','storm','desk','internal_review',repeat('c',64),'{"orders":["K2"]}',now()+interval '30 minutes');
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION pilot_reviewer;
INSERT INTO approval(tenant,action_id,digest,proposer) VALUES ('A','a3',repeat('c',64),'pilot_planner');
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION pilot_sender;
DO $$ BEGIN IF NOT rkv.claim_review('a3') THEN RAISE EXCEPTION 'second claim missing'; END IF; END $$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION pilot_checker;
INSERT INTO receipt(tenant,action_id,external_id,readback) VALUES ('A','a3','SD-1','{"orders":["K2"]}');
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION pilot_observer;
DO $$
BEGIN
  IF EXISTS (SELECT FROM trusted_outcome) OR (SELECT count(*) FROM dispute)<>2 THEN
    RAISE EXCEPTION 'disputed receipt credited';
  END IF;
END $$;
RESET SESSION AUTHORIZATION;
UPDATE principal SET enabled=false WHERE login='pilot_observer';
SET SESSION AUTHORIZATION pilot_observer;
DO $$
BEGIN
  IF EXISTS (SELECT FROM outcome) THEN RAISE EXCEPTION 'revocation failed'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
-- A fresh capture cannot reopen an already claimed operation.
SET SESSION AUTHORIZATION pilot_writer;
INSERT INTO snapshot(tenant,version,captured_at,valid_until,source_pin,n_customers,n_resources,n_orders,n_tickets)
 VALUES ('A','v2',clock_timestamp(),now()+interval '1 hour','{"orders":"o2","support":"s2"}',1,0,0,0);
INSERT INTO customer VALUES ('A','v2','C7');
UPDATE snapshot SET published_at=now() WHERE version='v2';
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION pilot_planner;
DO $$
BEGIN
  BEGIN
    INSERT INTO intent(tenant,action_id,version,customer_id,incident,destination,kind,digest,evidence,cutoff)
      VALUES ('A','a2','v2','C7','hub','desk','internal_review',repeat('b',64),'{"orders":["K2"]}',now()+interval '30 minutes');
    RAISE EXCEPTION 'claimed business operation was reopened';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
RESET SESSION AUTHORIZATION;
SELECT 'all pilot checks completed' AS result;
ROLLBACK;
