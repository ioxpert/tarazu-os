-- Shop address and phone, printed on receipts. Set by the owner in Settings.
ALTER TABLE business ADD COLUMN address text, ADD COLUMN phone text;
