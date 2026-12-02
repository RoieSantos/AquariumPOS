-- Portal Chat: allow PDF attachments (e.g. a Sales Quotation PDF for Alice to turn into an order -
-- supabase/functions/portal-chat-alice-reply/quote-tools.ts). Same bucket and same upload RPC as
-- photos (staff_create_portal_chat_photo_upload keeps the file name, so the path ends in .pdf);
-- only the bucket's allowed MIME types change. 10 MB size limit unchanged.
--
-- Run AFTER supabase_portal_chat_alice_purchase_orders.sql (creates the bucket). Safe to re-run.

update storage.buckets
set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
where id = 'portal-chat-photos';

select id, allowed_mime_types, file_size_limit from storage.buckets where id = 'portal-chat-photos';
