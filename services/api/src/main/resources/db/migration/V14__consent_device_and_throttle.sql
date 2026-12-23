-- Consent taken at a counter: the registered device is who recorded it when no staff member is named.
ALTER TABLE consent_event ADD COLUMN device_id uuid;
ALTER TABLE consent_event ADD FOREIGN KEY (tenant_id, device_id) REFERENCES device (tenant_id, id);

-- Buckets of different lengths share this table (ten minutes for pairing, an hour for codes). The clean-up used the
-- caller's own window, so a wrong pairing code wiped the hourly counters. It now removes only what no window can need.
CREATE INDEX otp_throttle_window_idx ON otp_throttle (window_start);
CREATE OR REPLACE FUNCTION otp_throttle_hit(p_hash bytea, p_max integer, p_window interval) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE bucket timestamptz := to_timestamp(floor(extract(epoch FROM now()) / extract(epoch FROM p_window)) * extract(epoch FROM p_window));
        n integer;
BEGIN
    -- SKIP LOCKED: two callers cleaning up at once must not wait for each other
    DELETE FROM otp_throttle WHERE ctid IN (
        SELECT ctid FROM otp_throttle WHERE window_start < now() - interval '2 days' FOR UPDATE SKIP LOCKED);
    INSERT INTO otp_throttle (contact_hash, window_start, hits) VALUES (p_hash, bucket, 1)
    ON CONFLICT (contact_hash, window_start) DO UPDATE SET hits = otp_throttle.hits + 1
    RETURNING hits INTO n;
    RETURN n <= p_max;
END $$;
