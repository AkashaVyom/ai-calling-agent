-- Recordings of calls with staff. Only calls whose customer saw the notice can be recorded.

ALTER TABLE "Shop" ADD COLUMN "recordCalls" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Call" ADD COLUMN "recordingAllowed" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "Recording" (
  "id" TEXT NOT NULL,
  "callId" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "mime" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Recording_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "RecordingChunk" (
  "recordingId" TEXT NOT NULL,
  "seq" INTEGER NOT NULL,
  "data" BYTEA NOT NULL,
  CONSTRAINT "RecordingChunk_pkey" PRIMARY KEY ("recordingId", "seq")
);

CREATE UNIQUE INDEX "Recording_callId_sessionId_key" ON "Recording"("callId", "sessionId");
CREATE INDEX "Recording_shopId_idx" ON "Recording"("shopId");

ALTER TABLE "Recording" ADD CONSTRAINT "Recording_callId_shopId_fkey" FOREIGN KEY ("callId", "shopId") REFERENCES "Call"("id", "shopId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Recording" ADD CONSTRAINT "Recording_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RecordingChunk" ADD CONSTRAINT "RecordingChunk_recordingId_fkey" FOREIGN KEY ("recordingId") REFERENCES "Recording"("id") ON DELETE CASCADE ON UPDATE CASCADE;
