/**
 * Plain Node seed — avoids tsx/esbuild optional platform binaries (@esbuild/darwin-arm64, etc.).
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  if ((await prisma.hotelMenu.count()) > 0) {
    console.log("Seed skipped: HotelMenu already has rows.");
  } else {
    await prisma.hotelMenu.create({
      data: {
        name: "In-room dining",
        category: "Restaurant",
        description: "Delivered to your room",
        sortOrder: 0,
        items: {
          create: [
            {
              name: "Seasonal soup",
              price: "$12",
              description:
                "Chef's daily selection — ask your server for today's flavor.",
              sortOrder: 0,
            },
            {
              name: "Club sandwich",
              price: "$18",
              description:
                "Roasted turkey, bacon, lettuce, tomato, aioli on toasted sourdough.",
              sortOrder: 1,
            },
            {
              name: "Grilled salmon",
              price: "$28",
              description:
                "Atlantic salmon, lemon butter, seasonal vegetables.",
              sortOrder: 2,
            },
          ],
        },
      },
    });

    await prisma.hotelMenu.create({
      data: {
        name: "Bar & lounge",
        category: "Beverages",
        description: "Drinks and light bites",
        sortOrder: 1,
        items: {
          create: [
            {
              name: "House red / white",
              price: "$11",
              description: "Glass — ask for today's pour.",
              sortOrder: 0,
            },
            {
              name: "Classic cocktail",
              price: "$14",
              description: "Old Fashioned, Negroni, or Margarita.",
              sortOrder: 1,
            },
            {
              name: "Artisan cheese board",
              price: "$22",
              description: "Selected cheeses, honey, crackers.",
              sortOrder: 2,
            },
          ],
        },
      },
    });

    console.log("Seeded demo menus (In-room dining, Bar & lounge).");
  }

  if ((await prisma.announcement.count()) === 0) {
    await prisma.announcement.create({
      data: {
        title: "Welcome",
        message:
          "Enjoy complimentary Wi-Fi throughout the hotel. For assistance, dial 0 from your room phone.",
        priority: "NORMAL",
        isActive: true,
      },
    });
    console.log("Seeded sample announcement.");
  }

  if ((await prisma.hotelService.count()) === 0) {
    await prisma.hotelService.create({
      data: {
        name: "Concierge",
        description: "Reservations, transport, and local recommendations.",
        category: "Front desk",
        phoneNumber: "Ext. 0",
        hours: "24 hours",
        sortOrder: 0,
      },
    });
    console.log("Seeded sample hotel service.");
  }

  if ((await prisma.room.count()) === 0) {
    await prisma.room.create({
      data: {
        roomNumber: "101",
        chromecastIp: "192.168.1.100",
        pairingCode: "9999",
        pairingCodeUntil: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        isActive: true,
      },
    });
    console.log(
      "Seeded demo room 101 (pairing code 9999 for development — change in production).",
    );
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
