-- Patient full name and CliniTrack file number, so pharmacy staff can confirm who they are dispensing to.
CREATE TABLE "PatientIdentity" (
    "patientId" TEXT NOT NULL,
    "fullName" TEXT,
    "fileNumber" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatientIdentity_pkey" PRIMARY KEY ("patientId")
);

CREATE INDEX "PatientIdentity_fileNumber_idx" ON "PatientIdentity"("fileNumber");

-- Patients already here: read both from the CliniTrack orders PharmTrack kept, newest order first.
INSERT INTO "PatientIdentity" ("patientId", "fullName", "fileNumber", "updatedAt")
SELECT DISTINCT ON (id) id, name, file_number, CURRENT_TIMESTAMP
FROM (
  SELECT
    r->>'id' AS id,
    NULLIF(LEFT(TRIM(CONCAT_WS(' ',
      (SELECT STRING_AGG(TRIM(g), ' ' ORDER BY n) FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(r#>'{name,0,given}') = 'array' THEN r#>'{name,0,given}' ELSE '[]'::jsonb END) WITH ORDINALITY AS t(g, n)),
      TRIM(r#>>'{name,0,family}'))), 200), '') AS name,
    NULLIF(LEFT(TRIM(r#>>'{identifier,0,value}'), 60), '') AS file_number,
    m."createdAt" AS at
  FROM "InboundMessage" m
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(m.payload#>'{resource,entry}') = 'array' THEN m.payload#>'{resource,entry}' ELSE '[]'::jsonb END) AS e
  CROSS JOIN LATERAL (SELECT e->'resource' AS r) AS x
  WHERE m.source = 'CLINITRACK' AND m.type = 'order.placed' AND r->>'resourceType' = 'Patient'
) p
WHERE id IS NOT NULL
  AND (name IS NOT NULL OR file_number IS NOT NULL)
  AND EXISTS (SELECT 1 FROM "Prescription" rx WHERE rx."patientId" = p.id)
ORDER BY id, at DESC;
