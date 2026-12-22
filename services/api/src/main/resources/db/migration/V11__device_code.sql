-- A short counter code per device (A1, A2, ... A99, B1, ...), unique in the tenant. Invoice numbers are built from it
-- and GST allows 16 characters (ADR 0020). Devices are never deleted, so a code is never handed out twice.
ALTER TABLE device ADD COLUMN code text;

CREATE FUNCTION device_code_of(n bigint) RETURNS text LANGUAGE sql IMMUTABLE AS
    $$ SELECT chr(65 + (n / 99)::int) || (n % 99 + 1)::text $$;

-- Backfill. FORCE RLS also applies to the owner, which would make the update see no rows.
ALTER TABLE device NO FORCE ROW LEVEL SECURITY;
UPDATE device d SET code = device_code_of(n.rn - 1)
    FROM (SELECT id, row_number() OVER (PARTITION BY tenant_id ORDER BY created_at, id) AS rn FROM device) n
    WHERE n.id = d.id;
ALTER TABLE device FORCE ROW LEVEL SECURITY;

-- Assigned on insert, whatever inserts the row. The lock makes two registrations at once take turns.
CREATE FUNCTION device_assign_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('tarazu.device.code.' || NEW.tenant_id::text));
    NEW.code := device_code_of((SELECT count(*) FROM device WHERE tenant_id = NEW.tenant_id));
    RETURN NEW;
END
$$;
CREATE TRIGGER assign_code BEFORE INSERT ON device FOR EACH ROW EXECUTE FUNCTION device_assign_code();

ALTER TABLE device ALTER COLUMN code SET NOT NULL;
ALTER TABLE device ADD CONSTRAINT device_tenant_code_unique UNIQUE (tenant_id, code);
