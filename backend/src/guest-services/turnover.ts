// A room can have several TVs but the casting receiver is shared by the room.
// Only enrolled screens can acknowledge a reset. Removed screens have no token.
export const pendingScreen = { tokenHash: { not: null }, resetId: { not: null } };
export const pendingScreens = { where: pendingScreen, select: { id: true }, take: 1 };
export const turnoverMessage = "Waiting for the room TVs to finish resetting. Please try again shortly.";
