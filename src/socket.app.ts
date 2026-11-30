// import { Server } from "socket.io";
// import { Server as HttpServer } from "http";
// import getUserDetail from "./app/helper/getUserDetail";
// import { success } from "zod";
// const httpStatus = require("http-status").default;


// let connectedUser=[]
// const userIdToGetSocketId = new Map<String,String>()
// const socketIdToGetUserId = new Map<String,String>()

// const getSocketId=(userId:string)=>{
//   const socketId =userIdToGetSocketId.get(userId)

//   return socketId;
// }
// const getUserId=(socketId:string)=>{
//   const UserId =socketIdToGetUserId.get(socketId)

//   return UserId;
// }
// const initiatSocketServer = (server: HttpServer) => {
//   const io = new Server(server, {
//     cors: {
//       origin: "*",
//     },
//   });

//   io.on("connection", (socket) => {
    
//     const token = socket?.handshake?.auth?.token || socket?.handshake?.headers?.token 
//     const user:any = getUserDetail(token);
//     userIdToGetSocketId.set(user?.id , socket?.id)
//     socketIdToGetUserId.set(socket?.id , user?.id)
//     connectedUser.push(user?.id);

//     socket.join(user?.id)

//     socket.on("onlineUser", (data ,callback)=>{

//       io.emit("onlineUser",connectedUser)

//       if(callback){
//         callback({
//           success:true,
//           message:"",
//           data:connectedUser

//         })
//       }

//     })
    
//     console.log("a user connected");

//     socket.on("join", async (data) => {
//       io.emit("getData", {
//         data: `My Name is : ${data?.name}`,
//         email: "example@gail.com",
//       });
//       console.log(data);
//     });

//     socket.on("disconnect", () => {
//       console.log("user disconnected");
//       userIdToGetSocketId.delete(user?.id)
//       socketIdToGetUserId.delete(socket?.id)
//     });
//   });

//   return io;
// };

// export default initiatSocketServer;



import { Server } from "socket.io";
import { Server as HttpServer } from "http";
import getUserDetail from "./app/helper/getUserDetail";
import prisma from "./app/config/prisma";
// import prisma from "./config/prisma";

let io: Server;

const userSockets = new Map<string, Set<string>>();

export const getIO = () => {
  if (!io) {
    throw new Error("Socket server is not initialized");
  }

  return io;
};

const initiateSocketServer = (server: HttpServer) => {
  io = new Server(server, {
    cors: {
      origin: "*", // Production-এ frontend domain বসাবে
      methods: ["GET", "POST"],
    },
  });

  io.on("connection", async (socket) => {
    try {
      const token =
        socket.handshake.auth?.token ||
        socket.handshake.headers?.token;

      if (!token) {
        socket.disconnect();
        return;
      }

      const user = await getUserDetail(token);

      if (!user?.id) {
        socket.disconnect();
        return;
      }

      const userId = String(user.id);

      // User room
      socket.join(userId);

      // Multiple devices support
      if (!userSockets.has(userId)) {
        userSockets.set(userId, new Set());
      }

      userSockets.get(userId)!.add(socket.id);

      const getOnlineUsers = () =>
        Array.from(userSockets.keys());

      io.emit("onlineUser", getOnlineUsers());

      console.log("Socket connected:", userId);

      // Typing indicator
      socket.on("typing", async ({ chatId, isTyping }) => {
        try {
          if (!chatId) return;

          const chat = await prisma.chat.findFirst({
            where: {
              id: chatId,
              participant: {
                some: { userId },
              },
            },
            include: {
              participant: true,
            },
          });

          if (!chat) return;

          const receiver = chat.participant.find(
            (p) => p.userId !== userId
          );

          if (!receiver) return;

          // Send typing status to receiver
          io.to(receiver.userId).emit("typing", {
            chatId,
            senderId: userId,
            isTyping: Boolean(isTyping),
          });
        } catch (error) {
          console.error("Typing error:", error);
        }
      });

      socket.on("disconnect", () => {
        const sockets = userSockets.get(userId);

        sockets?.delete(socket.id);

        if (sockets?.size === 0) {
          userSockets.delete(userId);
        }

        io.emit("onlineUser", getOnlineUsers());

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
