-- 004 (OPTIONAL, run manually once in the Supabase SQL editor): clean login identifiers.
-- Fixes "I can log in with UID / mobile but not with email" when the stored value contains
-- stray spaces, tabs, non-breaking spaces or zero-width characters (common after copy-paste
-- into the Supabase dashboard). Only whitespace/case is changed; real data is untouched.
--
-- Preview first:
--   SELECT id, role, uid, mobile, email FROM public.users
--   WHERE email <> LOWER(BTRIM(regexp_replace(email, '[\u00a0\u200b-\u200d\ufeff]', '', 'g')))
--      OR uid <> BTRIM(uid) OR mobile <> BTRIM(mobile);

UPDATE public.users
SET email  = LOWER(BTRIM(regexp_replace(email,  '[\u00a0\u200b-\u200d\ufeff\s]+', '', 'g'))),
    mobile = BTRIM(regexp_replace(mobile, '[\u00a0\u200b-\u200d\ufeff\s]+', '', 'g')),
    uid    = BTRIM(regexp_replace(uid,    '[\u00a0\u200b-\u200d\ufeff\s]+', '', 'g')),
    updated_at = NOW()
WHERE email  <> LOWER(BTRIM(regexp_replace(email,  '[\u00a0\u200b-\u200d\ufeff\s]+', '', 'g')))
   OR mobile <> BTRIM(regexp_replace(mobile, '[\u00a0\u200b-\u200d\ufeff\s]+', '', 'g'))
   OR uid    <> BTRIM(regexp_replace(uid,    '[\u00a0\u200b-\u200d\ufeff\s]+', '', 'g'));
