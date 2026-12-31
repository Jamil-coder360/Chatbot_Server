
import { Server, Socket } from "socket.io";
import { Server as HttpServer } from "http";
import getUserDetail from "./app/helper/getUserDetail";
import prisma from "./app/config/prisma";

let io: Server;

const userSockets = new Map<string, Set<string>>();

const getGroupRoom = (groupId: string) => `group:${groupId}`;

type Ack = (response: {
  success: boolean;
  message: string;
  data?: any;
}) => void;

const respond = (
  callback: Ack | undefined,
  success: boolean,
  message: string,
  data?: any
) => {
  callback?.({ success, message, data });
};

export const getIO = () => {
  if (!io) {
    throw new Error("Socket server is not initialized");
  }

  return io;
};

const getOnlineUsers = () => Array.from(userSockets.keys());

const isGroupMember = async (groupId: string, userId: string) => {
  return prisma.groupMember.findUnique({
    where: {
      groupId_userId: {
        groupId,
        userId,
      },
    },
  });
};

/**
 * Call this from your group REST controller
 * when an admin removes a member.
 */
export const notifyGroupMemberRemoved = (
  groupId: string,
  userId: string
) => {
  if (!io) return;

  const room = getGroupRoom(groupId);

  // Notify all devices of the removed user.
  io.to(userId).emit("member:removed", {
    groupId,
    message: "You have been removed from this group",
  });

  // Remove all devices from the group room.
  io.in(userId).socketsLeave(room);

  // Notify remaining group members.
  io.to(room).emit("presence:update", {
    groupId,
    userId,
    isOnline: false,
  });
};

const initiateSocketServer = (server: HttpServer) => {
  io = new Server(server, {
    cors: {
      origin: "*",
      methods: ["GET", "POST"],
    },
  });

  io.on("connection", async (socket: Socket) => {
    let userId: string | null = null;

    try {
      // Authentication
      const token =
        socket.handshake.auth?.token ||
        socket.handshake.headers?.token;

      if (!token || typeof token !== "string") {
        socket.disconnect();
        return;
      }

      const user = await getUserDetail(token);

      if (!user?.id) {
        socket.disconnect();
        return;
      }

      userId = String(user.id);

      // Personal user room
      socket.join(userId);

      // Multiple devices support
      if (!userSockets.has(userId)) {
        userSockets.set(userId, new Set());
      }

      userSockets.get(userId)!.add(socket.id);

      io.emit("onlineUser", getOnlineUsers());

      console.log("Socket connected:", userId);

      // =====================================
      // GROUP: JOIN
      // =====================================

      socket.on(
        "group:join",
        async (
          { groupId }: { groupId: string },
          callback?: Ack
        ) => {
          try {
            if (!groupId) {
              return respond(callback, false, "Group ID is required");
            }

            const member = await isGroupMember(groupId, userId!);

            if (!member) {
              return respond(
                callback,
                false,
                "You are not a member of this group"
              );
            }

            const room = getGroupRoom(groupId);

            await socket.join(room);

            socket.to(room).emit("presence:update", {
              groupId,
              userId,
              isOnline: true,
            });

            respond(callback, true, "Joined group successfully", {
              groupId,
            });

          } catch (error) {
            console.error("Group join error:", error);
            respond(callback, false, "Failed to join group");
          }
        }
      );

      // =====================================
      // GROUP: LEAVE
      // =====================================

      socket.on(
        "group:leave",
        async (
          { groupId }: { groupId: string },
          callback?: Ack
        ) => {
          try {
            if (!groupId) {
              return respond(callback, false, "Group ID is required");
            }

            const room = getGroupRoom(groupId);

            await socket.leave(room);

            respond(callback, true, "Left group successfully", {
              groupId,
            });

          } catch (error) {
            console.error("Group leave error:", error);
            respond(callback, false, "Failed to leave group");
          }
        }
      );

      // =====================================
      // GROUP: SEND MESSAGE
      // =====================================

      socket.on(
        "message:send",
        async (
          {
            groupId,
            content,
          }: {
            groupId: string;
            content: string;
          },
          callback?: Ack
        ) => {
          try {
            if (!groupId || !content?.trim()) {
              return respond(
                callback,
                false,
                "Group ID and message are required"
              );
            }

            // Verify membership
            const member = await isGroupMember(groupId, userId!);

            if (!member) {
              return respond(
                callback,
                false,
                "You are not a member of this group"
              );
            }

            // Verify socket joined the room
            const room = getGroupRoom(groupId);

            if (!socket.rooms.has(room)) {
              return respond(
                callback,
                false,
                "Join the group before sending messages"
              );
            }

            // Save message in database
            const message = await prisma.message.create({
              data: {
                groupId,
                senderId: userId!,
                text: content.trim(),
                type: "TEXT",
              },
            });

            // Send message to all group members
            io.to(room).emit("message:new", message);

            respond(
              callback,
              true,
              "Message sent successfully",
              message
            );

          } catch (error) {
            console.error("Group message error:", error);
            respond(callback, false, "Failed to send message");
          }
        }
      );

      // =====================================
      // GROUP: TYPING START / STOP
      // =====================================

      const handleTyping = async (
        groupId: string,
        isTyping: boolean
      ) => {
        try {
          if (!groupId) return;

          const member = await isGroupMember(groupId, userId!);

          if (!member) return;

          const room = getGroupRoom(groupId);

          if (!socket.rooms.has(room)) return;

          socket.to(room).emit("typing:update", {
            groupId,
            userId,
            isTyping,
          });

        } catch (error) {
          console.error("Group typing error:", error);
        }
      };

      socket.on("typing:start", ({ groupId }) => {
        handleTyping(groupId, true);
      });

      socket.on("typing:stop", ({ groupId }) => {
        handleTyping(groupId, false);
      });

      // =====================================
      // GROUP: ONLINE MEMBERS
      // =====================================

      socket.on(
        "group:online-members",
        async (
          { groupId }: { groupId: string },
          callback?: Ack
        ) => {
          try {
            if (!groupId) {
              return respond(callback, false, "Group ID is required");
            }

            const member = await isGroupMember(groupId, userId!);

            if (!member) {
              return respond(
                callback,
                false,
                "You are not a member of this group"
              );
            }

            const members = await prisma.groupMember.findMany({
              where: { groupId },
              select: { userId: true },
            });

            const onlineMembers = members
              .filter((member) => userSockets.has(member.userId))
              .map((member) => member.userId);

            respond(
              callback,
              true,
              "Online members fetched successfully",
              onlineMembers
            );

          } catch (error) {
            console.error("Online members error:", error);
            respond(callback, false, "Failed to fetch online members");
          }
        }
      );

      // =====================================
      // EXISTING CHAT TYPING
      // =====================================

    
socket.on(
  "typing",
  async ({
    chatId,
    isTyping,
  }: {
    chatId: string;
    isTyping: boolean;
  }) => {
    try {
      if (!chatId || !userId) return;

      const chat = await prisma.chat.findFirst({
        where: {
          id: chatId,
          participant: {
            some: {
              userId,
            },
          },
        },
        include: {
          participant: true,
        },
      });

      if (!chat) return;

      const receiver = chat.participant.filter(
        (participant) => participant.userId !== userId
      );

      if (!receiver.length) return;

      receiver.forEach((participant) => {
        io.to(participant.userId).emit("typing", {
          chatId,
          senderId: userId,
          isTyping: Boolean(isTyping),
        });
      });
    } catch (error) {
      console.error("Personal chat typing error:", error);
    }
  }
);


      // =====================================
      // DISCONNECT
      // =====================================

      socket.on("disconnect", () => {
        if (!userId) return;

        const sockets = userSockets.get(userId);

        sockets?.delete(socket.id);

        // User is offline only when all devices disconnect.
        if (!sockets || sockets.size === 0) {
          userSockets.delete(userId);

          // Notify all connected users.
          io.emit("onlineUser", getOnlineUsers());

          // Notify all groups this socket was connected to.
          for (const room of socket.rooms) {
            if (room.startsWith("group:")) {
              io.to(room).emit("presence:update", {
                groupId: room.replace("group:", ""),
                userId,
                isOnline: false,
              });
            }
          }
        }

        console.log("Socket disconnected:", userId);
      });

    } catch (error) {
      console.error("Socket authentication error:", error);
      socket.disconnect();
    }
  });

  return io;
};

export default initiateSocketServer;
