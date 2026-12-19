\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL search_path = pg_catalog, rkv, pg_temp;
SET LOCAL lock_timeout = '5s';
SET LOCAL TIME ZONE 'UTC';
CREATE TEMP TABLE rkv_copy(payload text NOT NULL) ON COMMIT DROP;
COPY pg_temp.rkv_copy(payload) FROM STDIN;
@@COPY_ROW@@
\.
DO $$
DECLARE
  data jsonb;
  p jsonb;
  old rkv.snapshot%ROWTYPE;
  t text;
  v text;
  origin timestamptz;
  captured timestamptz;
BEGIN
  SELECT convert_from(decode(payload,'base64'),'UTF8')::jsonb INTO STRICT data FROM pg_temp.rkv_copy;
  t := data->>'tenant';
  v := data->>'version';
  IF t IS NULL OR t IS DISTINCT FROM rkv.my_tenant() THEN
    RAISE EXCEPTION 'ingest identity does not match tenant';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('rkv-publish:' || t,0));
  p := data->'pin' || jsonb_build_object('normalized_sha256',
    encode(sha256(convert_to((data - 'pin')::text,'UTF8')),'hex'));
  origin := (p->>'time_origin')::timestamptz;
  captured := (p->>'captured_at')::timestamptz;
  SELECT * INTO old FROM rkv.snapshot WHERE tenant=t AND version=v;
  IF FOUND THEN
    IF old.published_at IS NULL OR old.source_pin IS DISTINCT FROM p THEN
      RAISE EXCEPTION 'snapshot version conflict';
    END IF;
    RAISE NOTICE 'already published %',v;
    RETURN;
  END IF;
  SELECT * INTO old FROM rkv.snapshot WHERE tenant=t AND published_at IS NOT NULL
    ORDER BY captured_at DESC LIMIT 1;
  IF FOUND AND (captured <= old.captured_at OR EXISTS (
    SELECT FROM unnest(ARRAY['orders','support']) AS f(feed)
    WHERE coalesce((p->feed->>'captured_at')::timestamptz,captured)
      < coalesce((old.source_pin->feed->>'captured_at')::timestamptz,old.captured_at)
  )) THEN RAISE EXCEPTION 'stale or conflicting capture'; END IF;

  INSERT INTO rkv.snapshot(tenant,version,captured_at,valid_until,source_pin,
                          n_customers,n_resources,n_orders,n_tickets)
  VALUES(t,v,captured,(data->>'expires')::timestamptz,p,
    jsonb_array_length(data->'customers'),
    (SELECT count(DISTINCT item->>'resource') FROM jsonb_array_elements(data->'orders') item),
    jsonb_array_length(data->'orders'),0);
  INSERT INTO rkv.customer(tenant,version,customer_id,has_open_ticket)
    SELECT t,v,id,ticket FROM jsonb_to_recordset(data->'customers') AS c(id text,ticket boolean);
  INSERT INTO rkv.resource
    SELECT DISTINCT t,v,item->>'resource' FROM jsonb_array_elements(data->'orders') item;
  INSERT INTO rkv.commitment
    SELECT t,v,id,customer,resource,amount,origin+make_interval(hours=>planned),
           origin+make_interval(hours=>due),state
    FROM jsonb_to_recordset(data->'orders') AS o(id text,customer text,resource text,
      amount bigint,planned integer,due integer,state text);
  UPDATE rkv.snapshot SET published_at=clock_timestamp() WHERE tenant=t AND version=v;
  IF NOT FOUND THEN RAISE EXCEPTION 'publication failed'; END IF;
  RAISE NOTICE 'published %',v;
END $$;
COMMIT;
