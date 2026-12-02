-- Tighten existing unredeemed reset links without changing passwords or accounts.
UPDATE "AccountInvitation" SET "expiresAt"=LEAST("expiresAt","createdAt"+INTERVAL '15 minutes')
WHERE "kind"='RESET' AND "usedAt" IS NULL;
