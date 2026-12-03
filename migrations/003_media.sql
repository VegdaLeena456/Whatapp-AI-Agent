-- Stage 6A: store inbound media metadata safely (no file downloads yet)

ALTER TABLE messages ADD COLUMN media_filename TEXT;
ALTER TABLE messages ADD COLUMN media_content_type TEXT;
ALTER TABLE messages ADD COLUMN media_byte_size INTEGER;
