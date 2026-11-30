CREATE TABLE "ApprovalImage" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "requestId" TEXT NOT NULL REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "fieldKey" TEXT NOT NULL,
 "filename" TEXT NOT NULL,
 "mimeType" TEXT NOT NULL,
 "byteSize" INTEGER NOT NULL,
 "content" BYTEA NOT NULL,
 "active" BOOLEAN NOT NULL DEFAULT true,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ApprovalImage_requestId_active_idx" ON "ApprovalImage"("requestId","active");
