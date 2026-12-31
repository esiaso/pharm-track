-- The patient's name and file number, as CliniTrack last sent them, so staff see who a prescription is for.
CREATE TABLE "Patient" (
    "id" TEXT NOT NULL,
    "name" TEXT,
    "fileNumber" TEXT,
    "asOf" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Patient_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Patient_fileNumber_idx" ON "Patient"("fileNumber");

-- Patients already received: CliniTrack sent the name and file number with every order, and the
-- messages were kept, so fill them in from each patient's newest message.
INSERT INTO "Patient" ("id", "name", "fileNumber", "asOf", "updatedAt")
SELECT DISTINCT ON (p."id") p."id", p."name", p."fileNumber", p."at", CURRENT_TIMESTAMP
FROM (
    SELECT
        btrim(e."resource" ->> 'id') AS "id",
        COALESCE(
            NULLIF(btrim(regexp_replace(concat_ws(' ',
                (SELECT string_agg(g."value", ' ' ORDER BY g."n")
                 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(e."resource" #> '{name,0,given}') = 'array' THEN e."resource" #> '{name,0,given}' ELSE '[]'::jsonb END)
                      WITH ORDINALITY AS g("value", "n")),
                e."resource" #>> '{name,0,family}'), '\s+', ' ', 'g')), ''),
            NULLIF(btrim(e."resource" #>> '{name,0,text}'), '')) AS "name",
        NULLIF(btrim(e."resource" #>> '{identifier,0,value}'), '') AS "fileNumber",
        m."createdAt" AS "at"
    FROM "InboundMessage" m
    CROSS JOIN LATERAL (
        SELECT x."value" -> 'resource' AS "resource"
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m."payload" #> '{resource,entry}') = 'array' THEN m."payload" #> '{resource,entry}' ELSE '[]'::jsonb END) AS x("value")
    ) e
    WHERE m."source" = 'CLINITRACK' AND m."type" = 'order.placed' AND m."status" = 'PROCESSED'
      AND e."resource" ->> 'resourceType' = 'Patient'
) p
WHERE p."id" <> '' AND (p."name" IS NOT NULL OR p."fileNumber" IS NOT NULL)
ORDER BY p."id", p."at" DESC;
