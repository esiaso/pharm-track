-- Allergies shared with CliniTrack both ways.
-- A drug class can be several ATC groups (NSAIDs: M01A, and aspirin's codes).
ALTER TABLE "Allergy" ADD COLUMN "atcPrefixes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
-- When CliniTrack last changed its copy, so an older message changes nothing.
ALTER TABLE "Allergy" ADD COLUMN "clinitrackUpdatedAt" TIMESTAMP(3);

-- Allergies already recorded here were marked as shared on CliniTrack's own protocol but never sent.
-- Queue each active one; the key keeps it to once.
INSERT INTO "OutboxEvent" ("id", "type", "destination", "idempotencyKey", "payload")
SELECT gen_random_uuid(), 'allergy.recorded', 'CLINITRACK', 'allergy.recorded:' || a."id" || ':first-share',
    jsonb_build_object(
        'allergyId', a."id", 'externalId', NULL, 'patientId', a."patientId", 'agentType', a."agentType", 'agentText', a."agentText",
        'hptCode', d."hptCode", 'atcCode', COALESCE(d."atcCode", a."atcPrefix"), 'reaction', a."reaction", 'severity', a."severity",
        'verificationStatus', a."verificationStatus", 'status', a."status",
        'updatedAt', to_char(a."updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
FROM "Allergy" a
LEFT JOIN "Drug" d ON d."id" = a."drugId"
WHERE a."source" = 'PHARMTRACK' AND a."status" = 'ACTIVE';
