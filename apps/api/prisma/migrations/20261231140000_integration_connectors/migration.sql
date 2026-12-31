-- Administration > Connectors: the CliniTrack and SupplyTrack connections, set up in PharmTrack.
-- Keys are encrypted (CONNECTOR_SECRETS_KEY). No row: the server settings (.env) apply.
CREATE TABLE "IntegrationConnector" (
    "system" TEXT NOT NULL,
    "protocol" TEXT NOT NULL,
    "baseUrl" TEXT NOT NULL,
    "secretSealed" TEXT,
    "inboundSecretSealed" TEXT,
    "batches" TEXT,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "IntegrationConnector_pkey" PRIMARY KEY ("system")
);

-- The last connection test of the settings in use.
CREATE TABLE "ConnectorCheck" (
    "system" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "steps" JSONB NOT NULL,
    "checkedBy" TEXT NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ConnectorCheck_pkey" PRIMARY KEY ("system")
);
