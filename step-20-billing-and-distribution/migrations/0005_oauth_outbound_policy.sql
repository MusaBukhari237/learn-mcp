-- Remove destinations stored before the DCR outbound HTTP policy was enforced.
UPDATE "oauthClient"
SET "backchannelLogoutUri" = NULL, "backchannelLogoutSessionRequired" = NULL
WHERE "backchannelLogoutUri" IS NOT NULL OR "backchannelLogoutSessionRequired" IS NOT NULL;

UPDATE "oauthClient"
SET "jwksUri" = NULL
WHERE "clientDiscoveryId" IS NULL AND "jwksUri" IS NOT NULL;
