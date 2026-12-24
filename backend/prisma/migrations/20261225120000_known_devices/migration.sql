-- Equipment staff recognise on the hotel's own networks. Never a guest's device.
CREATE TABLE "KnownDevice" (
    "mac" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KnownDevice_pkey" PRIMARY KEY ("mac")
);
